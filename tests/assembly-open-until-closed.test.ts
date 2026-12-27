// Règle « openUntilClosed » : seul un en-tête ouvre un bloc tant que le bloc courant n'est pas clos par
// un champ de fin (date ou lieu). Jointure des textes en Markdown (« markup »). Texte fictif.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, test } from "node:test";

import { exportJson, exportText } from "../src/assembly/export.ts";
import { assemble, blockKeys, joinTexts } from "../src/assembly/index.ts";
import type { AssemblyPage, AssemblyRules } from "../src/assembly/index.ts";
import { loadProfiles } from "../src/profiles/index.ts";
import { parseInline, parseMarkdown } from "../web/assets/js/lib/markdown.js";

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
    // Rien n'annonçait de suite d'un segment à l'autre : chaque page rattachée est nommée.
    assert.deepEqual(reasons(long), ["attached_without_continuation@0", "attached_without_continuation@1", "attached_without_continuation@2"]);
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
      assert.deepEqual(blocks.map(reasons), [["attached_without_continuation@0"], []]);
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
    assert.deepEqual(blocks.map(reasons), [["attached_without_continuation@2"], []]);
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
    assert.deepEqual([sentence.length, sentence[0]!.text, reasons(sentence[0]!)], [1, "Приказываю всем отрядам собраться и выступить утром.", ["attached_without_continuation@1"]]);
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
    assert.deepEqual(blocks.map(reasons), [["attached_without_continuation@1", "heading_before_end@1"], []]);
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
    assert.deepEqual(blocks.map(reasons), [["missing_page@1", "attached_without_continuation@2"], []]);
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
    assert.deepEqual([blocks.length, blocks[0]!.key.title, reasons(blocks[0]!)], [1, "О лагере", ["attached_without_continuation@0", "conflicting_key@0"]]);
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

describe("markup « markdown » : mot coupé en fin de page sous une marque", () => {
  const MD: AssemblyRules = { ...OPEN, markup: "markdown" };

  test("citation poursuivie : le mot coupé est recollé dans la même ligne de citation, la marque de reprise retirée", () => {
    assert.deepEqual(joinTexts("> Списки пода-", "> ются заранее.", " ", "markdown"), { previous: "> Списки пода", separator: "", next: "ются заранее." });
    assert.deepEqual(joinTexts("Текст.\n> Списки пода-", ">ются заранее.\nДальше.", " ", "markdown"), { previous: "Текст.\n> Списки пода", separator: "", next: "ются заранее.\nДальше." });
    // Sans coupure de mot (ou reprise par une majuscule) : la reprise garde sa ligne, dans la même citation.
    assert.deepEqual(joinTexts("> Списки подаются заранее.", "> Опоздавшие не допускаются.", " ", "markdown"), { previous: "> Списки подаются заранее.", separator: "\n" });
    assert.deepEqual(joinTexts("> Отряд из Сен-", "> Дени прибыл.", " ", "markdown"), { previous: "> Отряд из Сен-", separator: "\n" });
    // Une citation qui ouvre la page après un texte courant, ou un titre : rien ne se recolle.
    assert.deepEqual(joinTexts("Списки пода-", "> ются заранее.", " ", "markdown"), { previous: "Списки пода-", separator: "\n" });
    assert.deepEqual(joinTexts("> Списки пода-", "# ются", " ", "markdown"), { previous: "> Списки пода-", separator: "\n" });
  });

  test("emphase fermée sur un mot coupé : recollée quand la page suivante reprend par la même marque", () => {
    assert.deepEqual(joinTexts("Иметь **снаря-**", "**жение** при себе.", " ", "markdown"), { previous: "Иметь **снаря", separator: "", next: "жение** при себе." });
    assert.deepEqual(joinTexts("Подать *имен-*", "*ные* списки.", " ", "markdown"), { previous: "Подать *имен", separator: "", next: "ные* списки." });
    assert.deepEqual(joinTexts("***важ-***", "***но***", " ", "markdown"), { previous: "***важ", separator: "", next: "но***" });
    // Dans une citation poursuivie aussi.
    assert.deepEqual(joinTexts("> Иметь **снаря-**", "> **жение** при себе.", " ", "markdown"), { previous: "> Иметь **снаря", separator: "", next: "жение** при себе." });
    // Marques différentes, majuscule, ou marque absente d'un côté : rien n'est recollé.
    assert.deepEqual(joinTexts("Иметь **снаря-**", "*жение* при себе.", " ", "markdown"), { previous: "Иметь **снаря-**", separator: " " });
    assert.deepEqual(joinTexts("Иметь *снаря-*", "**жение** при себе.", " ", "markdown"), { previous: "Иметь *снаря-*", separator: " " });
    assert.deepEqual(joinTexts("Иметь **снаря-**", "жение при себе.", " ", "markdown"), { previous: "Иметь **снаря-**", separator: " " });
    assert.deepEqual(joinTexts("Из **Сен-**", "**Дени** прибыл.", " ", "markdown"), { previous: "Из **Сен-**", separator: " " });
    assert.deepEqual(joinTexts("Знак-\\*", "*слово* дальше", " ", "markdown"), { previous: "Знак-\\*", separator: " " });
    // Sans le balisage déclaré : comportement inchangé.
    assert.deepEqual(joinTexts("Иметь **снаря-**", "**жение** при себе.", " "), { previous: "Иметь **снаря-**", separator: " " });
    assert.deepEqual(joinTexts("> Списки пода-", "> ются заранее.", " "), { previous: "> Списки пода-", separator: " " });
  });

  test("assemblage : le texte, le texte ancien et les parties portent le mot recollé ; la citation reste une citation", () => {
    const quote = assemble(MD, pages(
      [{ number: "№ 7", text: "Сбор утром.\n> **Замечание.** Списки пода-", continues_next: true }],
      [{ text: "> ются заранее.\n> Опоздавшие не допускаются.\n3 мая 1930 г.", continues_previous: true, date: "03/05/1930" }],
    ));
    assert.equal(quote[0]!.text, "Сбор утром.\n> **Замечание.** Списки подаются заранее.\n> Опоздавшие не допускаются.\n3 мая 1930 г.");
    assert.equal(quote[0]!.extraTexts!.text_old!.text, old(quote[0]!.text));
    assert.equal(quote[0]!.parts.map((part) => part.separator + part.text).join(""), quote[0]!.text);
    assert.deepEqual(quote[0]!.parts.map((part) => part.text), ["Сбор утром.\n> **Замечание.** Списки пода", "ются заранее.\n> Опоздавшие не допускаются.\n3 мая 1930 г."]);
    assert.deepEqual(parseMarkdown(quote[0]!.text).map((block: { type: string; paragraphs?: unknown[] }) => [block.type, block.paragraphs?.length ?? 0]), [["paragraph", 0], ["quote", 2], ["paragraph", 0]]);

    // Citation poursuivie sans mot coupé : deux lignes « > » qui se suivent, une seule citation.
    const whole = assemble(MD, pages(
      [{ number: "№ 8", text: "> Списки подаются заранее.", continues_next: true }],
      [{ text: "> Опоздавшие не допускаются.", continues_previous: true, date: "03/05/1930" }],
    ));
    assert.equal(whole[0]!.text, "> Списки подаются заранее.\n> Опоздавшие не допускаются.");
    assert.deepEqual(parseMarkdown(whole[0]!.text).map((block: { type: string }) => block.type), ["quote"]);

    const bold = assemble(MD, pages(
      [{ number: "№ 9", text: "Каждому иметь походное **снаря-**", continues_next: true }],
      [{ text: "**жение** и паёк.\n3 мая 1930 г.", continues_previous: true, date: "03/05/1930" }],
    ));
    assert.equal(bold[0]!.text, "Каждому иметь походное **снаряжение** и паёк.\n3 мая 1930 г.");
    assert.equal(bold[0]!.extraTexts!.text_old!.text, old(bold[0]!.text));
    assert.deepEqual(bold[0]!.parts.map((part) => part.separator + part.text), ["Каждому иметь походное **снаря", "жение** и паёк.\n3 мая 1930 г."]);
    assert.deepEqual(parseInline("Каждому иметь походное **снаряжение** и паёк."), [
      { type: "text", text: "Каждому иметь походное " }, { type: "strong", children: [{ type: "text", text: "снаряжение" }] }, { type: "text", text: " и паёк." },
    ]);
  });

  test("règle openUntilClosed : une page non déclarée « suite » après un mot coupé sous emphase est recollée aussi", () => {
    const blocks = assemble(MD, pages([{ number: "№ 1", text: "Иметь **снаря-**", continues_next: true }], [{ text: "**жение** при себе.\n3 мая 1930 г.", date: "03/05/1930" }]));
    assert.deepEqual([blocks.length, blocks[0]!.text], [1, "Иметь **снаряжение** при себе.\n3 мая 1930 г."]);
  });

  test("identité d'un bloc sans en-tête : la même avant et après le recollage d'un mot coupé sous emphase", () => {
    const rules: AssemblyRules = { ...BASE, markup: "markdown" };
    const first = [{ text: "Объявление: иметь **снаря-**", continues_next: true }];
    const alone = assemble(rules, pages(first));
    const joined = assemble(rules, pages(first, [{ text: "**жение** при себе.", continues_previous: true }]));
    assert.equal(joined[0]!.text, "Объявление: иметь **снаряжение** при себе.");
    assert.deepEqual(blockKeys(joined), blockKeys(alone));
  });
});

describe("openUntilClosed : rattachement sans annonce de suite", () => {
  test("ordre jamais clos suivi d'un texte sans en-tête en dernière page : rattaché, et le bloc le signale avec la page", () => {
    const blocks = assemble(OPEN, pages(
      [{ number: "№ 50", text: "Приказываю открыть лагерь." }],
      [{ text: "Оглавление.\nПриказ № 49 … 3" }, { text: "Приказ № 50 … 7" }],
    ));
    assert.equal(blocks.length, 1);
    assert.deepEqual(reasons(blocks[0]!), ["attached_without_continuation@1"], "une seule fois par page");
    assert.deepEqual(blocks[0]!.uncertain[0], { reason: "attached_without_continuation", pageIndex: 1, jobId: 101, name: "page-2.png" });
  });

  test("chaque page concernée est nommée, dans la même page que l'en-tête aussi", () => {
    const blocks = assemble(OPEN, LONG());
    assert.deepEqual(blocks.map(reasons), [["attached_without_continuation@0", "attached_without_continuation@1", "attached_without_continuation@2"], []]);
  });

  test("suite annoncée par la page précédente, ou déclarée par le segment : une page bien lue d'un long ordre n'est pas touchée", () => {
    const announced = assemble(OPEN, pages(
      [{ number: "№ 1", text: "Вводная часть.", continues_next: true }],
      [{ text: "Раздел первый.", continues_next: true }],
      [{ text: "Раздел второй.\n3 мая 1930 г.", date: "03/05/1930" }],
    ));
    assert.deepEqual([announced.length, reasons(announced[0]!)], [1, []]);
    const declared = assemble(OPEN, pages(
      [{ number: "№ 1", text: "Вводная часть." }],
      [{ text: "Раздел первый.", continues_previous: true }],
      [{ text: "Раздел второй.\n3 мая 1930 г.", continues_previous: true, date: "03/05/1930" }],
    ));
    assert.deepEqual([declared.length, reasons(declared[0]!).filter((reason) => reason.startsWith("attached"))], [1, []]);
    // Ordre inachevé sans rattachement de ce type : les motifs existants, rien de plus.
    assert.deepEqual(reasons(assemble(OPEN, pages([{ number: "№ 1", text: "Текст без даты." }]))[0]!), []);
    const unfinished = assemble(OPEN, pages([{ number: "№ 1", text: "Начало и", continues_next: true }], [{ text: "продолжение без конца,", continues_previous: true, continues_next: true }]));
    assert.deepEqual(reasons(unfinished[0]!), ["unfinished@1"]);
  });

  test("sans la règle openUntilClosed, le motif n'existe pas", () => {
    assert.equal(assemble(BASE, LONG()).flatMap(reasons).some((reason) => reason.startsWith("attached")), false);
  });

  test("export : le motif est dit en clair ; « ni date, ni lieu, ni signature » pour un en-tête avant la fin", () => {
    const view = (blocks: ReturnType<typeof assemble>) => ({
      documentId: 1, name: "Recueil", profileId: "p", provider: "x", progress: { done: 2, total: 2 }, assembly: true, transforms: [],
      blocks: blocks.map((block) => ({ ...block, sha256: "", transforms: [] })),
    });
    const open = exportText(view(assemble(OPEN, pages([{ number: "№ 50", text: "Приказываю." }], [{ text: "Оглавление." }]))));
    assert.match(open, /rattaché à ce bloc sans qu'une suite ait été annoncée.*\(page-2\.png\)/);
    const headed = exportText(view(assemble(OPEN, pages([{ number: "№ 1", text: "Текст." }], [{ number: "№ 2", text: "Другой.", date: "03/05/1930" }]))));
    assert.match(headed, /ni date, ni lieu, ni signature/);
  });

  test("libellés des motifs en français et en anglais", () => {
    for (const locale of ["fr", "en"]) {
      const catalog = JSON.parse(readFileSync(new URL(`../web/assets/locales/${locale}.json`, import.meta.url), "utf8"));
      assert.equal(typeof catalog["blocks.reason.attached_without_continuation"], "string", locale);
      assert.match(catalog["blocks.reason.heading_before_end"], locale === "fr" ? /ni date, ni lieu, ni signature/ : /no date, place or signature/, locale);
    }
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

describe("startFields : un texte titré que rien n'annonçait ouvre son bloc", () => {
  const START: AssemblyRules = { ...OPEN, startFields: ["title"] };
  // Deux textes annexes sans numéro d'ordre : le premier n'a ni date ni lieu, le second commence sur la même page.
  const ANNEXES = () => pages(
    [{ title: "Программа", text: "1. Первый пункт.", continues_next: true }],
    [
      { text: "2. Второй пункт.", continues_previous: true },
      { title: "О роверах", text: "Дорогие друзья!", continues_next: true },
    ],
    [{ text: "Конец письма.\n14 июня 1924 г.", continues_previous: true, date: "14/06/1924" }],
  );

  test("sans la règle, le second texte est rattaché au premier et signalé (comportement inchangé)", () => {
    const blocks = assemble(OPEN, ANNEXES());
    assert.equal(blocks.length, 1);
    assert.deepEqual(reasons(blocks[0]!), ["attached_without_continuation@1", "conflicting_key@1"]);
  });

  test("avec la règle, le second texte ouvre son bloc, sans signalement de part ni d'autre", () => {
    const blocks = assemble(START, ANNEXES());
    assert.deepEqual(blocks.map((block) => block.key.title), ["Программа", "О роверах"]);
    assert.deepEqual(blocks.map((block) => block.id), ["j100-s1", "j101-s2"]);
    assert.match(blocks[0]!.text, /^1\. Первый пункт\.\s2\. Второй пункт\.$/u);
    assert.match(blocks[1]!.text, /^Дорогие друзья!\sКонец письма\.\n14 июня 1924 г\.$/u);
    assert.match(blocks[1]!.extraTexts!.text_old!.text, /^Дорогиѣ друзья!/u);
    assert.equal(blocks[1]!.key.date, "14/06/1924");
    assert.equal(blocks[0]!.key.date, null);
    assert.deepEqual(blocks.flatMap(reasons), []);
  });

  test("en tête de page aussi, quand la page précédente dit que son texte est terminé", () => {
    const blocks = assemble(START, pages(
      [{ title: "Программа", text: "Весь текст." }],
      [{ title: "О роверах", text: "Дорогие друзья!" }],
    ));
    assert.deepEqual(blocks.map((block) => block.key.title), ["Программа", "О роверах"]);
    assert.deepEqual(blocks.flatMap(reasons), []);
  });

  test("ordre numéroté sans date, lieu ni signature : le texte titré ouvre son bloc, et les deux sont signalés", () => {
    // Même page : le premier texte, comme la consigne le veut, ne continue pas. Un intertitre pris pour un titre
    // couperait l'ordre : ni la partie restée ni la partie détachée ne passent sans alerte.
    const same = assemble(START, pages([
      { number: "№ 7", title: "О лагере", text: "Лагерь открывается в июле." },
      { title: "Снаряжение", text: "Каждому иметь котелок.\n5 июня 1925 г.", date: "05/06/1925" },
    ]));
    assert.deepEqual(same.map((block) => block.key.title), ["О лагере", "Снаряжение"]);
    assert.deepEqual(same.map(reasons), [["title_before_end@0"], ["title_before_end@0"]]);
    const next = assemble(START, pages([{ number: "№ 9", text: "Общие положения." }], [{ title: "Раздел второй", text: "Пункт второй.", date: "03/05/1930" }]));
    assert.deepEqual(next.map(reasons), [["title_before_end@1"], ["title_before_end@1"]]);
    // L'ordre clos par sa date : rien à signaler.
    const closed = assemble(START, pages([{ number: "№ 9", text: "Общие положения.", date: "01/05/1930" }, { title: "О роверах", text: "Письмо." }]));
    assert.deepEqual(closed.map(reasons), [[], []]);
  });

  test("un intertitre lu comme un titre reste dans l'ordre quand une suite était annoncée", () => {
    const blocks = assemble(START, pages(
      [{ number: "№ 50", title: "О лагере", text: "Вводная часть.", continues_next: true }],
      [{ title: "Раздел второй", text: "Пункт второй.\n3 мая 1930 г.", date: "03/05/1930" }],
    ));
    assert.equal(blocks.length, 1);
    assert.equal(blocks[0]!.key.title, "О лагере");
  });

  test("un passage sans titre que rien n'annonçait reste rattaché et signalé", () => {
    const blocks = assemble(START, pages(
      [{ number: "№ 50", text: "Вводная часть." }, { text: "Оглавление." }],
    ));
    assert.equal(blocks.length, 1);
    assert.deepEqual(reasons(blocks[0]!), ["attached_without_continuation@0"]);
  });

  test("après une page manquante, le texte titré reste rattaché : on ne sait pas ce qui précède", () => {
    const blocks = assemble(START, pages(
      [{ number: "№ 50", text: "Вводная часть." }],
      null,
      [{ title: "О роверах", text: "Дорогие друзья!" }],
    ));
    assert.equal(blocks.length, 1);
    assert.ok(reasons(blocks[0]!).includes("missing_page@1"));
  });

  test("un bloc sans en-tête porte son titre dans son nom ; un ordre numéroté garde le sien", () => {
    const blocks = assemble(START, [...ANNEXES(), ...pages([{ number: "№ 51", title: "О лагере", text: "Текст.", date: "04/05/1930" }]).map((page) => ({ ...page, pageIndex: 3, jobId: 103 }))]);
    assert.deepEqual(blocks.map((block) => block.title), ["Программа", "О роверах · 14/06/1924", "№ 51 · 04/05/1930"]);
    // Sans la règle, le nom reste celui des champs clés.
    assert.deepEqual(assemble(OPEN, ANNEXES()).map((block) => block.title), ["14/06/1924"]);
  });

  test("le profil prikaz emploie la règle sur le titre", () => {
    const profile = loadProfiles(join(import.meta.dirname, "..", "profiles")).get("prikaz")!;
    assert.deepEqual(profile.assembly?.startFields, ["title"]);
  });

  test("un champ de départ inconnu du schéma est refusé au chargement", () => {
    const dir = mkdtempSync(join(tmpdir(), "vision-start-"));
    try {
      const source = join(import.meta.dirname, "..", "profiles", "prikaz");
      mkdirSync(join(dir, "prikaz"));
      for (const file of ["schema.json", "prompt.md", "translate-fr.md", "translate-en.md", "labels.json", "glossary.json"]) {
        writeFileSync(join(dir, "prikaz", file), readFileSync(join(source, file)));
      }
      const manifest = JSON.parse(readFileSync(join(source, "profile.json"), "utf8"));
      manifest.assembly.startFields = ["absent"];
      writeFileSync(join(dir, "prikaz", "profile.json"), JSON.stringify(manifest));
      assert.throws(() => loadProfiles(dir), /startFields/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("tableaux : la jointure des pages ne touche pas aux lignes d'un tableau", () => {
  const MD: AssemblyRules = { ...OPEN, markup: "markdown" };
  test("un tableau qui continue sur la page suivante : ses lignes se suivent, rien n'est recollé", () => {
    assert.deepEqual(joinTexts("| 20 пон. | столяр-", "| ное дело | Читальня |", " ", "markdown"), { previous: "| 20 пон. | столяр-", separator: "\n" });
    assert.deepEqual(joinTexts("| a | b |", "| c | d |", " ", "markdown"), { previous: "| a | b |", separator: "\n" });
  });

  test("texte après un tableau, tableau après un texte : chacun sur sa ligne, même après un mot coupé", () => {
    assert.deepEqual(joinTexts("Текст.\n| a | b", "и т. д.", " ", "markdown"), { previous: "Текст.\n| a | b", separator: "\n" });
    assert.deepEqual(joinTexts("Расписание сле-", "| a | b |", " ", "markdown"), { previous: "Расписание сле-", separator: "\n" });
    // Une ligne de tableau décalée par des espaces reste une ligne de tableau, comme pour l'analyse.
    assert.deepEqual(joinTexts("| a | b |\n  | c | d |", "Явка обязательна.", " ", "markdown"), { previous: "| a | b |\n  | c | d |", separator: "\n" });
    // Sans le balisage, une barre n'a pas de sens particulier.
    assert.deepEqual(joinTexts("сле-", "дующее | a", " "), { previous: "сле", separator: "" });
  });

  test("une page qui finit sur une ligne de tableau sans barre finale n'est pas une phrase coupée", () => {
    const blocks = assemble(MD, pages(
      [{ number: "№ 67", text: "# Часы сборов\n| Число | 3 — 4\n| 20 пон. | столярное дело", continues_next: true }],
      [{ text: "| 21 втор. | выпиливание |\nи т. д.\n9 ноября 1921 г.", date: "09/11/1921", continues_previous: true }],
    ));
    assert.equal(blocks.length, 1);
    assert.equal(blocks[0]!.text, "# Часы сборов\n| Число | 3 — 4\n| 20 пон. | столярное дело\n| 21 втор. | выпиливание |\nи т. д.\n9 ноября 1921 г.");
    assert.deepEqual(reasons(blocks[0]!), []);
    assert.deepEqual(parseMarkdown(blocks[0]!.text).map((block) => block.type), ["heading", "table", "paragraph", "paragraph"]);
  });
});

describe("vers : la jointure des pages ne recolle pas les lignes d'un chant", () => {
  const MD: AssemblyRules = { ...OPEN, markup: "markdown" };
  test("un chant qui continue sur la page suivante, un texte après un chant, un chant après un texte : chacun sur sa ligne", () => {
    assert.deepEqual(joinTexts(": Тихо шепчет темный бор,", ": Песня льется до утра.", " ", "markdown"), { previous: ": Тихо шепчет темный бор,", separator: "\n" });
    assert.deepEqual(joinTexts("Текст.\n: Спит палатка у воды", "а утром в путь.", " ", "markdown"), { previous: "Текст.\n: Спит палатка у воды", separator: "\n" });
    assert.deepEqual(joinTexts("споем у кост-", ": Над рекой горит костер,", " ", "markdown"), { previous: "споем у кост-", separator: "\n" });
    assert.deepEqual(joinTexts(": стих\n:", ": другой", " ", "markdown"), { previous: ": стих\n:", separator: "\n" });
    // Une page qui commence par la séparation de strophes, après une page finie en prose : sa propre ligne.
    assert.deepEqual(joinTexts("Припев:", ":\n: стих", " ", "markdown"), { previous: "Припев:", separator: "\n" });
    assert.deepEqual(joinTexts("Припев:", "::\r\n: стих", " ", "markdown"), { previous: "Припев:", separator: "\n" });
    assert.deepEqual(joinTexts(":: сдвинутый стих", "текст далее.", " ", "markdown"), { previous: ":: сдвинутый стих", separator: "\n" });
    assert.deepEqual(joinTexts("Текст,", ":: сдвинутый стих", " ", "markdown"), { previous: "Текст,", separator: "\n" });
    // Deux-points sans espace : du texte ordinaire, recollé comme avant ; sans le balisage, aucun sens particulier.
    assert.deepEqual(joinTexts("Текст,", ":) и далее", " ", "markdown"), { previous: "Текст,", separator: " " });
    assert.deepEqual(joinTexts("Текст,", ": и далее", " "), { previous: "Текст,", separator: " " });
  });

  test("une page qui finit sur un vers sans ponctuation n'est pas une phrase coupée", () => {
    const blocks = assemble(MD, pages(
      [{ number: "№ 70", text: "Песня:\n: Над рекой горит костер\n: Тихо шепчет темный бор", continues_next: true }],
      [{ text: ": Песня льется до утра.\n9 ноября 1921 г.", date: "09/11/1921", continues_previous: true }],
    ));
    assert.equal(blocks.length, 1);
    assert.equal(blocks[0]!.text, "Песня:\n: Над рекой горит костер\n: Тихо шепчет темный бор\n: Песня льется до утра.\n9 ноября 1921 г.");
    assert.deepEqual(reasons(blocks[0]!), []);
    assert.deepEqual(parseMarkdown(blocks[0]!.text).map((block) => block.type), ["paragraph", "verse", "paragraph"]);
  });
});
