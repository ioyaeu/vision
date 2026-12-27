// Markdown dans l'interface : la même analyse que le service (jeu de cas partagé), des nœuds construits
// sans jamais interpréter de HTML, les repères de page dans le texte d'un bloc, et la bascule
// « Aperçu / Modifier » d'un champ de la relecture. Textes fictifs, faux document.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";

import { markdownBlocks as styledBlocks, TABLE_STYLES, VERSE_STYLE } from "../src/publishing/markdown.ts";
import { markdownFields, markParts, parseMarkdown, PART_MARK, plainBlocks } from "../web/assets/js/lib/markdown.js";
import type { InlineNode, MarkdownBlock } from "../web/assets/js/lib/markdown.js";
import { EDIT, PREVIEW, createToggles, toggleView, transition } from "../web/assets/js/lib/preview-toggle.js";
// @ts-expect-error doublures sans types
import { El, install } from "./web-dom/fake-dom.mjs";

install();
const { markdownView } = await import(new URL("../web/assets/js/markdown-view.js", import.meta.url).href);

interface Case { name: string; text: string; html: string; view: string }
const { cases } = JSON.parse(readFileSync(join(import.meta.dirname, "markdown-cases.json"), "utf8")) as { cases: Case[] };

/** HTML du service sans l'habillage fixe des tableaux, éprouvé à part (publishing-markdown.test.ts). */
const markdownBlocks = (text: string) => styledBlocks(text).map((block) => (block.startsWith(`<div style="${TABLE_STYLES.frame}"><table`)
  ? block.slice(block.indexOf("><") + 1, -"</div>".length).replace(` style="${TABLE_STYLES.table}"`, "").replaceAll(` style="${TABLE_STYLES.cell}"`, "") : block.replaceAll(` style="${VERSE_STYLE}"`, "")));
/** Structure d'un arbre d'analyse, écrite avec les balises de la page et le texte brut. */
const inline = (nodes: InlineNode[]): string => nodes.map((node) => (node.type === "text" ? node.text : `<${node.type}>${inline(node.children)}</${node.type}>`)).join("");
const cellsOf = (tag: string, cells: { children: InlineNode[] }[]): string => `<tr>${cells.map((cell) => `<${tag}>${inline(cell.children)}</${tag}>`).join("")}</tr>`;
const outline = (blocks: MarkdownBlock[]): string => blocks.map((block) => (block.type === "table"
  ? `<table>${block.head ? `<thead>${block.head.map((row) => cellsOf("th", row)).join("")}</thead>` : ""}${block.rows.length > 0 ? `<tbody>${block.rows.map((row) => cellsOf("td", row)).join("")}</tbody>` : ""}</table>`
  : block.type === "verse"
  ? block.stanzas.map((lines) => `<p>${lines.map(inline).join("<br>")}</p>`).join("")
  : block.type === "quote"
  ? `<blockquote>${block.paragraphs.map((paragraph) => `<p>${inline(paragraph)}</p>`).join("")}</blockquote>`
  : block.type === "heading" ? `<h${block.level + 3}>${inline(block.children)}</h${block.level + 3}>` : `<p>${inline(block.children)}</p>`)).join("");
/** Structure des nœuds construits dans la page : balises réelles, texte tel que textContent l'a reçu. */
const dom = (element: any): string => element.children.map((child: any) =>
  (child.tagName === "#TEXT" ? child.textContent : child.tagName === "BR" ? "<br>" : `<${child.tagName.toLowerCase()}>${child.textContent}${dom(child)}</${child.tagName.toLowerCase()}>`)).join("");

describe("jeu de cas partagé : navigateur et service lisent la même structure", () => {
  for (const item of cases) {
    test(item.name, () => {
      assert.equal(markdownBlocks(item.text).join("\n"), item.html, "HTML du service");
      assert.equal(outline(parseMarkdown(item.text)), item.view, "arbre d'analyse");
      assert.equal(dom(markdownView(item.text)), item.view, "nœuds de la page");
    });
  }

  test("le HTML du service est l'arbre de la page, balises décalées et texte échappé : rien d'autre ne diffère", () => {
    const unescape = (html: string) => html.replace(/&#47;/g, "/").replace(/&#91;/g, "[").replace(/&#93;/g, "]").replace(/&#039;/g, "'").replace(/&quot;/g, '"').replace(/&gt;/g, ">").replace(/&lt;/g, "<").replace(/&amp;/g, "&");
    const shift = (view: string) => view.replace(/<(\/?)h([456])>/g, (_whole, slash: string, level: string) => `<${slash}h${Number(level) - 1}>`);
    // L'étendue d'une case (colspan) est le seul attribut que le service écrit : la page le pose à part.
    for (const item of cases) assert.equal(unescape(item.html.replaceAll("\n", "").replace(/ colspan="\d+"/g, "")), shift(item.view), item.name);
  });
});

describe("nœuds de la page", () => {
  test("conteneur : classe, direction automatique, langue ; chaque nœud est créé, jamais interprété", () => {
    const view = markdownView("# Глава\n> *Замечание*", { class: "block__text", lang: "ru" });
    assert.equal(view.tagName, "DIV");
    assert.equal(view.className, "md block__text");
    assert.deepEqual([view.attrs.dir, view.attrs.lang], ["auto", "ru"]);
    assert.deepEqual(view.children.map((child: any) => [child.tagName, child.className]), [["H4", "md__h md__h--1"], ["BLOCKQUOTE", "md__quote"]]);
    const hostile = markdownView(`<img src=x onerror=alert(1)> *<b>*`);
    const tags = [...hostile.walk()].map((element: any) => element.tagName);
    assert.deepEqual(tags, ["DIV", "P", "#TEXT", "EM", "#TEXT"], "aucun élément ne vient du texte");
  });

  test("vers : une strophe par paragraphe en retrait, classe de la page, repère de page après la marque", () => {
    const view = markdownView(": a\n: b\n:\n: c");
    assert.deepEqual(view.children.map((child: any) => [child.tagName, child.className]), [["P", "md__verse"], ["P", "md__verse"]]);
    assert.deepEqual(view.children[0].children.map((child: any) => child.tagName), ["#TEXT", "BR", "#TEXT"]);
    // Une partie (page) qui commence par un vers : le repère passe après la marque, la ligne reste un vers du même bloc.
    const { text } = markParts([{ text: ": Первый стих," }, { separator: "\n", text: ": второй стих.\n:\n: третий." }, { separator: "\n", text: ":\n:: четвертый." }]);
    assert.equal(text, `: ${PART_MARK}Первый стих,\n: ${PART_MARK}второй стих.\n:\n: третий.\n:\n:: ${PART_MARK}четвертый.`);
    assert.deepEqual(parseMarkdown(text).map((block) => block.type), ["verse"]);
    const marked = markdownView(text, { mark: (index: number) => `[${index}]` });
    assert.equal(dom(marked), "<p>[0]Первый стих,<br>[1]второй стих.</p><p>третий.</p><p>\u2003\u2003[2]четвертый.</p>");
  });

  test("vers : des lignes « : » seules en tête de partie gardent le repère, quoi qui suive, et sans limite de nombre", () => {
    const prose = markParts([{ text: ": стих" }, { separator: "\n", text: ":\nПроза." }]);
    assert.equal(prose.text, `: ${PART_MARK}стих\n:\n${PART_MARK}Проза.`);
    assert.equal(dom(markdownView(prose.text, { mark: (index: number) => `[${index}]` })), "<p>[0]стих</p><p>[1]Проза.</p>");
    const title = markParts([{ text: ": стих" }, { separator: "\n", text: ":\n::\n# Глава" }]);
    assert.equal(title.text, `: ${PART_MARK}стих\n:\n::\n# ${PART_MARK}Глава`);
    const many = markParts([{ text: `${":\n".repeat(3_000_000)}: стих` }]);
    assert.ok(many.text.endsWith(`:\n: ${PART_MARK}стих`));
  });

  test("tableau : étendue des cases posée par attribut, classe de la page, repère de page dans la première case", () => {
    const view = markdownView("| j | a | b |\n|---|---|---|\n| 26 | поход |\n| 25 | x || ");
    const table = view.children[0];
    assert.deepEqual([table.tagName, table.className], ["TABLE", "md__table"]);
    const cells = [...table.walk()].filter((element: any) => element.tagName === "TD" || element.tagName === "TH");
    assert.deepEqual(cells.map((cell: any) => [cell.tagName, cell.attrs.colspan ?? null]), [["TH", null], ["TH", null], ["TH", null], ["TD", null], ["TD", "2"], ["TD", null], ["TD", "2"]]);
    // Une partie (page) qui commence par une ligne de tableau : le repère entre dans la première case, la ligne reste un tableau.
    const { text } = markParts([{ text: "Текст." }, { separator: "\n", text: "| a | b |\n| c | d |" }]);
    assert.equal(text, `${PART_MARK}Текст.\n| ${PART_MARK}a | b |\n| c | d |`);
    const marked = markdownView(text, { mark: (index: number) => `[${index}]` });
    assert.deepEqual(marked.children.map((child: any) => child.tagName), ["P", "TABLE"]);
    assert.equal(dom([...marked.walk()].find((element: any) => element.tagName === "TD")), "[1]a");
  });

  test("une page qui commence par la ligne de tirets : l'en-tête reste un en-tête, les repères gardent leur rang", () => {
    const { text, marked } = markParts([{ text: "| a | b |" }, { separator: "\n", text: "|---|---|\n| 1 | 2 |" }, { separator: "\n", text: "| 3 | 4 |" }]);
    assert.equal(marked.length, 3);
    const view = markdownView(text, { mark: (index: number) => `[${index}]` });
    assert.equal(dom(view), "<table><thead><tr><th>[0]a</th><th>b[1]</th></tr></thead><tbody><tr><td>1</td><td>2</td></tr><tr><td>[2]3</td><td>4</td></tr></tbody></table>");
  });

  test("texte vide : rien", () => {
    assert.equal(markdownView("").children.length, 0);
    assert.equal(markdownView(null).children.length, 0);
  });

  test("repères de page : chaque partie est précédée de son lien, même au milieu d'un paragraphe ou devant un titre", () => {
    const parts = [
      { pageIndex: 0, separator: "", text: "Вводная часть.\n# Глава\nТекст, который про" },
      { pageIndex: 1, separator: "", text: "должается здесь." },
      { pageIndex: 2, separator: "\n", text: "## Раздел\n> Замечание." },
      { pageIndex: 3, separator: " ", text: "" },
      { pageIndex: 4, separator: "\n", text: "> Вторая строка." },
    ];
    const { text, marked } = markParts(parts);
    assert.deepEqual(marked.map((part) => part.pageIndex), [0, 1, 2, 4]);
    assert.equal(text.replaceAll(PART_MARK, "¤"), "¤Вводная часть.\n# Глава\nТекст, который про¤должается здесь.\n## ¤Раздел\n> Замечание.\n> ¤Вторая строка.");
    const view = markdownView(text, { mark: (index: number) => Object.assign(new El("a"), { textContent: `p${marked[index]!.pageIndex + 1}` }) });
    assert.equal(dom(view), "<p><a>p1</a>Вводная часть.</p><h4>Глава</h4><p>Текст, который про<a>p2</a>должается здесь.</p><h5><a>p3</a>Раздел</h5><blockquote><p>Замечание.</p><p><a>p5</a>Вторая строка.</p></blockquote>");
  });

  test("repères de page et emphase : le repère ne compte pas comme un caractère du mot, devant une marque ni au milieu d'un mot recollé", () => {
    const parts = [
      { pageIndex: 0, separator: "", text: "*Курсив* в начале и **снаря" },
      { pageIndex: 1, separator: "", text: "жение**" },
      { pageIndex: 2, separator: " ", text: "**жирный** текст, затем *конец*" },
      { pageIndex: 3, separator: "", text: ", и 2*3*4." },
    ];
    const { text, marked } = markParts(parts);
    const view = markdownView(text, { mark: (index: number) => Object.assign(new El("a"), { textContent: `p${marked[index]!.pageIndex + 1}` }) });
    assert.equal(dom(view), "<p><a>p1</a><em>Курсив</em> в начале и <strong>снаря<a>p2</a>жение</strong> <a>p3</a><strong>жирный</strong> текст, затем <em>конец</em><a>p4</a>, и 2*3*4.</p>");
  });

  test("repères : un texte qui porte déjà le caractère de repère le perd ; sans fonction de repère, il n'est pas affiché", () => {
    const { text, marked } = markParts([{ separator: "", text: `a${PART_MARK}b` }]);
    assert.deepEqual([text, marked.length], [`${PART_MARK}ab`, 1]);
    assert.equal(dom(markdownView(text)), "<p>ab</p>");
    assert.deepEqual(markParts(undefined), { text: "", marked: [] });
  });
});

describe("champs déclarés en Markdown par le profil", () => {
  test("texte assemblé et textes supplémentaires d'un profil qui déclare le balisage ; aucun sinon", () => {
    assert.deepEqual(markdownFields({ assembly: { textField: "text", extraTextFields: ["text_old"], markup: "markdown" } }), ["text", "text_old"]);
    assert.deepEqual(markdownFields({ assembly: { textField: "text", markup: "markdown" } }), ["text"]);
    assert.deepEqual(markdownFields({ assembly: { textField: "text", extraTextFields: ["text_old"] } }), []);
    assert.deepEqual(markdownFields({ assembly: { textField: "text", markup: "html" } }), []);
    assert.deepEqual(markdownFields({}), []);
    assert.deepEqual(markdownFields(null), []);
  });

  test("sans balisage, un texte est rendu ligne par ligne, rien d'interprété", () => {
    assert.equal(outline(plainBlocks("# Titre\n*x*")), "<p># Titre</p><p>*x*</p>");
  });
});

describe("bascule Aperçu / Modifier d'un champ", () => {
  test("état par défaut : aperçu ; ce que chaque état montre", () => {
    const toggles = createToggles();
    assert.equal(toggles.get("1:text"), PREVIEW);
    assert.deepEqual(toggleView(PREVIEW), { previewShown: true, editorShown: false, pressed: { preview: true, edit: false } });
    assert.deepEqual(toggleView(EDIT), { previewShown: false, editorShown: true, pressed: { preview: false, edit: true } });
  });

  test("Modifier donne le focus à la saisie ; Aperçu rend la valeur courante ; rebasculer sur l'état courant ne fait rien", () => {
    assert.deepEqual(transition(PREVIEW, "edit"), { mode: EDIT, changed: true, focusEditor: true, refreshPreview: false });
    assert.deepEqual(transition(EDIT, "preview"), { mode: PREVIEW, changed: true, focusEditor: false, refreshPreview: true });
    assert.deepEqual(transition(EDIT, "edit"), { mode: EDIT, changed: false, focusEditor: true, refreshPreview: false });
    assert.deepEqual(transition(PREVIEW, "preview"), { mode: PREVIEW, changed: false, focusEditor: false, refreshPreview: true });
  });

  test("une erreur de validation repasse en Modifier ; une valeur réécrite par programme rafraîchit l'aperçu sans changer d'état", () => {
    assert.deepEqual(transition(PREVIEW, "error"), { mode: EDIT, changed: true, focusEditor: false, refreshPreview: false });
    assert.deepEqual(transition(EDIT, "error"), { mode: EDIT, changed: false, focusEditor: false, refreshPreview: false });
    assert.deepEqual(transition(PREVIEW, "value"), { mode: PREVIEW, changed: false, focusEditor: false, refreshPreview: true });
    assert.deepEqual(transition(EDIT, "value"), { mode: EDIT, changed: false, focusEditor: false, refreshPreview: false });
    assert.deepEqual(transition(PREVIEW, "inconnu" as never), { mode: PREVIEW, changed: false, focusEditor: false, refreshPreview: false });
  });

  test("l'état choisi vaut pour le champ pendant la vie de l'écran, champ par champ", () => {
    const toggles = createToggles();
    assert.equal(toggles.apply("1:text", "edit").mode, EDIT);
    assert.deepEqual([toggles.get("1:text"), toggles.get("1:text_old"), toggles.get("2:text")], [EDIT, PREVIEW, PREVIEW]);
    toggles.apply("1:text", "preview");
    assert.equal(toggles.get("1:text"), PREVIEW);
    assert.equal(createToggles().get("1:text"), PREVIEW, "un autre écran repart de l'aperçu");
  });
});
