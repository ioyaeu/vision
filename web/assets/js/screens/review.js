// Relecture d'une page : image à gauche, formulaire tiré du profil à droite.
import { confirmDeletion } from "../confirm-delete.js";
import { badge, clear, h, isEditable } from "../dom.js";
import { pageCounts } from "../lib/deletion.js";
import { samePreparation } from "../lib/crop.js";
import { FormState } from "../lib/form-state.js";
import { formatDateTime, formatDuration } from "../lib/format.js";
import { displayState, fieldErrors, neighbor, nextToReview, parseRaw } from "../lib/jobs.js";
import { errorMessage } from "../lib/messages.js";
import { buildForm } from "../lib/schema-form.js";
import { createPreparationTool } from "../preparation-tool.js";

const REFRESH_MS = 5000;
/** Délai avant d'enregistrer la préparation, pour ne pas écrire à chaque touche du clavier. */
const SAVE_PREPARATION_MS = 400;
const BADGE = { pending: "neutral", running: "accent", review: "warning", reviewed: "success", error: "danger", cancelled: "neutral" };

export function mount(root, ctx, route) {
  const { t, api } = ctx;
  const locale = ctx.locale;
  const id = Number(route.parts[1]);
  let destroyed = false;
  let job = null;
  let siblings = [];
  let viewer = null;
  let tool = null;
  /** Préparation affichée, et son enregistrement en attente ou en cours. */
  let preparation = null;
  let preparationTimer = null;
  let preparationSaving = Promise.resolve();
  let previewUrl = null;
  let state = null;
  let form = null;
  let saving = false;
  let saved = false;
  let timer = null;
  let save = null;
  /** Page supprimée : plus rien à enregistrer, l'écran se quitte sans question. */
  let deleted = false;
  /** Champs dont le texte JSON est illisible : l'enregistrement attend leur correction. */
  const unreadable = new Set();

  ctx.setTitle(t("review.title", { id }));

  const title = h("h1", { class: "review__name", tabindex: "-1", text: t("review.title", { id }), dir: "auto" });
  const subtitle = h("p", { class: "review__meta" });
  const previous = h("button", { type: "button", class: "btn", disabled: true, text: t("review.previous"), title: t("review.previous.hint"), onclick: () => go(-1) });
  const next = h("button", { type: "button", class: "btn", disabled: true, text: t("review.next"), title: t("review.next.hint"), onclick: () => go(1) });
  const removeButton = h("button", {
    type: "button", class: "btn btn--danger review__delete", text: t("review.delete"), title: t("review.delete.hint"), disabled: true,
    onclick: () => removePage(),
  });
  const bar = h("header", { class: "review__bar" },
    h("a", { class: "btn btn--quiet", href: "#/travaux", text: t("review.back") }),
    h("div", { class: "review__heading" }, title, subtitle),
    h("div", { class: "review__pager" }, previous, next), removeButton);
  const viewerSlot = h("div", { class: "review__viewer" });
  const pane = h("section", { class: "review__form", "aria-label": t("review.form") },
    h("p", { class: "review__loading", text: t("common.loading") }));
  root.append(h("div", { class: "review" }, bar, h("div", { class: "review__panes" }, viewerSlot, pane)));

  function go(delta) {
    const target = neighbor(siblings, id, delta);
    if (target !== null) ctx.navigate(`#/travaux/${target}`);
  }

  async function removePage() {
    if (!job || removeButton.disabled) return;
    removeButton.disabled = true;
    try {
      // Comptes relus à l'instant : une extraction ou une relecture a pu arriver depuis l'affichage.
      const fresh = await api.job(id);
      if (destroyed) return;
      const answer = await confirmDeletion({ t, kind: "page", names: [fresh.pageName], counts: pageCounts(fresh) });
      if (destroyed || !answer.confirmed) return;
      const result = await api.deleteJob(id, answer.deleteReviews);
      deleted = true;
      clearTimeout(timer);
      clearTimeout(preparationTimer);
      preparationTimer = null;
      const summary = ["documents", "pages", "extractions", "reviews"]
        .filter((key) => key !== "documents" || result.deleted.documents > 0)
        .map((key) => t(`delete.count.${key}`, { count: result.deleted[key] })).join(", ");
      ctx.toast(t("delete.done", { summary }), "success");
      ctx.navigate("#/travaux");
    } catch (error) {
      if (!destroyed) ctx.toast(errorMessage(t, error), "error");
    } finally {
      if (!destroyed && !deleted) {
        removeButton.disabled = false;
        removeButton.focus();
      }
    }
  }

  function onKey(event) {
    if (event.defaultPrevented) return;
    if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
      event.preventDefault();
      save?.();
      return;
    }
    if (event.altKey && !event.metaKey && !event.ctrlKey) {
      // Dans un champ de texte, Alt+gauche et Alt+droite gardent leur rôle (mot précédent, mot suivant).
      const inText = event.target instanceof HTMLElement && ["INPUT", "TEXTAREA"].includes(event.target.tagName);
      const inSelect = event.target instanceof HTMLElement && event.target.tagName === "SELECT";
      const horizontal = event.key === "ArrowLeft" || event.key === "ArrowRight";
      const vertical = event.key === "ArrowUp" || event.key === "ArrowDown";
      if ((horizontal && !inText) || (vertical && !inSelect)) {
        event.preventDefault();
        go(event.key === "ArrowLeft" || event.key === "ArrowUp" ? -1 : 1);
      }
      return;
    }
    if (!event.metaKey && !event.ctrlKey && !isEditable(event.target) && viewer) {
      if (event.key === "+" || event.key === "=") {
        event.preventDefault();
        viewer.zoomIn();
      } else if (event.key === "-") {
        event.preventDefault();
        viewer.zoomOut();
      }
    }
  }
  document.addEventListener("keydown", onKey);

  // --- Préparation de la page : rotation et cadre enregistrés, rien n'est relancé ---
  const preparationNotice = h("p", { class: "notice notice--warning viewer__changed", role: "status", hidden: true, text: t("review.preparation.changed") });
  const previewToggle = h("button", {
    type: "button", class: "btn btn--small", "aria-pressed": "false", text: t("review.preparation.preview"), title: t("review.preparation.preview.hint"),
    onclick: () => togglePreview(),
  });

  function renderPreparationNotice() {
    // L'extraction garde la préparation avec laquelle elle a été faite : un écart est dit, rien n'est relancé.
    preparationNotice.hidden = !job?.extraction || samePreparation(preparation, job.extraction.preparation);
  }

  /** Enregistre tout de suite la préparation en attente ; les écritures se suivent dans l'ordre. */
  function flushPreparation() {
    if (preparationTimer === null) return preparationSaving;
    clearTimeout(preparationTimer);
    preparationTimer = null;
    const value = preparation;
    preparationSaving = preparationSaving.then(() => api.setPreparation(id, value)).then(() => {}, (error) => {
      if (!destroyed) ctx.toast(t("review.preparation.failed", { reason: errorMessage(t, error) }), "error");
    });
    return preparationSaving;
  }

  function onPreparation(value, { final }) {
    preparation = value;
    renderPreparationNotice();
    if (!final) return;
    clearTimeout(preparationTimer);
    preparationTimer = setTimeout(flushPreparation, SAVE_PREPARATION_MS);
  }

  function releasePreview() {
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    previewUrl = null;
  }

  /** Bascule entre l'originale avec son cadre et l'image telle qu'elle part au modèle. */
  async function togglePreview() {
    if (!tool || previewToggle.getAttribute("aria-disabled") === "true") return;
    if (previewUrl) {
      tool.setPreview(null);
      releasePreview();
      previewToggle.setAttribute("aria-pressed", "false");
      return;
    }
    previewToggle.setAttribute("aria-disabled", "true");
    try {
      await flushPreparation();
      const image = await api.preparedImage(id);
      if (destroyed) return;
      previewUrl = URL.createObjectURL(image);
      tool.setPreview(previewUrl);
      previewToggle.setAttribute("aria-pressed", "true");
    } catch (error) {
      if (!destroyed) ctx.toast(errorMessage(t, error), "error");
    } finally {
      previewToggle.removeAttribute("aria-disabled");
    }
  }

  function onVisibility() {
    // Onglet masqué ou fermé : la préparation en attente est enregistrée sans délai.
    if (document.visibilityState === "hidden") flushPreparation();
    if (document.visibilityState === "visible" && job && (job.state === "pending" || job.state === "running")) load(false);
  }
  document.addEventListener("visibilitychange", onVisibility);

  async function load(first = true) {
    clearTimeout(timer);
    try {
      const [loaded, profiles] = await Promise.all([api.job(id), ctx.profiles()]);
      if (destroyed) return;
      const changed = !job || job.state !== loaded.state;
      job = loaded;
      removeButton.disabled = false;
      if (first) {
        // Pages du même document, pour changer de page ; sans elles, l'écran reste utilisable.
        api.jobs({ document: job.documentId, limit: 1000 }).then((result) => {
          if (destroyed) return;
          siblings = (result.jobs ?? []).filter((item) => item.documentId === job.documentId);
          renderHeader();
        }).catch(() => {});
        preparation = job.preparation ?? { rotation: 0, crop: null };
        tool = createPreparationTool({
          t, locale, src: api.imageUrl(id), alt: t("viewer.alt", { page: job.pageName }), preparation, fit: "width", collapsible: true,
          detect: (rotation) => api.detect({ jobId: id, rotation }),
          onChange: onPreparation,
        });
        viewer = tool.viewer;
        viewer.extras.append(previewToggle);
        tool.notice.append(preparationNotice);
        viewerSlot.append(tool.element);
      }
      renderPreparationNotice();
      if (changed) {
        renderHeader();
        renderPane(profiles, first);
      }
      if ((job.state === "pending" || job.state === "running") && document.visibilityState === "visible") {
        timer = setTimeout(() => load(false), REFRESH_MS);
      }
    } catch (error) {
      if (destroyed) return;
      clear(pane).append(h("p", { class: "notice notice--error", role: "alert", text: errorMessage(t, error) }),
        h("a", { class: "btn", href: "#/travaux", text: t("review.back") }));
      title.focus();
    }
  }

  function renderHeader() {
    const name = job.documentName || t("queue.document", { id: job.documentId });
    title.textContent = name;
    ctx.setTitle(`${job.pageName} · ${name}`);
    clear(subtitle);
    const pages = siblings.slice().sort((a, b) => a.pageIndex - b.pageIndex || a.id - b.id);
    const position = pages.findIndex((item) => item.id === id);
    subtitle.append(h("span", { class: "review__page", text: job.pageName, dir: "auto" }));
    if (job.documentReference) subtitle.append(h("span", { text: job.documentReference, dir: "auto" }));
    if (position !== -1) subtitle.append(h("span", { text: t("review.position", { page: position + 1, total: pages.length }) }));
    const shown = displayState({ ...job, reviews: Array.isArray(job.reviews) ? job.reviews.length : job.reviews });
    subtitle.append(badge(BADGE[shown] ?? "neutral", t(`state.${shown}`)));
    previous.disabled = neighbor(siblings, id, -1) === null;
    next.disabled = neighbor(siblings, id, 1) === null;
  }

  // --- Travail sans extraction : attente, erreur, annulation ---
  function renderWaiting() {
    save = null;
    const box = h("div", { class: "card waiting" }, h("h2", { text: t(`review.waiting.${job.state}`) }));
    if (job.state === "error" || job.state === "cancelled") {
      const errors = h("ul", { class: "waiting__errors" });
      for (const failure of job.errors ?? []) {
        const label = t.has(`joberror.${failure.code}`) ? t(`joberror.${failure.code}`) : failure.code;
        errors.append(h("li", {}, h("strong", { text: label }), failure.message ? ` — ${failure.message}` : "",
          h("span", { class: "waiting__date", text: formatDateTime(failure.at, locale) })));
      }
      if (errors.children.length > 0) box.append(errors);
      box.append(actionButton("retry", t("queue.retry")));
    } else {
      box.append(h("p", { text: t("review.waiting.hint") }), actionButton("cancel", t("queue.cancel")));
    }
    clear(pane).append(box);
  }

  function actionButton(action, label) {
    return h("button", {
      type: "button", class: "btn", text: label,
      onclick: async (event) => {
        event.currentTarget.disabled = true;
        try {
          await api[action](id);
        } catch (error) {
          ctx.toast(errorMessage(t, error), "error");
        }
        load(false);
      },
    });
  }

  // --- Formulaire ---
  function renderPane(profiles, focusFirst) {
    unreadable.clear();
    if (job.state !== "done" || !job.extraction) {
      state = null;
      renderWaiting();
      if (focusFirst) title.focus();
      return;
    }
    const profileId = job.profileId ?? job.extraction.profileId;
    const profile = profiles.find((item) => item.id === profileId);
    if (!profile) {
      clear(pane).append(h("p", { class: "notice notice--error", role: "alert", text: t("review.noProfile", { profile: profileId }) }));
      return;
    }
    form = buildForm(profile.schema, profile.labels ?? {}, locale);
    const reviews = Array.isArray(job.reviews) ? job.reviews : [];
    const last = reviews.at(-1);
    state = new FormState(form, job.extraction.data, last ? last.data : job.extraction.data);
    saved = false;

    /** Références des champs affichés : fiche → nom → { control, decorate, setError }. */
    const refs = new Map();
    const alert = h("div", { class: "notice notice--error", role: "alert", tabindex: "-1", hidden: true });
    const records = h("div", { class: "records" });
    const summary = h("p", { class: "savebar__summary", "aria-live": "polite" });
    const saveButton = h("button", { type: "button", class: "btn btn--primary", onclick: () => save() },
      h("span", { text: t("review.save") }), h("kbd", { class: "kbd", text: t("review.save.shortcut") }));

    // Aide du champ en cours de saisie : dans une zone fixe au bas du volet, elle ne recouvre aucun champ.
    // Le texte reste aussi attaché au champ (aria-describedby) pour les lecteurs d'écran.
    const helpTitle = h("span", { class: "helpbar__label" });
    const helpText = h("span", { class: "helpbar__text" });
    const helpbar = h("p", { class: "helpbar", "aria-hidden": "true", hidden: !form.fields.some((field) => field.help) }, helpTitle, helpText);
    const showHelp = (field) => {
      const known = Boolean(field?.help);
      helpbar.classList.toggle("is-idle", !known);
      helpTitle.textContent = known ? field.label : "";
      helpText.textContent = known ? field.help : t("review.help.idle");
    };
    showHelp(null);

    const updateSummary = () => {
      summary.textContent = t("review.modified", { count: state.modifiedCount() + state.removed.length });
    };

    const info = h("div", { class: "review__info" });
    if (last) {
      info.append(h("p", { class: "notice notice--info", text: t("review.existing", { date: formatDateTime(last.createdAt, locale), count: reviews.length }) }));
    }
    info.append(h("p", { class: "review__facts" },
      [`${profileId} ${job.extraction.profileVersion ?? ""}`.trim(), job.extraction.model, formatDuration(job.extraction.durationMs, locale)]
        .filter(Boolean).join(" · ")));

    function control(record, field, fieldId, onChange) {
      const value = state.get(record.id, field.name);
      const common = { id: fieldId, dir: "auto", autocomplete: "off", spellcheck: "false" };
      if (field.kind === "checkbox") {
        const box = h("input", { id: fieldId, type: "checkbox", class: "checkbox" });
        const write = (current) => {
          box.checked = current === true;
        };
        write(value);
        box.addEventListener("change", () => onChange(box.checked));
        return { element: box, write };
      }
      if (field.kind === "select" || field.kind === "boolean") {
        const options = field.kind === "boolean" ? [true, false] : field.options;
        const labelOf = (option) => (field.kind === "boolean" ? t(option ? "form.yes" : "form.no") : String(option));
        const select = h("select", { id: fieldId, class: "select" });
        const write = (current) => {
          clear(select);
          const known = options.some((option) => option === current);
          if (field.nullable || current === null) select.append(h("option", { value: "", text: t("form.empty"), selected: current === null }));
          for (const option of options) {
            select.append(h("option", { value: JSON.stringify(option), text: labelOf(option), selected: option === current }));
          }
          // Valeur hors liste (proposition ancienne ou schéma modifié) : montrée telle quelle, jamais perdue.
          if (!known && current !== null) {
            select.append(h("option", { value: JSON.stringify(current), text: t("form.unknownValue", { value: String(current) }), selected: true }));
          }
        };
        write(value);
        select.addEventListener("change", () => onChange(select.value === "" ? null : JSON.parse(select.value)));
        return { element: select, write };
      }
      if (field.kind === "json") {
        const area = h("textarea", { ...common, class: "input input--area input--code", rows: "4" });
        const write = (current) => {
          area.value = current === null ? "" : JSON.stringify(current, null, 2);
        };
        write(value);
        area.addEventListener("input", () => {
          const key = `${record.id}:${field.name}`;
          try {
            const parsed = area.value.trim() === "" ? null : JSON.parse(area.value);
            unreadable.delete(key);
            onChange(parsed);
          } catch {
            unreadable.add(key);
            onChange(state.get(record.id, field.name), t("form.invalidJson"));
          }
        });
        return { element: area, write };
      }
      if (field.kind === "number") {
        const input = h("input", { ...common, type: "number", step: field.integer ? "1" : "any", class: "input", inputmode: field.integer ? "numeric" : "decimal" });
        const write = (current) => {
          input.value = current === null ? "" : String(current);
        };
        write(value);
        input.addEventListener("input", () => onChange(input.value === "" || Number.isNaN(input.valueAsNumber) ? null : input.valueAsNumber));
        return { element: input, write };
      }
      const element = field.kind === "textarea"
        ? h("textarea", { ...common, class: "input input--area", rows: "3" })
        : h("input", { ...common, type: "text", class: "input" });
      const write = (current) => {
        element.value = current === null ? "" : String(current);
        // Texte long (une page entière) : la zone s'ouvre à sa mesure, et reste redimensionnable.
        if (field.kind === "textarea") element.rows = Math.min(18, Math.max(3, Math.ceil(element.value.length / 60)));
      };
      write(value);
      element.addEventListener("input", () => onChange(element.value));
      return { element, write };
    }

    function fieldRow(record, field, fieldIndex) {
      const fieldId = `f-${record.id}-${fieldIndex}`;
      const mark = h("span", { class: "field__mark", hidden: true, text: t("review.field.modified") });
      const originValue = h("span", { class: "field__origin-value", dir: "auto" });
      const help = field.help ? h("p", { class: "field__help visually-hidden", id: `${fieldId}-help`, text: field.help }) : null;
      const error = h("p", { class: "field__error", id: `${fieldId}-error`, hidden: true });
      const restore = h("button", {
        type: "button", class: "btn btn--small", text: t("review.field.restore"),
        "aria-label": t("review.field.restore.label", { field: field.label }),
        onclick: () => {
          input.write(state.reset(record.id, field.name));
          unreadable.delete(`${record.id}:${field.name}`);
          setError(null);
          decorate();
          input.element.focus();
        },
      });
      const origin = h("div", { class: "field__origin", id: `${fieldId}-origin`, hidden: true },
        h("span", { class: "field__origin-text" }, h("span", { class: "field__origin-label", text: t("review.field.proposal") }), " ", originValue), restore);

      const input = control(record, field, fieldId, (value, problem = null) => {
        state.set(record.id, field.name, value);
        setError(problem);
        decorate();
      });
      input.element.addEventListener("focus", () => showHelp(field));
      input.element.addEventListener("blur", () => showHelp(null));
      const row = h("div", { class: `field field--${field.kind}` },
        h("div", { class: "field__head" }, h("label", { for: fieldId, class: "field__label", text: field.label }), mark),
        input.element, help, error, origin);

      function describe() {
        const ids = [help && help.id, !error.hidden && error.id, !origin.hidden && origin.id].filter(Boolean);
        if (ids.length > 0) input.element.setAttribute("aria-describedby", ids.join(" "));
        else input.element.removeAttribute("aria-describedby");
      }
      function decorate() {
        const modified = state.isModified(record.id, field.name);
        row.classList.toggle("is-modified", modified);
        mark.hidden = !modified;
        origin.hidden = !modified;
        if (modified) {
          const original = state.original(record.id, field.name);
          originValue.classList.toggle("is-empty", original === null);
          originValue.textContent = original === null ? t("review.field.empty")
            : typeof original === "boolean" ? t(original ? "form.yes" : "form.no")
            : typeof original === "object" ? JSON.stringify(original) : String(original);
        }
        describe();
        updateSummary();
      }
      function setError(message) {
        error.hidden = !message;
        error.textContent = message ?? "";
        row.classList.toggle("is-invalid", Boolean(message));
        if (message) input.element.setAttribute("aria-invalid", "true");
        else input.element.removeAttribute("aria-invalid");
        describe();
      }
      decorate();
      if (!refs.has(record.id)) refs.set(record.id, new Map());
      refs.get(record.id).set(field.name, { control: input.element, setError });
      return row;
    }

    function recordCard(record, index) {
      const legend = h("legend", { class: "record__legend" },
        h("span", { text: form.multiple ? t("review.record", { number: index + 1 }) : t("review.record.single") }),
        record.origin === null && form.multiple ? h("span", { class: "field__mark", text: t("review.record.added") }) : null);
      const fields = h("div", { class: "record__fields" }, form.fields.map((field, fieldIndex) => fieldRow(record, field, fieldIndex)));
      const card = h("fieldset", { class: "card record" }, legend, fields);
      if (form.multiple) {
        card.append(h("div", { class: "record__actions" }, h("button", {
          type: "button", class: "btn btn--small btn--danger", text: t("review.record.remove"),
          "aria-label": t("review.record.remove.label", { number: index + 1 }),
          onclick: () => {
            state.removeRecord(record.id);
            renderRecords();
            (records.querySelector(".record__add") ?? title).focus();
          },
        })));
      }
      return card;
    }

    function renderRecords(focusId = null) {
      refs.clear();
      clear(records);
      state.records.forEach((record, index) => records.append(recordCard(record, index)));
      if (form.multiple && state.records.length === 0) records.append(h("p", { class: "records__empty", text: t("review.record.none") }));
      for (const removed of state.removed) {
        const hint = form.fields.map((field) => removed.origin?.[field.name]).find((value) => typeof value === "string" && value.trim() !== "");
        records.append(h("div", { class: "record__removed" },
          h("span", { dir: "auto", text: hint ? t("review.record.removed.named", { value: hint }) : t("review.record.removed") }),
          h("button", {
            type: "button", class: "btn btn--small", text: t("review.record.restore"),
            onclick: () => {
              const restored = state.restoreRecord(removed.id);
              renderRecords(restored.id);
            },
          })));
      }
      if (form.multiple) {
        records.append(h("button", {
          type: "button", class: "btn record__add", text: t("review.record.add"),
          onclick: () => renderRecords(state.addRecord().id),
        }));
      }
      updateSummary();
      if (focusId !== null) refs.get(focusId)?.values().next().value?.control.focus();
    }

    function showErrors(details, fallback) {
      const { fields, general } = fieldErrors(details, form.multiple);
      let first = null;
      for (const failure of fields) {
        const record = state.records[failure.index];
        const ref = record ? refs.get(record.id)?.get(failure.name) : null;
        if (ref) {
          ref.setError(failure.message);
          first ??= ref.control;
        } else {
          general.push(`${failure.name} : ${failure.message}`);
        }
      }
      clear(alert).append(h("p", { class: "notice__title", text: fallback }));
      if (fields.length > 0) alert.append(h("p", { text: t("review.invalid.fields", { count: fields.length }) }));
      if (general.length > 0) alert.append(h("ul", {}, general.map((message) => h("li", { text: message }))));
      alert.hidden = false;
      (first ?? alert).focus();
    }

    save = async () => {
      if (saving || !state) return;
      if (unreadable.size > 0) {
        const [recordId, name] = unreadable.values().next().value.split(/:(.*)/s);
        refs.get(Number(recordId))?.get(name)?.control.focus();
        return;
      }
      saving = true;
      saveButton.disabled = true;
      alert.hidden = true;
      for (const fields of refs.values()) for (const ref of fields.values()) ref.setError(null);
      try {
        await api.review(id, state.toData());
        saved = true;
        let target;
        try {
          target = (await api.next(id)).id ?? null;
        } catch {
          // Route absente : la suite est calculée sur les pages connues du document.
          target = nextToReview(siblings.map((item) => (item.id === id ? { ...item, reviews: 1 } : item)), { ...job, reviews: 1 });
        }
        if (destroyed) return;
        ctx.toast(t(target === null ? "review.saved.last" : "review.saved"), "success");
        ctx.navigate(target === null ? "#/travaux" : `#/travaux/${target}`);
      } catch (error) {
        if (destroyed) return;
        if (error.code === "invalid_review") showErrors(error.details, errorMessage(t, error));
        else showErrors(undefined, errorMessage(t, error));
      } finally {
        saving = false;
        saveButton.disabled = false;
      }
    };

    const raw = parseRaw(job.extraction.raw);
    const details = h("details", { class: "card raw" }, h("summary", { class: "raw__summary", text: t("review.raw") }));
    if (raw.transcription !== null) {
      details.append(h("h3", { class: "raw__title", text: t("review.raw.transcription") }),
        h("pre", { class: "raw__text", tabindex: "0", dir: "auto", text: raw.transcription }));
    }
    details.append(h("h3", { class: "raw__title", text: t("review.raw.answer") }),
      h("pre", { class: "raw__text", tabindex: "0", dir: "auto", text: raw.answer }));

    renderRecords();
    clear(pane).append(
      h("div", { class: "review__scroll" }, info, alert, records, details),
      h("div", { class: "review__foot" }, helpbar, h("div", { class: "savebar" }, summary, saveButton)));
    if (focusFirst) {
      const firstRecord = state.records[0];
      const target = firstRecord ? refs.get(firstRecord.id)?.values().next().value?.control : null;
      (target ?? title).focus({ preventScroll: true });
    }
  }

  load();

  return {
    canLeave: () => deleted || saved || !state || !state.isDirty(),
    destroy() {
      destroyed = true;
      clearTimeout(timer);
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("visibilitychange", onVisibility);
      // Une préparation modifiée juste avant de quitter l'écran est encore enregistrée.
      flushPreparation();
      releasePreview();
      tool?.destroy();
    },
  };
}
