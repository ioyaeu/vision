// Formulaire d'une destination : lecture du tableau des sites, chemins, erreurs du service, test de connexion.
// Logique sans document ni réseau ; données fictives.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { detectionHolds, fieldOfError, mergeDiscovery, normalizePath, readSites, rowsForAddress, serviceMessage, testAvailability } from "../web/assets/js/lib/destination-form.js";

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
    const merged = mergeDiscovery([{ language: "fr", path: "", blogId: 1, name: "Principal", categories: [] }, { language: null, path: "/ru", blogId: 2, name: "Русский", categories: [{ name: "Приказы" }] }],
      [row("ru", "/ru", "2", "Приказы > 1928")]);
    assert.deepEqual(merged, { kept: 0, rows: [
      { language: "fr", path: "/", blogId: "1", categories: "", name: "Principal", detected: { path: "", blogId: 1 }, known: [] },
      // Langue non lue sur le site : celle déjà à l'écran pour ce site (même chemin, même identifiant) est reprise, avec ses rubriques.
      { language: "ru", path: "/ru", blogId: "2", categories: "Приказы > 1928", name: "Русский", detected: { path: "/ru", blogId: 2 }, known: ["Приказы"] },
    ] });
    assert.equal(mergeDiscovery([{ language: null, path: "/x", blogId: 4, name: "", categories: [] }], []).rows[0].language, "");
    assert.deepEqual(mergeDiscovery(null, undefined), { rows: [], kept: 0 });
  });

  test("la détection fusionne avec les lignes à l'écran : rien de saisi ne disparaît", () => {
    const found = [{ language: "fr", path: "", blogId: 1, name: "Principal", categories: [] }, { language: "ru", path: "/ru", blogId: 2, name: "Русский", categories: [] }, { language: null, path: "/en", blogId: 3, name: "English", categories: [] }];
    const screen = [
      // Rubriques saisies, pas encore enregistrées ; chemin et identifiant faux : la détection les corrige, les rubriques restent.
      row(" FR ", "/fr", "9", "Prikazy"),
      // Même chemin et même identifiant qu'un site dont la langue n'a pas été lue : la langue saisie est reprise.
      row("en-GB", "/en/", "3", "Orders"),
      // Ligne ajoutée à la main, ou site enregistré, que la détection ne rend pas : conservée telle quelle, non détectée.
      row("de", "/de", "7", "Befehle", { detected: { path: "/de", blogId: 7 }, name: "Deutsch", known: ["Befehle"] }),
      row("", "/it", "", ""),
      row(), row("  ", " ", "", " "),
    ];
    const merged = mergeDiscovery(found, screen);
    assert.equal(merged.kept, 2);
    assert.deepEqual(merged.rows.map((line: any) => [line.language, line.path, line.blogId, line.categories, line.detected, line.name]), [
      [" FR ", "/", "1", "Prikazy", { path: "", blogId: 1 }, "Principal"],
      ["ru", "/ru", "2", "", { path: "/ru", blogId: 2 }, "Русский"],
      ["en-GB", "/en", "3", "Orders", { path: "/en", blogId: 3 }, "English"],
      ["de", "/de", "7", "Befehle", null, "Deutsch"],
      ["", "/it", "", "", null, ""],
    ]);
    assert.deepEqual(merged.rows[3].known, ["Befehle"]);
    // Une ligne à l'écran ne sert qu'à un seul site détecté : la langue d'abord, sinon le chemin et l'identifiant.
    const twice = mergeDiscovery([{ language: "fr", path: "", blogId: 1, name: "", categories: [] }, { language: null, path: "/b", blogId: 5, name: "", categories: [] }],
      [row("de", "/b", "5", "B"), row("fr", "/b2", "6", "A")]);
    assert.deepEqual(twice.rows.map((line: any) => [line.language, line.path, line.blogId, line.categories]), [["fr", "/", "1", "A"], ["de", "/b", "5", "B"]]);
    assert.equal(twice.kept, 0);
  });

  test("la marque « détecté » ne vaut que pour l'adresse où la détection a été faite", () => {
    const address = "https://exemple.test/reseau";
    for (const typed of [address, ` ${address}/ `, "https://EXEMPLE.test/reseau", "https://exemple.test:443/reseau"]) assert.equal(detectionHolds(typed, address), true, typed);
    for (const typed of ["https://autre.exemple.test/reseau", "http://exemple.test/reseau", "https://exemple.test:8443/reseau", "https://exemple.test/autre", "https://exemple.test", "exemple.test", "", null]) {
      assert.equal(detectionHolds(typed, address), false, String(typed));
    }
    assert.equal(detectionHolds(address, null), false, "aucune détection faite pour cet écran");
    assert.equal(detectionHolds("", ""), false);
    const detected = { path: "/ru", blogId: 2 };
    const rows = [row("ru", "/ru", "2", "", { detected }), row("fr", "", "1")];
    // Autre réseau : la marque tombe, et « detected » n'est pas envoyé à l'enregistrement.
    const moved = rowsForAddress(rows, "https://autre.exemple.test", address);
    assert.deepEqual(moved.map((line: any) => line.detected ?? null), [null, null]);
    assert.deepEqual(readSites(moved).sites, { ru: { path: "/ru", blogId: 2 }, fr: { path: "", blogId: 1 } });
    // Retour à l'adresse de la détection : les lignes, restées intactes, sont de nouveau détectées.
    assert.deepEqual(rows[0], row("ru", "/ru", "2", "", { detected }));
    assert.deepEqual(readSites(rowsForAddress(rows, `${address}/`, address)).sites, { ru: { path: "/ru", blogId: 2, detected: true }, fr: { path: "", blogId: 1 } });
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

describe("champ du jeton", () => {
  test("le jeton du formulaire est un mot de passe que le navigateur ne remplit pas de lui-même", () => {
    const source = readFileSync(join(import.meta.dirname, "..", "web", "assets", "js", "destinations.js"), "utf8");
    // « off » est ignoré par les navigateurs sur un champ mot de passe : seul « new-password » empêche le remplissage.
    assert.match(source, /field\("token",[^\n]*type: "password"[^}\n]*autocomplete: "new-password"/);
  });
});
