// Règle « openUntilClosed » : seul un en-tête ouvre un bloc tant que le bloc courant n'est pas clos par
// un champ de fin (date ou lieu). Jointure des textes en Markdown (« markup »). Texte fictif.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, test } from "node:test";

import { exportJson, exportText } from "../src/assembly/export.ts";
import { assemble, blockKeys, joinTexts } from "../src/assembly/index.ts";
import type { AssemblyPage, AssemblyRules } from "../src/assembly/index.ts";
import { loadProfiles } from "../src/profiles/index.ts";

const BASE: AssemblyRules = {
  textField: "text", continuesField: "continues_previous", continuesNextField: "continues_next",
  keyFields: ["number", "date", "place"], headingFields: ["number"], closingFields: ["date", "place", "signature"],
  extraTextFields: ["text_old"], extraKeyFields: ["title"],
};
const OPEN: AssemblyRules = { ...BASE, openUntilClosed: true };
type Segment = Record<string, unknown>;
// Texte « ancien » de l'essai : le même, « е » devenu « ѣ » (la casse reste, un mot coupé se recolle pareil).
const old = (text: string) => text.replaceAll("е", "ѣ");
const segment = (values: Segment): Segment => ({
  number: null, title: null, date: null, place: null, continues_previous: false, continues_next: false,
  text_old: typeof values.text === "string" ? old(values.text) : null, ...values,
});
const pages = (...list: (Segment[] | null)[]): AssemblyPage[] => list.map((segments, pageIndex) => ({
  pageIndex, jobId: 100 + pageIndex, name: `page-${pageIndex + 1}.png`, state: segments === null ? "error" : "done",
  ...(segments && { data: segments.map(segment) }),
}));
const reasons = (block: { uncertain: { reason: string; pageIndex: number }[] }) => block.uncertain.map((item) => `${item.reason}@${item.pageIndex}`);

// Un long ordre lu « à l'ancienne » : le modèle a ouvert un segment à chaque intertitre, sans numéro ni « suite ».
const LONG = () => pages(
  [
    { number: "№ 50", title: "О лагере", text: "Вводная часть." },
    { text: "Раздел первый.\nПункт первый." },
  ],
  [
    { text: "Раздел второй.\nПункт второй." },
    { text: "Раздел третий." },
  ],
  [
    { text: "Заключение.\n3 мая 1930 г.\nПариж.", date: "03/05/1930", place: "Paris" },
    { number: "№ 51", text: "Объявляю благодарность.\n4 мая 1930 г.\nПариж.", date: "04/05/1930", place: "Paris" },
  ],
);

describe("openUntilClosed : seul un en-tête ouvre un bloc", () => {
  test("sans la règle, chaque segment non déclaré « suite » ouvre un bloc (comportement inchangé)", () => {
    const blocks = assemble(BASE, LONG());
    assert.deepEqual(blocks.map((block) => block.key.number), ["№ 50", null, null, null, null, "№ 51"]);
  });

  test("avec la règle, les segments sans en-tête rejoignent l'ordre ouvert jusqu'à sa date et son lieu", () => {
    const blocks = assemble(OPEN, LONG());
    assert.deepEqual(blocks.map((block) => block.key.number), ["№ 50", "№ 51"]);
    const [long, next] = blocks as [typeof blocks[0], typeof blocks[0]];
    assert.equal(long.id, "j100-s1");
    assert.deepEqual(long.key, { number: "№ 50", date: "03/05/1930", place: "Paris", title: "О лагере" });
    assert.equal(long.text, "Вводная часть.\nРаздел первый.\nПункт первый.\nРаздел второй.\nПункт второй.\nРаздел третий.\nЗаключение.\n3 мая 1930 г.\nПариж.");
    assert.equal(long.parts.map((part) => part.separator + part.text).join(""), long.text);
    assert.deepEqual(long.parts.map((part) => part.jobId), [100, 100, 101, 101, 102]);
    assert.deepEqual(long.uncertain, []);
    assert.deepEqual(next.uncertain, []);
  });

  test("le texte supplémentaire est joint de la même façon, partie par partie", () => {
    const [long] = assemble(OPEN, LONG());
    assert.equal(long!.extraTexts!.text_old!.text, old(long!.text));
    assert.equal(long!.extraTexts!.text_old!.complete, true);
  });

  test("l'un des deux champs de fin suffit à clore", () => {
    for (const closing of [{ date: "03/05/1930" }, { place: "Paris" }]) {
      const blocks = assemble(OPEN, pages([
        { number: "№ 1", text: "Начало." }, { text: "Конец.", ...closing }, { text: "Предисловие ко второй части." },
      ]));
      assert.deepEqual(blocks.map((block) => block.text), ["Начало.\nКонец.", "Предисловие ко второй части."]);
      assert.deepEqual(blocks.map(reasons), [[], []]);
    }
  });

  test("après un bloc clos, un segment sans en-tête ouvre un bloc (ordre sans numéro, avant-propos)", () => {
    const blocks = assemble(OPEN, pages(
      [{ number: "№ 1", text: "Текст.\n1 мая 1930 г.", date: "01/05/1930" }, { title: "Обращение", text: "Братья и сёстры!" }],
      [{ text: "Продолжение обращения.\n2 мая 1930 г.", date: "02/05/1930" }],
    ));
    assert.deepEqual(blocks.map((block) => [block.key.number, block.key.title, block.key.date]), [["№ 1", null, "01/05/1930"], [null, "Обращение", "02/05/1930"]]);
    assert.equal(blocks[1]!.text, "Братья и сёстры!\nПродолжение обращения.\n2 мая 1930 г.");
  });

  test("ordre daté sous son en-tête et qui annonce une suite : la date ne le clôt pas, ses pages sans en-tête s'y rattachent jusqu'à la signature", () => {
    const blocks = assemble(OPEN, pages(
      [{ number: "№ 1", date: "01/05/1930", place: "Paris", text: "Приказываю собраться.", continues_next: true }],
      [{ text: "Раздел первый." }],
      [{ text: "Раздел второй.", signature: "Начальник отряда Н. Петров" }, { text: "Объявление без номера." }],
    ));
    assert.deepEqual(blocks.map((block) => block.text), ["Приказываю собраться.\nРаздел первый.\nРаздел второй.", "Объявление без номера."]);
    assert.deepEqual(blocks[0]!.key, { number: "№ 1", date: "01/05/1930", place: "Paris", title: null });
    assert.deepEqual(blocks.map(reasons), [[], []]);
  });

  test("le même ordre sans suite annoncée est clos dès l'ouverture : le segment suivant sans en-tête ouvre un bloc", () => {
    const blocks = assemble(OPEN, pages(
      [{ number: "№ 1", date: "01/05/1930", place: "Paris", text: "Приказываю собраться.", continues_next: false }],
      [{ text: "Раздел первый." }],
      [{ text: "Раздел второй.", signature: "Начальник отряда Н. Петров" }],
    ));
    assert.deepEqual(blocks.map((block) => block.text), ["Приказываю собраться.", "Раздел первый.\nРаздел второй."]);
    // Clos, une suite DÉCLARÉE s'y rattache toujours.
    const declared = assemble(OPEN, pages([{ number: "№ 1", date: "01/05/1930", text: "Приказываю собраться и" }], [{ text: "выступить.", continues_previous: true }, { text: "Объявление без номера." }]));
    assert.deepEqual(declared.map((block) => block.text), ["Приказываю собраться и выступить.", "Объявление без номера."]);
  });

  test("champ de fin sur un segment qui annonce une suite, puis un nouvel en-tête sans autre fin : le bloc précédent est signalé", () => {
    const blocks = assemble(OPEN, pages(
      [{ number: "№ 1", date: "01/05/1930", text: "Приказываю собраться.", continues_next: true }],
      [{ text: "Раздел первый.", continues_next: true }, ],
      [{ number: "№ 2", text: "Другой приказ.", signature: "Н. Петров" }],
    ));
    assert.deepEqual(blocks.map((block) => block.text), ["Приказываю собраться.\nРаздел первый.", "Другой приказ."]);
    assert.deepEqual(reasons(blocks[0]!).includes("heading_before_end@2"), true);
  });

  test("premier segment d'une page, non déclaré « suite » : rattaché ; une phrase coupée ou un mot coupé sont recollés", () => {
    const sentence = assemble(OPEN, pages([{ number: "№ 1", text: "Приказываю всем отрядам собраться и" }], [{ text: "выступить утром." }]));
    assert.deepEqual([sentence.length, sentence[0]!.text, reasons(sentence[0]!)], [1, "Приказываю всем отрядам собраться и выступить утром.", []]);
    const word = assemble(OPEN, pages([{ number: "№ 1", text: "Представить спис-" }], [{ text: "ки к сроку." }]));
    assert.deepEqual([word[0]!.text, word[0]!.extraTexts!.text_old!.text], ["Представить списки к сроку.", "Прѣдставить списки к сроку."]);
    const paragraph = assemble(OPEN, pages([{ number: "№ 1", text: "Первый раздел окончен." }], [{ text: "Второй раздел." }]));
    assert.equal(paragraph[0]!.text, "Первый раздел окончен.\nВторой раздел.");
  });

  test("les deux pages se contredisaient sur la suite : la règle tranche, sans drapeau", () => {
    const blocks = assemble(OPEN, pages([{ number: "№ 1", text: "Начало и", continues_next: true }], [{ text: "конец." }]));
    assert.deepEqual([blocks.length, reasons(blocks[0]!)], [1, []]);
  });
});

describe("openUntilClosed : ce qui reste signalé", () => {
  test("un en-tête arrive alors que l'ordre précédent n'a ni date ni lieu : nouveau bloc, le précédent est signalé", () => {
    const blocks = assemble(OPEN, pages(
      [{ number: "№ 1", text: "Текст без даты." }],
      [{ text: "Ещё текст." }, { number: "№ 2", text: "Другой приказ.\n2 мая 1930 г.", date: "02/05/1930" }],
    ));
    assert.deepEqual(blocks.map((block) => block.key.number), ["№ 1", "№ 2"]);
    assert.deepEqual(blocks.map(reasons), [["heading_before_end@1"], []]);
    assert.equal(blocks[0]!.text, "Текст без даты.\nЕщё текст.");
  });

  test("sans la règle, ce drapeau n'existe pas", () => {
    const blocks = assemble(BASE, pages([{ number: "№ 1", text: "Текст без даты." }], [{ number: "№ 2", text: "Другой." }]));
    assert.deepEqual(blocks.map(reasons), [[], []]);
  });

  test("page manquante avant un segment sans en-tête : rattaché, mais jamais en silence", () => {
    const blocks = assemble(OPEN, pages(
      [{ number: "№ 1", text: "Начало." }], null,
      [{ text: "Конец.\n3 мая 1930 г.", date: "03/05/1930" }, { number: "№ 2", text: "Другой.\n4 мая 1930 г.", date: "04/05/1930" }],
    ));
    assert.deepEqual(blocks.map((block) => block.key.number), ["№ 1", "№ 2"]);
    assert.deepEqual(blocks.map(reasons), [["missing_page@1"], []]);
    assert.equal(blocks[0]!.text, "Начало.\nКонец.\n3 мая 1930 г.");
  });

  test("page manquante avant un en-tête : la page manquante est signalée, pas l'absence de fin", () => {
    const blocks = assemble(OPEN, pages([{ number: "№ 1", text: "Начало." }], null, [{ number: "№ 2", text: "Другой." }]));
    assert.deepEqual(blocks.map(reasons), [["missing_page@1"], []]);
  });

  test("page manquante après un bloc clos : le segment sans en-tête ouvre un bloc, signalé comme avant", () => {
    const blocks = assemble(OPEN, pages([{ number: "№ 1", text: "Текст.\n1 мая 1930 г.", date: "01/05/1930" }], null, [{ text: "Неизвестно чей текст." }]));
    assert.deepEqual(blocks.map(reasons), [["missing_page@1"], ["missing_page@1"]]);
  });

  test("valeurs contradictoires d'un segment rattaché : signalées, la première est gardée", () => {
    const blocks = assemble(OPEN, pages([{ number: "№ 1", title: "О лагере", text: "Начало." }, { title: "Раздел", text: "Продолжение." }]));
    assert.deepEqual([blocks.length, blocks[0]!.key.title, reasons(blocks[0]!)], [1, "О лагере", ["conflicting_key@0"]]);
  });

  test("le dernier ordre du document, jamais clos, n'est pas signalé pour autant ; une suite annoncée sans page l'est", () => {
    assert.deepEqual(assemble(OPEN, pages([{ number: "№ 1", text: "Текст." }])).map(reasons), [[]]);
    assert.deepEqual(assemble(OPEN, pages([{ number: "№ 1", text: "Текст и", continues_next: true }])).map(reasons), [["unfinished@0"]]);
  });
});

describe("openUntilClosed : identité des blocs", () => {
  test("le bloc d'un ordre garde son identité quand la règle lui rattache ses sections", () => {
    const before = blockKeys(assemble(BASE, LONG()));
    const after = blockKeys(assemble(OPEN, LONG()));
    assert.equal(after.length, 2);
    assert.equal(after[0], before[0], "ordre № 50 : même identité, ses traductions restent rattachées (et périmées, le texte a changé)");
    assert.equal(after[1], before[5], "ordre № 51");
    assert.ok(before.slice(1, 5).every((key) => !after.includes(key)), "les anciens blocs de section n'existent plus");
  });

  test("un bloc sans en-tête garde l'identité de son segment d'ouverture, quoi qu'on lui rattache", () => {
    const alone = blockKeys(assemble(OPEN, pages([{ text: "Предисловие." }])));
    const extended = blockKeys(assemble(OPEN, pages([{ text: "Предисловие." }, { text: "Его продолжение." }])));
    assert.deepEqual(extended, alone);
  });
});

describe("openUntilClosed : déclaration du profil", () => {
  const load = (assembly: Record<string, unknown>) => {
    const dir = mkdtempSync(join(tmpdir(), "vision-profil-"));
    try {
      mkdirSync(join(dir, "essai"));
      writeFileSync(join(dir, "essai", "schema.json"), JSON.stringify({
        type: "array",
        items: { type: "object", properties: { number: { type: ["string", "null"] }, date: { type: ["string", "null"] }, text: { type: "string" }, suite: { type: "boolean" } }, required: ["text"] },
      }));
      writeFileSync(join(dir, "essai", "prompt.md"), "Lis la page.");
      writeFileSync(join(dir, "essai", "profile.json"), JSON.stringify({ version: "1.0.0", assembly: { textField: "text", continuesField: "suite", keyFields: ["number", "date"], ...assembly } }));
      return loadProfiles(dir).get("essai")!;
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };

  test("la règle demande des champs de fin ; elle est un booléen, le balisage est « markdown » ou rien", () => {
    assert.equal(load({ closingFields: ["date"], openUntilClosed: true, markup: "markdown" }).assembly!.openUntilClosed, true);
    assert.throws(() => load({ openUntilClosed: true }), /Profil « essai ».*openUntilClosed.*closingFields/);
    assert.throws(() => load({ closingFields: [], openUntilClosed: true }), /openUntilClosed.*closingFields/);
    assert.throws(() => load({ closingFields: ["date"], openUntilClosed: "oui" }), /openUntilClosed/);
    assert.throws(() => load({ markup: "html" }), /markup/);
  });
});

describe("markup « markdown » : jointure entre deux pages", () => {
  const MD: AssemblyRules = { ...OPEN, markup: "markdown" };

  test("un titre ou une citation en tête de page commence sur sa propre ligne ; un titre en fin de page aussi", () => {
    assert.deepEqual(joinTexts("Конец абзаца.", "## Раздел второй\nТекст.", " ", "markdown"), { previous: "Конец абзаца.", separator: "\n" });
    assert.deepEqual(joinTexts("Конец абзаца.", "> Замечание.", " ", "markdown"), { previous: "Конец абзаца.", separator: "\n" });
    assert.deepEqual(joinTexts("Текст.\n### Пункт", "Текст пункта.", " ", "markdown"), { previous: "Текст.\n### Пункт", separator: "\n" });
    assert.deepEqual(joinTexts("слово и", "другое слово", " ", "markdown"), { previous: "слово и", separator: " " });
    assert.deepEqual(joinTexts("спис-", "ки", " ", "markdown"), { previous: "спис", separator: "" });
    assert.deepEqual(joinTexts("Текст #5 и", "#6 тоже, а также \\# знак", " ", "markdown").separator, " ", "« # » sans espace n'est pas un titre");
  });

  test("sans le balisage déclaré, la jointure ne regarde pas ces marques", () => {
    assert.deepEqual(joinTexts("Конец абзаца.", "## Раздел", " "), { previous: "Конец абзаца.", separator: " " });
    const blocks = assemble(OPEN, pages([{ number: "№ 1", text: "Начало и", continues_next: true }], [{ text: "## Раздел", continues_previous: true }]));
    assert.equal(blocks[0]!.text, "Начало и ## Раздел");
  });

  test("ordre long en Markdown sur trois pages : un bloc, les titres sur leur ligne dans les deux textes", () => {
    const blocks = assemble(MD, pages(
      [{ number: "№ 50", text: "Вводная часть.\n# Глава первая\nТекст главы, который про-", continues_next: true }],
      [{ text: "должается здесь.\n## Раздел", continues_previous: true, continues_next: true }],
      [{ text: "> **Замечание.** Важно.\n3 мая 1930 г.", continues_previous: true, date: "03/05/1930" }],
    ));
    assert.equal(blocks.length, 1);
    assert.equal(blocks[0]!.text, "Вводная часть.\n# Глава первая\nТекст главы, который продолжается здесь.\n## Раздел\n> **Замечание.** Важно.\n3 мая 1930 г.");
    assert.equal(blocks[0]!.extraTexts!.text_old!.text, old(blocks[0]!.text));
    assert.deepEqual(blocks[0]!.uncertain, []);
  });
});

describe("exports : le Markdown reste tel quel", () => {
  test("texte et JSON gardent les marques, sans conversion", () => {
    const blocks = assemble({ ...OPEN, markup: "markdown" }, pages([{ number: "№ 1", text: "# Глава\nТекст с *курсивом*.\n> Замечание.\n1 мая 1930 г.", date: "01/05/1930" }]));
    const view = {
      documentId: 1, name: "Recueil", profileId: "p", provider: "x", progress: { done: 1, total: 1 }, assembly: true, transforms: [],
      extraTextFields: [{ field: "text_old", label: { fr: "Texte ancien" } }], blocks: blocks.map((block) => ({ ...block, sha256: "", transforms: [] })),
    };
    assert.match(exportText(view), /\[Texte lu\]\n# Глава\nТекст с \*курсивом\*\.\n> Замечание\.\n1 мая 1930 г\./);
    const json = exportJson(view) as { blocks: { text: string; extraTexts: { text: string }[] }[] };
    assert.equal(json.blocks[0]!.text, blocks[0]!.text);
    assert.equal(json.blocks[0]!.extraTexts[0]!.text, old(blocks[0]!.text));
  });
});

describe("endFields : champ du bloc montré à la fin d'un texte", () => {
  const load = (assembly: Record<string, unknown>) => {
    const dir = mkdtempSync(join(tmpdir(), "vision-profil-"));
    try {
      mkdirSync(join(dir, "essai"));
      writeFileSync(join(dir, "essai", "schema.json"), JSON.stringify({
        type: "array",
        items: { type: "object", properties: { number: { type: ["string", "null"] }, signe: { type: ["string", "null"] }, text: { type: "string" }, text_old: { type: ["string", "null"] }, suite: { type: "boolean" } }, required: ["text"] },
      }));
      writeFileSync(join(dir, "essai", "prompt.md"), "Lis la page.");
      writeFileSync(join(dir, "essai", "profile.json"), JSON.stringify({ version: "1.0.0", assembly: { textField: "text", continuesField: "suite", keyFields: ["number"], extraTextFields: ["text_old"], extraKeyFields: ["signe"], ...assembly } }));
      return loadProfiles(dir).get("essai")!;
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };

  test("un texte du bloc d'un côté, un champ gardé avec le bloc de l'autre", () => {
    assert.deepEqual(load({ endFields: { text: "signe", text_old: "number" } }).assembly!.endFields, { text: "signe", text_old: "number" });
    assert.throws(() => load({ endFields: { autre: "signe" } }), /Profil « essai ».*endFields.*autre/);
    assert.throws(() => load({ endFields: { text: "text_old" } }), /endFields.*text_old/);
    assert.throws(() => load({ endFields: { text: 3 } }), /endFields/);
  });
});
