import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { parseLine, readLines } from "../src/eval/jsonl.ts";
import { selectPages } from "../src/eval/sample.ts";
import { comparePage, nameKey, personShape, personsOf } from "../src/eval/compare.ts";

const dataUrl = (content: string) => `data:image/jpeg;base64,${Buffer.from(content).toString("base64")}`;

const jsonlLine = (image: string, reference: unknown) => JSON.stringify({
  messages: [
    { role: "user", content: [{ type: "text", text: "consigne" }, { type: "image_url", image_url: { url: dataUrl(image) } }] },
    { role: "assistant", content: JSON.stringify(reference) },
  ],
});

const itemSchema = {
  type: "object",
  properties: { surname_firstname: {}, birth_date: {}, gender: {}, comments: {} },
};
const shape = personShape({ type: "array", items: itemSchema });

test("ligne valide : image, type et personnes", () => {
  const parsed = parseLine(jsonlLine("img-a", [{ surname_firstname: "TEST Alice", document_number: "X1" }]));
  assert.ok(parsed.ok);
  assert.equal(parsed.page.mime, "image/jpeg");
  assert.equal(Buffer.from(parsed.page.base64, "base64").toString(), "img-a");
  assert.equal(parsed.page.persons.length, 1);
});

test("lignes inexploitables : un code, jamais d'exception", () => {
  const code = (line: string) => {
    const parsed = parseLine(line);
    return parsed.ok ? "ok" : parsed.code;
  };
  assert.equal(code("{pas du json"), "invalid_json");
  assert.equal(code("[1,2]"), "invalid_shape");
  assert.equal(code("null"), "invalid_shape");
  assert.equal(code(JSON.stringify({ messages: [{ role: "user", content: "texte" }, { role: "assistant", content: "[]" }] })), "missing_image");
  assert.equal(code(JSON.stringify({ messages: [{ role: "user", content: [{ type: "image_url", image_url: { url: "https://exemple.invalid/a.jpg" } }] }] })), "missing_image");
  assert.equal(code(JSON.stringify({ messages: [{ role: "user", content: [{ type: "image_url", image_url: { url: dataUrl("x") } }] }] })), "missing_reference");
  assert.equal(code(jsonlLine("img", "une chaîne")), "invalid_reference");
  assert.equal(code(jsonlLine("img", [1, 2])), "invalid_reference");
});

test("lecture en flux : numéros de ligne, CRLF, BOM, U+2028 et dernière ligne sans saut", async () => {
  const dir = mkdtempSync(join(tmpdir(), "vision-eval-"));
  try {
    const path = join(dir, "a.jsonl");
    const long = "x".repeat(200_000);
    writeFileSync(path, `\uFEFF{"a":"1\u20282"}\r\n\n{"b":"${long}"}\n{"c":3}`);
    const lines: { line: number; text: string }[] = [];
    for await (const entry of readLines(path)) lines.push(entry);
    assert.deepEqual(lines.map((l) => l.line), [1, 2, 3, 4]);
    assert.deepEqual(JSON.parse(lines[0]!.text), { a: "1\u20282" });
    assert.equal(lines[1]!.text.trim(), "");
    assert.equal(JSON.parse(lines[2]!.text).b.length, long.length);
    assert.deepEqual(JSON.parse(lines[3]!.text), { c: 3 });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("échantillon : même graine, même sélection", () => {
  const pages = Array.from({ length: 50 }, (_, i) => [`nom${i}`]);
  const first = selectPages(pages, 10, 7);
  assert.deepEqual(selectPages(pages, 10, 7), first);
  assert.equal(first.indexes.length, 10);
  assert.equal(first.groups, 10);
  assert.notDeepEqual(selectPages(pages, 10, 8).indexes, first.indexes);
  assert.deepEqual(first.indexes, [...first.indexes].sort((a, b) => a - b));
});

test("échantillon : les pages liées par un nom restent ensemble, même par transitivité", () => {
  // 0-1 partagent « a », 1-2 partagent « b » : un seul groupe {0,1,2}.
  const pages = [["a"], ["a", "b"], ["b"], ["c"], ["d"], [], []];
  for (let seed = 0; seed < 40; seed++) {
    const { indexes } = selectPages(pages, 2, seed);
    const linked = [0, 1, 2].filter((i) => indexes.includes(i));
    assert.ok(linked.length === 0 || linked.length === 3, `graine ${seed}`);
    assert.ok(indexes.length >= 2);
  }
});

test("échantillon : absent ou trop grand, toutes les pages", () => {
  const pages = [["a"], ["b"], []];
  assert.deepEqual(selectPages(pages, undefined, 1).indexes, [0, 1, 2]);
  assert.deepEqual(selectPages(pages, 10, 1).indexes, [0, 1, 2]);
});

test("forme du profil : tableau, objet enveloppant, objet seul", () => {
  assert.deepEqual(shape.fields, ["surname_firstname", "birth_date", "gender", "comments"]);
  assert.deepEqual(shape.nameFields, ["surname_firstname"]);
  const wrapped = personShape({ type: "object", properties: { persons: { type: "array", items: itemSchema } } });
  assert.deepEqual(wrapped.fields, shape.fields);
  const single = personShape({ type: "object", properties: { last_name: {}, first_name: {}, city: {} } });
  assert.deepEqual(single.nameFields, ["last_name", "first_name"]);

  // Un objet à plusieurs champs n'est pas une enveloppe : aucun de ses champs n'est ignoré.
  const article = personShape({ type: "object", properties: { title: {}, images: { type: "array", items: itemSchema } } });
  assert.deepEqual(article.fields, ["title", "images"]);
  assert.equal(article.listKey, undefined);

  assert.deepEqual(personsOf([{ a: 1 }], shape), [{ a: 1 }]);
  assert.deepEqual(personsOf({ persons: [{ a: 1 }] }, wrapped), [{ a: 1 }]);
  assert.deepEqual(personsOf({ a: 1 }, shape), [{ a: 1 }]);
});

test("nom normalisé : casse, accents, espaces, ponctuation et ordre ignorés", () => {
  const key = (name: unknown) => nameKey({ surname_firstname: name }, shape);
  assert.equal(key("  DUPRÉ,  Jean-Paul "), key("jean paul dupre"));
  assert.notEqual(key("DUPRE Jean"), key("DUPRE Jeanne"));
  assert.equal(key(""), "");
  assert.equal(key(null), "");
});

test("appariement par nom puis comparaison des champs", () => {
  const reference = [
    { surname_firstname: "TEST Alice", birth_date: "1901-02-03", gender: "Femme", comments: "", document_number: "A-1" },
    { surname_firstname: "TEST Bruno", birth_date: "1905-06-07", gender: "Homme", comments: null },
    { surname_firstname: "FICTIF Zoé", gender: "Veuve" },
  ];
  const proposal = [
    { surname_firstname: "TEST Bruno", birth_date: "1905-06-08", gender: "Homme", comments: "note" },
    { surname_firstname: "Test  alice", birth_date: "1901-02-03", gender: "femme", comments: null },
    { surname_firstname: "INCONNU Carl" },
  ];
  const result = comparePage(reference, proposal, shape);
  assert.deepEqual(result.persons, { reference: 3, proposed: 3, matched: 2, approximate: 0, missing: 1, extra: 1 });
  assert.equal(result.fields.document_number, undefined);
  assert.deepEqual(result.fields.surname_firstname, { compared: 2, agree: 2, formDiffs: 1, disagree: 0, bothEmpty: 0, missingValue: 0, extraValue: 0 });
  assert.deepEqual(result.fields.birth_date, { compared: 2, agree: 1, formDiffs: 0, disagree: 1, bothEmpty: 0, missingValue: 0, extraValue: 0 });
  assert.deepEqual(result.fields.gender, { compared: 2, agree: 2, formDiffs: 1, disagree: 0, bothEmpty: 0, missingValue: 0, extraValue: 0 });
  assert.deepEqual(result.fields.comments, { compared: 2, agree: 1, formDiffs: 0, disagree: 1, bothEmpty: 1, missingValue: 0, extraValue: 1 });
});

test("personnes sans nom appariées dans l'ordre, homonymes comptés un à un", () => {
  const unnamed = comparePage([{ gender: "Homme" }], [{ gender: "Homme", surname_firstname: "" }], shape);
  assert.equal(unnamed.persons.matched, 1);
  const twins = comparePage(
    [{ surname_firstname: "TEST A" }, { surname_firstname: "TEST A" }],
    [{ surname_firstname: "TEST A" }],
    shape,
  );
  assert.deepEqual(twins.persons, { reference: 2, proposed: 1, matched: 1, approximate: 0, missing: 1, extra: 0 });
});

test("genre écrit en toutes lettres dans la référence : concordant, compté en écart de forme", () => {
  const genders = personShape({ type: "array", items: { type: "object", properties: { surname_firstname: {}, gender: {} } } });
  const compare = (reference: string, proposal: string) =>
    comparePage(
      [{ surname_firstname: "TEST A", gender: reference }],
      [{ surname_firstname: "TEST A", gender: proposal }],
      genders,
    ).fields.gender!;
  for (const [reference, proposal] of [["Femme", "F"], ["homme", "H"], ["Masculin", "H"], ["féminin", "F"]] as const) {
    assert.deepEqual([compare(reference, proposal).agree, compare(reference, proposal).formDiffs], [1, 1], reference);
  }
  assert.equal(compare("Femme", "H").disagree, 1);
});

test("une lettre d'écart : appariées, le nom reste compté faux", () => {
  for (const [expected, read] of [
    ["TEST Dimitri", "TEST Dinitri"], // substitution
    ["TEST Sophie", "TEST Sofie Anne"], // mot en plus : refusé
    ["TEST Nicolas", "TEST Nicola"], // lettre en moins
    ["TEST Marthe", "TEST Mrathe"], // lettres inversées
  ]) {
    const result = comparePage(
      [{ surname_firstname: expected, birth_date: "1901-02-03" }],
      [{ surname_firstname: read, birth_date: "1901-02-03" }],
      shape,
    );
    const tolerated = read !== "TEST Sofie Anne";
    assert.equal(result.persons.matched, tolerated ? 1 : 0, read);
    assert.equal(result.persons.approximate, tolerated ? 1 : 0, read);
    if (tolerated) {
      assert.equal(result.fields.surname_firstname!.disagree, 1, read);
      assert.equal(result.fields.birth_date!.agree, 1, read);
    }
  }
});

test("une lettre d'écart : ni deux lettres, ni mot court, ni deux mots", () => {
  const matched = (expected: string, read: string) =>
    comparePage([{ surname_firstname: expected }], [{ surname_firstname: read }], shape).persons.matched;
  assert.equal(matched("TEST Dimitri", "TEST Dinitra"), 0);
  assert.equal(matched("TEST Ian", "TEST Jan"), 0);
  assert.equal(matched("TEST Dimitri", "TEXT Dinitri"), 0);
});

test("les noms identiques sont appariés avant les noms proches", () => {
  const result = comparePage(
    [{ surname_firstname: "TEST Eugene", gender: "H" }, { surname_firstname: "TEST Eugenie", gender: "F" }],
    [{ surname_firstname: "TEST Eugenie", gender: "F" }],
    shape,
  );
  assert.deepEqual(
    [result.persons.matched, result.persons.approximate, result.persons.missing, result.fields.gender!.agree],
    [1, 0, 1, 1],
  );
});

test("appariement approximatif : une personne ne prend pas le seul candidat d'une autre", () => {
  const persons = (...names: string[]) => names.map((name) => ({ surname_firstname: name }));
  // « Marina » est proche des deux propositions, « Karine » de « Marine » seulement.
  const result = comparePage(persons("TEST Marina", "TEST Karine"), persons("TEST Marine", "TEST Marona"), shape);
  assert.deepEqual([result.persons.matched, result.persons.approximate], [2, 2]);
});
