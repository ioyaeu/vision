// Réglages : destinations de publication (sites WordPress). Une carte par destination : adresse, compte,
// correspondance des sites par langue, mot de passe d'application, test de connexion. Le jeton saisi
// n'est qu'envoyé au service : il n'est ni gardé ni relu par cette page.
// Le formulaire ne demande que l'adresse, le compte et le jeton : « Détecter les sites » propose ensuite
// les sites du réseau (chemin, identifiant, langue), que l'utilisateur valide ou corrige. Aucune case ne
// porte de texte d'exemple (il se lit comme une valeur) : les exemples sont dans l'aide. Aucune saisie
// n'est jetée en silence : une ligne incomplète bloque l'enregistrement et nomme le champ en cause.
import { badge, clear, h } from "./dom.js";
import { detectionHolds, fieldOfError, mergeDiscovery, pathText, readSites, rowsForAddress, serviceMessage, testAvailability } from "./lib/destination-form.js";
import { formatDateTime } from "./lib/format.js";
import { errorMessage } from "./lib/messages.js";
import { siteCategoriesText } from "./lib/publication.js";

const NAME_MAX = 100;
let serial = 0;

export function createDestinationsSection(ctx) {
  const { t, api } = ctx;
  const locale = ctx.locale;
  let destroyed = false;
  let editing = null; // identifiant de la destination en cours de modification, ou « new »
  let tokenCleared = null; // destination dont la modification vient d'effacer le jeton : à dire une fois sur sa carte
  /** Langues que publient les profils (« ru », « fr », « en ») : proposées dans la colonne Langue, la saisie restant libre. */
  let languages = [];

  const cards = h("div", { class: "prefs__cards" });
  const addButton = h("button", { type: "button", class: "btn", text: t("destinations.add"), dataset: { key: "destination-add" }, onclick: () => {
    editing = "new";
    load();
  } });
  const loadError = h("p", { class: "notice notice--error", role: "alert", hidden: true });
  const headingElement = h("h2", { id: "prefs-destinations-title", class: "prefs__heading", tabindex: "-1", text: t("destinations.title") });
  const element = h("section", { class: "prefs__section", "aria-labelledby": "prefs-destinations-title" },
    headingElement, h("p", { class: "prefs__intro", text: t("destinations.intro") }), loadError, cards, h("div", { class: "prefs__actions" }, addButton));

  /** Chemin tel qu'on le montre : le site principal est dit en toutes lettres. */
  const shownPath = (path) => (path === "" ? t("destinations.site.root") : path);

  /** Formulaire d'une destination (création ou modification). */
  function form(destination) {
    const id = `destination-form-${++serial}`;
    const field = (name, label, props = {}, help = null) => {
      const input = h("input", { id: `${id}-${name}`, class: "input", type: "text", autocomplete: "off", spellcheck: "false", dir: "auto", "aria-describedby": `${id}-${name}-help ${id}-${name}-error`, ...props });
      const error = h("p", { class: "field__error", id: `${id}-${name}-error`, role: "alert", hidden: true });
      const box = h("div", { class: "field" },
        h("div", { class: "field__head" }, h("label", { for: `${id}-${name}`, class: "field__label", text: label })), input,
        help ? h("p", { class: "field__help", id: `${id}-${name}-help`, text: help }) : null, error);
      return { input, element: box, fail(message) {
        box.classList.toggle("is-invalid", message !== null);
        input.toggleAttribute("aria-invalid", message !== null);
        error.textContent = message ?? "";
        error.hidden = message === null;
      } };
    };
    const name = field("name", t("destinations.name"), { maxlength: String(NAME_MAX), value: destination?.name ?? "", required: true });
    const baseUrl = field("url", t("destinations.url"), { type: "url", value: destination?.baseUrl ?? "", required: true }, t("destinations.url.help"));
    const account = field("account", t("destinations.account"), { maxlength: String(NAME_MAX), value: destination?.account ?? "", autocapitalize: "off", required: true }, t("destinations.account.help"));
    const token = field("token", t("destinations.token"), { type: "password", autocomplete: "new-password", autocapitalize: "off" },
      t(destination?.token?.present ? "destinations.form.token.keep" : "destinations.form.token.help"));
    const fields = { name, baseUrl, account, token };

    const languageList = h("datalist", { id: `${id}-languages` }, languages.map((language) => h("option", { value: language })));
    const lists = h("div", { hidden: true }, languageList);
    const rows = h("tbody");
    const siteErrors = h("ul", { class: "field__error destinations__errors", id: `${id}-sites-error`, role: "alert", hidden: true });
    // Adresse pour laquelle les lignes « détectées » l'ont été : celle enregistrée, puis celle de la dernière détection
    // de cet écran. À une autre adresse, chemins et identifiants désigneraient d'autres sites : la marque tombe.
    let detectedFor = destination?.baseUrl ?? null;
    const detectionValid = () => detectionHolds(baseUrl.input.value, detectedFor);

    function addRow(site = {}) {
      const index = ++serial;
      const known = h("datalist", { id: `${id}-categories-${index}` }, (site.known ?? []).map((value) => h("option", { value })));
      lists.append(known);
      const cell = (key, label, props) => h("input", {
        class: "input", type: "text", autocomplete: "off", spellcheck: "false", "aria-label": label, "aria-describedby": `${id}-sites-help ${id}-sites-error`,
        dataset: { site: key }, ...props,
      });
      const origin = h("span", { class: "destinations__origin" });
      const pathInput = cell("path", t("destinations.site.path"), { value: site.path ?? "" });
      const idInput = cell("blogId", t("destinations.site.blogId"), { value: String(site.blogId ?? ""), inputmode: "numeric" });
      const pathNote = h("span", { class: "field__help destinations__note" });
      const row = h("tr", { class: "destinations__site" },
        h("td", { class: "destinations__name", dir: "auto", text: site.name ?? "" }),
        h("td", {}, cell("language", t("destinations.site.language"), { value: site.language ?? "", maxlength: "12", list: languageList.id, autocapitalize: "off" })),
        h("td", {}, pathInput, pathNote),
        h("td", {}, idInput, origin),
        h("td", {}, cell("categories", t("destinations.site.categories"), { value: site.categories ?? "", dir: "auto", list: known.id })),
        h("td", {}, h("button", { type: "button", class: "btn btn--small", text: t("destinations.site.remove"), "aria-label": t("destinations.site.remove.label", { language: site.language || "…" }), onclick: () => {
          row.remove();
          known.remove();
        } })));
      row.detected = site.detected ?? null;
      row.site = { name: site.name ?? "", known: site.known ?? [] };
      // Détecté tant que ni le chemin ni l'identifiant n'ont été corrigés à la main, et que l'adresse est celle de la
      // détection ; le site principal est dit en toutes lettres.
      function describe() {
        const { sites } = readSites([{ language: "xx", path: pathInput.value, blogId: idInput.value, detected: detectionValid() ? row.detected : null }]);
        const kept = sites?.xx;
        clear(origin).append(kept?.detected ? badge("success", t("destinations.site.detected")) : "");
        pathNote.textContent = kept?.path === "" && (pathInput.value.trim() !== "" || idInput.value.trim() !== "") ? t("destinations.site.root") : "";
      }
      pathInput.addEventListener("input", describe);
      idInput.addEventListener("input", describe);
      row.describe = describe;
      describe();
      rows.append(row);
      return row;
    }
    /** Lignes à l'écran, telles que saisies ; chacune garde sa marque de détection, quelle que soit l'adresse. */
    const screenRows = () => [...rows.querySelectorAll("tr")].map((row) => ({
      ...Object.fromEntries(["language", "path", "blogId", "categories"].map((key) => [key, row.querySelector(`[data-site="${key}"]`).value])),
      detected: row.detected, ...row.site,
    }));
    /** Les mêmes, telles qu'elles valent pour l'adresse saisie : « détecté » seulement si la détection a été faite pour elle. */
    const currentRows = () => rowsForAddress(screenRows(), baseUrl.input.value, detectedFor);
    // L'adresse change : les pastilles suivent (retirées à une autre adresse, rétablies au retour).
    baseUrl.input.addEventListener("input", () => {
      for (const row of rows.querySelectorAll("tr")) row.describe();
    });
    const cellOf = (index, key) => rows.querySelectorAll("tr")[index]?.querySelector(`[data-site="${key}"]`) ?? null;

    for (const [language, site] of Object.entries(destination?.sites ?? {})) {
      addRow({ language, path: pathText(site.path), blogId: site.blogId, categories: siteCategoriesText(site.categories), detected: site.detected ? { path: site.path, blogId: site.blogId } : null });
    }

    const sitesTable = h("table", { class: "jobs destinations__sites" },
      h("caption", { class: "visually-hidden", text: t("destinations.sites") }),
      h("thead", {}, h("tr", {}, ["name", "language", "path", "blogId", "categories"].map((key) => h("th", { scope: "col", text: t(`destinations.site.${key}`) })),
        h("th", { scope: "col" }, h("span", { class: "visually-hidden", text: t("queue.col.actions") })))),
      rows);
    const message = h("p", { class: "prefs__message", role: "status", "aria-live": "polite" });
    const discoverMessage = h("p", { class: "prefs__message", role: "status", "aria-live": "polite" });
    const save = h("button", { type: "submit", class: "btn btn--primary", text: t("destinations.save"), dataset: { key: "destination-save" } });
    const discover = h("button", { type: "button", class: "btn", text: t("destinations.discover"), dataset: { key: "destination-discover" }, onclick: runDiscovery });
    const cancel = h("button", { type: "button", class: "btn", text: t("rerun.cancel"), onclick: () => {
      editing = null;
      load();
    } });
    const element = h("form", { class: "card prefs__card", novalidate: true, autocomplete: "off", dataset: { key: "destination-form" }, "aria-label": destination ? t("destinations.edit.label", { name: destination.name }) : t("destinations.add") },
      h("h3", { class: "card__title", text: destination ? t("destinations.edit.label", { name: destination.name }) : t("destinations.add") }),
      name.element, baseUrl.element, account.element, token.element,
      h("div", { class: "field" }, h("p", { class: "field__label", text: t("destinations.sites") }),
        h("p", { class: "field__help", text: t("destinations.discover.help") }),
        h("div", { class: "prefs__actions" }, discover), discoverMessage,
        h("div", { class: "group__scroll" }, sitesTable), siteErrors,
        h("div", { class: "prefs__actions" }, h("button", { type: "button", class: "btn btn--small", text: t("destinations.site.add"), dataset: { key: "destination-site-add" }, onclick: () => addRow().querySelector("input")?.focus() })),
        h("p", { class: "field__help", id: `${id}-sites-help`, text: t("destinations.sites.help") }),
        h("p", { class: "field__help", text: t("destinations.sites.help.blogId") })),
      lists,
      h("div", { class: "prefs__actions" }, save, cancel), message);

    /** Efface les marques d'erreur : chaque tentative repart de ce qui est à l'écran, jamais d'un refus précédent. */
    function clearErrors() {
      for (const item of Object.values(fields)) item.fail(null);
      for (const input of rows.querySelectorAll("[aria-invalid]")) input.removeAttribute("aria-invalid");
      clear(siteErrors).hidden = true;
      message.classList.remove("is-error");
      message.textContent = "";
    }
    /** Signale des erreurs sur des cases du tableau (`{ row, field, text }`) et place le focus sur la première. */
    function failSites(problems) {
      clear(siteErrors).append(...problems.map((problem) => h("li", { dir: "auto", text: problem.text })));
      siteErrors.hidden = problems.length === 0;
      for (const problem of problems) cellOf(problem.row, problem.field)?.setAttribute("aria-invalid", "true");
      const first = problems[0] && cellOf(problems[0].row, problems[0].field);
      first?.focus();
    }
    /** Refus du service : son message exact, à côté du champ qu'il nomme ; le formulaire reste modifiable. */
    function failService(error, into = message) {
      const text = serviceMessage(t, error);
      const where = fieldOfError(error, currentRows());
      const own = where && where.row === null ? { name, baseUrl, account, token }[where.field] : null;
      if (own) {
        own.fail(text);
        own.input.focus();
      } else if (where && where.row !== null && cellOf(where.row, where.field)) failSites([{ row: where.row, field: where.field, text }]);
      else {
        into.classList.add("is-error");
        into.textContent = text;
      }
    }

    async function runDiscovery() {
      clearErrors();
      discoverMessage.classList.remove("is-error");
      const typed = token.input.value.trim();
      const address = baseUrl.input.value.trim();
      const login = account.input.value.trim();
      // Le jeton enregistré vaut pour l'adresse et le compte enregistrés : s'ils ont changé à l'écran, il faut le saisir.
      const stored = destination?.token?.present && address === destination.baseUrl && login === destination.account;
      if (typed === "" && !stored) {
        token.fail(t(destination?.token?.present ? "destinations.discover.needToken.changed" : "destinations.discover.needToken"));
        token.input.focus();
        return;
      }
      discover.disabled = true;
      discoverMessage.textContent = t("destinations.discover.running");
      try {
        const found = typed !== "" ? await api.discoverSites({ baseUrl: address, account: login, token: typed }) : await api.discoverDestination(destination.id);
        if (destroyed) return;
        const sites = found.sites ?? [];
        if (sites.length === 0) discoverMessage.textContent = t("destinations.discover.none");
        else {
          // Fusion avec ce qui est à l'écran : rubriques saisies, lignes ajoutées à la main et sites que la détection
          // ne rend pas restent là (ces derniers sans la marque « détecté »), et le message le dit.
          const merged = mergeDiscovery(sites, screenRows());
          detectedFor = address;
          clear(rows);
          for (const site of merged.rows) addRow(site);
          const missing = merged.rows.filter((site) => site.detected && site.language === "").length;
          discoverMessage.textContent = [
            t("destinations.discover.found", { count: sites.length }),
            ...(missing > 0 ? [t("destinations.discover.chooseLanguage", { count: missing })] : []),
            ...(merged.kept > 0 ? [t("destinations.discover.kept", { count: merged.kept })] : []),
          ].join(" ");
          const empty = [...rows.querySelectorAll('[data-site="language"]')].find((input) => input.value === "");
          (empty ?? save).focus();
        }
      } catch (error) {
        if (destroyed) return;
        discoverMessage.textContent = "";
        failService(error, discoverMessage);
      } finally {
        discover.disabled = false;
      }
    }

    element.addEventListener("submit", async (event) => {
      event.preventDefault();
      clearErrors();
      const typed = currentRows();
      const read = readSites(typed);
      if (read.errors.length > 0) {
        failSites(read.errors.map((error) => ({ ...error, text: t(`destinations.error.${error.code}`, { row: error.row + 1, language: typed[error.row].language.trim() || "…" }) })));
        return;
      }
      const body = { name: name.input.value.trim(), baseUrl: baseUrl.input.value.trim(), account: account.input.value.trim(), sites: read.sites };
      const secret = token.input.value.trim();
      save.disabled = true;
      try {
        let saved;
        if (destination) {
          try {
            saved = await api.updateDestination(destination.id, body);
          } catch (error) {
            // Des articles publiés sont rattachés à l'ancienne adresse : le changement se confirme, en oubliant ces liens.
            if (error?.code !== "destination_in_use") throw error;
            if (!window.confirm(`${serviceMessage(t, error)}\n\n${t("destinations.moveForget", { count: error.details?.publications ?? 0 })}`)) throw error;
            saved = await api.updateDestination(destination.id, body, true);
          }
          // Adresse ou compte modifiés : le service a effacé le jeton, qui avait été saisi pour l'ancien site.
          tokenCleared = saved?.tokenCleared && secret === "" ? destination.id : null;
        } else saved = await api.createDestination(body);
        // Le jeton saisi dans le formulaire est enregistré avec la destination ; un refus est dit, la destination reste.
        if (secret !== "" && saved?.id !== undefined) {
          try {
            await api.saveDestinationToken(saved.id, secret);
          } catch (error) {
            ctx.toast(`${t("destinations.form.token.failed")} ${serviceMessage(t, error)}`, "error");
          }
        }
        if (destroyed) return;
        editing = null;
        await load();
        headingElement.focus();
      } catch (error) {
        if (destroyed) return;
        failService(error);
      } finally {
        // Quoi qu'il arrive, le bouton redevient actif : un second enregistrement, corrigé, part sans recharger la page.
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
    const tokenInput = h("input", { id: dom("token"), class: "input", type: "password", autocomplete: "new-password", spellcheck: "false", autocapitalize: "off", "aria-describedby": dom("token-note") });
    const saveToken = h("button", { type: "submit", class: "btn btn--primary", text: t("destinations.token.save"), disabled: true });
    const deleteToken = h("button", { type: "button", class: "btn btn--danger", text: t("destinations.token.delete"), hidden: true });
    const tokenMessage = h("p", { class: "prefs__message", role: "status", "aria-live": "polite" });
    const tokenForm = h("form", { class: "prefs__key", autocomplete: "off", novalidate: true },
      h("div", { class: "field" },
        h("div", { class: "field__head" }, h("label", { for: dom("token"), class: "field__label", text: t("destinations.token") })),
        tokenInput, h("p", { class: "field__help", id: dom("token-note"), text: t("destinations.token.help") })),
      h("div", { class: "prefs__actions" }, saveToken, deleteToken), tokenMessage);
    const testReason = h("span", { class: "field__help", id: dom("test-reason"), dataset: { key: `destination-test-reason-${destination.id}` } });
    const testButton = h("button", { type: "button", class: "btn", text: t("settings.test"), "aria-describedby": dom("test-reason"), dataset: { key: `destination-test-${destination.id}` } });
    const testResult = h("div", { class: "prefs__result", role: "status", "aria-live": "polite" });

    const sites = Object.entries(destination.sites);
    const element = h("section", { class: "card prefs__card", "aria-labelledby": dom("title") },
      h("h3", { id: dom("title"), class: "card__title prefs__title" }, h("span", { text: destination.name, dir: "auto" }), badge("accent", t("picker.remote"))),
      h("p", { class: "field__help", dir: "auto", text: `${destination.baseUrl} · ${t("destinations.account")} : ${destination.account}` }),
      // Exactement ce qui est enregistré : langue, chemin, identifiant et d'où il vient, rubriques propres au site.
      sites.length > 0
        ? h("ul", { class: "prefs__models", dataset: { key: `destination-sites-${destination.id}` } }, sites.map(([language, site]) => h("li", { class: "prefs__model" },
          h("span", { class: "prefs__model-id", text: language }),
          h("span", { class: "prefs__model-facts", dir: "auto", text: [
            shownPath(site.path), t("destinations.site.blog", { id: site.blogId }), t(site.detected ? "destinations.site.detected" : "destinations.site.typed"), siteCategoriesText(site.categories),
          ].filter(Boolean).join(" · ") }))))
        : h("p", { class: "field__help", text: t("destinations.sites.none") }),
      destination.publications > 0 ? h("p", { class: "field__help", text: t("destinations.publications", { count: destination.publications }) }) : null,
      tokenCleared === destination.id ? h("p", { class: "notice notice--warning", role: "status", dataset: { key: `destination-token-cleared-${destination.id}` }, text: t("destinations.token.cleared") }) : null,
      h("div", { class: "prefs__keybox" }, status, tokenForm),
      h("div", { class: "prefs__actions" }, testButton, testReason,
        h("button", { type: "button", class: "btn", text: t("destinations.edit"), "aria-label": t("destinations.edit.label", { name: destination.name }), dataset: { key: `destination-edit-${destination.id}` }, onclick: () => {
          editing = destination.id;
          load();
        } }),
        h("button", { type: "button", class: "btn btn--danger", text: t("settings.presets.delete"), "aria-label": t("destinations.delete.label", { name: destination.name }), onclick: remove })),
      testResult);

    let testing = false;
    /** Le test porte sur ce qui est enregistré : grisé, avec sa raison, tant qu'un jeton saisi ne l'est pas ou qu'il n'y en a aucun. */
    function renderTest() {
      const token = destination.token ?? { present: false };
      const { enabled, reason } = testAvailability({ tokenStored: token.present === true, tokenTyped: tokenInput.value.trim() !== "", unreadable: token.unreadable === true });
      testButton.disabled = testing || !enabled;
      testReason.textContent = reason === null ? "" : t(`destinations.test.disabled.${reason}`);
    }

    function renderToken() {
      const token = destination.token ?? { present: false };
      const state = !token.present ? "none" : token.unreadable ? "unreadable" : "stored";
      const date = token.updatedAt ? formatDateTime(token.updatedAt, locale) : "";
      clear(status).append(badge({ none: "neutral", stored: "success", unreadable: "danger" }[state], t(`destinations.token.state.${state}`)),
        h("div", { class: "prefs__key-lines" }, h("p", { text: t(`destinations.token.${state}`, { date }) })));
      deleteToken.hidden = !token.present;
      renderTest();
    }

    tokenInput.addEventListener("input", () => {
      saveToken.disabled = tokenInput.value.trim() === "";
      tokenMessage.textContent = "";
      renderTest();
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
        tokenMessage.textContent = serviceMessage(t, error);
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
      testing = true;
      renderTest();
      clear(testResult).append(h("p", { class: "field__help", text: t("settings.test.running") }));
      let content;
      try {
        const result = await api.testDestination(destination.id);
        // Chaque site est nommé par sa langue et son chemin : un chemin qui ne répond pas se reconnaît.
        const lines = (result.sites ?? []).map((site) => h("li", { dir: "auto", text: [
          site.language ? `${site.language} (${shownPath(site.path ?? "")})` : t("destinations.site.main"),
          [site.ok ? (site.roles.length > 0 ? t("destinations.test.roles", { roles: site.roles.join(", ") }) : t("destinations.test.noRole")) : site.message ?? site.code,
            site.detected ? t("destinations.test.blog.detected") : null,
            // Correspondance chemin ↔ identifiant de site : prouvée, non vérifiée ou contradictoire.
            site.blog && !(site.detected && site.blog === "unverified") ? t(`destinations.test.blog.${site.blog}`) : null].filter(Boolean).join(" · "),
        ].join(" : ") }));
        const allDetected = (result.sites ?? []).length > 0 && result.sites.every((site) => site.detected || site.blog === "verified");
        content = h("div", { class: `notice ${result.ok ? "notice--success" : "notice--error"}` },
          h("p", { class: "notice__title", text: result.ok ? t("destinations.test.ok", { account: result.account ?? destination.account }) : t("destinations.test.failed") }),
          result.message ? h("p", { text: result.message }) : null,
          lines.length > 0 ? h("ul", {}, lines) : null,
          result.blogIds && result.blogIds !== "verified" && !(allDetected && result.blogIds === "unverified") ? h("p", { dataset: { key: "destination-test-blogs" }, text: t(`destinations.test.blogIds.${result.blogIds}`) }) : null);
      } catch (error) {
        content = h("p", { class: "notice notice--error", text: serviceMessage(t, error) });
      }
      if (destroyed) return;
      clear(testResult).append(content);
      testing = false;
      renderTest();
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
      const [destinations, profiles] = await Promise.all([api.destinations(), ctx.profiles?.().catch(() => []) ?? []]);
      if (destroyed) return;
      // Le service rend les langues d'un gabarit en liste ; un gabarit complet les porte en clés.
      languages = [...new Set((profiles ?? []).flatMap((profile) => {
        const declared = profile.publish?.languages ?? [];
        return Array.isArray(declared) ? declared : Object.keys(declared);
      }).filter((language) => typeof language === "string"))];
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
