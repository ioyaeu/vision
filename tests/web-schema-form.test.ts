// Formulaire tiré du schéma d'un profil : aucun champ propre à un profil dans le code.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { buildForm, emptyRecord, normalizeValue } from "../web/assets/js/lib/schema-form.js";

const ROOT = join(import.meta.dirname, "..");
const readJson = (path: string) => JSON.parse(readFileSync(join(ROOT, path), "utf8"));

// Schéma fictif à racine tableau.
const LIST_SCHEMA = {
  type: "array",
  items: {
    type: "object",
    properties: {
      titre: { type: ["string", "null"] },
      couleur: { enum: ["bleu", "rouge", null] },
      taille: { type: "string", enum: ["S", "M"] },
      comments: { type: ["string", "null"] },
      resume: { type: "string", maxLength: 2000 },
      pages: { type: ["integer", "null"] },
      relu: { type: "boolean" },
      annexes: { type: "array", items: { type: "string" } },
    },
    required: ["titre", "couleur"],
  },
};

describe("formulaire tiré d'un schéma", () => {
  test("racine tableau : une fiche par élément, champs dans l'ordre du schéma", () => {
    const form = buildForm(LIST_SCHEMA);
    assert.equal(form.multiple, true);
    assert.deepEqual(form.fields.map((field) => field.name),
      ["titre", "couleur", "taille", "comments", "resume", "pages", "relu", "annexes"]);
  });

  test("types de champs", () => {
    const kinds = Object.fromEntries(buildForm(LIST_SCHEMA).fields.map((field) => [field.name, field.kind]));
    assert.deepEqual(kinds, {
      titre: "text", couleur: "select", taille: "select", comments: "textarea", resume: "textarea",
      pages: "number", relu: "boolean", annexes: "json",
    });
  });

  test("liste fermée : option vide seulement si null est permis", () => {
    const fields = Object.fromEntries(buildForm(LIST_SCHEMA).fields.map((field) => [field.name, field]));
    assert.deepEqual(fields.couleur.options, ["bleu", "rouge"]);
    assert.equal(fields.couleur.nullable, true);
    assert.deepEqual(fields.taille.options, ["S", "M"]);
    assert.equal(fields.taille.nullable, false);
    assert.equal(fields.titre.nullable, true);
    assert.equal(fields.titre.required, true);
    assert.equal(fields.comments.required, false);
  });

  test("booléen : requis sans null, il vaut une case à cocher, décochée dans une fiche neuve", () => {
    const form = buildForm({
      type: "array",
      items: {
        type: "object",
        properties: { text: { type: "string" }, suite: { type: "boolean" }, visible: { type: ["boolean", "null"] } },
        required: ["text", "suite"],
      },
    });
    assert.deepEqual(form.fields.map(({ name, kind, nullable }) => ({ name, kind, nullable })), [
      { name: "text", kind: "textarea", nullable: false },
      { name: "suite", kind: "checkbox", nullable: false },
      { name: "visible", kind: "boolean", nullable: true },
    ]);
    assert.deepEqual(emptyRecord(form), { text: null, suite: false, visible: null });
  });

  test("racine objet : une seule fiche", () => {
    const form = buildForm({
      type: "object",
      properties: { nom: { type: "string" }, etat: { type: ["string", "null"], enum: ["neuf", "ancien", null] } },
      required: ["nom"],
    });
    assert.equal(form.multiple, false);
    assert.deepEqual(form.fields.map(({ name, kind, nullable }) => ({ name, kind, nullable })), [
      { name: "nom", kind: "text", nullable: false },
      { name: "etat", kind: "select", nullable: true },
    ]);
  });

  test("libellés : langue demandée, repli sur le français, puis nom du champ", () => {
    const labels = {
      fr: { titre: { label: "Titre", help: "Tel qu'écrit." }, couleur: { label: "Couleur" } },
      en: { titre: { label: "Title" } },
    };
    const byName = (locale: string) => Object.fromEntries(buildForm(LIST_SCHEMA, labels, locale).fields.map((f) => [f.name, f]));
    assert.equal(byName("en").titre.label, "Title");
    assert.equal(byName("en").titre.help, "Tel qu'écrit.");
    assert.equal(byName("en").couleur.label, "Couleur");
    assert.equal(byName("fr").titre.label, "Titre");
    assert.equal(byName("fr").taille.label, "taille");
    assert.equal(byName("fr").taille.help, "");
    assert.equal(buildForm(LIST_SCHEMA).fields[0].label, "titre");
  });

  test("schéma inattendu : formulaire vide, sans erreur", () => {
    assert.deepEqual(buildForm(null), { multiple: false, fields: [] });
    assert.deepEqual(buildForm({ type: "array" }), { multiple: true, fields: [] });
    assert.deepEqual(buildForm({ type: "string" }), { multiple: false, fields: [] });
  });

  test("fiche vide et valeurs normalisées", () => {
    const form = buildForm(LIST_SCHEMA);
    const empty = emptyRecord(form);
    assert.deepEqual(Object.keys(empty), form.fields.map((field) => field.name));
    assert.ok(Object.values(empty).every((value) => value === null));
    assert.equal(normalizeValue("  "), null);
    assert.equal(normalizeValue(""), null);
    assert.equal(normalizeValue(undefined), null);
    assert.equal(normalizeValue(" a "), " a ");
    assert.equal(normalizeValue(0), 0);
    assert.equal(normalizeValue(false), false);
  });
});

describe("profil ofpra-person", () => {
  const schema = readJson("profiles/ofpra-person/schema.json");
  const labels = readJson("profiles/ofpra-person/labels.json");
  const names = Object.keys(schema.items.properties);

  test("seize champs, dans l'ordre du schéma", () => {
    const form = buildForm(schema, labels, "fr");
    assert.equal(form.multiple, true);
    assert.equal(form.fields.length, 16);
    assert.deepEqual(form.fields.map((field) => field.name), names);
  });

  test("menus et zone de texte", () => {
    const fields = Object.fromEntries(buildForm(schema, labels, "fr").fields.map((field) => [field.name, field]));
    assert.equal(fields.gender.kind, "select");
    assert.deepEqual(fields.gender.options, ["H", "F"]);
    assert.equal(fields.gender.nullable, true);
    assert.equal(fields.family_situation.kind, "select");
    assert.equal(fields.family_situation.options.length, 7);
    assert.equal(fields.comments.kind, "textarea");
    assert.equal(fields.birth_date.kind, "text");
  });

  test("labels.json : un libellé et une aide par champ, en français et en anglais", () => {
    for (const locale of ["fr", "en"]) {
      assert.deepEqual(Object.keys(labels[locale]).sort(), [...names].sort(), locale);
      for (const name of names) {
        const entry = labels[locale][name];
        assert.equal(typeof entry.label, "string");
        assert.ok(entry.label.trim() !== "" && entry.label !== name, `${locale}.${name}.label`);
        assert.ok(typeof entry.help === "string" && entry.help.trim() !== "", `${locale}.${name}.help`);
      }
    }
    assert.deepEqual(Object.keys(labels).sort(), ["en", "fr"]);
  });
});
