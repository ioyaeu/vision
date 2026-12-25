// Sélecteur commun : montage d'abord, sinon fournisseur, mode (lecture directe ou double passe) et modèles.
// Les listes viennent de l'API ; si une liste manque, le champ devient libre.
import { clear, h } from "./dom.js";
import { formatBytes, formatDuration } from "./lib/format.js";
import { errorMessage } from "./lib/messages.js";
import {
  interpreterChoices, joinModel, medianFor, pickModel, providerChoices, remoteProviderOf, toSelection, toTarget,
} from "./lib/models.js";

// Valeur de l'option « Autre modèle… » : un nom de modèle ne contient pas d'espace.
const OTHER = " autre ";
// Lecteurs du système (hors Ollama) : proposés dans la liste, mais pas comme remplaçants d'office d'un modèle absent.
const SYSTEM_READERS = ["apple-vision", "screen-ai"];

/** Liste déroulante de modèles, avec repli en champ libre (liste indisponible, ou « Autre modèle… »). */
function modelField(id, label, t, onInput) {
  const select = h("select", { id, class: "select" });
  const input = h("input", {
    id: `${id}-free`, class: "input", type: "text", autocomplete: "off", spellcheck: "false", autocapitalize: "off", hidden: true,
  });
  const back = h("button", { type: "button", class: "btn btn--small", hidden: true, text: t("picker.backToList") });
  const labelElement = h("label", { for: id, class: "field__label", text: label });
  const element = h("div", { class: "field picker__model" }, h("div", { class: "field__head" }, labelElement),
    select, h("div", { class: "picker__free" }, input, back));
  let models = [];
  let free = false;
  let listed = false; // une liste existe : on peut y revenir depuis le champ libre
  let disabled = false;
  let format = (model) => model.id;

  function show() {
    select.hidden = free;
    input.hidden = !free;
    back.hidden = !free || !listed;
    labelElement.htmlFor = free ? input.id : select.id;
    select.disabled = input.disabled = back.disabled = disabled;
  }

  function fill(value) {
    clear(select);
    for (const model of models) select.append(h("option", { value: model.id, text: format(model), selected: model.id === value }));
    select.append(h("option", { value: OTHER, text: t("picker.other") }));
  }

  select.addEventListener("change", () => {
    if (select.value === OTHER) {
      free = true;
      input.value = "";
      show();
      input.focus();
    }
    onInput();
  });
  input.addEventListener("input", onInput);
  back.addEventListener("click", () => {
    free = false;
    fill(models[0]?.id ?? "");
    show();
    select.focus();
    onInput();
  });

  return {
    element,
    /** `list` nul ou vide : champ libre. Une valeur hors liste est gardée dans le champ libre. */
    set(list, value, formatter) {
      models = Array.isArray(list) ? list : [];
      format = formatter ?? format;
      listed = models.length > 0;
      free = !listed || (value !== "" && !models.some((model) => model.id === value));
      if (listed) fill(value);
      else clear(select);
      input.value = free ? value : "";
      show();
    },
    loading() {
      free = false;
      listed = false;
      models = [];
      clear(select).append(h("option", { value: "", text: t("common.loading") }));
      show();
      select.disabled = true;
    },
    get value() {
      if (free) return input.value.trim();
      return select.value === OTHER ? "" : select.value;
    },
    setDisabled(value) {
      disabled = value;
      show();
    },
    describedBy(noteId) {
      select.setAttribute("aria-describedby", noteId);
      input.setAttribute("aria-describedby", noteId);
    },
  };
}

/**
 * `options.idPrefix` distingue deux sélecteurs d'une même page ; `options.presets: false` retire le choix
 * d'un montage (création d'un montage). `options.onChange` est appelé à chaque changement.
 */
export function createModelPicker(ctx, options = {}) {
  const { t, api } = ctx;
  const locale = ctx.locale;
  const prefix = options.idPrefix ?? "picker";
  const withPresets = options.presets !== false;
  const onChange = options.onChange ?? (() => {});

  let destroyed = false;
  let disabled = false;
  let providers = [];
  let choices = [];
  let presets = [];
  let medians = {};
  let presetId = "";
  let selection = null; // { provider, mode, model, reader, interpreter, withImage }
  let touched = { model: false, reader: false, interpreter: false };
  /** Listes de modèles par fournisseur : { status: "loading" | "ok" | "error", data, error }. */
  const lists = new Map();

  const id = (name) => `${prefix}-${name}`;
  const notesId = id("notes");

  // --- Éléments ---
  const presetSelect = h("select", { id: id("preset"), class: "select", "aria-describedby": id("preset-hint") });
  const presetHint = h("p", { class: "field__help", id: id("preset-hint") });
  const presetField = h("div", { class: "field", hidden: !withPresets },
    h("div", { class: "field__head" }, h("label", { for: id("preset"), class: "field__label", text: t("picker.preset") })),
    presetSelect, presetHint);

  const providerSelect = h("select", { id: id("provider"), class: "select", "aria-describedby": id("provider-hint") });
  const providerHint = h("p", { class: "field__help", id: id("provider-hint") });
  const providerField = h("div", { class: "field" },
    h("div", { class: "field__head" }, h("label", { for: id("provider"), class: "field__label", text: t("picker.provider") })),
    providerSelect, providerHint);

  const radio = (value, label) => {
    const input = h("input", { type: "radio", name: id("mode"), id: id(`mode-${value}`), value });
    input.addEventListener("change", () => {
      if (!input.checked || !selection) return;
      setMode(value);
    });
    return { input, element: h("div", { class: "check" }, input, h("label", { for: id(`mode-${value}`), text: label })) };
  };
  const direct = radio("direct", t("picker.mode.direct"));
  const double = radio("double", t("picker.mode.double"));
  const modeField = h("fieldset", { class: "picker__mode", hidden: true },
    h("legend", { class: "field__label", text: t("picker.mode") }),
    h("div", { class: "choices" }, direct.element, double.element),
    h("p", { class: "field__help", text: t("picker.mode.hint") }));

  const changed = (name) => () => {
    touched[name] = true;
    readFields();
    renderPair();
    onChange();
  };
  const modelControl = modelField(id("model"), t("picker.model"), t, changed("model"));
  const readerControl = modelField(id("reader"), t("picker.reader"), t, changed("reader"));
  const interpreterControl = modelField(id("interpreter"), t("picker.interpreter"), t, changed("interpreter"));
  for (const control of [modelControl, readerControl, interpreterControl]) control.describedBy(notesId);

  const imageCheck = h("input", { type: "checkbox", id: id("with-image") });
  imageCheck.addEventListener("change", () => {
    if (!selection) return;
    selection.withImage = imageCheck.checked;
    // La liste des interprètes dépend de l'option : sans image, un modèle sans vision convient.
    settle();
    onChange();
  });
  const imageField = h("div", { class: "check picker__image" }, imageCheck, h("label", { for: id("with-image"), text: t("picker.withImage") }));
  const pairLine = h("p", { class: "field__help picker__pair" });

  const refreshButton = h("button", { type: "button", class: "btn btn--small", text: t("picker.refresh"), onclick: () => loadList(listId(), true) });
  const notes = h("div", { class: "picker__notes", id: notesId, role: "status", "aria-live": "polite" });
  const summary = h("p", { class: "picker__summary", hidden: true, dir: "auto" });
  const warning = h("div", { class: "notice notice--warning", role: "status", hidden: true });

  const detail = h("div", { class: "picker__detail" },
    providerField, modeField, modelControl.element, readerControl.element, interpreterControl.element,
    h("div", { class: "picker__extra" }, imageField, pairLine),
    h("div", { class: "picker__foot" }, refreshButton, notes));
  const element = h("div", { class: "picker" }, presetField, summary, detail, warning);

  // --- État ---
  const choice = () => choices.find((item) => item.id === selection?.provider) ?? null;
  const isDouble = () => selection?.mode === "double" && Boolean(choice()?.doublePass);
  const listId = () => (isDouble() ? choice().doublePass.id : selection.provider);
  const preset = () => presets.find((item) => String(item.id) === presetId) ?? null;

  /** Fournisseur distant de la cible effective (montage choisi, sinon choix détaillé) ; null si elle est locale. */
  function remoteProvider() {
    const chosen = preset();
    if (chosen) return remoteProviderOf(chosen, providers);
    return selection ? remoteProviderOf(toTarget(selection, providers), providers) : null;
  }

  function optionLabel(model) {
    const parts = [model.id, t(model.local ? "picker.local" : "picker.remote")];
    if (typeof model.sizeBytes === "number") parts.push(formatBytes(model.sizeBytes, locale));
    const median = medianFor(medians, model.id);
    if (median !== null) parts.push(t("picker.median", { duration: formatDuration(median, locale) }));
    return parts.join(" · ");
  }

  function describe(target) {
    const provider = providers.find((item) => item.id === target.provider);
    const place = provider ? t(provider.local ? "picker.local" : "picker.remote") : "";
    let models = target.model ?? t("picker.providerDefault");
    if (target.reader) models = t(target.withImage ? "picker.pair.image" : "picker.pair", { reader: target.reader, interpreter: target.model ?? "" });
    return [target.provider, place, models].filter(Boolean).join(" · ");
  }

  function readFields() {
    if (!selection) return;
    // Liste en cours de chargement : les champs sont vides en attendant, la sélection garde ses modèles.
    const entry = lists.get(listId());
    if (!entry || entry.status === "loading") return;
    if (isDouble()) {
      selection.reader = readerControl.value;
      selection.interpreter = interpreterControl.value;
    } else {
      selection.model = modelControl.value;
    }
  }

  function setMode(mode) {
    readFields();
    const current = choice();
    selection.mode = mode;
    touched = { model: false, reader: false, interpreter: false };
    if (mode === "double" && current?.doublePass && (!selection.reader || !selection.interpreter)) {
      const defaults = toSelection({ provider: current.doublePass.id }, providers);
      if (defaults) Object.assign(selection, { reader: defaults.reader, interpreter: defaults.interpreter });
    }
    if (mode === "direct" && !selection.model) selection.model = current?.defaultModel ?? "";
    settle();
    onChange();
  }

  /**
   * Tant que la cible effective est distante, l'avertissement est affiché et nomme le fournisseur : à
   * l'ouverture, après un choix de l'utilisateur, d'un profil ou d'un montage, comme après une cible
   * appliquée par l'écran. Il ne se referme pas : il disparaît quand la cible redevient locale.
   */
  function renderRemoteNotice() {
    const name = remoteProvider();
    warning.hidden = name === null;
    const text = name === null ? "" : t("picker.remoteWarning", { provider: name });
    if (warning.textContent !== text) warning.textContent = text;
  }

  async function loadList(providerId, refresh = false) {
    const known = lists.get(providerId);
    if (known?.status === "loading") return;
    if (known && !refresh) return;
    lists.set(providerId, { status: "loading" });
    settle();
    let entry;
    try {
      entry = { status: "ok", data: await api.models(providerId, refresh) };
    } catch (error) {
      entry = { status: "error", error };
    }
    if (destroyed) return;
    lists.set(providerId, entry);
    if (selection && listId() === providerId) settle();
    onChange();
  }

  /** Accorde les champs à la sélection et aux listes connues ; propose un modèle réellement disponible. */
  function settle() {
    if (!selection) return;
    const current = choice();
    const doubleMode = isDouble();
    const chosen = preset();

    summary.hidden = !chosen;
    detail.hidden = Boolean(chosen);
    if (chosen) summary.textContent = describe(chosen);
    presetSelect.value = presetId;
    providerSelect.value = selection.provider;

    const onlyDouble = current?.doublePass?.id === current?.id;
    modeField.hidden = !current?.doublePass || onlyDouble;
    direct.input.checked = !doubleMode;
    double.input.checked = doubleMode;
    modelControl.element.hidden = doubleMode;
    readerControl.element.hidden = interpreterControl.element.hidden = imageField.hidden = !doubleMode;
    imageCheck.checked = selection.withImage === true;
    providerHint.textContent = current ? t(current.local ? "picker.provider.local" : "picker.provider.remote") : "";

    const messages = [];
    renderRemoteNotice();
    const entry = lists.get(listId());
    if (!entry) {
      loadList(listId());
      return;
    }
    if (entry.status === "loading") {
      for (const control of doubleMode ? [readerControl, interpreterControl] : [modelControl]) control.loading();
    } else {
      if (entry.status === "error") messages.push(t("picker.listUnavailable", { reason: errorMessage(t, entry.error) }));
      const data = entry.status === "ok" ? entry.data : null;
      const propose = (control, name, models, wanted, vision, avoid) => {
        if (data && (!Array.isArray(models) || models.length === 0)) messages.push(t("picker.listEmpty"));
        // Un modèle choisi ou saisi par l'utilisateur est gardé tel quel ; un défaut absent est remplacé, et dit.
        const pick = touched[name] ? { id: wanted, substituted: false } : pickModel(models, wanted, { vision, avoid });
        if (pick.substituted) messages.push(t("picker.substituted", { missing: pick.missing, model: pick.id }));
        control.set(models, pick.id, optionLabel);
        selection[name] = control.value;
      };
      if (doubleMode) {
        propose(readerControl, "reader", data?.readers ?? null, selection.reader ?? "", true, SYSTEM_READERS);
        propose(interpreterControl, "interpreter", data ? interpreterChoices(data.interpreters, selection.withImage === true) : null,
          selection.interpreter ?? "", selection.withImage === true);
      } else {
        propose(modelControl, "model", data?.models ?? null,
          touched.model ? selection.model ?? "" : selection.model || (current?.defaultModel ?? ""), true);
      }
    }
    clear(notes);
    for (const message of [...new Set(messages)]) notes.append(h("p", { class: "field__help", text: message }));
    renderPair();
    applyDisabled();
    renderRemoteNotice();
  }

  function renderPair() {
    const target = isDouble() ? toTarget(selection, providers) : null;
    const median = target?.reader ? medianFor(medians, joinModel({ reader: target.reader, interpreter: target.model, withImage: target.withImage })) : null;
    pairLine.textContent = median === null ? "" : t("picker.pairMedian", { duration: formatDuration(median, locale) });
    pairLine.hidden = median === null;
  }

  function applyDisabled() {
    for (const control of [presetSelect, providerSelect, direct.input, double.input, imageCheck, refreshButton]) control.disabled = disabled;
    for (const control of [modelControl, readerControl, interpreterControl]) control.setDisabled(disabled);
    if (!disabled && selection && lists.get(listId())?.status === "loading") refreshButton.disabled = true;
  }

  function fillPresets() {
    clear(presetSelect).append(h("option", { value: "", text: t("picker.preset.none") }));
    for (const item of presets) presetSelect.append(h("option", { value: String(item.id), text: item.name }));
    if (!presets.some((item) => String(item.id) === presetId)) presetId = "";
    presetSelect.value = presetId;
    clear(presetHint).append(
      t(presets.length === 0 ? "picker.preset.empty" : "picker.preset.hint"), " ",
      h("a", { class: "link", href: "#/reglages", text: t("picker.preset.manage") }));
  }

  presetSelect.addEventListener("change", () => {
    presetId = presetSelect.value;
    settle();
    onChange();
  });
  providerSelect.addEventListener("change", () => {
    const next = choices.find((item) => item.id === providerSelect.value);
    if (!next || !selection) return;
    readFields();
    const onlyDouble = next.doublePass?.id === next.id;
    selection = toSelection({ provider: onlyDouble ? next.doublePass.id : next.id }, providers) ?? selection;
    touched = { model: false, reader: false, interpreter: false };
    settle();
    onChange();
  });

  async function load() {
    const [providerList, presetList, queue] = await Promise.all([
      ctx.providers(),
      withPresets ? api.presets().catch(() => []) : [],
      // La durée médiane est un plus : sans elle, le sélecteur fonctionne.
      api.queue().catch(() => null),
    ]);
    if (destroyed) return;
    providers = providerList;
    choices = providerChoices(providers);
    presets = presetList;
    medians = queue?.medianDurationMs ?? {};
    for (const item of choices) {
      providerSelect.append(h("option", { value: item.id, text: `${item.id} — ${t(item.local ? "picker.local" : "picker.remote")}` }));
    }
    fillPresets();
    if (!selection) {
      const first = choices.find((item) => item.default) ?? choices[0];
      selection = first ? toSelection({ provider: first.doublePass?.id === first.id ? first.doublePass.id : first.id }, providers) : null;
    }
    settle();
    onChange();
  }
  const ready = load();
  ready.catch(() => {});

  return {
    element,
    /** Tenue quand fournisseurs et montages sont chargés ; rejetée si les fournisseurs sont indisponibles. */
    ready,
    /** Champs à envoyer : ceux du montage choisi, tels quels, sinon ceux du choix détaillé. */
    value() {
      const chosen = preset();
      if (chosen) {
        const { provider, model, reader, withImage } = chosen;
        return { provider, ...(model !== undefined && { model }), ...(reader !== undefined && { reader, withImage: withImage === true }) };
      }
      if (!selection) return null;
      readFields();
      return toTarget(selection, providers);
    },
    describe,
    /** Fournisseur distant auquel la cible effective transmet ; null si elle est locale (ou pas encore connue). */
    remoteProvider,
    /**
     * Réglage d'un profil, d'un montage à modifier, d'un essai à reprendre : remplace le choix détaillé.
     * `exclusive` : le montage choisi est quitté, la cible appliquée devient la cible effective.
     */
    applyTarget(target, { exclusive = false } = {}) {
      const next = toSelection(target, providers);
      if (!next) return;
      selection = next;
      if (exclusive) presetId = "";
      touched = { model: false, reader: false, interpreter: false };
      settle();
      onChange();
    },
    /** Choix en cours (montage et détail), à remettre plus tard par restoreState. */
    state: () => ({ presetId, selection: selection && { ...selection }, touched: { ...touched } }),
    restoreState(saved) {
      if (!saved?.selection) return;
      ({ presetId } = saved);
      selection = { ...saved.selection };
      touched = { ...saved.touched };
      settle();
      onChange();
    },
    setDisabled(value) {
      disabled = value;
      applyDisabled();
    },
    focus() {
      (withPresets ? presetSelect : providerSelect).focus();
    },
    destroy() {
      destroyed = true;
    },
  };
}
