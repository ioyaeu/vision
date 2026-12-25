// Catalogue de messages : mêmes clés en français et en anglais, repli sur le français.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { createTranslator, errorMessage, missingKeys, pickLocale } from "../web/assets/js/lib/messages.js";

const WEB = join(import.meta.dirname, "..", "web");
const catalog = (locale: string): Record<string, string> =>
  JSON.parse(readFileSync(join(WEB, "assets", "locales", `${locale}.json`), "utf8"));

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sources(path);
    return /\.(js|html)$/.test(entry.name) ? [path] : [];
  });
}

describe("catalogues livrés", () => {
  const fr = catalog("fr");
  const en = catalog("en");

  test("mêmes clés dans les deux langues", () => {
    assert.deepEqual(missingKeys(fr, en), [], "clés absentes de en.json");
    assert.deepEqual(missingKeys(en, fr), [], "clés absentes de fr.json");
    assert.ok(Object.keys(fr).length > 50);
  });

  test("aucun message vide, mêmes paramètres des deux côtés", () => {
    const params = (text: string) => [...text.matchAll(/\{(\w+)\}/g)].map((match) => match[1]).sort();
    for (const key of Object.keys(fr)) {
      assert.equal(typeof fr[key], "string", key);
      assert.ok(fr[key].trim() !== "" && en[key].trim() !== "", key);
      assert.deepEqual(params(en[key]), params(fr[key]), `paramètres de ${key}`);
    }
  });

  test("toute clé citée dans le code existe", () => {
    const used = new Set<string>();
    for (const file of sources(WEB)) {
      const text = readFileSync(file, "utf8");
      for (const match of text.matchAll(/\bt\(\s*"([^"]+)"/g)) used.add(match[1]);
      for (const match of text.matchAll(/data-i18n(?:-[a-z-]+)?="([^"]+)"/g)) used.add(match[1]);
    }
    assert.ok(used.size > 30, "les écrans passent par le catalogue");
    const known = (key: string) => key in fr || `${key}.other` in fr;
    assert.deepEqual([...used].filter((key) => !known(key)).sort(), []);
  });

  test("un code d'erreur de l'API et un état de travail ont leur texte", () => {
    for (const code of ["invalid_review", "not_found", "conflict", "body_too_large", "image_too_large", "unsupported_format", "forbidden_origin", "internal", "network"]) {
      assert.ok(`error.${code}` in fr, code);
    }
    for (const state of ["pending", "running", "review", "reviewed", "error", "cancelled"]) assert.ok(`state.${state}` in fr, state);
  });
});

describe("traduction", () => {
  // Catalogues fictifs.
  const catalogs = {
    fr: { "a.titre": "Titre", "a.seul": "Seulement en français", "a.salut": "Bonjour {nom}, {nom} !", "n.pages.one": "{count} page", "n.pages.other": "{count} pages", "error.conflict": "Conflit." },
    en: { "a.titre": "Title", "a.salut": "Hello {nom}, {nom}!", "n.pages.one": "{count} page", "n.pages.other": "{count} pages" },
  };

  test("langue choisie, paramètres", () => {
    const t = createTranslator(catalogs, "en");
    assert.equal(t("a.titre"), "Title");
    assert.equal(t("a.salut", { nom: "<b>Ada</b>" }), "Hello <b>Ada</b>, <b>Ada</b>!");
    assert.equal(t.locale, "en");
  });

  test("repli sur le français, puis sur la clé", () => {
    const t = createTranslator(catalogs, "en");
    assert.equal(t("a.seul"), "Seulement en français");
    assert.equal(t("a.absent"), "a.absent");
    assert.equal(t.has("a.seul"), true);
    assert.equal(t.has("a.absent"), false);
    assert.equal(createTranslator(catalogs, "de")("a.titre"), "Titre");
  });

  test("pluriel selon la langue", () => {
    const fr = createTranslator(catalogs, "fr");
    assert.equal(fr("n.pages", { count: 0 }), "0 page");
    assert.equal(fr("n.pages", { count: 1 }), "1 page");
    assert.equal(fr("n.pages", { count: 12 }), "12 pages");
    assert.equal(createTranslator(catalogs, "en")("n.pages", { count: 0 }), "0 pages");
  });

  test("paramètre manquant : l'accolade reste visible", () => {
    assert.equal(createTranslator(catalogs, "fr")("a.salut"), "Bonjour {nom}, {nom} !");
  });

  test("erreur de l'API : traduite par son code, sinon texte de l'API", () => {
    const t = createTranslator({ ...catalogs, fr: { ...catalogs.fr, "error.unknown": "Erreur inconnue." } }, "en");
    assert.equal(errorMessage(t, { code: "conflict", message: "Texte du service." }), "Conflit.");
    assert.equal(errorMessage(t, { code: "jamais_vu", message: "Texte du service." }), "Texte du service.");
    assert.equal(errorMessage(t, {}), "Erreur inconnue.");
    assert.equal(errorMessage(t, null), "Erreur inconnue.");
  });
});

describe("choix de la langue", () => {
  test("choix mémorisé, puis langue du navigateur, puis français", () => {
    assert.equal(pickLocale("en", ["fr-FR"]), "en");
    assert.equal(pickLocale(null, ["en-GB", "fr"]), "en");
    assert.equal(pickLocale(null, ["de-DE", "en-US"]), "en");
    assert.equal(pickLocale(null, ["de-DE", "es"]), "fr");
    assert.equal(pickLocale("de", ["en"]), "en", "choix mémorisé inconnu : ignoré");
    assert.equal(pickLocale(undefined, []), "fr");
  });
});
