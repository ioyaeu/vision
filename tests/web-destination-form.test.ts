// Formulaire d'une destination : lecture du tableau des sites, chemins, erreurs du service, test de connexion.
// Logique sans document ni réseau ; données fictives.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { fieldOfError, normalizePath, readSites, rowsFromDiscovery, serviceMessage, testAvailability } from "../web/assets/js/lib/destination-form.js";

const row = (language = "", path = "", blogId = "", categories = "", extra = {}) => ({ language, path, blogId, categories, ...extra });

describe("chemin d'un site", () => {
  test("vide et « / » désignent le site principal ; un chemin commence par « / », sans « .. » ni hôte", () => {
    for (const text of ["", "/", " / ", "//", "  "]) assert.deepEqual(normalizePath(text), { ok: true, path: "" }, JSON.stringify(text));
    assert.deepEqual(normalizePath("/ru/"), { ok: true, path: "/ru" });
    assert.deepEqual(normalizePath(" /en "), { ok: true, path: "/en" });
    assert.deepEqual(normalizePath("/a/b"), { ok: true, path: "/a/b" });
    for (const text of ["ru", "/ru/../x", "/..", "https://exemple.test/ru", "//exemple.test", "/ru?x=1", "/r u", "/ru#a"]) assert.equal(normalizePath(text).ok, false, text);
  });
});

describe("lecture du tableau des sites", () => {
  test("aucune saisie n'est jetée en silence : une ligne à moitié remplie bloque, seule une ligne entièrement vide est ignorée", () => {
    const read = readSites([row("fr", "/", "1"), row(), row("RU", "/ru", "2", "Приказы > 1928"), row("  ", "", " ")]);
    assert.deepEqual(read.errors, []);
    assert.deepEqual(read.sites, { fr: { path: "", blogId: 1 }, ru: { path: "/ru", blogId: 2, categories: [{ name: "1928", parent: "Приказы" }] } });
    // La ligne dont la langue manque (le cas vécu : chemin et identifiant saisis, langue laissée vide).
    assert.deepEqual(readSites([row("", "/ru", "2"), row("fr", "", "1")]).errors, [{ row: 0, field: "language", code: "language_missing" }]);
    assert.deepEqual(readSites([row("fr", "/fr", "")]).errors, [{ row: 0, field: "blogId", code: "blogId_missing" }]);
    assert.deepEqual(readSites([row("fr", "", "0")]).errors, [{ row: 0, field: "blogId", code: "blogId_invalid" }]);
    assert.deepEqual(readSites([row("fr", "", "1.5")]).errors, [{ row: 0, field: "blogId", code: "blogId_invalid" }]);
    assert.deepEqual(readSites([row("français", "", "1")]).errors, [{ row: 0, field: "language", code: "language_invalid" }]);
    assert.deepEqual(readSites([row("fr", "fr", "1")]).errors, [{ row: 0, field: "path", code: "path_invalid" }]);
    // Une ligne où seules des rubriques sont saisies n'est pas vide.
    assert.deepEqual(readSites([row("", "", "", "Prikazy")]).errors.map((error: { field: string }) => error.field), ["language", "blogId"]);
    assert.equal(readSites([row("", "/ru", "2")]).sites, null, "rien n'est envoyé tant qu'une ligne est en erreur");
  });

  test("deux lignes de même langue : erreur sur la seconde ; identifiant ou chemin partagé par deux langues : erreur", () => {
    assert.deepEqual(readSites([row("fr", "", "1"), row("FR", "/fr", "4")]).errors, [{ row: 1, field: "language", code: "language_duplicate" }]);
    assert.deepEqual(readSites([row("fr", "", "1"), row("en", "/en", "1")]).errors, [{ row: 1, field: "blogId", code: "blogId_duplicate" }]);
    assert.deepEqual(readSites([row("fr", "/", "1"), row("en", "", "3")]).errors, [{ row: 1, field: "path", code: "path_duplicate" }]);
  });

  test("identifiant détecté : gardé tel tant que chemin et identifiant n'ont pas été corrigés à la main", () => {
    const detected = { path: "/ru", blogId: 2 };
    assert.deepEqual(readSites([row("ru", "/ru", "2", "", { detected })]).sites, { ru: { path: "/ru", blogId: 2, detected: true } });
    assert.deepEqual(readSites([row("ru", "/ru", "5", "", { detected })]).sites, { ru: { path: "/ru", blogId: 5 } });
    assert.deepEqual(readSites([row("ru", "/rus", "2", "", { detected })]).sites, { ru: { path: "/rus", blogId: 2 } });
  });

  test("proposition de la détection : une ligne par site, la langue lue ou à choisir, les identifiants marqués détectés", () => {
    const rows = rowsFromDiscovery([{ language: "fr", path: "", blogId: 1, name: "Principal", categories: [] }, { language: null, path: "/ru", blogId: 2, name: "Русский", categories: [{ name: "Приказы" }] }],
      { ru: { path: "/ru", blogId: 2, categories: [{ name: "1928", parent: "Приказы" }] }, de: { path: "/de", blogId: 7 } });
    assert.deepEqual(rows, [
      { language: "fr", path: "/", blogId: "1", categories: "", name: "Principal", detected: { path: "", blogId: 1 }, known: [] },
      // Langue non lue sur le site : celle déjà enregistrée pour ce site est reprise, avec ses rubriques.
      { language: "ru", path: "/ru", blogId: "2", categories: "Приказы > 1928", name: "Русский", detected: { path: "/ru", blogId: 2 }, known: ["Приказы"] },
    ]);
    assert.equal(rowsFromDiscovery([{ language: null, path: "/x", blogId: 4, name: "", categories: [] }], {})[0].language, "");
  });
});

describe("erreurs du service et test de connexion", () => {
  test("le message exact du service est montré, et placé sur le champ qu'il nomme", () => {
    const refused = { code: "invalid_request", message: "Site « fr » : Chemin de site refusé.", details: { language: "fr", field: "path" } };
    const t = Object.assign((key: string) => `[${key}]`, { has: () => true });
    assert.equal(serviceMessage(t, refused), "Site « fr » : Chemin de site refusé.");
    assert.equal(serviceMessage(t, { code: "network", message: "" }), "[error.network]");
    assert.deepEqual(fieldOfError(refused, [row("en", "/en", "3"), row("FR ", "/x", "1")]), { row: 1, field: "path" });
    assert.deepEqual(fieldOfError({ details: { field: "baseUrl" } }, []), { row: null, field: "baseUrl" });
    assert.deepEqual(fieldOfError({ details: { field: "token" } }, []), { row: null, field: "token" });
    assert.equal(fieldOfError({ code: "network" }, []), null);
    assert.equal(fieldOfError({ details: { language: "de", field: "path" } }, [row("fr", "", "1")]), null);
  });

  test("tester la connexion : seulement sur l'état enregistré, avec la raison quand c'est impossible", () => {
    assert.deepEqual(testAvailability({ tokenStored: true, tokenTyped: false }), { enabled: true, reason: null });
    assert.deepEqual(testAvailability({ tokenStored: true, tokenTyped: true }), { enabled: false, reason: "unsaved" });
    assert.deepEqual(testAvailability({ tokenStored: false, tokenTyped: true }), { enabled: false, reason: "unsaved" });
    assert.deepEqual(testAvailability({ tokenStored: false, tokenTyped: false }), { enabled: false, reason: "no_token" });
    assert.deepEqual(testAvailability({ tokenStored: true, tokenTyped: false, unreadable: true }), { enabled: false, reason: "no_token" });
  });
});

describe("textes d'exemple", () => {
  test("aucun champ du tableau des sites ne porte de texte d'exemple", () => {
    const source = readFileSync(join(import.meta.dirname, "..", "web", "assets", "js", "destinations.js"), "utf8");
    assert.equal(source.includes("placeholder"), false, "un texte d'exemple dans une case se lit comme une valeur : l'exemple va dans l'aide");
  });
});
