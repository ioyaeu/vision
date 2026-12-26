// Réglages : destinations de publication (sites WordPress). Une carte par destination : adresse, compte,
// correspondance des sites par langue, mot de passe d'application, test de connexion. Le jeton saisi
// n'est qu'envoyé au service : il n'est ni gardé ni relu par cette page.
import { badge, clear, h } from "./dom.js";
import { formatDateTime } from "./lib/format.js";
import { errorMessage } from "./lib/messages.js";
import { parseSiteCategories, siteCategoriesText } from "./lib/publication.js";

const NAME_MAX = 100;
let serial = 0;

export function createDestinationsSection(ctx) {
  const { t, api } = ctx;
  const locale = ctx.locale;
  let destroyed = false;
  let editing = null; // identifiant de la destination en cours de modification, ou « new »
  let tokenCleared = null; // destination dont la modification vient d'effacer le jeton : à dire une fois sur sa carte

  const cards = h("div", { class: "prefs__cards" });
  const addButton = h("button", { type: "button", class: "btn", text: t("destinations.add"), dataset: { key: "destination-add" }, onclick: () => {
    editing = "new";
    load();
  } });
  const loadError = h("p", { class: "notice notice--error", role: "alert", hidden: true });
  const headingElement = h("h2", { id: "prefs-destinations-title", class: "prefs__heading", tabindex: "-1", text: t("destinations.title") });
  const element = h("section", { class: "prefs__section", "aria-labelledby": "prefs-destinations-title" },
    headingElement, h("p", { class: "prefs__intro", text: t("destinations.intro") }), loadError, cards, h("div", { class: "prefs__actions" }, addButton));

  /** Formulaire d'une destination (création ou modification). */
  function form(destination) {
    const id = `destination-form-${++serial}`;
    const field = (name, label, props = {}, help = null) => {
      const input = h("input", { id: `${id}-${name}`, class: "input", type: "text", autocomplete: "off", spellcheck: "false", dir: "auto", ...props });
      return { input, element: h("div", { class: "field" },
        h("div", { class: "field__head" }, h("label", { for: `${id}-${name}`, class: "field__label", text: label })), input,
        help ? h("p", { class: "field__help", text: help }) : null) };
    };
    const name = field("name", t("destinations.name"), { maxlength: String(NAME_MAX), value: destination?.name ?? "", required: true });
    const baseUrl = field("url", t("destinations.url"), { type: "url", value: destination?.baseUrl ?? "", placeholder: "https://", required: true }, t("destinations.url.help"));
    const account = field("account", t("destinations.account"), { maxlength: String(NAME_MAX), value: destination?.account ?? "", autocapitalize: "off", required: true }, t("destinations.account.help"));

    const rows = h("tbody");
    function addRow(language = "", site = { path: "", blogId: "" }) {
      const cell = (label, props) => h("td", {}, h("input", { class: "input", type: "text", autocomplete: "off", spellcheck: "false", "aria-label": label, ...props }));
      const row = h("tr", { class: "destinations__site" },
        cell(t("destinations.site.language"), { value: language, maxlength: "12", dataset: { site: "language" }, placeholder: "ru" }),
        cell(t("destinations.site.path"), { value: site.path ?? "", dataset: { site: "path" }, placeholder: "/ru" }),
        cell(t("destinations.site.blogId"), { value: String(site.blogId ?? ""), inputmode: "numeric", dataset: { site: "blogId" }, placeholder: "2" }),
        cell(t("destinations.site.categories"), { value: siteCategoriesText(site.categories), dataset: { site: "categories" }, dir: "auto" }),
        h("td", {}, h("button", { type: "button", class: "btn btn--small", text: t("destinations.site.remove"), "aria-label": t("destinations.site.remove.label", { language: language || "…" }), onclick: () => row.remove() })));
      rows.append(row);
      return row;
    }
    for (const [language, site] of Object.entries(destination?.sites ?? {})) addRow(language, site);
    if (!destination) addRow();
    const sitesTable = h("table", { class: "jobs destinations__sites" },
      h("caption", { class: "visually-hidden", text: t("destinations.sites") }),
      h("thead", {}, h("tr", {}, ["language", "path", "blogId", "categories"].map((key) => h("th", { scope: "col", text: t(`destinations.site.${key}`) })),
        h("th", { scope: "col" }, h("span", { class: "visually-hidden", text: t("queue.col.actions") })))),
      rows);
    const message = h("p", { class: "prefs__message", role: "status", "aria-live": "polite" });
    const save = h("button", { type: "submit", class: "btn btn--primary", text: t("destinations.save") });
    const cancel = h("button", { type: "button", class: "btn", text: t("rerun.cancel"), onclick: () => {
      editing = null;
      load();
    } });
    const element = h("form", { class: "card prefs__card", novalidate: true, dataset: { key: "destination-form" }, "aria-label": destination ? t("destinations.edit.label", { name: destination.name }) : t("destinations.add") },
      h("h3", { class: "card__title", text: destination ? t("destinations.edit.label", { name: destination.name }) : t("destinations.add") }),
      name.element, baseUrl.element, account.element,
      h("div", { class: "field" }, h("p", { class: "field__label", text: t("destinations.sites") }), h("p", { class: "field__help", text: t("destinations.sites.help") }),
        h("div", { class: "group__scroll" }, sitesTable),
        h("div", { class: "prefs__actions" }, h("button", { type: "button", class: "btn btn--small", text: t("destinations.site.add"), dataset: { key: "destination-site-add" }, onclick: () => addRow().querySelector("input")?.focus() }))),
      h("div", { class: "prefs__actions" }, save, cancel), message);

    element.addEventListener("submit", async (event) => {
      event.preventDefault();
      const sites = {};
      for (const row of rows.querySelectorAll("tr")) {
        const value = (key) => row.querySelector(`[data-site="${key}"]`).value.trim();
        if (value("language") === "") continue;
        const categories = parseSiteCategories(value("categories"));
        sites[value("language").toLowerCase()] = { path: value("path"), blogId: Number(value("blogId")), ...(categories.length > 0 && { categories }) };
      }
      const body = { name: name.input.value.trim(), baseUrl: baseUrl.input.value.trim(), account: account.input.value.trim(), sites };
      save.disabled = true;
      message.classList.remove("is-error");
      try {
        if (destination) {
          // Adresse ou compte modifiés : le service a effacé le jeton, qui avait été saisi pour l'ancien site.
          const saved = await api.updateDestination(destination.id, body);
          tokenCleared = saved?.tokenCleared ? destination.id : null;
        } else await api.createDestination(body);
        if (destroyed) return;
        editing = null;
        await load();
        headingElement.focus();
      } catch (error) {
        if (destroyed) return;
        message.classList.add("is-error");
        message.textContent = errorMessage(t, error);
        save.disabled = false;
      }
    });
    queueMicrotask(() => name.input.focus());
    return element;
  }

  function card(initial) {
    let destination = initial;
    const dom = (name) => `destination-${destination.id}-${name}`;
    const status = h("div", { class: "prefs__key-status" });
    const tokenInput = h("input", { id: dom("token"), class: "input", type: "password", autocomplete: "off", spellcheck: "false", autocapitalize: "off", "aria-describedby": dom("token-note") });
    const saveToken = h("button", { type: "submit", class: "btn btn--primary", text: t("destinations.token.save"), disabled: true });
    const deleteToken = h("button", { type: "button", class: "btn btn--danger", text: t("destinations.token.delete"), hidden: true });
    const tokenMessage = h("p", { class: "prefs__message", role: "status", "aria-live": "polite" });
    const tokenForm = h("form", { class: "prefs__key", autocomplete: "off", novalidate: true },
      h("div", { class: "field" },
        h("div", { class: "field__head" }, h("label", { for: dom("token"), class: "field__label", text: t("destinations.token") })),
        tokenInput, h("p", { class: "field__help", id: dom("token-note"), text: t("destinations.token.help") })),
      h("div", { class: "prefs__actions" }, saveToken, deleteToken), tokenMessage);
    const testButton = h("button", { type: "button", class: "btn", text: t("settings.test"), dataset: { key: `destination-test-${destination.id}` } });
    const testResult = h("div", { class: "prefs__result", role: "status", "aria-live": "polite" });

    const sites = Object.entries(destination.sites);
    const element = h("section", { class: "card prefs__card", "aria-labelledby": dom("title") },
      h("h3", { id: dom("title"), class: "card__title prefs__title" }, h("span", { text: destination.name, dir: "auto" }), badge("accent", t("picker.remote"))),
      h("p", { class: "field__help", dir: "auto", text: `${destination.baseUrl} · ${t("destinations.account")} : ${destination.account}` }),
      sites.length > 0
        ? h("ul", { class: "prefs__models" }, sites.map(([language, site]) => h("li", { class: "prefs__model" },
          h("span", { class: "prefs__model-id", text: language }),
          h("span", { class: "prefs__model-facts", dir: "auto", text: [
            site.path === "" ? t("destinations.site.main") : site.path, t("destinations.site.blog", { id: site.blogId }), siteCategoriesText(site.categories),
          ].filter(Boolean).join(" · ") }))))
        : h("p", { class: "field__help", text: t("destinations.sites.none") }),
      destination.publications > 0 ? h("p", { class: "field__help", text: t("destinations.publications", { count: destination.publications }) }) : null,
      tokenCleared === destination.id ? h("p", { class: "notice notice--warning", role: "status", dataset: { key: `destination-token-cleared-${destination.id}` }, text: t("destinations.token.cleared") }) : null,
      h("div", { class: "prefs__keybox" }, status, tokenForm),
      h("div", { class: "prefs__actions" }, testButton,
        h("button", { type: "button", class: "btn", text: t("destinations.edit"), "aria-label": t("destinations.edit.label", { name: destination.name }), dataset: { key: `destination-edit-${destination.id}` }, onclick: () => {
          editing = destination.id;
          load();
        } }),
        h("button", { type: "button", class: "btn btn--danger", text: t("settings.presets.delete"), "aria-label": t("destinations.delete.label", { name: destination.name }), onclick: remove })),
      testResult);

    function renderToken() {
      const token = destination.token ?? { present: false };
      const state = !token.present ? "none" : token.unreadable ? "unreadable" : "stored";
      const date = token.updatedAt ? formatDateTime(token.updatedAt, locale) : "";
      clear(status).append(badge({ none: "neutral", stored: "success", unreadable: "danger" }[state], t(`destinations.token.state.${state}`)),
        h("div", { class: "prefs__key-lines" }, h("p", { text: t(`destinations.token.${state}`, { date }) })));
      deleteToken.hidden = !token.present;
    }

    tokenInput.addEventListener("input", () => {
      saveToken.disabled = tokenInput.value.trim() === "";
      tokenMessage.textContent = "";
    });
    async function changeToken(work, done) {
      saveToken.disabled = deleteToken.disabled = true;
      tokenMessage.classList.remove("is-error");
      try {
        const answer = await work();
        if (destroyed) return;
        destination = { ...destination, token: answer.token };
        tokenMessage.textContent = done;
        clear(testResult);
      } catch (error) {
        if (destroyed) return;
        tokenMessage.classList.add("is-error");
        tokenMessage.textContent = errorMessage(t, error);
      } finally {
        // La valeur saisie ne reste pas dans la page, que l'envoi ait réussi ou non.
        tokenInput.value = "";
        deleteToken.disabled = false;
        saveToken.disabled = true;
        renderToken();
      }
    }
    tokenForm.addEventListener("submit", (event) => {
      event.preventDefault();
      const value = tokenInput.value.trim();
      if (value !== "") changeToken(() => api.saveDestinationToken(destination.id, value), t("destinations.token.saved"));
    });
    deleteToken.addEventListener("click", () => {
      if (window.confirm(t("destinations.token.deleteConfirm", { name: destination.name }))) changeToken(() => api.deleteDestinationToken(destination.id), t("destinations.token.deleted"));
    });

    testButton.addEventListener("click", async () => {
      testButton.disabled = true;
      clear(testResult).append(h("p", { class: "field__help", text: t("settings.test.running") }));
      let content;
      try {
        const result = await api.testDestination(destination.id);
        const lines = (result.sites ?? []).map((site) => h("li", { dir: "auto", text: [
          site.language || t("destinations.site.main"),
          [site.ok ? (site.roles.length > 0 ? t("destinations.test.roles", { roles: site.roles.join(", ") }) : t("destinations.test.noRole")) : site.message ?? site.code,
            // Correspondance chemin ↔ identifiant de site : prouvée, non vérifiée ou contradictoire.
            site.blog ? t(`destinations.test.blog.${site.blog}`) : null].filter(Boolean).join(" · "),
        ].join(" : ") }));
        content = h("div", { class: `notice ${result.ok ? "notice--success" : "notice--error"}` },
          h("p", { class: "notice__title", text: result.ok ? t("destinations.test.ok", { account: result.account ?? destination.account }) : t("destinations.test.failed") }),
          result.message ? h("p", { text: result.message }) : null,
          lines.length > 0 ? h("ul", {}, lines) : null,
          result.blogIds && result.blogIds !== "verified" ? h("p", { dataset: { key: "destination-test-blogs" }, text: t(`destinations.test.blogIds.${result.blogIds}`) }) : null);
      } catch (error) {
        content = h("p", { class: "notice notice--error", text: errorMessage(t, error) });
      }
      if (destroyed) return;
      clear(testResult).append(content);
      testButton.disabled = false;
    });

    async function remove() {
      if (!window.confirm(t("destinations.deleteConfirm", { name: destination.name }))) return;
      try {
        try {
          await api.deleteDestination(destination.id);
        } catch (error) {
          // Des articles y sont rattachés : seconde confirmation, qui dit que rien n'est supprimé sur le site.
          if (error?.code !== "destination_in_use") throw error;
          if (!window.confirm(t("destinations.deleteForget", { count: error.details?.publications ?? 0 }))) return;
          await api.deleteDestination(destination.id, true);
        }
        await load();
        headingElement.focus();
      } catch (error) {
        if (!destroyed) ctx.toast(errorMessage(t, error), "error");
      }
    }

    renderToken();
    return element;
  }

  async function load() {
    try {
      const destinations = await api.destinations();
      if (destroyed) return;
      loadError.hidden = true;
      clear(cards).append(...destinations.map((destination) => (editing === destination.id ? form(destination) : card(destination))));
      if (editing === "new") cards.append(form(null));
      tokenCleared = null;
      if (destinations.length === 0 && editing !== "new") cards.append(h("p", { class: "field__help", text: t("destinations.none") }));
      addButton.hidden = editing !== null;
    } catch (error) {
      if (destroyed) return;
      // Service sans publication : la section ne s'affiche pas.
      if (error?.status === 404) {
        element.hidden = true;
        return;
      }
      loadError.textContent = errorMessage(t, error);
      loadError.hidden = false;
    }
  }

  return { element, load, destroy() { destroyed = true; } };
}
