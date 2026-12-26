// Réglages : une carte par fournisseur (clé d'API, test de connexion, modèles) et les montages nommés.
// Une clé saisie n'est qu'envoyée au service : elle n'est ni gardée ni relue par cette page.
import { badge, clear, h } from "../dom.js";
import { formatBytes, formatDateTime } from "../lib/format.js";
import { errorMessage } from "../lib/messages.js";
import { keyState, keyVariable } from "../lib/models.js";
import { createDestinationsSection } from "../destinations.js";
import { createGlossaryLinks } from "../glossary-links.js";
import { createModelPicker } from "../model-picker.js";

const KEY_BADGE = { none: "neutral", env: "accent", stored: "success", unreadable: "danger" };
const PRESET_NAME_MAX = 100;

export function mount(root, ctx) {
  const { t, api } = ctx;
  const locale = ctx.locale;
  let destroyed = false;
  let presets = [];
  let renaming = null; // identifiant du montage en cours de renommage

  ctx.setTitle(t("settings.title"));

  const heading = h("h1", { class: "page-title", tabindex: "-1", text: t("settings.title") });
  const loadError = h("p", { class: "notice notice--error", role: "alert", hidden: true });
  const cards = h("div", { class: "prefs__cards" });
  const providersSection = h("section", { class: "prefs__section", "aria-labelledby": "prefs-providers-title" },
    h("h2", { id: "prefs-providers-title", class: "prefs__heading", text: t("settings.providers") }),
    h("p", { class: "prefs__intro", text: t("settings.providers.intro") }), cards);

  // --- Fournisseurs ---
  function modelLine(model, { showVision = false } = {}) {
    const facts = [t(model.local ? "picker.local" : "picker.remote")];
    if (typeof model.sizeBytes === "number") facts.push(formatBytes(model.sizeBytes, locale));
    if (showVision && model.vision === false) facts.push(t("settings.models.noVision"));
    if (model.thinking === true) facts.push(t("settings.models.thinking"));
    return h("li", { class: "prefs__model" },
      h("span", { class: "prefs__model-id", dir: "auto", text: model.id }),
      h("span", { class: "prefs__model-facts", text: facts.join(" · ") }));
  }

  function modelGroup(title, models, options) {
    if (models.length === 0) return [h("h4", { class: "prefs__subtitle", text: title }), h("p", { class: "field__help", text: t("settings.models.none") })];
    return [h("h4", { class: "prefs__subtitle", text: title }), h("ul", { class: "prefs__models" }, models.map((model) => modelLine(model, options)))];
  }

  function providerCard(initial) {
    let provider = initial;
    const pid = provider.id;
    const dom = (name) => `prefs-${pid}-${name}`;

    const status = h("div", { class: "prefs__key-status" });
    const keyNote = h("p", { class: "field__help", id: dom("key-note") });
    const keyInput = h("input", {
      id: dom("key"), class: "input", type: "password", autocomplete: "off", spellcheck: "false", autocapitalize: "off",
      "aria-describedby": dom("key-note"),
    });
    const saveButton = h("button", { type: "submit", class: "btn btn--primary", text: t("settings.key.save"), disabled: true });
    const deleteButton = h("button", { type: "button", class: "btn btn--danger", text: t("settings.key.delete"), hidden: true });
    const keyMessage = h("p", { class: "prefs__message", role: "status", "aria-live": "polite" });
    const keyForm = h("form", { class: "prefs__key", autocomplete: "off", novalidate: true },
      h("div", { class: "field" },
        h("div", { class: "field__head" }, h("label", { for: dom("key"), class: "field__label", text: t("settings.key.label") })),
        keyInput, keyNote),
      h("div", { class: "prefs__actions" }, saveButton, deleteButton), keyMessage);

    const testButton = h("button", { type: "button", class: "btn", text: t("settings.test") });
    const testResult = h("div", { class: "prefs__result", role: "status", "aria-live": "polite" });
    const refreshButton = h("button", { type: "button", class: "btn", text: t("picker.refresh") });
    const modelsBox = h("div", { class: "prefs__models-box", "aria-live": "polite" });

    const title = h("h3", { id: dom("title"), class: "card__title prefs__title" },
      h("span", { text: pid }), badge(provider.local ? "neutral" : "accent", t(provider.local ? "picker.local" : "picker.remote")));
    const element = h("section", { class: "card prefs__card", "aria-labelledby": dom("title") },
      title,
      provider.doublePassOf ? h("p", { class: "field__help", text: t("settings.provider.double", { provider: provider.doublePassOf }) }) : null,
      provider.local ? h("p", { class: "field__help", text: t("settings.provider.local") }) : h("div", { class: "prefs__keybox" }, status, keyForm),
      h("div", { class: "prefs__actions" }, testButton, refreshButton), testResult, modelsBox);

    function renderKey() {
      if (provider.local) return;
      const key = provider.key ?? { source: null };
      const state = keyState(key);
      const tail = key.lastFour ? t("settings.key.tail", { lastFour: key.lastFour }) : "";
      const date = key.updatedAt ? formatDateTime(key.updatedAt, locale) : "";
      const lines = [];
      // La clé enregistrée ici prime ; la variable dédiée du service ne sert qu'à défaut.
      const variable = keyVariable(pid);
      if (state === "none") lines.push(t("settings.key.none", { variable }));
      if (state === "env") lines.push(t("settings.key.env", { tail, variable }));
      if (state === "stored") lines.push(t("settings.key.stored", { tail, date }));
      if (state === "unreadable") lines.push(t("settings.key.unreadable", { date }));
      if (state !== "env" && key.envAlso) lines.push(t(`settings.key.${state}.envAlso`, { variable }));
      clear(status).append(badge(KEY_BADGE[state], t(`settings.key.state.${state}`, { variable })),
        h("div", { class: "prefs__key-lines" }, lines.map((line) => h("p", { text: line }))));
      keyNote.textContent = t(state === "env" ? "settings.key.hint.env" : "settings.key.hint");
      deleteButton.hidden = key.source !== "stored";
    }

    keyInput.addEventListener("input", () => {
      saveButton.disabled = keyInput.value.trim() === "";
      keyMessage.textContent = "";
    });

    async function changeKey(work, done) {
      saveButton.disabled = deleteButton.disabled = true;
      keyMessage.classList.remove("is-error");
      try {
        const answer = await work();
        if (destroyed) return;
        provider = { ...provider, key: answer.key };
        keyMessage.textContent = done;
        // La liste des modèles et le résultat du test dépendaient de l'ancienne clé.
        clear(modelsBox);
        clear(testResult);
      } catch (error) {
        if (destroyed) return;
        keyMessage.classList.add("is-error");
        keyMessage.textContent = errorMessage(t, error);
      } finally {
        // La valeur saisie ne reste pas dans la page, que l'envoi ait réussi ou non.
        keyInput.value = "";
        deleteButton.disabled = false;
        saveButton.disabled = true;
        renderKey();
      }
    }

    keyForm.addEventListener("submit", (event) => {
      event.preventDefault();
      const value = keyInput.value.trim();
      if (value !== "") changeKey(() => api.saveKey(pid, value), t("settings.key.saved"));
    });
    deleteButton.addEventListener("click", () => {
      if (window.confirm(t("settings.key.deleteConfirm", { provider: pid }))) changeKey(() => api.deleteKey(pid), t("settings.key.deleted"));
    });

    testButton.addEventListener("click", async () => {
      testButton.disabled = true;
      clear(testResult).append(h("p", { class: "field__help", text: t("settings.test.running") }));
      let content;
      try {
        const result = await api.testProvider(pid);
        const code = ["unreachable", "auth", "quota"].includes(result.code) ? result.code : "provider";
        content = result.ok
          ? h("p", { class: "notice notice--success", text: t("settings.test.ok") })
          : h("div", { class: "notice notice--error" },
            h("p", { class: "notice__title", text: t(`settings.test.${code}`) }),
            result.message ? h("p", { dir: "auto", text: result.message }) : null);
      } catch (error) {
        content = h("p", { class: "notice notice--error", text: errorMessage(t, error) });
      }
      if (destroyed) return;
      clear(testResult).append(content);
      testButton.disabled = false;
    });

    async function loadModels(refresh) {
      refreshButton.disabled = true;
      if (refresh) clear(modelsBox).append(h("p", { class: "field__help", text: t("common.loading") }));
      let content;
      try {
        const list = await api.models(pid, refresh);
        const date = h("p", { class: "field__help", text: t("settings.models.fetchedAt", { date: formatDateTime(list.fetchedAt, locale) }) });
        content = Array.isArray(list.readers)
          ? [...modelGroup(t("settings.models.readers"), list.readers), ...modelGroup(t("settings.models.interpreters"), list.interpreters ?? [], { showVision: true }), date]
          : [...modelGroup(t("settings.models"), list.models ?? []), date];
      } catch (error) {
        // Au premier affichage, une liste indisponible ne s'annonce pas : le test de connexion dit pourquoi.
        content = refresh ? [h("p", { class: "notice notice--error", text: errorMessage(t, error) })] : [];
      }
      if (destroyed) return;
      clear(modelsBox).append(...content);
      refreshButton.disabled = false;
    }
    refreshButton.addEventListener("click", () => loadModels(true));

    renderKey();
    // Liste déjà en mémoire du service, ou premier appel : seulement si le fournisseur est utilisable.
    if (provider.local || ["env", "stored"].includes(keyState(provider.key))) loadModels(false);
    return element;
  }

  // --- Montages ---
  const presetList = h("ul", { class: "prefs__presets" });
  const presetEmpty = h("p", { class: "field__help", text: t("settings.presets.none") });
  const presetName = h("input", {
    id: "prefs-preset-name", class: "input", type: "text", maxlength: String(PRESET_NAME_MAX), autocomplete: "off", dir: "auto", required: true,
  });
  const picker = createModelPicker(ctx, { idPrefix: "preset", presets: false });
  const presetSave = h("button", { type: "submit", class: "btn btn--primary", text: t("settings.presets.save") });
  const presetMessage = h("p", { class: "prefs__message", role: "status", "aria-live": "polite" });
  const presetForm = h("form", { class: "card prefs__preset-form", "aria-labelledby": "prefs-preset-new", novalidate: true },
    h("h3", { id: "prefs-preset-new", class: "card__title", text: t("settings.presets.new") }),
    h("div", { class: "field" },
      h("div", { class: "field__head" }, h("label", { for: "prefs-preset-name", class: "field__label", text: t("settings.presets.name") })),
      presetName),
    picker.element,
    h("div", { class: "prefs__actions" }, presetSave), presetMessage);
  const presetsHeading = h("h2", { id: "prefs-presets-title", class: "prefs__heading", tabindex: "-1", text: t("settings.presets") });
  const presetsSection = h("section", { class: "prefs__section", "aria-labelledby": "prefs-presets-title" },
    presetsHeading, h("p", { class: "prefs__intro", text: t("settings.presets.intro") }),
    h("div", { class: "card prefs__preset-list" }, presetEmpty, presetList), presetForm);

  // Le service refuse les caractères de contrôle dans un nom.
  const cleanName = (value) => value.replace(/\p{Cc}/gu, " ").trim();
  const fieldsOf = ({ provider, model, reader, withImage }) =>
    ({ provider, ...(model !== undefined && { model }), ...(reader !== undefined && { reader, withImage: withImage === true }) });

  function presetRow(preset) {
    if (renaming === preset.id) {
      const input = h("input", {
        class: "input", type: "text", maxlength: String(PRESET_NAME_MAX), autocomplete: "off", dir: "auto", value: preset.name,
        "aria-label": t("settings.presets.rename.label", { name: preset.name }),
      });
      const cancel = () => {
        renaming = null;
        renderPresets(preset.id);
      };
      const form = h("form", { class: "prefs__preset prefs__preset--edit", novalidate: true }, input,
        h("button", { type: "submit", class: "btn btn--small btn--primary", text: t("settings.presets.rename.save") }),
        h("button", { type: "button", class: "btn btn--small", text: t("settings.presets.rename.cancel"), onclick: cancel }));
      input.addEventListener("keydown", (event) => {
        if (event.key === "Escape") cancel();
      });
      form.addEventListener("submit", async (event) => {
        event.preventDefault();
        const name = cleanName(input.value);
        if (name === "" || name === preset.name) return cancel();
        try {
          await api.updatePreset(preset.id, { name, ...fieldsOf(preset) });
          renaming = null;
          await loadPresets(preset.id);
        } catch (error) {
          if (!destroyed) ctx.toast(errorMessage(t, error), "error");
        }
      });
      queueMicrotask(() => {
        input.focus();
        input.select();
      });
      return h("li", { class: "prefs__preset-item" }, form);
    }
    return h("li", { class: "prefs__preset-item", dataset: { preset: String(preset.id) } },
      h("div", { class: "prefs__preset" },
        h("div", { class: "prefs__preset-text" },
          h("p", { class: "prefs__preset-name", dir: "auto", text: preset.name }),
          h("p", { class: "field__help", dir: "auto", text: picker.describe(preset) })),
        h("button", {
          type: "button", class: "btn btn--small", text: t("settings.presets.rename"),
          "aria-label": t("settings.presets.rename.label", { name: preset.name }),
          onclick: () => {
            renaming = preset.id;
            renderPresets();
          },
        }),
        h("button", {
          type: "button", class: "btn btn--small btn--danger", text: t("settings.presets.delete"),
          "aria-label": t("settings.presets.delete.label", { name: preset.name }),
          onclick: async () => {
            if (!window.confirm(t("settings.presets.deleteConfirm", { name: preset.name }))) return;
            try {
              await api.deletePreset(preset.id);
              await loadPresets();
              presetsHeading.focus();
            } catch (error) {
              if (!destroyed) ctx.toast(errorMessage(t, error), "error");
            }
          },
        })));
  }

  function renderPresets(focusId = null) {
    clear(presetList).append(...presets.map(presetRow));
    presetEmpty.hidden = presets.length > 0;
    presetList.hidden = presets.length === 0;
    if (focusId !== null) presetList.querySelector(`[data-preset="${focusId}"] button`)?.focus();
  }

  async function loadPresets(focusId = null) {
    try {
      presets = await api.presets();
    } catch (error) {
      if (!destroyed) ctx.toast(errorMessage(t, error), "error");
      return;
    }
    if (!destroyed) renderPresets(focusId);
  }

  presetName.addEventListener("input", () => {
    presetMessage.textContent = "";
  });
  presetForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    const name = cleanName(presetName.value);
    const fields = picker.value();
    presetMessage.classList.remove("is-error");
    if (name === "" || !fields) {
      presetMessage.classList.add("is-error");
      presetMessage.textContent = t("settings.presets.nameRequired");
      presetName.focus();
      return;
    }
    presetSave.disabled = true;
    try {
      const created = await api.createPreset({ name, ...fields });
      if (destroyed) return;
      presetName.value = "";
      presetMessage.textContent = t("settings.presets.saved", { name: created.name ?? name });
      await loadPresets();
    } catch (error) {
      if (destroyed) return;
      presetMessage.classList.add("is-error");
      presetMessage.textContent = errorMessage(t, error);
      presetName.focus();
    } finally {
      presetSave.disabled = false;
    }
  });

  // Destinations de publication, sous les fournisseurs.
  const destinations = createDestinationsSection(ctx);
  const glossaries = createGlossaryLinks(ctx);
  root.append(h("div", { class: "page prefs" }, heading, loadError, providersSection, destinations.element, presetsSection, glossaries.element));

  async function load() {
    try {
      const providers = await api.settingsProviders();
      if (destroyed) return;
      clear(cards).append(...providers.map(providerCard));
    } catch (error) {
      if (destroyed) return;
      loadError.textContent = errorMessage(t, error);
      loadError.hidden = false;
    }
    destinations.load();
    glossaries.load();
    // Les montages se décrivent avec la liste des fournisseurs du sélecteur.
    await picker.ready.catch(() => {});
    if (!destroyed) await loadPresets();
  }
  load();

  return {
    destroy() {
      destroyed = true;
      destinations.destroy();
      glossaries.destroy();
      picker.destroy();
    },
  };
}
