// Formulaire d'une destination : lecture du tableau des sites par langue, sans document ni réseau.
// Règle : aucune saisie n'est jetée en silence. Une ligne dont un champ est rempli mais à laquelle il
// manque la langue, le chemin ou l'identifiant bloque l'enregistrement et nomme le champ en cause ;
// seule une ligne entièrement vide est ignorée.
import { errorMessage } from "./messages.js";
import { parseSiteCategories, siteCategoriesText } from "./publication.js";

const LANGUAGE = /^[a-z]{2,3}(-[A-Za-z0-9]{2,8})?$/;
const SITE_PATH = /^(\/[A-Za-z0-9_~-][A-Za-z0-9._~-]*)*$/;

/**
 * Chemin d'un site sous l'adresse de la destination. Vide ou « / » : le site principal (chemin « »).
 * Sinon il commence par « / », sans « .. », sans hôte ni requête.
 */
export function normalizePath(text) {
  const path = String(text ?? "").trim().replace(/\/+$/, "");
  if (!SITE_PATH.test(path) || path.split("/").some((part) => part === "." || part === "..")) return { ok: false, path: "" };
  return { ok: true, path };
}

/** Ce qu'une case Chemin affiche pour un chemin enregistré : « / » pour le site principal. */
export const pathText = (path) => (path === "" || path === undefined || path === null ? "/" : String(path));

const blank = (value) => String(value ?? "").trim() === "";

/**
 * Lit les lignes du tableau (`{ language, path, blogId, categories, detected? }`, telles que saisies).
 * Rend `sites` (null s'il y a une erreur : rien n'est envoyé) et `errors`, dans l'ordre des lignes :
 * `{ row, field, code }`. `detected` (`{ path, blogId }` proposés par la détection) n'est gardé que si
 * ni le chemin ni l'identifiant n'ont été corrigés depuis.
 */
export function readSites(rows) {
  const errors = [];
  const sites = {};
  const seen = { language: new Set(), path: new Set(), blogId: new Set() };
  (Array.isArray(rows) ? rows : []).forEach((row, index) => {
    if (blank(row.language) && blank(row.path) && blank(row.blogId) && blank(row.categories)) return;
    const fail = (field, code) => errors.push({ row: index, field, code });
    const language = String(row.language ?? "").trim().toLowerCase();
    if (language === "") fail("language", "language_missing");
    else if (!LANGUAGE.test(language)) fail("language", "language_invalid");
    else if (seen.language.has(language)) fail("language", "language_duplicate");
    const path = normalizePath(row.path);
    if (!path.ok) fail("path", "path_invalid");
    else if (seen.path.has(path.path)) fail("path", "path_duplicate");
    const id = String(row.blogId ?? "").trim();
    const blogId = /^\d{1,15}$/.test(id) ? Number(id) : Number.NaN;
    if (id === "") fail("blogId", "blogId_missing");
    else if (!Number.isSafeInteger(blogId) || blogId < 1) fail("blogId", "blogId_invalid");
    else if (seen.blogId.has(blogId)) fail("blogId", "blogId_duplicate");
    seen.language.add(language);
    if (path.ok) seen.path.add(path.path);
    seen.blogId.add(blogId);
    const categories = parseSiteCategories(row.categories);
    const detected = row.detected && row.detected.path === path.path && row.detected.blogId === blogId;
    sites[language] = { path: path.path, blogId, ...(categories.length > 0 && { categories }), ...(detected && { detected: true }) };
  });
  return { sites: errors.length > 0 ? null : sites, errors };
}

/**
 * Fusionne la proposition de la détection (`sites` : `{ language, path, blogId, name, categories }`) avec
 * les lignes à l'écran (`rows`, telles que saisies) : rien de saisi ne disparaît. Une ligne détectée
 * reprend la langue et les rubriques déjà saisies de la ligne à l'écran qui lui correspond (même langue,
 * sinon même chemin et même identifiant) ; une ligne à l'écran ne sert qu'à un seul site. Celles que la
 * détection ne rend pas suivent, telles quelles et non détectées (`kept` les compte) ; seules les lignes
 * entièrement vides sont écartées. `known` : rubriques existantes du site, proposées dans une liste.
 */
export function mergeDiscovery(sites, rows) {
  const found = Array.isArray(sites) ? sites : [];
  const screen = (Array.isArray(rows) ? rows : []).filter((row) => !(blank(row.language) && blank(row.path) && blank(row.blogId) && blank(row.categories)));
  const languageOf = (row) => String(row.language ?? "").trim().toLowerCase();
  const sameSite = (row, site) => {
    const path = normalizePath(row.path);
    return path.ok && path.path === site.path && String(row.blogId ?? "").trim() === String(site.blogId);
  };
  // La langue d'abord, pour tous les sites ; puis, pour ceux qui restent, le chemin et l'identifiant.
  const matches = new Map();
  const used = new Set();
  const pair = (test) => {
    for (const site of found) {
      if (matches.has(site)) continue;
      const row = screen.find((candidate) => !used.has(candidate) && test(candidate, site));
      if (!row) continue;
      matches.set(site, row);
      used.add(row);
    }
  };
  pair((row, site) => typeof site.language === "string" && site.language !== "" && languageOf(row) === site.language.toLowerCase());
  pair(sameSite);
  const detected = found.map((site) => {
    const match = matches.get(site);
    return {
      language: match && !blank(match.language) ? match.language : site.language ?? "",
      path: pathText(site.path), blogId: String(site.blogId), categories: match ? String(match.categories ?? "") : "",
      name: typeof site.name === "string" ? site.name : "",
      detected: { path: site.path, blogId: site.blogId },
      known: (Array.isArray(site.categories) ? site.categories : []).map((category) => siteCategoriesText([category])).filter(Boolean),
    };
  });
  const kept = screen.filter((row) => !used.has(row)).map((row) => ({
    language: String(row.language ?? ""), path: String(row.path ?? ""), blogId: String(row.blogId ?? ""), categories: String(row.categories ?? ""),
    name: typeof row.name === "string" ? row.name : "", detected: null, known: Array.isArray(row.known) ? row.known : [],
  }));
  return { rows: [...detected, ...kept], kept: kept.length };
}

/** Adresse d'un réseau réduite à ce qui le désigne (origine et chemin, sans barre finale) ; null si elle ne se lit pas. */
function networkOf(address) {
  try {
    const url = new URL(String(address ?? "").trim());
    return `${url.origin}${url.pathname.replace(/\/+$/, "")}`;
  } catch {
    return null;
  }
}

/**
 * La détection faite pour l'adresse `detectedFor` (celle enregistrée de la destination, ou celle de la
 * dernière détection de l'écran ; null : aucune) vaut-elle encore pour l'adresse saisie ? Non dès que
 * l'origine (schéma, hôte, port) ou le chemin du réseau diffèrent : chemins et identifiants détectés y
 * désigneraient d'autres sites.
 */
export function detectionHolds(typed, detectedFor) {
  const network = networkOf(typed);
  return network !== null && network === networkOf(detectedFor);
}

/**
 * Lignes telles qu'elles valent pour l'adresse saisie : sans leur marque « détecté » si la détection a été
 * faite pour une autre adresse. Les lignes reçues ne sont pas modifiées : revenir à l'adresse les rétablit.
 */
export function rowsForAddress(rows, typed, detectedFor) {
  return detectionHolds(typed, detectedFor) ? rows : rows.map((row) => ({ ...row, detected: null }));
}

/** Message d'un refus du service : son texte exact s'il en donne un (il nomme le champ), sinon le message du catalogue. */
export function serviceMessage(t, error) {
  return typeof error?.message === "string" && error.message.trim() !== "" ? error.message : errorMessage(t, error);
}

/**
 * Champ que désigne un refus du service (`details.field`, `details.language`) : `{ row, field }`, `row` nul
 * pour un champ de la destination elle-même ; null si l'erreur ne nomme rien, ou une langue absente du tableau.
 */
export function fieldOfError(error, rows) {
  const { field, language } = error?.details ?? {};
  if (typeof field !== "string") return null;
  if (typeof language !== "string") return { row: null, field };
  const index = (Array.isArray(rows) ? rows : []).findIndex((row) => String(row.language ?? "").trim().toLowerCase() === language.toLowerCase());
  return index === -1 ? null : { row: index, field };
}

/**
 * « Tester la connexion » porte toujours sur ce qui est enregistré : désactivé tant qu'un jeton saisi ne
 * l'est pas (`unsaved`) ou qu'aucun jeton lisible n'est enregistré (`no_token`), avec la raison à afficher.
 */
export function testAvailability({ tokenStored, tokenTyped, unreadable = false }) {
  if (tokenTyped) return { enabled: false, reason: "unsaved" };
  if (!tokenStored || unreadable) return { enabled: false, reason: "no_token" };
  return { enabled: true, reason: null };
}
