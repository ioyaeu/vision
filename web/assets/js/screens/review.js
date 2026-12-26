// Relecture d'une page : image à gauche, formulaire tiré du profil à droite.
import { confirmDeletion } from "../confirm-delete.js";
import { badge, clear, h, isApplePlatform, isEditable, rerunButton as createRerunButton, trashButton } from "../dom.js";
import { attemptModel, attemptTarget, attemptsSignature, comparisonRows, displayValue, hasActiveAttempt, STATUS_MARKS, tally } from "../lib/attempts.js";
import { pageCounts } from "../lib/deletion.js";
import { samePreparation } from "../lib/crop.js";
import { FormState } from "../lib/form-state.js";
import { formatDateTime, formatDuration } from "../lib/format.js";
import { displayState, fieldErrors, neighbor, nextToReview, parseRaw } from "../lib/jobs.js";
import { markdownFields } from "../lib/markdown.js";
import { errorMessage } from "../lib/messages.js";
import { createToggles, toggleView } from "../lib/preview-toggle.js";
import { markdownView } from "../markdown-view.js";
import { buildForm } from "../lib/schema-form.js";
import { createPreparationTool } from "../preparation-tool.js";
import { openRerunDialog } from "../rerun-dialog.js";

const REFRESH_MS = 5000;
/** Délai avant d'enregistrer la préparation, pour ne pas écrire à chaque touche du clavier. */
const SAVE_PREPARATION_MS = 400;
const BADGE = { pending: "neutral", running: "accent", review: "warning", reviewed: "success", error: "danger", cancelled: "neutral", done: "success" };
const STATUSES = ["same", "form", "different", "missing", "extra"];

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
  let timer = null;
  let save = null;
  /** Page supprimée : plus rien à enregistrer, l'écran se quitte sans question. */
  let deleted = false;
  let profileList = [];
  /** Essais de la page tels qu'affichés, pour ne redessiner que s'ils changent. */
  let signature = null;
  /** Essai choisi par « Voir » ; null : l'écran suit l'essai retenu. */
  let viewing = null;
  /** Essai dont le formulaire montre la proposition : { attemptId, state, retained, extraction, errors }. */
  let source = null;
  let displayed = null;
  let comparing = false;
  let busy = false;
  let loadedOnce = false;
  /** Fournisseurs distants pour lesquels la transmission a été demandée explicitement sur cet écran. */
  const consents = new Set();
  /** Champs dont le texte JSON est illisible : l'enregistrement attend leur correction. */
  const unreadable = new Set();
  // Champs en Markdown : aperçu ou saisie, champ par champ, le temps de l'écran.
  const toggles = createToggles();

  ctx.setTitle(t("review.title", { id }));

  const title = h("h1", { class: "review__name", tabindex: "-1", text: t("review.title", { id }), dir: "auto" });
  const subtitle = h("p", { class: "review__meta" });
  const previous = h("button", { type: "button", class: "btn", disabled: true, text: t("review.previous"), title: t("review.previous.hint"), onclick: () => go(-1) });
  const next = h("button", { type: "button", class: "btn", disabled: true, text: t("review.next"), title: t("review.next.hint"), onclick: () => go(1) });
  const rerunButton = createRerunButton({ label: t("review.rerun"), title: t("review.rerun.hint"), disabled: true, onclick: () => rerunPage() });
  const removeButton = trashButton({ title: t("review.delete.hint"), ariaLabel: t("review.delete"), onclick: () => removePage() });
  removeButton.classList.add("review__delete");
  removeButton.disabled = true;
  const bar = h("header", { class: "review__bar" },
    h("a", { class: "btn btn--quiet", href: "#/travaux", text: t("review.back") }),
    h("div", { class: "review__heading" }, title, subtitle),
    h("div", { class: "review__pager" }, previous, next), rerunButton, removeButton);
  const viewerSlot = h("div", { class: "review__viewer" });
  // Volet de droite : les essais de la page, puis le formulaire ou, à sa place, la comparaison.
  const attemptsList = h("ul", { class: "attempts__list" });
  const attemptsSummary = h("summary", { class: "attempts__summary" });
  const attemptsNotice = h("p", { class: "notice notice--info attempts__notice", role: "status", hidden: true });
  const compareToggle = h("button", {
    type: "button", class: "btn btn--small", "aria-pressed": "false", text: t("compare.open"), title: t("compare.open.hint"),
    onclick: () => setComparing(!comparing),
  });
  const attemptsBox = h("details", { class: "attempts", hidden: true }, attemptsSummary,
    attemptsNotice, attemptsList, h("div", { class: "attempts__foot" }, compareToggle));
  const formView = h("div", { class: "review__view" }, h("p", { class: "review__loading", text: t("common.loading") }));
  const compareView = h("div", { class: "review__view review__compare", hidden: true });
  // Service injoignable pendant un rafraîchissement : un bandeau discret, le formulaire et la saisie restent.
  const connection = h("p", { class: "notice notice--warning review__connection", role: "status", hidden: true, dataset: { key: "connection" } });
  const pane = h("section", { class: "review__form", "aria-label": t("review.form") }, connection, attemptsBox, formView, compareView);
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

  // --- Essais de la page : relance avec une autre cible, essai affiché, essai retenu, suppression ---
  const dirty = () => Boolean(state?.isDirty());
  /** Changer la proposition affichée repart d'un formulaire neuf : la saisie non enregistrée demande confirmation. */
  const mayDiscard = () => !dirty() || window.confirm(t("review.attempt.leave"));
  const attemptLabel = (attempt) => [attempt.provider, attemptModel(attempt)].filter((part, index, parts) => part && parts.indexOf(part) === index).join(" · ");

  async function rerunPage() {
    if (!job || busy) return;
    busy = true;
    try {
      const retained = job.attempts?.find((attempt) => attempt.retained) ?? job;
      const target = await openRerunDialog(ctx, { title: t("rerun.title.page"), names: [job.pageName], intro: t("rerun.intro.page"), target: attemptTarget(retained), consents });
      if (destroyed || !target) return;
      await api.rerunJob(id, target);
      if (destroyed) return;
      ctx.toast(t("rerun.done", { count: 1 }), "success");
      attemptsBox.open = true;
      await load(false);
    } catch (error) {
      if (!destroyed) ctx.toast(errorMessage(t, error), "error");
    } finally {
      busy = false;
      if (!destroyed) rerunButton.focus();
    }
  }

  /** Action sur un essai, puis relecture de la page ; `force` : le formulaire suit, la saisie ayant été abandonnée. */
  async function attemptAction(work, force = false) {
    if (busy) return;
    busy = true;
    try {
      await work();
    } catch (error) {
      if (!destroyed) ctx.toast(errorMessage(t, error), "error");
    } finally {
      busy = false;
    }
    if (!destroyed) await load(false, force);
  }

  async function showAttempt(attemptId) {
    if (!mayDiscard()) return;
    viewing = attemptId === job.retainedAttemptId ? null : attemptId;
    await load(false, true);
    if (!destroyed) title.focus();
  }

  function retainAttempt(attempt) {
    if (!mayDiscard()) return undefined;
    return attemptAction(async () => {
      await api.retain(id, attempt.id);
      viewing = null;
      ctx.toast(t("attempts.retained.done"), "success");
    }, true);
  }

  async function removeAttempt(attempt) {
    const shown = source?.attemptId === attempt.id;
    if (shown && !mayDiscard()) return;
    const answer = await confirmDeletion({
      t, kind: "attempt", names: [attemptLabel(attempt)], keys: ["extractions"],
      counts: { documents: 0, pages: 0, extractions: attempt.state === "done" ? 1 : 0, reviews: 0 },
    });
    if (destroyed || !answer.confirmed) return;
    await attemptAction(async () => {
      await api.deleteAttempt(id, attempt.id);
      if (viewing === attempt.id) viewing = null;
      ctx.toast(t("attempts.deleted"), "success");
    }, shown);
  }

  function renderAttempts() {
    const attempts = job.attempts ?? [];
    attemptsBox.hidden = attempts.length === 0;
    const retained = attempts.find((attempt) => attempt.retained);
    clear(attemptsSummary).append(h("span", { class: "attempts__title", text: t("attempts.title", { count: attempts.length }) }),
      retained ? h("span", { class: "attempts__retained", text: t("attempts.summary", { target: attemptLabel(retained) }), dir: "auto" }) : null);
    const focused = attemptsList.contains(document.activeElement) ? document.activeElement.dataset.key : null;
    clear(attemptsList);
    for (const attempt of attempts) {
      const shown = source?.attemptId === attempt.id;
      const label = attemptLabel(attempt);
      const actions = h("div", { class: "attempts__actions" });
      const button = (key, onclick) => h("button", {
        type: "button", class: "btn btn--small", text: t(`attempts.${key}`), "aria-label": t(`attempts.${key}.label`, { target: label }),
        dataset: { key: `${key}-${attempt.id}` }, onclick,
      });
      if (!shown && (attempt.state === "done" || attempt.state === "error" || attempt.state === "cancelled")) actions.append(button("show", () => showAttempt(attempt.id)));
      if (attempt.state === "done" && !attempt.retained) actions.append(button("retain", () => retainAttempt(attempt)));
      if (attempt.state === "pending" || attempt.state === "running") actions.append(button("cancel", () => attemptAction(() => api.cancelAttempt(id, attempt.id))));
      if (attempt.state === "error" || attempt.state === "cancelled") {
        actions.append(createRerunButton({
          title: t("attempts.retry.title"), ariaLabel: t("attempts.retry.label", { target: label }), key: `retry-${attempt.id}`,
          onclick: () => attemptAction(() => api.retryAttempt(id, attempt.id)),
        }));
      }
      // Le dernier essai d'une page ne se supprime pas : on supprime alors la page.
      if (attempts.length > 1) {
        actions.append(trashButton({
          title: t("attempts.delete"), ariaLabel: t("attempts.delete.label", { target: label }), key: `delete-${attempt.id}`, onclick: () => removeAttempt(attempt),
        }));
      }
      const failure = attempt.state === "error" ? attempt.errors?.at(-1) : null;
      attemptsList.append(h("li", { class: `attempts__item${shown ? " is-shown" : ""}`, dataset: { attempt: String(attempt.id) } },
        h("div", { class: "attempts__main" },
          h("span", { class: "attempts__target", text: label, dir: "auto" }),
          h("span", { class: "attempts__facts" },
            badge(BADGE[attempt.state] ?? "neutral", t(`attempts.state.${attempt.state}`)),
            attempt.retained ? h("span", { class: "tag tag--retained", text: t("attempts.retained") }) : null,
            shown ? h("span", { class: "tag", text: t("attempts.shown") }) : null,
            attempt.durationMs !== undefined ? h("span", { class: "tabular", text: formatDuration(attempt.durationMs, locale) }) : null,
            h("span", { text: formatDateTime(attempt.finishedAt ?? attempt.createdAt, locale) })),
          failure ? h("span", { class: "attempts__error", text: `${t.has(`joberror.${failure.code}`) ? t(`joberror.${failure.code}`) : failure.code}${failure.message ? ` — ${failure.message}` : ""}` }) : null),
        actions));
    }
    if (focused) attemptsList.querySelector(`[data-key="${CSS.escape(focused)}"]`)?.focus({ preventScroll: true });
    compareToggle.disabled = !attempts.some((attempt) => attempt.state === "done");
    // Le formulaire montre encore un essai qui n'est plus le retenu, parce qu'une saisie est en cours.
    const behind = viewing === null && source !== null && source.attemptId !== job.retainedAttemptId;
    attemptsNotice.hidden = !behind;
    if (behind) {
      clear(attemptsNotice).append(t("attempts.behind"), " ",
        h("button", { type: "button", class: "btn btn--small", text: t("attempts.behind.show"), onclick: () => showAttempt(job.retainedAttemptId) }));
    }
  }

  // --- Comparaison des essais terminés, entre eux et à la dernière relecture ---
  function setComparing(value) {
    comparing = value;
    compareToggle.setAttribute("aria-pressed", String(comparing));
    compareToggle.textContent = t(comparing ? "compare.close" : "compare.open");
    formView.hidden = comparing;
    compareView.hidden = !comparing;
    if (comparing) loadComparison(true);
  }

  async function loadComparison(focus = false) {
    if (focus) clear(compareView).append(h("p", { class: "review__loading", text: t("common.loading") }));
    try {
      const comparison = await api.compare(id);
      if (destroyed || !comparing) return;
      renderComparison(comparison);
      if (focus) compareView.querySelector("h2")?.focus();
    } catch (error) {
      if (destroyed || !comparing) return;
      clear(compareView).append(h("p", { class: "notice notice--error", role: "alert", text: errorMessage(t, error) }));
    }
  }

  function renderComparison(comparison) {
    const profile = profileList.find((item) => item.id === job.profileId);
    const labels = new Map(profile ? buildForm(profile.schema, profile.labels ?? {}, locale).fields.map((field) => [field.name, field.label]) : []);
    const reviewed = Boolean(comparison.review);
    const heading = h("h2", { class: "compare__title", tabindex: "-1", text: t("compare.title") });
    const intro = h("p", { class: "compare__intro", text: reviewed
      ? t("compare.intro.reviewed", { date: formatDateTime(comparison.review.createdAt, locale) }) : t("compare.intro.unreviewed") });
    clear(compareView).append(heading, intro);
    if (comparison.attempts.length === 0) {
      compareView.append(h("p", { class: "compare__empty", text: t("compare.empty") }));
      return;
    }
    const head = h("tr", {}, h("th", { scope: "col", text: t("compare.col.field") }),
      comparison.attempts.map((attempt) => {
        const count = tally(comparison, attempt.id);
        return h("th", { scope: "col" },
          h("span", { class: "compare__target", text: attemptModel(attempt), dir: "auto" }),
          attempt.retained ? h("span", { class: "tag tag--retained", text: t("attempts.retained") }) : null,
          count ? h("span", { class: "compare__tally tabular", text: t("compare.tally", { agree: count.agree, compared: count.compared }) }) : null);
      }),
      reviewed ? h("th", { scope: "col", text: t("compare.col.review") }) : null);
    const body = h("tbody");
    const rows = comparisonRows(comparison);
    const empty = () => h("span", { class: "compare__none", text: t("review.field.empty") });
    const marked = (status, label) => h("span", { class: "compare__mark", title: label },
      h("span", { "aria-hidden": "true", text: STATUS_MARKS[status] }), h("span", { class: "visually-hidden", text: label }));
    comparison.persons.forEach((person, index) => {
      if (comparison.persons.length > 1) {
        body.append(h("tr", { class: "compare__person" }, h("th", { scope: "rowgroup", colspan: String(comparison.attempts.length + (reviewed ? 2 : 1)) },
          t("review.record", { number: index + 1 }),
          reviewed && person.review === null ? h("span", { class: "tag", text: t("compare.person.extra") }) : null)));
      }
      for (const row of rows.filter((item) => item.person === index)) {
        body.append(h("tr", { class: row.differs ? "compare__row is-different" : "compare__row" },
          // Sans relecture, c'est la ligne qui dit que les essais divergent.
          h("th", { scope: "row" }, labels.get(row.field) ?? row.field, !reviewed && row.differs ? marked("different", t("compare.differs")) : null),
          row.cells.map((cell) => {
            const text = displayValue(cell.value);
            return h("td", { class: `compare__cell${cell.status ? ` compare__cell--${cell.status}` : ""}` },
              h("span", { class: "compare__value", dir: "auto" }, !cell.present ? h("span", { class: "compare__none", text: t("compare.person.absent") }) : text === "" ? empty() : text),
              cell.status && STATUS_MARKS[cell.status] ? marked(cell.status, t(`compare.status.${cell.status}`)) : null);
          }),
          reviewed ? h("td", { class: "compare__cell compare__cell--review" }, h("span", { class: "compare__value", dir: "auto" },
            !row.inReview ? h("span", { class: "compare__none", text: t("compare.person.unreviewed") }) : displayValue(row.review) === "" ? empty() : displayValue(row.review))) : null));
      }
    });
    compareView.append(h("div", { class: "compare__scroll", tabindex: "0", role: "region", "aria-label": t("compare.title") },
      h("table", { class: "compare" }, h("caption", { class: "visually-hidden", text: t("compare.title") }), h("thead", {}, head), body)));
    if (reviewed) {
      compareView.append(h("ul", { class: "compare__legend", "aria-label": t("compare.legend") }, STATUSES.map((status) =>
        h("li", { class: `compare__cell--${status}` }, h("span", { class: "compare__mark", "aria-hidden": "true", text: STATUS_MARKS[status] }), " ", t(`compare.status.${status}`)))));
    }
  }

  function onKey(event) {
    if (event.defaultPrevented) return;
    // Enregistrer : Ctrl/⌘ + Entrée ou Ctrl/⌘ + S (à la place de l'enregistrement de page du navigateur) ;
    // avec Maj et Entrée, enregistrer puis passer à la page suivante à relire.
    const saveKey = event.key === "Enter" || (event.key.toLowerCase() === "s" && !event.shiftKey && !event.altKey);
    if ((event.metaKey || event.ctrlKey) && saveKey) {
      event.preventDefault();
      if (!comparing && !event.repeat) save?.(event.key === "Enter" && event.shiftKey);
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
    const extraction = source?.extraction ?? job?.extraction;
    preparationNotice.hidden = !extraction || samePreparation(preparation, extraction.preparation);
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
    if (document.visibilityState === "visible" && (hasActiveAttempt(job) || !connection.hidden)) load(false);
  }
  document.addEventListener("visibilitychange", onVisibility);

  const signatureOf = (loaded) => `${attemptsSignature(loaded)}:${loaded.state}:${loaded.reviews?.length ?? 0}`;

  /**
   * `force` : le formulaire est redessiné même si une saisie est en cours (elle vient d'être abandonnée).
   * Un échec ne touche jamais au formulaire ni à la saisie : il s'annonce dans un bandeau, et la lecture
   * est réessayée tant que le service ne répond pas.
   */
  async function load(_first = true, force = false) {
    clearTimeout(timer);
    // Premier chargement abouti : visionneuse et pages voisines ne sont créées qu'une fois.
    const first = !loadedOnce;
    try {
      const [loaded, profiles] = await Promise.all([api.job(id), ctx.profiles()]);
      if (destroyed) return;
      loadedOnce = true;
      connection.hidden = true;
      // Essai à montrer : celui choisi par « Voir » s'il existe encore, sinon l'essai retenu.
      if (viewing !== null && !loaded.attempts?.some((attempt) => attempt.id === viewing && !attempt.retained)) viewing = null;
      const seen = viewing === null ? null : await api.attempt(id, viewing).catch(() => null);
      if (destroyed) return;
      if (viewing !== null && !seen) viewing = null;
      const wanted = seen
        ? { attemptId: seen.id, state: seen.state, retained: false, extraction: seen.extraction, errors: seen.errors, reviewMatch: seen.reviewMatch }
        : { attemptId: loaded.retainedAttemptId ?? loaded.id, state: loaded.state, retained: true, extraction: loaded.extraction, errors: loaded.errors, reviewMatch: loaded.reviewMatch };
      const fresh = signatureOf(loaded);
      const changed = fresh !== signature;
      signature = fresh;
      job = loaded;
      profileList = profiles;
      removeButton.disabled = false;
      rerunButton.disabled = false;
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
      const key = `${wanted.attemptId}:${wanted.state}`;
      // Une saisie en cours n'est jamais remplacée d'office : le formulaire garde l'essai qu'il montrait.
      if (first || force || (key !== displayed && !dirty())) {
        source = wanted;
        displayed = key;
        renderPane(profiles, first);
      }
      renderPreparationNotice();
      if (changed || force) {
        renderHeader();
        if (comparing) loadComparison();
      }
      renderAttempts();
      if (first && (job.attempts?.length ?? 0) > 1) attemptsBox.open = true;
      if (hasActiveAttempt(job) && document.visibilityState === "visible") {
        timer = setTimeout(() => load(false), REFRESH_MS);
      }
    } catch (error) {
      if (destroyed) return;
      // Coupure ou erreur passagère : nouvel essai. Page introuvable : elle a été supprimée, inutile d'insister.
      const gone = error?.status === 404;
      connection.textContent = gone ? errorMessage(t, error) : t("review.unreachable", { reason: errorMessage(t, error) });
      connection.hidden = false;
      if (!loadedOnce) {
        // Rien n'a encore été affiché : l'attente se dit à la place du formulaire, avec le retour à la file.
        clear(formView).append(h("p", { class: "review__loading", text: t(gone ? "error.not_found" : "common.loading") }),
          h("a", { class: "btn", href: "#/travaux", text: t("review.back") }));
      }
      if (!gone) timer = setTimeout(() => load(false), REFRESH_MS);
    }
  }

  function renderHeader() {
    const name = job.documentName || t("queue.document", { id: job.documentId });
    title.textContent = name;
    // Le titre de l'onglet ne porte ni nom de document ni nom de page : il reste dans l'historique du navigateur.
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
    const box = h("div", { class: "card waiting" }, h("h2", { text: t(`review.waiting.${source.state}`) }));
    if (source.state === "error" || source.state === "cancelled") {
      const errors = h("ul", { class: "waiting__errors" });
      for (const failure of source.errors ?? []) {
        const label = t.has(`joberror.${failure.code}`) ? t(`joberror.${failure.code}`) : failure.code;
        errors.append(h("li", {}, h("strong", { text: label }), failure.message ? ` — ${failure.message}` : "",
          h("span", { class: "waiting__date", text: formatDateTime(failure.at, locale) })));
      }
      if (errors.children.length > 0) box.append(errors);
      box.append(actionButton("retryAttempt", t("queue.retry")));
    } else {
      box.append(h("p", { text: t("review.waiting.hint") }), actionButton("cancelAttempt", t("queue.cancel")));
    }
    clear(formView).append(h("div", { class: "review__scroll" }, box));
  }

  function actionButton(action, label) {
    return h("button", {
      type: "button", class: "btn", text: label,
      onclick: async (event) => {
        event.currentTarget.disabled = true;
        try {
          await api[action](id, source.attemptId);
        } catch (error) {
          ctx.toast(errorMessage(t, error), "error");
        }
        load(false, true);
      },
    });
  }

  // --- Formulaire ---
  function renderPane(profiles, focusFirst) {
    unreadable.clear();
    const extraction = source.extraction;
    if (source.state !== "done" || !extraction) {
      state = null;
      renderWaiting();
      if (focusFirst) title.focus();
      return;
    }
    const profileId = job.profileId ?? extraction.profileId;
    const profile = profiles.find((item) => item.id === profileId);
    if (!profile) {
      clear(formView).append(h("p", { class: "notice notice--error", role: "alert", text: t("review.noProfile", { profile: profileId }) }));
      return;
    }
    form = buildForm(profile.schema, profile.labels ?? {}, locale);
    const markdownNames = markdownFields(profile);
    const reviews = Array.isArray(job.reviews) ? job.reviews : [];
    const last = reviews.at(-1);
    // Page déjà relue : le service apparie les fiches de la relecture à celles de la proposition, par identité.
    state = new FormState(form, extraction.data, last ? last.data : extraction.data, last ? source.reviewMatch?.pairs ?? null : null);

    /** Références des champs affichés : fiche → nom → { control, decorate, setError }. */
    const refs = new Map();
    const alert = h("div", { class: "notice notice--error", role: "alert", tabindex: "-1", hidden: true });
    const records = h("div", { class: "records" });
    const summary = h("p", { class: "savebar__summary", "aria-live": "polite" });
    // Enregistrer reste sur la page ; « et continuer » passe à la page suivante à relire. Le raccourci
    // n'est pas écrit dans le bouton : il est dans l'infobulle (celui de la plateforme) et annoncé aux
    // lecteurs d'écran par la description du bouton, pas par son nom.
    const platform = isApplePlatform() ? "mac" : "other";
    const shortcutButton = (key, label, shortcut, keys, primary, onclick) => {
      const hint = h("span", { class: "visually-hidden", id: `shortcut-${key}`, text: t("review.shortcut", { shortcut }) });
      const button = h("button", {
        type: "button", class: `btn${primary ? " btn--primary" : ""}`, text: label, title: t("review.save.hint", { label, shortcut }),
        "aria-keyshortcuts": keys, "aria-describedby": hint.id, dataset: { key }, onclick,
      });
      return { button, hint };
    };
    const saveControl = shortcutButton("save", t("review.save"), t(`review.save.shortcut.${platform}`), "Control+Enter Meta+Enter Control+S Meta+S", true, () => save(false));
    const continueControl = shortcutButton("save-continue", t("review.save.continue"), t(`review.save.continue.shortcut.${platform}`), "Shift+Control+Enter Shift+Meta+Enter", false, () => save(true));
    const saveButton = saveControl.button;
    const continueButton = continueControl.button;
    const saveStatus = h("p", { class: "savebar__status", role: "status", "aria-live": "polite" });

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
    const existing = h("p", { class: "notice notice--info", hidden: true });
    const showExisting = (count, date) => {
      existing.hidden = count === 0;
      existing.textContent = count === 0 ? "" : t("review.existing", { date: formatDateTime(date, locale), count });
    };
    showExisting(reviews.length, last?.createdAt);
    info.append(existing);
    // La relecture part de l'essai retenu : enregistrer depuis un autre essai le retient d'abord.
    if (!source.retained) info.append(h("p", { class: "notice notice--warning", text: t("review.attempt.other") }));
    info.append(h("p", { class: "review__facts" },
      [`${profileId} ${extraction.profileVersion ?? ""}`.trim(), extraction.model, formatDuration(extraction.durationMs, locale)]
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

    /** Bascule « Aperçu / Modifier » d'un champ en Markdown : deux boutons à deux états et l'aperçu. */
    function markdownToggle(record, field, fieldId, area) {
      const key = `${record.id}:${field.name}`;
      const preview = h("div", { class: "field__preview", tabIndex: 0, role: "group", "aria-label": t("review.markdown.preview.label", { field: field.label }) });
      const button = (kind) => h("button", {
        type: "button", class: "btn btn--small", text: t(`review.markdown.${kind}`), dataset: { key: `markdown-${kind}-${fieldId}` },
        onclick: () => apply(kind),
      });
      const previewButton = button("preview");
      const editButton = button("edit");
      const buttons = h("div", { class: "field__toggle", role: "group", "aria-label": t("review.markdown.toggle", { field: field.label }) }, previewButton, editButton);
      const render = () => {
        clear(preview).append(area.value.trim() === ""
          ? h("p", { class: "field__preview-empty", text: t("review.field.empty") })
          : markdownView(area.value));
      };
      const show = () => {
        const shown = toggleView(toggles.get(key));
        preview.hidden = !shown.previewShown;
        area.hidden = !shown.editorShown;
        previewButton.setAttribute("aria-pressed", String(shown.pressed.preview));
        editButton.setAttribute("aria-pressed", String(shown.pressed.edit));
      };
      function apply(event) {
        const result = toggles.apply(key, event);
        show();
        if (result.refreshPreview) render();
        if (result.focusEditor) area.focus();
      }
      show();
      render();
      return { preview, buttons, editButton, apply };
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
          toggle?.apply("value");
          (input.element.hidden ? toggle.editButton : input.element).focus();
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
      // Champ déclaré en Markdown par le profil : le même emplacement montre l'aperçu mis en forme ou la
      // zone de saisie (Markdown brut). La valeur du formulaire reste celle de la zone de saisie.
      const toggle = field.kind === "textarea" && markdownNames.includes(field.name) ? markdownToggle(record, field, fieldId, input.element) : null;
      const row = h("div", { class: `field field--${field.kind}` },
        h("div", { class: "field__head" }, h("label", { for: fieldId, class: "field__label", text: field.label }), mark, toggle?.buttons),
        toggle?.preview, input.element, help, error, origin);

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
        // Une erreur se corrige dans la saisie : elle doit être visible.
        if (message) toggle?.apply("error");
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

    save = async (thenContinue = false) => {
      // Un second déclenchement pendant l'envoi est ignoré.
      if (saving || !state) return;
      if (unreadable.size > 0) {
        const [recordId, name] = unreadable.values().next().value.split(/:(.*)/s);
        refs.get(Number(recordId))?.get(name)?.control.focus();
        return;
      }
      saving = true;
      saveButton.disabled = continueButton.disabled = true;
      alert.hidden = true;
      saveStatus.textContent = "";
      for (const fields of refs.values()) for (const ref of fields.values()) ref.setError(null);
      const sent = state;
      // Instantané pris à l'envoi : c'est lui, et lui seul, qui sera marqué enregistré.
      const data = sent.toData();
      try {
        if (!source.retained) {
          await api.retain(id, source.attemptId);
          source = { ...source, retained: true };
          viewing = null;
        }
        const updated = await api.review(id, data);
        // Ce qui vient d'être enregistré devient le point de départ ; une frappe faite pendant l'envoi reste à enregistrer.
        sent.markSaved(data);
        if (destroyed) return;
        if (!thenContinue) {
          // On reste sur la page, focus et saisie inchangés ; la confirmation est annoncée sans déranger.
          const count = Array.isArray(updated?.reviews) ? updated.reviews.length : reviews.length + 1;
          const at = updated?.reviews?.at(-1)?.createdAt ?? new Date().toISOString();
          if (updated?.attempts) {
            job = updated;
            signature = signatureOf(updated);
            displayed = `${source.attemptId}:${source.state}`;
            renderHeader();
            renderAttempts();
          }
          showExisting(count, at);
          saveStatus.textContent = t("review.saved.here", { time: new Intl.DateTimeFormat(locale, { timeStyle: "medium" }).format(new Date(at)) });
          return;
        }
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
        saveButton.disabled = continueButton.disabled = false;
      }
    };

    const raw = parseRaw(extraction.raw);
    const details = h("details", { class: "card raw" }, h("summary", { class: "raw__summary", text: t("review.raw") }));
    if (raw.transcription !== null) {
      details.append(h("h3", { class: "raw__title", text: t("review.raw.transcription") }),
        h("pre", { class: "raw__text", tabindex: "0", dir: "auto", text: raw.transcription }));
    }
    details.append(h("h3", { class: "raw__title", text: t("review.raw.answer") }),
      h("pre", { class: "raw__text", tabindex: "0", dir: "auto", text: raw.answer }));

    renderRecords();
    clear(formView).append(
      h("div", { class: "review__scroll" }, info, alert, records, details),
      h("div", { class: "review__foot" }, helpbar, h("div", { class: "savebar" }, h("div", { class: "savebar__text" }, summary, saveStatus),
        h("div", { class: "savebar__actions" }, continueButton, continueControl.hint, saveButton, saveControl.hint))));
    if (focusFirst) {
      const firstRecord = state.records[0];
      const target = firstRecord ? refs.get(firstRecord.id)?.values().next().value?.control : null;
      (target ?? title).focus({ preventScroll: true });
    }
  }

  load();

  return {
    canLeave: () => deleted || !state || !state.isDirty(),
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
