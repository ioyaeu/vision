// Règles d'assemblage et transformations déclarées par un profil : validation au chargement.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, test } from "node:test";
import type { TestContext } from "node:test";
import { loadProfiles, renderTransformPrompt, validateData } from "../src/profiles/index.ts";

// Profil fictif à liste de segments.
const SCHEMA = {
  $schema: "https://json-schema.org/draft/2020-12/schema",
  type: "array",
  items: {
    type: "object",
    properties: {
      numero: { type: ["string", "null"] },
      texte: { type: "string" },
      suite: { type: "boolean" },
      pages: { type: ["integer", "null"] },
    },
    required: ["numero", "texte", "suite"],
    additionalProperties: false,
  },
};
const ASSEMBLY = { textField: "texte", continuesField: "suite", keyFields: ["numero"] };
const TRANSFORM = { id: "majuscules", label: { fr: "En capitales", en: "Upper case" }, prompt: "majuscules.md" };

interface Files { manifest: unknown; extra?: Record<string, string> }

function load(t: TestContext, { manifest, extra = {} }: Files) {
  const root = mkdtempSync(join(tmpdir(), "vision-assembly-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dir = join(root, "essai");
  mkdirSync(dir);
  writeFileSync(join(dir, "schema.json"), JSON.stringify(SCHEMA));
  writeFileSync(join(dir, "prompt.md"), "Lis la page.\n");
  writeFileSync(join(dir, "profile.json"), JSON.stringify(manifest));
  for (const [name, content] of Object.entries(extra)) writeFileSync(join(dir, name), content);
  return () => loadProfiles(root).get("essai")!;
}

describe("règles d'assemblage d'un profil", () => {
  test("un profil sans assemblage n'en porte aucun", (t) => {
    const profile = load(t, { manifest: { version: "1.0.0" } })();
    assert.equal("assembly" in profile, false);
    assert.equal("transforms" in profile, false);
  });

  test("règles lues telles que déclarées, séparateur compris", (t) => {
    assert.deepEqual(load(t, { manifest: { version: "1.0.0", assembly: ASSEMBLY } })().assembly, ASSEMBLY);
    const joiner = { ...ASSEMBLY, joiner: "\n" };
    assert.deepEqual(load(t, { manifest: { version: "1.0.0", assembly: joiner } })().assembly, joiner);
  });

  const refused: [string, unknown, RegExp][] = [
    ["champ de texte inconnu", { ...ASSEMBLY, textField: "corps" }, /textField.*champ inconnu du schéma « corps »/],
    ["champ de texte qui n'est pas un texte", { ...ASSEMBLY, textField: "pages" }, /textField.*« pages » n'est pas un champ de texte/],
    ["champ « suite » inconnu", { ...ASSEMBLY, continuesField: "reprise" }, /continuesField.*champ inconnu du schéma « reprise »/],
    ["champ « suite » qui n'est pas un booléen", { ...ASSEMBLY, continuesField: "numero" }, /continuesField.*« numero » n'est pas un champ booléen/],
    ["champ clé inconnu", { ...ASSEMBLY, keyFields: ["numero", "date"] }, /keyFields.*champ inconnu du schéma « date »/],
    ["règle manquante", { textField: "texte", keyFields: [] }, /champ manquant « continuesField »/],
    ["règle inconnue", { ...ASSEMBLY, ordre: "inverse" }, /champ inconnu « ordre »/],
    ["séparateur trop long", { ...ASSEMBLY, joiner: " ".repeat(20) }, /joiner/],
  ];
  for (const [name, assembly, pattern] of refused) {
    test(`${name} : erreur qui nomme le profil`, (t) => {
      const loader = load(t, { manifest: { version: "1.0.0", assembly } });
      assert.throws(loader, (error: Error) => /Profil « essai » : profile\.json/.test(error.message) && pattern.test(error.message));
    });
  }
});

describe("transformations d'un profil", () => {
  const manifest = (transforms: unknown, assembly: unknown = ASSEMBLY) => ({ version: "1.0.0", ...(assembly ? { assembly } : {}), transforms });

  test("la consigne est lue dans le dossier du profil", (t) => {
    const profile = load(t, { manifest: manifest([{ ...TRANSFORM, provider: "ollama", model: "modele-fictif" }]), extra: { "majuscules.md": "Écris en capitales.\n" } })();
    assert.deepEqual(profile.transforms, [{
      id: "majuscules", label: TRANSFORM.label, prompt: "Écris en capitales.\n", provider: "ollama", model: "modele-fictif",
    }]);
  });

  const refused: [string, unknown, Record<string, string>, RegExp][] = [
    ["fichier de consigne absent", [TRANSFORM], {}, /majuscules\.md/],
    ["consigne vide", [TRANSFORM], { "majuscules.md": " \n" }, /majuscules\.md : consigne vide/],
    ["consigne hors du dossier", [{ ...TRANSFORM, prompt: "../essai/majuscules.md" }], { "majuscules.md": "x" }, /prompt/],
    ["identifiant invalide", [{ ...TRANSFORM, id: "En Capitales" }], { "majuscules.md": "x" }, /transforms\/0\/id/],
    ["identifiant en double", [TRANSFORM, TRANSFORM], { "majuscules.md": "x" }, /identifiant en double « majuscules »/],
    ["libellé français absent", [{ ...TRANSFORM, label: { en: "Upper case" } }], { "majuscules.md": "x" }, /champ manquant « fr »/],
    ["champ inconnu", [{ ...TRANSFORM, cible: "texte" }], { "majuscules.md": "x" }, /champ inconnu « cible »/],
  ];
  for (const [name, transforms, extra, pattern] of refused) {
    test(`${name} : erreur qui nomme le profil`, (t) => {
      const loader = load(t, { manifest: manifest(transforms), extra });
      assert.throws(loader, (error: Error) => /Profil « essai »/.test(error.message) && pattern.test(error.message));
    });
  }

  test("une transformation sans assemblage est refusée", (t) => {
    const loader = load(t, { manifest: manifest([TRANSFORM], null), extra: { "majuscules.md": "x" } });
    assert.throws(loader, /Profil « essai » : profile\.json : .*transforms.*assembly/);
  });

  test("consigne rendue : {{text}} reçoit le texte tel quel, sinon il est ajouté à la fin", () => {
    const base = { id: "t", label: { fr: "T" } };
    assert.equal(renderTransformPrompt({ ...base, prompt: "Avant\n<<<\n{{text}}\n>>>\nAprès\n" }, "Prix : $1 {{text}} $&"),
      "Avant\n<<<\nPrix : $1 {{text}} $&\n>>>\nAprès\n");
    assert.equal(renderTransformPrompt({ ...base, prompt: "Réécris.\n\n" }, "Le texte."), "Réécris.\n\nLe texte.");
  });
});

describe("profil prikaz", () => {
  const prikaz = () => loadProfiles(join(import.meta.dirname, "..", "profiles")).get("prikaz")!;
  const FIELDS = ["number", "title", "title_old", "date", "place", "text", "text_old", "continues_previous", "continues_next", "signature", "signature_old"];
  // Segment entièrement fictif.
  const segment = (overrides: Record<string, unknown> = {}) =>
    ({ number: null, title: null, title_old: null, date: null, place: null, text: "Текст вымышленного приказа.", text_old: "Текстъ вымышленнаго приказа.", continues_previous: false, continues_next: false, signature: null, signature_old: null, ...overrides });

  test("liste de segments aux onze champs, tous requis", () => {
    const schema = prikaz().schema as { type: string; items: { properties: Record<string, { type: unknown }>; required: string[]; additionalProperties: boolean } };
    assert.equal(schema.type, "array");
    assert.deepEqual(Object.keys(schema.items.properties), FIELDS);
    assert.deepEqual(schema.items.required, FIELDS);
    assert.equal(schema.items.additionalProperties, false);
    assert.equal(schema.items.properties.continues_previous.type, "boolean");
    assert.equal(schema.items.properties.text.type, "string");
    for (const field of ["number", "title", "date", "place", "signature"]) {
      assert.deepEqual(schema.items.properties[field].type, ["string", "null"], field);
    }
  });

  test("valide une page fictive ; refuse un booléen absent ou un texte nul", () => {
    const page = [segment({ continues_previous: true }), segment({ number: "№ 3", date: "1 мая", place: "Париж" })];
    assert.deepEqual(validateData(prikaz(), page), { ok: true, data: page });
    assert.equal(validateData(prikaz(), []).ok, true);
    assert.equal(validateData(prikaz(), [segment({ continues_previous: null })]).ok, false);
    assert.equal(validateData(prikaz(), [segment({ text: null })]).ok, false);
    assert.equal(validateData(prikaz(), [{ ...segment(), page: 3 }]).ok, false);
  });

  test("réglages : texte suivi, contexte de la page précédente, assemblage", () => {
    const profile = prikaz();
    assert.equal(profile.settings.textField, "text");
    assert.equal(profile.settings.context?.previous, true);
    assert.deepEqual(profile.assembly, {
      textField: "text", continuesField: "continues_previous", continuesNextField: "continues_next",
      keyFields: ["number", "date", "place"], headingFields: ["number"], closingFields: ["date", "place", "signature"], extraTextFields: ["text_old"],
      extraKeyFields: ["title", "title_old", "signature", "signature_old"], blockLabel: { fr: { one: "ordre", other: "ordres" }, en: { one: "order", other: "orders" } },
      openUntilClosed: true, startFields: ["title"], markup: "markdown", endFields: { text: "signature", text_old: "signature_old" },
    });
  });

  test("la consigne emploie le rappel de la page précédente et demande du russe moderne", () => {
    const { prompt } = prikaz();
    for (const tag of ["{{#previous}}", "{{previous}}", "{{#previous_tail}}", "{{previous_tail}}"]) assert.ok(prompt.includes(tag), tag);
    assert.match(prompt, /modern Russian/i);
    assert.match(prompt, /continues_previous/);
    assert.match(prompt, /Do NOT copy/);
  });

  test("orthographe ancienne : réécrite dans le même appel (champ text_old), la réécriture n'est plus une transformation", () => {
    const profile = prikaz();
    assert.deepEqual(profile.transforms!.map((transform) => transform.id), ["fr", "en"], "des traductions, plus de réécriture");
    assert.match(profile.prompt, /"text_old"/);
    for (const letter of ["ѣ", "і", "ъ", "ѳ", "ѵ", "-аго", "-ыя", "ея", "онѣ"]) assert.ok(profile.prompt.includes(letter), letter);
  });

  test("libellés de tous les champs, en français et en anglais", () => {
    const labels = prikaz().labels ?? {};
    for (const language of ["fr", "en"]) {
      assert.deepEqual(Object.keys(labels[language] ?? {}), FIELDS, language);
      for (const field of FIELDS) assert.ok(labels[language][field].label, `${language} ${field}`);
    }
  });
});
