// Règles d'assemblage : en-tête qui ouvre un bloc, champs qui le titrent, indication « continue à la
// page suivante », pages lues avant cette indication (texte fictif).
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, test } from "node:test";

import { exportJson, exportText } from "../src/assembly/export.ts";
import { assemble, blockKeys } from "../src/assembly/index.ts";
import type { AssemblyPage, AssemblyRules } from "../src/assembly/index.ts";
import { loadProfiles, validateData } from "../src/profiles/index.ts";
import { FormState } from "../web/assets/js/lib/form-state.js";
import { buildForm } from "../web/assets/js/lib/schema-form.js";

const RULES: AssemblyRules = {
  textField: "text", continuesField: "continues_previous", continuesNextField: "continues_next",
  keyFields: ["number", "date", "place"], headingFields: ["number"], closingFields: ["date", "place"],
};
type Segment = Record<string, unknown>;
const segment = (values: Segment): Segment => ({ number: null, date: null, place: null, continues_previous: false, ...values });
const pages = (...list: (Segment[] | null)[]): AssemblyPage[] => list.map((segments, pageIndex) => ({
  pageIndex, jobId: 100 + pageIndex, name: `page-${pageIndex + 1}.png`, state: segments === null ? "error" : "done",
  ...(segments && { data: segments.map(segment) }),
}));
const reasons = (block: { uncertain: { reason: string }[] }) => block.uncertain.map((item) => item.reason);

describe("en-tête, date et lieu", () => {
  test("ordre commencé page 1, terminé page 2 par sa date et son lieu, suivi d'un nouvel ordre : deux blocs", () => {
    const blocks = assemble(RULES, pages(
      [{ number: "№ 7", text: "Приказываю всем отрядам собраться и", continues_next: true }],
      [
        { text: "выступить утром.\n4 октября 1928 г.\nНью Йорк", continues_previous: true, continues_next: false, date: "04/10/1928", place: "New York" },
        { number: "№ 8", text: "Объявляю благодарность.", continues_next: false },
      ],
    ));
    assert.equal(blocks.length, 2);
    assert.deepEqual(blocks[0]!.key, { number: "№ 7", date: "04/10/1928", place: "New York" });
    assert.equal(blocks[0]!.title, "№ 7 · 04/10/1928 · New York");
    assert.equal(blocks[0]!.text, "Приказываю всем отрядам собраться и выступить утром.\n4 октября 1928 г.\nНью Йорк");
    assert.deepEqual(blocks[0]!.parts.map((part) => part.jobId), [100, 101]);
    assert.deepEqual(blocks[0]!.uncertain, []);
    assert.deepEqual([blocks[1]!.title, blocks[1]!.text, blocks[1]!.uncertain], ["№ 8", "Объявляю благодарность.", []]);
    const exported = exportJson({ documentId: 1, name: "Recueil", profileId: "p", provider: "x", progress: { done: 2, total: 2 }, assembly: true, transforms: [], blocks: blocks.map((block) => ({ ...block, sha256: "", transforms: [] })) }) as { blocks: { key: unknown }[] };
    assert.deepEqual(exported.blocks[0]!.key, { number: "№ 7", date: "04/10/1928", place: "New York" });
  });

  test("une suite qui porte une date reste une suite : seul un champ d'en-tête ouvre un bloc", () => {
    const withoutNext: AssemblyRules = { textField: "text", continuesField: "continues_previous", keyFields: ["number", "date"] };
    const blocks = assemble(withoutNext, pages(
      [{ number: "№ 7", text: "Le camp ouvre lundi et" }],
      [{ text: "ferme samedi.", continues_previous: true, date: "3 mai" }],
    ));
    assert.equal(blocks.length, 1, "par défaut, le premier champ clé est l'en-tête");
    assert.deepEqual([blocks[0]!.title, reasons(blocks[0]!)], ["№ 7 · 3 mai", []]);
    // Un numéro sur un segment « suite » : contradiction signalée, nouveau bloc.
    const headed = assemble(withoutNext, pages([{ number: "№ 7", text: "Un." }], [{ number: "№ 8", text: "Deux.", continues_previous: true }]));
    assert.deepEqual(headed.map((block) => reasons(block)), [[], ["continuation_with_heading"]]);
  });

  test("deux valeurs différentes pour un même champ dans un bloc : incertain, la première est gardée", () => {
    const blocks = assemble(RULES, pages(
      [{ number: "№ 7", date: "01/05/1928", text: "Début,", continues_next: true }],
      [{ text: "fin.", continues_previous: true, continues_next: false, date: "04/10/1928" }],
    ));
    assert.deepEqual([blocks[0]!.key.date, reasons(blocks[0]!)], ["01/05/1928", ["conflicting_key"]]);
    assert.equal(blocks[0]!.uncertain[0]!.jobId, 101);
  });

  test("l'identité d'un bloc ne change pas quand sa date arrive avec la page suivante", () => {
    const first = pages([{ number: "№ 7", text: "Début,", continues_next: true }]);
    const both = pages([{ number: "№ 7", text: "Début,", continues_next: true }], [{ text: "fin.", continues_previous: true, continues_next: false, date: "04/10/1928", place: "New York" }]);
    assert.deepEqual(blockKeys(assemble(RULES, first)), blockKeys(assemble(RULES, both)));
  });
});

describe("continue à la page suivante", () => {
  const start = (extra: Segment = {}) => segment({ number: "№ 7", text: "Le camp ouvre lundi.", ...extra });

  test("les deux indications s'accordent : même bloc sans incertitude, même après une fin de phrase nette", () => {
    const blocks = assemble(RULES, pages([start({ continues_next: true })], [{ text: "Il ferme samedi.", continues_previous: true, continues_next: false }]));
    assert.deepEqual([blocks.length, reasons(blocks[0]!)], [1, []]);
  });

  test("les deux disent « non » : blocs distincts sans incertitude, même après une phrase coupée", () => {
    const blocks = assemble(RULES, pages([start({ text: "Le camp ouvre lundi et", continues_next: false })], [{ text: "Texte hors ordre.", continues_next: false }]));
    assert.deepEqual(blocks.map(reasons), [[], []]);
  });

  test("désaccord : bloc incertain, avec un motif qui nomme les deux pages", () => {
    const stops = assemble(RULES, pages([start({ continues_next: false })], [{ text: "et ferme samedi.", continues_previous: true, continues_next: false }]));
    assert.equal(stops.length, 1);
    assert.deepEqual(reasons(stops[0]!), ["continuation_mismatch"]);
    assert.deepEqual([stops[0]!.uncertain[0]!.previous?.name, stops[0]!.uncertain[0]!.name], ["page-1.png", "page-2.png"]);

    const goes = assemble(RULES, pages([start({ continues_next: true })], [{ number: "№ 8", text: "Autre ordre.", continues_next: false }]));
    assert.deepEqual(goes.map(reasons), [["continuation_mismatch"], []]);
    const text = exportText({ documentId: 1, name: "Recueil", profileId: "p", provider: "x", progress: { done: 2, total: 2 }, assembly: true, transforms: [], blocks: goes.map((block) => ({ ...block, sha256: "", transforms: [] })) });
    assert.match(text, /INCERTAIN : .*page-1\.png.*page-2\.png/);
  });

  test("dernier segment qui continue sans page suivante : « inachevé », distinct de « page manquante »", () => {
    const alone = assemble(RULES, pages([start({ continues_next: true })]));
    assert.deepEqual(reasons(alone[0]!), ["unfinished"]);
    const missing = assemble(RULES, pages([start({ continues_next: true })], null));
    assert.deepEqual(reasons(missing[0]!), ["missing_page"]);
    assert.deepEqual(reasons(assemble(RULES, pages([start({ continues_next: false })]))[0]!), []);
  });

  test("indication absente (pages lues avant elle) : repli sur la ponctuation et sur les champs de fin", () => {
    // Fin nette par le point, puis « suite » : incertain, comme avant.
    const dotted = assemble(RULES, pages([start()], [{ text: "Il ferme samedi.", continues_previous: true }]));
    assert.deepEqual(reasons(dotted[0]!), ["continuation_after_end"]);
    // Le lieu n'a pas de point : le segment qui porte date ou lieu est terminé quand même.
    const placed = assemble(RULES, pages(
      [{ number: "№ 7", text: "Приказываю выступить.\n4 октября 1928 г.\nНью Йорк", date: "04/10/1928", place: "New York" }],
      [{ text: "и ещё строка.", continues_previous: true }],
    ));
    assert.deepEqual(reasons(placed[0]!), ["continuation_after_end"]);
    // Phrase coupée, puis pas de « suite » : incertain, comme avant.
    const broken = assemble(RULES, pages([start({ text: "Le camp ouvre lundi et" })], [{ number: "№ 8", text: "Autre." }]));
    assert.deepEqual(broken.map(reasons), [["no_continuation_after_break"], []]);
    // Mélange : la page 1 est ancienne (indication absente), la page 2 la donne.
    const mixed = assemble(RULES, pages([start({ text: "Le camp ouvre lundi et" })], [{ text: "ferme samedi.", continues_previous: true, continues_next: false }]));
    assert.deepEqual([mixed.length, reasons(mixed[0]!)], [1, []]);
  });
});

describe("règles au chargement du profil", () => {
  function load(assembly: Record<string, unknown>) {
    const root = mkdtempSync(join(tmpdir(), "vision-regles-"));
    mkdirSync(join(root, "essai"));
    writeFileSync(join(root, "essai", "profile.json"), JSON.stringify({ version: "1", assembly }));
    writeFileSync(join(root, "essai", "prompt.md"), "Lis.");
    writeFileSync(join(root, "essai", "schema.json"), JSON.stringify({
      type: "array",
      items: { type: "object", properties: { number: { type: ["string", "null"] }, date: { type: ["string", "null"] }, text: { type: "string" }, prev: { type: "boolean" }, next: { type: "boolean" } } },
    }));
    try {
      return loadProfiles(root).get("essai")!.assembly;
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
  const base = { textField: "text", continuesField: "prev", keyFields: ["number", "date"] };

  test("headingFields, closingFields et continuesNextField sont acceptés et vérifiés contre le schéma", () => {
    assert.deepEqual(load({ ...base, headingFields: ["number"], closingFields: ["date"], continuesNextField: "next" }),
      { ...base, headingFields: ["number"], closingFields: ["date"], continuesNextField: "next" });
    assert.throws(() => load({ ...base, headingFields: ["inconnu"] }), /Profil « essai ».*headingFields/);
    assert.throws(() => load({ ...base, closingFields: ["inconnu"] }), /closingFields/);
    assert.throws(() => load({ ...base, continuesNextField: "date" }), /continuesNextField/);
    assert.throws(() => load({ ...base, headingFields: [] }), /headingFields/);
  });
});

describe("profil prikaz 1.5.0", () => {
  const prikaz = () => loadProfiles(join(import.meta.dirname, "..", "profiles")).get("prikaz")!;
  const FIELDS = ["number", "title", "title_old", "date", "place", "text", "text_old", "continues_previous", "continues_next", "signature", "signature_old"];
  const old = { number: null, title: null, date: null, place: null, text: "Текст вымышленного приказа.", continues_previous: true, signature: null };

  test("version, schéma à onze champs requis, règles d'assemblage", () => {
    const profile = prikaz();
    const schema = profile.schema as { items: { properties: Record<string, { type: unknown }>; required: string[] } };
    assert.equal(profile.version, "1.5.2");
    assert.deepEqual(Object.keys(schema.items.properties), FIELDS);
    assert.deepEqual(schema.items.required, FIELDS);
    assert.equal(schema.items.properties.continues_next!.type, "boolean");
    assert.deepEqual(profile.assembly, {
      textField: "text", continuesField: "continues_previous", continuesNextField: "continues_next",
      keyFields: ["number", "date", "place"], headingFields: ["number"], closingFields: ["date", "place", "signature"], extraTextFields: ["text_old"],
      extraKeyFields: ["title", "title_old", "signature", "signature_old"], blockLabel: { fr: { one: "ordre", other: "ordres" }, en: { one: "order", other: "orders" } },
      openUntilClosed: true, startFields: ["title"], markup: "markdown", endFields: { text: "signature", text_old: "signature_old" },
    });
  });

  test("la consigne dit où sont la date et le lieu, et les deux indications de continuité", () => {
    const { prompt } = prikaz();
    assert.match(prompt, /END of (its|the) text/i);
    assert.match(prompt, /continues_next/);
    assert.match(prompt, /DD\/MM\/YYYY/);
    assert.match(prompt, /New York/);
    assert.match(prompt, /remain in "text"|stay in "text"/i);
    assert.match(prompt, /ONLY for the LAST segment/);
    // L'exemple est une liste valide pour le schéma : fin d'un ordre, ordre entier, début d'un ordre.
    const example = JSON.parse(prompt.slice(prompt.lastIndexOf("\n[") + 1));
    assert.equal(validateData(prikaz(), example).ok, true);
    assert.deepEqual(example.map((item: any) => [item.continues_previous, item.continues_next]), [[true, false], [false, false], [false, true]]);
    assert.ok(example[0].date && example[0].place && example[0].number === null, "la suite se termine par une date et un lieu");
    assert.ok(example[2].date === null && example[2].place === null, "un ordre qui ne finit pas sur la page n'a ni date ni lieu");
  });

  test("libellés des onze champs dans les deux langues", () => {
    const labels = prikaz().labels ?? {};
    for (const language of ["fr", "en"]) {
      assert.deepEqual(Object.keys(labels[language] ?? {}), FIELDS, language);
      for (const field of FIELDS) assert.ok(labels[language]![field]!.label && labels[language]![field]!.help, `${language} ${field}`);
    }
  });

  test("page lue avec la version 1.0.0 : assemblable, rouverte avec la case décochée, enregistrable", () => {
    const profile = prikaz();
    // Assemblable : l'indication absente est inconnue, pas fausse.
    const blocks = assemble(profile.assembly!, [
      { pageIndex: 0, jobId: 1, name: "a.png", state: "done", data: [{ ...old, number: "№ 1", continues_previous: false, text: "Начало приказа и" }] },
      { pageIndex: 1, jobId: 2, name: "b.png", state: "done", data: [old] },
    ]);
    assert.deepEqual([blocks.length, blocks[0]!.uncertain], [1, []]);
    // Rouverte : le formulaire propose la case décochée, sans la compter comme une modification.
    const form = buildForm(profile.schema, profile.labels, "fr");
    assert.deepEqual(form.fields.filter((field: any) => field.kind === "checkbox").map((field: any) => field.name), ["continues_previous", "continues_next"]);
    const state = new FormState(form, [old], [old]);
    assert.equal(state.get(state.records[0]!.id, "continues_next"), false);
    assert.equal(state.modifiedCount(), 0);
    assert.equal(state.isDirty(), false);
    // Enregistrable : le formulaire fournit le champ, la validation l'exige et l'accepte.
    assert.deepEqual(state.toData(), [{ ...old, title_old: null, text_old: null, continues_next: false, signature_old: null }]);
    assert.equal(validateData(profile, state.toData()).ok, true);
    assert.equal(validateData(profile, [old]).ok, false, "à l'enregistrement, le champ est exigé");
  });
});

describe("texte réécrit à la lecture, assemblé en parallèle", () => {
  const WITH_OLD: AssemblyRules = { ...RULES, extraTextFields: ["text_old"] };

  test("même jointure et même recollage des mots coupés pour le texte supplémentaire", () => {
    const blocks = assemble(WITH_OLD, pages(
      [{ number: "№ 7", text: "В отряде нет чело-", text_old: "Въ отрядѣ нѣтъ чело-", continues_next: true }],
      [{ text: "века без дела.", text_old: "вѣка безъ дѣла.", continues_previous: true, continues_next: false }],
    ));
    assert.equal(blocks[0]!.text, "В отряде нет человека без дела.");
    assert.deepEqual(blocks[0]!.extraTexts, { text_old: { text: "Въ отрядѣ нѣтъ человѣка безъ дѣла.", complete: true, missing: [] } });
  });

  test("partie sans le champ (page lue avant lui) : texte signalé incomplet, le trou est visible", () => {
    const blocks = assemble(WITH_OLD, pages(
      [{ number: "№ 7", text: "Начало приказа и", continues_next: true }],
      [{ text: "его конец.", text_old: "его конецъ.", continues_previous: true, continues_next: false }],
    ));
    const extra = blocks[0]!.extraTexts!.text_old!;
    assert.deepEqual([extra.complete, extra.missing.map((page) => page.name)], [false, ["page-1.png"]]);
    assert.equal(extra.text, "[…] его конецъ.");
    assert.equal(blocks[0]!.text, "Начало приказа и его конец.");
  });

  test("sans la règle, un bloc ne porte pas de texte supplémentaire", () => {
    assert.equal("extraTexts" in assemble(RULES, pages([{ number: "№ 7", text: "Un.", text_old: "x" }]))[0]!, false);
  });

  test("exports : les deux textes du bloc, le second dit reconstruit, et incomplet quand il l'est", () => {
    const blocks = assemble(WITH_OLD, pages(
      [{ number: "№ 7", text: "Начало приказа и", continues_next: true }],
      [{ text: "его конец.", text_old: "его конецъ.", continues_previous: true, continues_next: false }],
    ));
    const view = {
      documentId: 1, name: "Recueil", profileId: "p", provider: "x", progress: { done: 2, total: 2 }, assembly: true, transforms: [],
      extraTextFields: [{ field: "text_old", label: { fr: "Texte en orthographe ancienne (reconstruit)" } }],
      blocks: blocks.map((block) => ({ ...block, sha256: "", transforms: [] })),
    };
    const text = exportText(view);
    assert.match(text, /\[Texte lu\]\nНачало приказа и его конец\./);
    assert.match(text, /\[Texte en orthographe ancienne \(reconstruit\) — TEXTE RECONSTRUIT[^\]]*\]\n\[INCOMPLET : .*page-1\.png.*\]\n\[…\] его конецъ\./);
    const json = exportJson(view) as { blocks: { extraTexts: unknown[] }[] };
    assert.deepEqual(json.blocks[0]!.extraTexts, [{
      field: "text_old", label: { fr: "Texte en orthographe ancienne (reconstruit)" }, text: "[…] его конецъ.",
      reconstructed: true, complete: false, missingPages: [{ pageIndex: 0, jobId: 100, name: "page-1.png" }],
    }]);
  });
});

describe("profil prikaz 1.5.0 : réécriture dans le même appel", () => {
  const prikaz = () => loadProfiles(join(import.meta.dirname, "..", "profiles")).get("prikaz")!;

  test("text_old suit text dans le schéma ; la réécriture n'est plus une transformation du profil", () => {
    const profile = prikaz();
    const schema = profile.schema as { items: { properties: Record<string, { type: unknown }>; required: string[] } };
    const names = Object.keys(schema.items.properties);
    assert.equal(names.indexOf("text_old"), names.indexOf("text") + 1);
    assert.ok(schema.items.required.includes("text_old"));
    assert.deepEqual(profile.transforms!.map((transform) => transform.id), ["fr", "en"], "des traductions, plus de réécriture");
    assert.deepEqual(profile.assembly!.extraTextFields, ["text_old"]);
    assert.equal(profile.settings.textField, "text", "le rappel de fin de page reste sur le texte moderne");
  });

  test("la consigne demande la réécriture mot pour mot et en donne les règles", () => {
    const { prompt } = prikaz();
    assert.match(prompt, /"text_old"/);
    assert.ok(prompt.indexOf('- "text":') < prompt.indexOf('- "text_old":'), "le texte lu d'abord, sa réécriture ensuite");
    for (const rule of ["ѣ", "і", "ъ", "ѳ", "ѵ", "-аго", "-ыя", "ея", "онѣ", "безполезный"]) assert.ok(prompt.includes(rule), rule);
    assert.match(prompt, /same words, in the same order/i);
    const example = JSON.parse(prompt.slice(prompt.lastIndexOf("\n[") + 1));
    assert.equal(validateData(prikaz(), example).ok, true);
    for (const item of example) assert.ok(typeof item.text_old === "string" && item.text_old.length > 0 && item.text_old !== item.text);
    assert.ok(example.at(-1).text.endsWith("-") && example.at(-1).text_old.endsWith("-"), "un mot coupé le reste dans les deux textes");
  });

  test("formulaire : deux zones de texte longues ; une page ancienne se rouvre et s'enregistre sans le champ", () => {
    const profile = prikaz();
    const form = buildForm(profile.schema, profile.labels, "fr");
    assert.deepEqual(form.fields.filter((field: any) => field.kind === "textarea").map((field: any) => field.name), ["text", "text_old"]);
    assert.match(form.fields.find((field: any) => field.name === "text_old")!.label, /reconstruit/);
    const old = { number: null, title: null, date: null, place: null, text: "Текст.", continues_previous: false, signature: null };
    const state = new FormState(form, [old], [old]);
    assert.equal(validateData(profile, state.toData()).ok, true);
  });
});
