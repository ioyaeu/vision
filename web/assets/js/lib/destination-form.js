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
 * Lignes proposées par la détection (`sites` : `{ language, path, blogId, name, categories }`). Un site
 * dont la langue n'a pas pu être lue reprend celle déjà enregistrée pour lui (`current`), sinon elle reste
 * à choisir. `known` : rubriques existantes du site, proposées dans une liste.
 */
export function rowsFromDiscovery(sites, current) {
  const stored = Object.entries(current ?? {});
  return (Array.isArray(sites) ? sites : []).map((site) => {
    const match = stored.find(([language, known]) => (site.language ? language === site.language : known.path === site.path && known.blogId === site.blogId));
    return {
      language: site.language ?? match?.[0] ?? "",
      path: pathText(site.path), blogId: String(site.blogId), categories: siteCategoriesText(match?.[1]?.categories),
      name: typeof site.name === "string" ? site.name : "",
      detected: { path: site.path, blogId: site.blogId },
      known: (Array.isArray(site.categories) ? site.categories : []).map((category) => siteCategoriesText([category])).filter(Boolean),
    };
  });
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
