// Comparaison des essais d'une page, entre eux et à la relecture (données fictives).
import assert from "node:assert/strict";
import { test } from "node:test";
import { compareAttempts } from "../src/eval/attempts.ts";
import { fieldStatus } from "../src/eval/compare.ts";

const persons = {
  type: "array",
  items: { type: "object", properties: { surname_firstname: {}, birth_date: {}, gender: {} } },
};

test("état d'une valeur face à la référence", () => {
  assert.equal(fieldStatus("x", "Paris", "Paris"), "same");
  assert.equal(fieldStatus("x", "Paris", " paris "), "form");
  assert.equal(fieldStatus("x", "Paris", "Lyon"), "different");
  assert.equal(fieldStatus("x", "Paris", null), "missing");
  assert.equal(fieldStatus("x", "", "Lyon"), "extra");
  assert.equal(fieldStatus("x", null, "  "), "both_empty");
  assert.equal(fieldStatus("gender", "Femme", "F"), "form");
  // L'évaluation compte un accent en moins comme un désaccord ; la comparaison des essais le dit « de forme ».
  assert.equal(fieldStatus("x", "Zoé", "Zoe"), "different");
  assert.equal(fieldStatus("x", "Zoé", "ZOE", { foldAccents: true }), "form");
  assert.equal(fieldStatus("x", "Zoé", "Zoa", { foldAccents: true }), "different");
});

test("page relue : chaque champ de chaque essai est qualifié face à la relecture", () => {
  const review = [
    { surname_firstname: "FICTIF Zoé", birth_date: "1900-01-01", gender: "H" },
    { surname_firstname: "ESSAI Anna", birth_date: null, gender: "F" },
  ];
  const result = compareAttempts(persons, [
    { id: 7, data: [{ surname_firstname: "Fictif  zoe", birth_date: "1900-01-01", gender: "homme" }, { surname_firstname: "INCONNU Paul" }] },
    { id: 9, data: [{ surname_firstname: "ESSAI Anna", birth_date: "1901", gender: "F" }, { surname_firstname: "FICTIF Zoé", gender: "F" }] },
  ], review);
  assert.deepEqual(result.fields, ["surname_firstname", "birth_date", "gender"]);
  assert.equal(result.persons.length, 3);
  const [zoe, anna, paul] = result.persons;
  assert.deepEqual(zoe!.review, review[0]);
  assert.deepEqual(zoe!.attempts["7"], {
    present: true,
    values: { surname_firstname: "Fictif  zoe", birth_date: "1900-01-01", gender: "homme" },
    statuses: { surname_firstname: "form", birth_date: "same", gender: "form" },
  });
  assert.deepEqual(zoe!.attempts["9"], {
    present: true,
    values: { surname_firstname: "FICTIF Zoé", birth_date: null, gender: "F" },
    statuses: { surname_firstname: "same", birth_date: "missing", gender: "different" },
  });
  // Personne de la relecture absente d'un essai : tout ce qui était rempli manque.
  assert.deepEqual(anna!.attempts["7"], {
    present: false,
    values: { surname_firstname: null, birth_date: null, gender: null },
    statuses: { surname_firstname: "missing", birth_date: "both_empty", gender: "missing" },
  });
  assert.deepEqual(anna!.attempts["9"]!.statuses, { surname_firstname: "same", birth_date: "extra", gender: "same" });
  // Personne proposée par un essai et absente de la relecture : en trop.
  assert.equal(paul!.review, null);
  assert.deepEqual(paul!.attempts["7"]!.statuses, { surname_firstname: "extra", birth_date: "both_empty", gender: "both_empty" });
  assert.deepEqual(paul!.attempts["9"], {
    present: false, values: { surname_firstname: null, birth_date: null, gender: null },
    statuses: { surname_firstname: "both_empty", birth_date: "both_empty", gender: "both_empty" },
  });
});

test("sans relecture : les valeurs côte à côte, sans état ; les personnes sont alignées sur le premier essai", () => {
  const result = compareAttempts(persons, [
    { id: 1, data: [{ surname_firstname: "A Un" }, { surname_firstname: "B Deux" }] },
    { id: 2, data: [{ surname_firstname: "B Deux", gender: "F" }, { surname_firstname: "C Trois" }] },
  ]);
  assert.deepEqual(result.persons.map((person) => [person.review, person.attempts["1"]!.present, person.attempts["2"]!.present]),
    [[null, true, false], [null, true, true], [null, false, true]]);
  assert.equal(result.persons[1]!.attempts["2"]!.values.gender, "F");
  assert.equal("statuses" in result.persons[1]!.attempts["2"]!, false);
});

test("fiche unique, et schéma sans champ décrit : les champs sont ceux des données", () => {
  const single = compareAttempts({ type: "object", properties: { nom: {}, lieu: {} } },
    [{ id: 3, data: { nom: "Valeur", lieu: null } }], { nom: "valeur", lieu: "Paris" });
  assert.deepEqual(single.persons, [{
    review: { nom: "valeur", lieu: "Paris" },
    attempts: { 3: { present: true, values: { nom: "Valeur", lieu: null }, statuses: { nom: "form", lieu: "missing" } } },
  }]);
  const free = compareAttempts({ type: "object" }, [{ id: 3, data: { b: 1 } }], { a: "x", b: 1 });
  assert.deepEqual(free.fields, ["a", "b"]);
  assert.deepEqual(free.persons[0]!.attempts["3"]!.statuses, { a: "missing", b: "same" });
  assert.deepEqual(compareAttempts({ type: "object" }, []), { fields: [], persons: [] });
});
