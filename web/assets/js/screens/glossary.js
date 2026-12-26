// Glossaire d'un profil : les équivalents imposés aux traductions, consultés et tenus par l'utilisateur.
// Les entrées du profil viennent de son fichier ; ce qui est saisi ici est gardé dans la base locale et
// les remplace, les désactive ou s'y ajoute. Avant toute écriture, le service dit combien de traductions
// à jour deviendront périmées ; rien n'est relancé d'ici.
import { append, badge, clear, h } from "../dom.js";
import { duplicateOf, entryFromForm, filterEntries, formFromEntry, issuesByField, rowActions } from "../lib/glossary.js";
import { errorMessage } from "../lib/messages.js";

const ORIGIN_BADGE = { profile: "neutral", modified: "accent", local: "success", disabled: "warning" };
const TERM_MAX = 200;
const MATCH_MAX = 20000;

export function mount(root, ctx, target) {
  const { t, api } = ctx;
  const profileId = target.parts[2];
  let destroyed = false;
  let view = null;
  let busy = false;
  let editing = null; // null : formulaire fermé ; { row, initial } : entrée modifiée (row null : entrée nouvelle) et saisie d'ouverture
  let pending = null; // modification en attente de confirmation
  const uid = (name) => `glossary-${name}`;

  ctx.setTitle(t("glossary.title", { profile: profileId }));

  const heading = h("h1", { class: "page-title", tabindex: "-1", dir: "auto", text: t("glossary.title", { profile: profileId }) });
  const alert = h("p", { class: "notice notice--error", role: "alert", hidden: true });
  const conflicts = h("div", { class: "notice notice--warning", hidden: true, dataset: { key: "conflicts" } });

  // --- Barre : recherche, ajout, export ---
  const search = h("input", {
    id: uid("search"), class: "input glossary__search", type: "search", autocomplete: "off", spellcheck: "false", dir: "auto",
    placeholder: t("glossary.search.placeholder"), dataset: { key: "search" },
  });
  const count = h("p", { class: "glossary__count", "aria-live": "polite", dataset: { key: "count" } });
  const addButton = h("button", { type: "button", class: "btn btn--primary", text: t("glossary.add"), dataset: { key: "add" }, onclick: () => openForm(null) });
  const exportLink = h("a", { class: "btn", href: api.glossaryExportUrl(profileId), download: "", text: t("glossary.export"), title: t("glossary.export.help"), dataset: { key: "export" } });
  const bar = h("div", { class: "glossary__bar" },
    h("div", { class: "glossary__find" }, h("label", { class: "visually-hidden", for: uid("search"), text: t("glossary.search") }), search, count),
    h("div", { class: "glossary__bar-actions" }, addButton, exportLink));

  // --- Formulaire d'une entrée ---
  const fields = new Map(); // nom du champ → { input, error }
  function field(name, key, label, input, help = null) {
    const error = h("p", { class: "field__error", id: uid(`${key}-error`), role: "alert", hidden: true, dataset: { key: `error-${key}` } });
    const helpId = help ? uid(`${key}-help`) : null;
    input.id = uid(key);
    input.dataset.key = `field-${key}`;
    input.setAttribute("aria-describedby", [helpId, error.id].filter(Boolean).join(" "));
    input.addEventListener("input", () => {
      setError(name, null);
      hideDuplicate();
      // La saisie change : ce qui attendait une confirmation n'est plus ce qui est affiché.
      if (pending?.options.fromForm) closeConfirm();
    });
    fields.set(name, { input, error });
    return h("div", { class: "field" },
      h("div", { class: "field__head" }, h("label", { class: "field__label", for: input.id, text: label })),
      input, help ? h("p", { class: "field__help", id: helpId, text: help }) : null, error);
  }
  function setError(name, message) {
    const item = fields.get(name);
    if (!item) return;
    item.error.textContent = message ?? "";
    item.error.hidden = !message;
    if (message) item.input.setAttribute("aria-invalid", "true");
    else item.input.removeAttribute("aria-invalid");
  }
  const text = (extra = {}) => h("input", { class: "input", type: "text", autocomplete: "off", spellcheck: "false", dir: "auto", maxlength: String(TERM_MAX), ...extra });
  const formTitle = h("h2", { class: "prefs__heading", id: uid("form-title") });
  const formError = h("p", { class: "notice notice--error", role: "alert", hidden: true, dataset: { key: "error-form" } });
  // Terme ou variante déjà portés par une autre entrée : dit avant tout envoi, avec de quoi ouvrir cette entrée.
  let duplicate = null;
  const duplicateText = h("p", {});
  const duplicateBox = h("div", { class: "notice notice--warning", role: "alert", hidden: true, dataset: { key: "duplicate" } }, duplicateText,
    h("div", { class: "notice__actions" }, h("button", { type: "button", class: "btn btn--small", text: t("glossary.duplicate.open"), dataset: { key: "duplicate-open" }, onclick: () => duplicate && openForm(duplicate.row) })));
  function hideDuplicate() {
    if (!duplicate) return;
    setError(duplicate.field, null);
    duplicate = null;
    duplicateBox.hidden = true;
  }
  const formFields = h("div", { class: "glossary__fields" });
  const saveButton = h("button", { type: "submit", class: "btn btn--primary", text: t("glossary.form.save") });
  const form = h("form", { class: "card glossary__form", novalidate: true, autocomplete: "off", hidden: true, "aria-labelledby": uid("form-title"), dataset: { key: "form" } },
    formTitle, formError, duplicateBox, formFields,
    h("div", { class: "prefs__actions" }, saveButton, h("button", { type: "button", class: "btn", text: t("glossary.form.cancel"), onclick: () => closeForm() })));

  function openForm(row) {
    if (busy || !view) return;
    closeConfirm();
    duplicate = null;
    duplicateBox.hidden = true;
    fields.clear();
    const values = formFromEntry(row, view.languages);
    // Le terme d'une entrée du profil l'identifie : il ne se renomme pas, ses autres graphies sont des variantes.
    const fixed = Boolean(row?.profile);
    formTitle.textContent = row ? t("glossary.form.edit", { source: row.source }) : t("glossary.form.add");
    append(clear(formFields), [
      field("source", "source", t("glossary.column.source"), text({ value: values.source, required: true, readOnly: fixed }), t(fixed ? "glossary.form.source.fixed" : "glossary.form.source.help")),
      field("variants", "variants", t("glossary.column.variants"),
        h("textarea", { class: "input input--area glossary__variants", rows: "3", spellcheck: "false", dir: "auto", value: values.variants }), t("glossary.form.variants.help")),
      view.languages.map((language) => field(`targets/${language}`, `target-${language}`, t("glossary.form.target", { language }), text({ value: values.targets[language], lang: language }), t("glossary.form.target.help"))),
      field("note", "note", t("glossary.column.note"), text({ value: values.note }), t("glossary.form.note.help"))]);
    formError.hidden = true;
    form.hidden = false;
    editing = { row, initial: JSON.stringify(formValues()) };
    (fixed ? fields.get("variants") : fields.get("source")).input.focus();
  }
  function closeForm() {
    editing = null;
    form.hidden = true;
    duplicate = null;
    duplicateBox.hidden = true;
    closeConfirm();
  }
  /** Ce que les champs portent à l'instant. */
  const formValues = () => ({
    source: fields.get("source").input.value, variants: fields.get("variants").input.value, note: fields.get("note").input.value,
    targets: Object.fromEntries(view.languages.map((language) => [language, fields.get(`targets/${language}`).input.value])),
  });
  /**
   * Modification que le formulaire demande à l'instant. L'entrée modifiée est toujours désignée (`replaces`) :
   * sans elle, le service prend la demande pour un ajout et refuse un terme qui existe déjà. Une entrée
   * désactivée le reste.
   */
  function formChange() {
    const entry = entryFromForm(formValues());
    const row = editing.row;
    return { action: "save", entry, ...(row && { replaces: row.source }), ...(row?.origin === "disabled" && { disabled: true }) };
  }
  /** Une saisie du formulaire n'est ni enregistrée ni abandonnée. */
  const isDirty = () => editing !== null && JSON.stringify(formValues()) !== editing.initial;
  function showIssues(error, variants) {
    const byField = issuesByField(error?.details, variants);
    for (const name of fields.keys()) setError(name, byField[name] ?? null);
    formError.textContent = byField.form ?? (Object.keys(byField).length === 0 ? errorMessage(t, error) : "");
    formError.hidden = formError.textContent === "";
  }
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    if (!editing || busy) return;
    const change = formChange();
    const { entry } = change;
    hideDuplicate();
    const taken = duplicateOf(view.entries, entry, editing.row?.source ?? null);
    if (taken) {
      closeConfirm();
      duplicate = taken;
      duplicateText.textContent = t("glossary.duplicate", { term: taken.term, source: taken.row.source });
      setError(taken.field, duplicateText.textContent);
      duplicateBox.hidden = false;
      return;
    }
    propose(change, { title: t("glossary.confirm.save", { source: entry.source }), fromForm: true, variants: entry.variants ?? [] });
  });

  // --- Conséquence et confirmation ---
  const confirmTitle = h("p", { class: "notice__title", id: uid("confirm-title") });
  const confirmLines = h("div", { id: uid("confirm-lines") });
  const confirmOk = h("button", { type: "button", class: "btn btn--primary", text: t("glossary.confirm.ok"), dataset: { key: "confirm-ok" }, onclick: () => pending && commit(pending) });
  const confirmBox = h("div", {
    class: "notice notice--warning glossary__confirm", role: "group", hidden: true, "aria-labelledby": uid("confirm-title"), "aria-describedby": uid("confirm-lines"), dataset: { key: "confirm" },
  }, confirmTitle, confirmLines,
  h("div", { class: "notice__actions" }, confirmOk,
    h("button", { type: "button", class: "btn", text: t("glossary.confirm.cancel"), dataset: { key: "confirm-cancel" }, onclick: () => closeConfirm() })));

  function closeConfirm() {
    pending = null;
    confirmBox.hidden = true;
  }
  function impactLines(impact) {
    if (impact.stale === 0) return [t("glossary.impact.none")];
    return [
      t("glossary.impact", { count: impact.stale, documents: impact.documents }),
      impact.corrected > 0 ? t("glossary.impact.corrected", { count: impact.corrected }) : null,
      t("glossary.impact.noRerun"),
    ].filter(Boolean);
  }
  function setBusy(value) {
    busy = value;
    saveButton.disabled = confirmOk.disabled = addButton.disabled = value;
    for (const button of table.querySelectorAll("button")) button.disabled = value;
  }
  function fail(error, options) {
    if (options.fromForm && !form.hidden) return showIssues(error, options.variants);
    const details = Array.isArray(error?.details) ? error.details.map((issue) => issue?.message).filter((message) => typeof message === "string") : [];
    alert.textContent = details.length > 0 ? details.join(" ") : errorMessage(t, error);
    alert.hidden = false;
  }

  /**
   * Demande au service ce que la modification périmerait. Sans traduction touchée, elle est enregistrée ;
   * sinon (ou si elle efface une saisie, `always`), le nombre est dit et la confirmation attendue.
   */
  async function propose(change, options) {
    if (busy) return;
    closeConfirm();
    alert.hidden = true;
    setBusy(true);
    let impact;
    try {
      impact = await api.glossaryImpact(profileId, change);
    } catch (error) {
      if (!destroyed) fail(error, options);
      return;
    } finally {
      if (!destroyed) setBusy(false);
    }
    if (destroyed) return;
    const request = { change, options, impact };
    if (impact.stale === 0 && !options.always) return commit(request);
    pending = request;
    confirmTitle.textContent = options.title;
    append(clear(confirmLines), impactLines(impact).map((line) => h("p", { text: line })));
    confirmBox.hidden = false;
    confirmOk.focus();
  }

  async function commit({ change, options, impact }) {
    if (busy) return;
    // Ce qui est enregistré est ce qui est affiché : une saisie changée depuis la demande l'annule, il faut la refaire.
    if (options.fromForm && (!editing || JSON.stringify(formChange()) !== JSON.stringify(change))) return closeConfirm();
    setBusy(true);
    try {
      const updated = change.action === "remove" ? await api.removeGlossaryEntry(profileId, change.source) : await api.saveGlossaryEntry(profileId, change);
      if (destroyed) return;
      view = updated;
      closeConfirm();
      if (options.fromForm) closeForm();
      ctx.toast(impact.stale === 0 ? t("glossary.saved.none") : t("glossary.saved", { count: impact.stale }), "success");
      render();
    } catch (error) {
      if (destroyed) return;
      closeConfirm();
      fail(error, options);
    } finally {
      if (!destroyed) setBusy(false);
    }
  }

  // --- Tableau ---
  const table = h("div", { class: "glossary__table-box" });
  const empty = h("p", { class: "field__help", hidden: true, dataset: { key: "empty" } });

  function actionButton(action, row) {
    const run = {
      edit: () => openForm(row),
      disable: () => propose({ action: "disable", source: row.source }, { title: t("glossary.confirm.disable", { source: row.source }) }),
      enable: () => propose({ action: "enable", source: row.source }, { title: t("glossary.confirm.enable", { source: row.source }) }),
      revert: () => propose({ action: "remove", source: row.source }, { title: t("glossary.confirm.revert", { source: row.source }), always: true }),
      delete: () => propose({ action: "remove", source: row.source }, { title: t("glossary.confirm.delete", { source: row.source }), always: true }),
    }[action];
    return h("button", {
      type: "button", class: `btn btn--small${action === "delete" ? " btn--danger" : ""}`, text: t(`glossary.action.${action}`), disabled: busy,
      "aria-label": t(`glossary.action.${action}.label`, { source: row.source }), dataset: { key: `${action}-${row.source}` }, onclick: run,
    });
  }

  function render() {
    if (!view) return;
    const shown = filterEntries(view.entries, search.value);
    const total = view.entries.length;
    count.textContent = shown.length === total ? t("glossary.count", { count: total }) : t("glossary.count.filtered", { shown: shown.length, count: total });
    empty.textContent = t(total === 0 ? "glossary.empty" : "glossary.empty.search");
    empty.hidden = shown.length > 0;
    conflicts.hidden = view.conflicts.length === 0;
    clear(conflicts).append(h("p", { class: "notice__title", text: t("glossary.conflicts") }),
      h("ul", {}, view.conflicts.map((conflict) => h("li", { dir: "auto", text: t("glossary.conflict", conflict) }))));
    const unset = () => h("span", { class: "glossary__unset", text: t("glossary.unset") });
    clear(table);
    if (shown.length === 0) return;
    table.append(h("table", { class: "glossary__table" },
      h("caption", { class: "visually-hidden", text: t("glossary.title", { profile: profileId }) }),
      h("thead", {}, h("tr", {},
        h("th", { scope: "col", text: t("glossary.column.source") }), h("th", { scope: "col", text: t("glossary.column.variants") }),
        view.languages.map((language) => h("th", { scope: "col", text: language })),
        h("th", { scope: "col", text: t("glossary.column.note") }), h("th", { scope: "col", text: t("glossary.column.origin") }),
        h("th", { scope: "col", text: t("glossary.column.actions") }))),
      h("tbody", {}, shown.map((row) => h("tr", { class: row.origin === "disabled" ? "glossary__row is-disabled" : "glossary__row", dataset: { source: row.source } },
        h("th", { scope: "row", class: "glossary__term", dir: "auto", text: row.source }),
        h("td", { dir: "auto", text: (row.variants ?? []).join(", ") }),
        view.languages.map((language) => (row.targets[language] !== undefined ? h("td", { dir: "auto", lang: language, text: row.targets[language] }) : h("td", {}, unset()))),
        h("td", { class: "glossary__note", dir: "auto", text: row.note ?? "" }),
        h("td", {}, badge(ORIGIN_BADGE[row.origin] ?? "neutral", t(`glossary.origin.${row.origin}`))),
        h("td", {}, h("div", { class: "glossary__actions" }, rowActions(row).map((action) => actionButton(action, row)))))))));
  }
  search.addEventListener("input", render);

  // --- Essai de reconnaissance ---
  const matchText = h("textarea", {
    id: uid("match-text"), class: "input input--area", rows: "3", spellcheck: "false", dir: "auto", maxlength: String(MATCH_MAX),
    "aria-describedby": uid("match-help"), dataset: { key: "match-text" },
  });
  const matchRun = h("button", { type: "submit", class: "btn", text: t("glossary.match.run"), disabled: true, dataset: { key: "match-run" } });
  const matchResult = h("div", { class: "glossary__match-result", role: "status", "aria-live": "polite" });
  const matchForm = h("form", { class: "card glossary__match", novalidate: true, dataset: { key: "match-form" } },
    h("div", { class: "field" },
      h("div", { class: "field__head" }, h("label", { class: "field__label", for: uid("match-text"), text: t("glossary.match.label") })),
      matchText, h("p", { class: "field__help", id: uid("match-help"), text: t("glossary.match.help") })),
    h("div", { class: "prefs__actions" }, matchRun), matchResult);
  matchText.addEventListener("input", () => {
    matchRun.disabled = matchText.value.trim() === "";
  });
  matchForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    const phrase = matchText.value;
    if (phrase.trim() === "" || !view) return;
    matchRun.disabled = true;
    try {
      const { matches } = await api.matchGlossary(profileId, phrase);
      if (destroyed) return;
      const languages = view.languages;
      clear(matchResult).append(matches.length === 0
        ? h("p", { class: "field__help", text: t("glossary.match.none"), dataset: { key: "match-none" } })
        : h("ul", { class: "glossary__matches" }, matches.map((match) => h("li", { dir: "auto", dataset: { match: match.source } },
          h("strong", { text: match.source }), " — ", h("span", { text: t("glossary.match.found", { found: match.found, text: match.text }) }), " — ",
          h("span", { text: languages.map((language) => `${language} : ${match.targets?.[language] ?? t("glossary.unset")}`).join(" · ") }),
          match.origin === "profile" ? null : [" — ", h("span", { text: t(`glossary.origin.${match.origin}`) })]))));
    } catch (error) {
      if (destroyed) return;
      clear(matchResult).append(h("p", { class: "field__error", text: errorMessage(t, error) }));
    } finally {
      if (!destroyed) matchRun.disabled = matchText.value.trim() === "";
    }
  });

  const content = h("div", { class: "glossary__content", hidden: true },
    h("p", { class: "prefs__intro", text: t("glossary.intro") }), conflicts, bar, form, confirmBox, table, empty,
    h("section", { class: "prefs__section", "aria-labelledby": uid("match-title") },
      h("h2", { class: "prefs__heading", id: uid("match-title"), text: t("glossary.match.title") }), matchForm));
  root.append(h("div", { class: "page glossary" },
    h("p", {}, h("a", { class: "glossary__back", href: "#/reglages", text: t("glossary.back") })), heading, alert, content));

  api.glossary(profileId).then((loaded) => {
    if (destroyed) return;
    view = loaded;
    content.hidden = false;
    render();
  }, (error) => {
    if (destroyed) return;
    alert.textContent = errorMessage(t, error);
    alert.hidden = false;
  });

  return {
    /** Faux tant qu'une saisie du formulaire n'est ni enregistrée ni abandonnée : l'écran prévient avant de la perdre. */
    canLeave: () => !isDirty(),
    destroy() {
      destroyed = true;
    },
  };
}
