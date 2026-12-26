// Point d'entrée : langue, thème, barre de navigation et routes par fragment.
import { api } from "./api.js";
import { clear, h, storage } from "./dom.js";
import { createTranslator, pickLocale, SUPPORTED } from "./lib/messages.js";
import * as documentScreen from "./screens/document.js";
import * as glossary from "./screens/glossary.js";
import * as queue from "./screens/queue.js";
import * as review from "./screens/review.js";
import * as settings from "./screens/settings.js";
import * as submit from "./screens/submit.js";

const HOME = "#/travaux";
const THEMES = ["system", "light", "dark"];
const app = document.getElementById("app");
const toasts = document.getElementById("toasts");

let catalogs = {};
let t = createTranslator({}, "fr");
let current = { hash: null, screen: null };
const cache = {};

async function loadCatalogs() {
  const entries = await Promise.all(SUPPORTED.map(async (locale) => {
    const response = await fetch(new URL(`assets/locales/${locale}.json`, document.baseURI), { cache: "no-cache" });
    if (!response.ok) throw new Error(`${locale}.json : ${response.status}`);
    return [locale, await response.json()];
  }));
  catalogs = Object.fromEntries(entries);
}

function toast(message, kind = "info") {
  const item = h("p", { class: `toast toast--${kind}`, text: message });
  toasts.append(item);
  setTimeout(() => item.remove(), 6000);
}

const context = {
  api,
  get t() {
    return t;
  },
  get locale() {
    return t.locale;
  },
  toast,
  navigate(hash) {
    if (location.hash === hash) route(true);
    else location.hash = hash;
  },
  /** Met à jour l'adresse (filtre, recherche) sans changer d'écran. */
  replaceHash(hash) {
    history.replaceState(null, "", hash);
    current.hash = hash;
  },
  setTitle(text) {
    document.title = text ? `${text} · Vision` : "Vision";
  },
  profiles: () => (cache.profiles ??= api.profiles().catch((error) => {
    delete cache.profiles;
    throw error;
  })),
  providers: () => (cache.providers ??= api.providers().catch((error) => {
    delete cache.providers;
    throw error;
  })),
};

function parse(hash) {
  const [path, search = ""] = hash.replace(/^#\/?/, "").split("?", 2);
  return { parts: path.split("/").filter(Boolean).map(decodeURIComponent), query: new URLSearchParams(search) };
}

function screenFor({ parts }) {
  if (parts[0] === "travaux" && parts.length === 1) return queue;
  if (parts[0] === "travaux" && parts.length === 2 && /^[1-9]\d{0,14}$/.test(parts[1])) return review;
  // Écran d'un document : ses pages, ses blocs (« /blocs ») et sa publication (« /publication »), en onglets.
  if (parts[0] === "documents" && /^[1-9]\d{0,14}$/.test(parts[1] ?? "") && (parts.length === 2 || (parts.length === 3 && ["blocs", "publication"].includes(parts[2])))) return documentScreen;
  if (parts[0] === "soumettre" && parts.length === 1) return submit;
  if (parts[0] === "reglages" && parts.length === 1) return settings;
  // Glossaire d'un profil : atteint depuis les réglages et depuis les blocs d'un document.
  if (parts[0] === "reglages" && parts[1] === "glossaire" && parts.length === 3 && parts[2] !== "") return glossary;
  return null;
}

function route(force = false) {
  const hash = location.hash || HOME;
  if (!force && hash === current.hash) return;
  let target;
  try {
    target = parse(hash);
  } catch {
    target = { parts: [], query: new URLSearchParams() };
  }
  const screen = screenFor(target);
  if (!screen) {
    location.replace(HOME);
    return;
  }
  if (!force && current.screen?.canLeave && !current.screen.canLeave() && !window.confirm(t("review.leave"))) {
    history.replaceState(null, "", current.hash);
    return;
  }
  const replaced = current.screen !== null;
  current.screen?.destroy?.();
  clear(app);
  current = { hash, screen: null };
  for (const link of document.querySelectorAll("[data-route]")) {
    // Les blocs d'un document s'ouvrent depuis la file : c'est elle qui reste marquée.
    if (link.dataset.route === (target.parts[0] === "documents" ? "travaux" : target.parts[0])) link.setAttribute("aria-current", "page");
    else link.removeAttribute("aria-current");
  }
  window.scrollTo(0, 0);
  current.screen = screen.mount(app, context, target);
  // L'élément qui portait le focus a disparu avec l'écran quitté (bouton d'une page supprimée) :
  // il revient au titre du nouvel écran plutôt que de se perdre en haut du document.
  if (replaced && document.activeElement === document.body) {
    (app.querySelector('h1[tabindex="-1"]') ?? app).focus({ preventScroll: true });
  }
}

function applyStaticTexts() {
  document.documentElement.lang = t.locale;
  for (const element of document.querySelectorAll("[data-i18n]")) element.textContent = t(element.dataset.i18n);
  for (const element of document.querySelectorAll("[data-i18n-aria-label]")) {
    element.setAttribute("aria-label", t(element.dataset.i18nAriaLabel));
  }
}

function fillSelect(select, values, labelOf, selected) {
  clear(select);
  for (const value of values) select.append(h("option", { value, text: labelOf(value), selected: value === selected }));
}

function setupSettings() {
  const localeSelect = document.getElementById("locale-select");
  const themeSelect = document.getElementById("theme-select");
  const storedTheme = storage.get("vision.theme");
  let theme = THEMES.includes(storedTheme) ? storedTheme : "system";

  const render = () => {
    applyStaticTexts();
    fillSelect(localeSelect, SUPPORTED, (locale) => t(`lang.${locale}`), t.locale);
    fillSelect(themeSelect, THEMES, (value) => t(`theme.${value}`), theme);
  };
  render();

  localeSelect.addEventListener("change", () => {
    if (current.screen?.canLeave && !current.screen.canLeave() && !window.confirm(t("review.leave"))) {
      localeSelect.value = t.locale;
      return;
    }
    storage.set("vision.locale", localeSelect.value);
    t = createTranslator(catalogs, localeSelect.value);
    render();
    route(true);
  });
  themeSelect.addEventListener("change", () => {
    theme = themeSelect.value;
    storage.set("vision.theme", theme);
    if (theme === "system") delete document.documentElement.dataset.theme;
    else document.documentElement.dataset.theme = theme;
  });
}

async function start() {
  try {
    await loadCatalogs();
  } catch (error) {
    // Sans catalogue, aucun texte n'est disponible : on montre l'erreur brute.
    app.append(h("p", { class: "notice notice--error", role: "alert", text: String(error?.message ?? error) }));
    return;
  }
  t = createTranslator(catalogs, pickLocale(storage.get("vision.locale"), navigator.languages ?? [navigator.language]));
  setupSettings();
  document.getElementById("skip-link").addEventListener("click", (event) => {
    event.preventDefault();
    app.focus();
  });
  window.addEventListener("hashchange", () => route());
  window.addEventListener("beforeunload", (event) => {
    if (current.screen?.canLeave && !current.screen.canLeave()) event.preventDefault();
  });
  route();
}

start();
