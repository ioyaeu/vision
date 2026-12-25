import assert from "node:assert/strict";
import { join } from "node:path";
import { describe, test } from "node:test";
import { loadProfiles, renderPrompt, validateData } from "../src/profiles/index.ts";
import type { Profile } from "../src/types.ts";

// Les 16 champs de l'extension, dans son ordre.
const FIELDS = [
  "surname_firstname", "maiden_name", "birth_date", "birth_place", "nationality", "gender",
  "family_situation", "partner_surname_firstname", "document_date", "father_name",
  "mother_name", "address", "profession", "producer", "language", "comments",
];
const SITUATIONS = ["veuve", "veuf", "mariée", "marié", "célibataire", "divorcée", "divorcé"];

function ofpra(): Profile {
  const profile = loadProfiles(join(import.meta.dirname, "..", "profiles")).get("ofpra-person");
  assert.ok(profile, "profil ofpra-person introuvable");
  return profile;
}

// Personne entièrement fictive.
function person(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return { ...Object.fromEntries(FIELDS.map((field) => [field, null])), ...overrides };
}

function errorsOf(data: unknown): string {
  const result = validateData(ofpra(), data);
  assert.equal(result.ok, false);
  return result.ok ? "" : result.errors.join("\n");
}

describe("profil ofpra-person", () => {
  test("est versionné et décrit une liste de personnes à 16 champs", () => {
    const profile = ofpra();
    assert.match(profile.version, /^\d+\.\d+\.\d+$/);
    const schema = profile.schema as {
      type: string;
      items: { properties: object; required: string[]; additionalProperties: boolean };
    };
    assert.equal(schema.type, "array");
    assert.deepEqual(Object.keys(schema.items.properties), FIELDS);
    assert.deepEqual(schema.items.required, FIELDS);
    assert.equal(schema.items.additionalProperties, false);
  });

  test("accepte les valeurs nulles, chaque valeur fermée et plusieurs personnes", () => {
    const people = [
      person(),
      person({ surname_firstname: "DURAND Camille", gender: "F", birth_date: "en 1900" }),
      person({ gender: "H" }),
      ...SITUATIONS.map((family_situation) => person({ family_situation })),
    ];
    assert.deepEqual(validateData(ofpra(), people), { ok: true, data: people });
  });

  test("refuse une valeur hors liste pour le sexe et la situation familiale", () => {
    assert.match(errorsOf([person({ gender: "Femme" })]), /\/0\/gender/);
    assert.match(errorsOf([person({ family_situation: "pacsée" })]), /\/0\/family_situation/);
  });

  test("normalise une valeur vide en null", () => {
    const result = validateData(ofpra(), [person({ gender: "", family_situation: " ", address: "" })]);
    assert.deepEqual(result, { ok: true, data: [person()] });
  });

  test("refuse un champ inconnu et un objet hors liste", () => {
    assert.match(errorsOf([person({ surnom: "x" })]), /surnom/);
    assert.match(errorsOf(person()), /array/);
  });

  test("reprend la consigne de l'extension sans les blocs de contexte vides", () => {
    const rendered = renderPrompt(ofpra());
    assert.ok(rendered.startsWith("You are an expert archivist."));
    for (const field of FIELDS) assert.ok(rendered.includes(`"${field}"`), field);
    assert.match(rendered, /OFFICIAL INDEXING GUIDELINES/);
    assert.match(rendered, /return an array with one object\./);
    assert.doesNotMatch(rendered, /DUPLICATE PREVENTION|PREVIOUS PAGE|\{\{/);
  });

  test("insère les blocs de contexte quand ils existent", () => {
    const rendered = renderPrompt(ofpra(), {
      existing: ["DURAND Camille"],
      previous: [person({ surname_firstname: "MARTIN Alix" })],
    });
    assert.match(rendered, /DUPLICATE PREVENTION[\s\S]*\["DURAND Camille"\]/);
    assert.match(rendered, /PREVIOUS PAGE[\s\S]*"surname_firstname":"MARTIN Alix"/);
    assert.doesNotMatch(rendered, /\{\{/);
  });
});
