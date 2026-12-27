// Conversion du sous-ensemble Markdown des textes en HTML d'article : titres, italique, gras, citation.
// Rien de ce qu'un texte contient ne peut devenir une balise, un attribut, un code entre crochets ou une
// adresse. Texte fictif, aucun réseau.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { markdownBlocks, markdownInline, TABLE_STYLES, VERSE_STYLE } from "../src/publishing/markdown.ts";
import { escapeText, paragraphsOf, renderArticle } from "../src/publishing/template.ts";
import type { ArticleSource } from "../src/publishing/template.ts";
import type { AssemblyRules, BlockTransform, PublishTemplate } from "../src/types.ts";

const html = (text: string) => markdownBlocks(text).join("\n");

describe("Markdown : blocs", () => {
  test("tableau : habillage écrit avec lui, le thème d'un site n'en donnant pas toujours ; valeurs fixes, que WordPress garde", () => {
    assert.equal(html("| a | b |\n|---|---|\n| \" style=\"x || "), `<div style="overflow:auto"><table style="${TABLE_STYLES.table}"><thead><tr><th style="${TABLE_STYLES.cell}">a</th><th style="${TABLE_STYLES.cell}">b</th></tr></thead><tbody><tr><td colspan="2" style="${TABLE_STYLES.cell}">&quot; style=&quot;x</td></tr></tbody></table></div>`);
    // Le filtre de WordPress ôte une déclaration dont il ne connaît pas la propriété, ou qui porte une parenthèse ou une esperluette.
    const allowed = ["overflow", "border-collapse", "margin", "border", "padding", "text-align", "vertical-align"];
    for (const style of Object.values(TABLE_STYLES)) for (const declaration of style.split(";")) {
      assert.match(declaration, /^[a-z-]+:[a-z0-9# .]+$/);
      assert.ok(allowed.includes(declaration.split(":")[0]!), declaration);
    }
  });

  test("vers : chaque strophe est un paragraphe en retrait, valeur fixe que WordPress garde ; les vers gardent leurs retours à la ligne", () => {
    assert.equal(VERSE_STYLE, "margin-left:2em");
    assert.equal(html("Песня:\n: Первый стих,\n: *второй* стих.\n:\n: Третий.\nКонец."),
      `<p>Песня:</p>\n<p style="${VERSE_STYLE}">Первый стих,<br><em>второй</em> стих.</p><p style="${VERSE_STYLE}">Третий.</p>\n<p>Конец.</p>`);
    assert.equal(html(":\n: \nTexte."), "<p>Texte.</p>", "des vers vides ne rendent rien");
    assert.equal(html(": # Pas un titre\n: > ni une citation\n: | ni un tableau"), `<p style="${VERSE_STYLE}"># Pas un titre<br>&gt; ni une citation<br>| ni un tableau</p>`);
    assert.equal(html(": <b style=\"x\">"), `<p style="${VERSE_STYLE}">&lt;b style=&quot;x&quot;&gt;</p>`);
    assert.equal(html("> Remarque.\n: Vers.\n| a |\n: Autre."), `<blockquote><p>Remarque.</p></blockquote>\n<p style="${VERSE_STYLE}">Vers.</p>\n<div style="${TABLE_STYLES.frame}"><table style="${TABLE_STYLES.table}"><tbody><tr><td style="${TABLE_STYLES.cell}">a</td></tr></tbody></table></div>\n<p style="${VERSE_STYLE}">Autre.</p>`);
    assert.equal(html(String.raw`\: imprimé`), "<p>: imprimé</p>");
    assert.equal(html("10:30 сбор\n:) et ::\n::x"), "<p>10:30 сбор</p>\n<p>:) et ::</p>\n<p>::x</p>");
    assert.equal(html(":: seul et décalé"), `<p style="${VERSE_STYLE}">\u2003\u2003seul et décalé</p>`);
  });

  test("un tableau de très nombreuses lignes ne fait pas déborder la pile", () => {
    const [table] = markdownBlocks("|a|b\n".repeat(200_000));
    assert.equal(table!.length > 200_000, true);
  });

  test("un texte sans marque est rendu comme avant : un paragraphe échappé par ligne non vide", () => {
    const text = " Первый абзац. \n\n\nВторой <b>абзац</b> & [code].\r\nI. Пункт первый.\n1. Подпункт.\nа) Буква. ";
    assert.deepEqual(markdownBlocks(text), paragraphsOf(text).map((line) => `<p>${escapeText(line)}</p>`));
    assert.deepEqual(markdownBlocks(""), []);
    assert.deepEqual(markdownBlocks(" \n "), []);
  });

  test("titres : « # », « ## », « ### » deviennent h3, h4, h5 (le h2 est l'intertitre du gabarit)", () => {
    assert.equal(html("# Глава первая\n## Раздел\n### Пункт\nТекст."), "<h3>Глава первая</h3>\n<h4>Раздел</h4>\n<h5>Пункт</h5>\n<p>Текст.</p>");
    assert.equal(html("#\tTitre"), "<h3>Titre</h3>");
  });

  test("ce qui n'est pas un titre reste du texte : quatre croisillons, pas d'espace, titre vide, marque en cours de ligne", () => {
    assert.equal(html("#### Quatre"), "<p>#### Quatre</p>");
    assert.equal(html("#5 du registre"), "<p>#5 du registre</p>");
    assert.equal(html("#"), "<p>#</p>");
    assert.equal(html("## "), "<p>##</p>");
    assert.equal(html("Voir le ## Раздел"), "<p>Voir le ## Раздел</p>");
  });

  test("listes : chaque élément reste une ligne de texte avec sa marque imprimée, sans renumérotation", () => {
    assert.equal(html("III. Третий.\n7. Седьмой.\nв) Буква.\n- Tiret.\n* Astérisque."), "<p>III. Третий.</p>\n<p>7. Седьмой.</p>\n<p>в) Буква.</p>\n<p>- Tiret.</p>\n<p>* Astérisque.</p>");
  });

  test("citation : les lignes « > » qui se suivent forment un bloc, un paragraphe par ligne", () => {
    assert.equal(html("Текст.\n> **Замечание.** Первое.\n>Второе.\n\n> Третье.\nКонец."),
      "<p>Текст.</p>\n<blockquote><p><strong>Замечание.</strong> Первое.</p><p>Второе.</p><p>Третье.</p></blockquote>\n<p>Конец.</p>");
    assert.equal(html("> Seule."), "<blockquote><p>Seule.</p></blockquote>");
    assert.equal(html(">\n> \nTexte."), "<p>Texte.</p>", "une citation vide ne rend rien");
    assert.equal(html("> # Pas un titre"), "<blockquote><p># Pas un titre</p></blockquote>", "pas de bloc dans un bloc");
    assert.equal(html("2 > 1"), "<p>2 &gt; 1</p>");
  });
});

describe("Markdown : italique et gras", () => {
  test("paires fermées, imbrications, titres et citations compris", () => {
    assert.equal(markdownInline("Слово *курсивом* и **жирным**."), "Слово <em>курсивом</em> и <strong>жирным</strong>.");
    assert.equal(markdownInline("**gras *et italique* ensemble**"), "<strong>gras <em>et italique</em> ensemble</strong>");
    assert.equal(markdownInline("*italique **et gras** ensemble*"), "<em>italique <strong>et gras</strong> ensemble</em>");
    assert.equal(markdownInline("***les deux***"), "<strong><em>les deux</em></strong>");
    assert.equal(markdownInline("***a* b**"), "<strong><em>a</em> b</strong>");
    assert.equal(html("## *Titre* penché"), "<h4><em>Titre</em> penché</h4>");
  });

  test("Markdown mal formé : rendu en texte littéral, jamais d'erreur, balises toujours appariées", () => {
    assert.equal(markdownInline("*non fermé"), "*non fermé");
    assert.equal(markdownInline("**non fermé"), "**non fermé");
    assert.equal(markdownInline("non ouvert* ici**"), "non ouvert* ici**");
    assert.equal(markdownInline("2 * 3 * 4 = 24"), "2 * 3 * 4 = 24");
    assert.equal(markdownInline("a ** b ** c"), "a ** b ** c");
    assert.equal(markdownInline("****"), "****");
    assert.equal(markdownInline("**** x ****"), "**** x ****");
    assert.equal(markdownInline("*a **b* c**"), "<em>a **b</em> c**", "croisement : la paire intérieure reste littérale");
    assert.equal(markdownInline("**a *b** c*"), "<strong>a *b</strong> c*");
    assert.equal(markdownInline("*a *b* c"), "<em>a *b</em> c");
    assert.equal(markdownInline("*) Примечание издателя."), "*) Примечание издателя.");
    assert.equal(markdownInline("*"), "*");
    assert.equal(markdownInline(""), "");
  });

  test("échappement : « \\* », « \\# », « \\> » et « \\\\ » rendent le caractère imprimé", () => {
    assert.equal(markdownInline(String.raw`\*pas d'italique\*`), "*pas d&#039;italique*");
    assert.equal(markdownInline(String.raw`*a \* b*`), "<em>a * b</em>");
    assert.equal(markdownInline(String.raw`C:\\dossier et \n`), String.raw`C:\dossier et \n`);
    assert.equal(html(String.raw`\# pas un titre`), "<p># pas un titre</p>");
    assert.equal(html(String.raw`\> pas une citation`), "<p>&gt; pas une citation</p>");
    assert.equal(markdownInline("fin\\"), "fin\\");
  });
});

describe("Markdown : rien ne sort du texte", () => {
  const HOSTILE = [
    `<script>alert("x")</script>`, `*<b>*`, `**<img src=x onerror=alert(1)>**`, `# <h1 onclick="x">`, `> </blockquote><script>`,
    `[fusion_code]x[/fusion_code]`, `*[code]*`, `**[**]`, `https://exemple.test/a`, `:*/*/exemple.test`, `:**//**exemple.test`, String.raw`:\//x et :/\/x et :\*//`,
    `&lt;script&gt;`, `&#91;code&#93;`, `*a" onmouseover="x*`, `'*x*'`, `<em>`, `</p><p>`, `\\<b>`, `*\\*<i>*`, `***<u>***`, `> > [x]`, `### *[y]* <z>`,
  ];
  // Les seules balises que le convertisseur écrit, sans attribut.
  const OURS = /<\/?(?:p|h3|h4|h5|em|strong|blockquote)>/g;

  test("balises, attributs, codes entre crochets, adresses : tout est échappé, seules nos balises restent", () => {
    for (const text of [...HOSTILE, HOSTILE.join(" "), HOSTILE.join("\n")]) {
      const rendered = html(text);
      const rest = rendered.replace(OURS, "");
      assert.ok(!/[<>\[\]"']/.test(rest), `${text} → ${rendered}`);
      assert.ok(!rendered.includes("://"), `${text} → ${rendered}`);
      assert.ok(!/&(?!(?:amp|lt|gt|quot|#039|#91|#93|#47);)/.test(rest), `entité inattendue : ${rendered}`);
    }
    assert.equal(html("*<b>*"), "<p><em>&lt;b&gt;</em></p>");
    assert.equal(html(`<script>alert("x")</script>`), "<p>&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;</p>");
    assert.equal(html("**[fusion_code]**"), "<p><strong>&#91;fusion_code&#93;</strong></p>");
    assert.equal(html("https://exemple.test/a"), "<p>https:&#47;&#47;exemple.test/a</p>");
  });

  test("balises toujours appariées et bien imbriquées, pour toute combinaison de marques", () => {
    const pieces = ["*", "**", "***", "a", " ", "\\", "#", ">", "<", "["];
    const balanced = (rendered: string) => {
      const stack: string[] = [];
      for (const [, closing, name] of rendered.matchAll(/<(\/?)([a-z0-9]+)>/g)) {
        if (!closing) stack.push(name!);
        else if (stack.pop() !== name) return false;
      }
      return stack.length === 0;
    };
    // Toutes les suites de cinq pièces, puis des suites pseudo-aléatoires plus longues (graine fixe).
    const walk = (prefix: string, depth: number) => {
      if (depth === 0) {
        assert.ok(balanced(html(prefix)), prefix);
        return;
      }
      for (const piece of pieces) walk(prefix + piece, depth - 1);
    };
    walk("", 5);
    let seed = 12345;
    const next = () => (seed = (seed * 1103515245 + 12345) % 2147483648);
    for (let round = 0; round < 2000; round += 1) {
      let text = "";
      for (let index = 0; index < 40; index += 1) text += next() % 7 === 0 ? "\n" : pieces[next() % pieces.length];
      const rendered = html(text);
      assert.ok(balanced(rendered), text);
      assert.ok(!/[<>]/.test(rendered.replace(OURS, "")), text);
    }
  });

  test("lignes très longues : temps linéaire", () => {
    const cases = [
      "*".repeat(200_000), "* ".repeat(100_000), "*a".repeat(100_000), "**a*".repeat(60_000), "\\".repeat(200_001), "#".repeat(200_000),
      `# ${"a ".repeat(100_000)}`, `> ${"*a* ".repeat(50_000)}`, `${"*a ".repeat(100_000)}*`, `${"**a ".repeat(60_000)}${"*b ".repeat(60_000)}`, ">".repeat(200_000),
      " ".repeat(200_000) + "x", `a${" ".repeat(200_000)}*`, "\n".repeat(200_000),
    ];
    for (const text of cases) {
      const start = performance.now();
      html(text);
      const elapsed = performance.now() - start;
      assert.ok(elapsed < 1500, `${text.slice(0, 12)}… : ${Math.round(elapsed)} ms`);
    }
  });
});

describe("Markdown dans le rendu d'un article", () => {
  const RULES: AssemblyRules = {
    textField: "text", continuesField: "suite", keyFields: ["number", "date"], extraKeyFields: ["title", "title_old"], extraTextFields: ["text_old"],
  };
  const MARKDOWN: AssemblyRules = { ...RULES, markup: "markdown" };
  const TEMPLATE: PublishTemplate = {
    source: "ru", dateField: "date", numberField: "number",
    languages: {
      ru: {
        title: ["Приказъ {number}."],
        body: [{ type: "text", field: "text_old" }, { type: "separator" }, { type: "heading", templates: ["Приказ {number}"] }, { type: "text", field: "text" }],
        categories: [],
      },
      fr: {
        title: ["Prikaz n° {number|number}"],
        body: [{ type: "text", field: "text_old" }, { type: "separator" }, { type: "heading", sameAsTitle: true }, { type: "text", transform: "fr" }],
        categories: [],
      },
    },
  };
  const done = (id: string, text: string): BlockTransform => ({
    id, state: "done", result: { text, sourceSha256: "x", provider: "faux", model: "m", durationMs: 1, createdAt: "2026-01-01T00:00:00.000Z", stale: false, uncertain: false },
  });
  const source = (overrides: Partial<ArticleSource> = {}): ArticleSource => ({
    key: { number: "№ 50", date: "03/05/1930", title: null, title_old: null },
    text: "# Глава\nТекст с *курсивом*.\n> **Замечание.** Важно.\nI. Пункт.",
    extraTexts: { text_old: { text: "# Глава\nТекстъ съ *курсивомъ*.\n> **Замѣчаніе.** Важно.\nI. Пунктъ.", complete: true, missing: [] } },
    transforms: [done("fr", "# Chapitre\nTexte en *italique*.\n> **Remarque.** Important.\nI. Point.")],
    ...overrides,
  });
  const render = (rules: AssemblyRules, language: string, from = source()) => {
    const result = renderArticle(TEMPLATE, rules, language, from);
    assert.equal(result.ok, true, JSON.stringify(result));
    return (result as Extract<typeof result, { ok: true }>).article;
  };

  test("texte d'origine, texte moderne et traduction sont convertis ; l'intertitre du gabarit reste le seul h2", () => {
    assert.equal(render(MARKDOWN, "ru").html, [
      "<h3>Глава</h3>", "<p>Текстъ съ <em>курсивомъ</em>.</p>", "<blockquote><p><strong>Замѣчаніе.</strong> Важно.</p></blockquote>", "<p>I. Пунктъ.</p>",
      "<hr />", "<h2>Приказ № 50</h2>",
      "<h3>Глава</h3>", "<p>Текст с <em>курсивом</em>.</p>", "<blockquote><p><strong>Замечание.</strong> Важно.</p></blockquote>", "<p>I. Пункт.</p>",
    ].join("\n"));
    const french = render(MARKDOWN, "fr").html;
    assert.ok(french.endsWith("<h2>Prikaz n° 50</h2>\n<h3>Chapitre</h3>\n<p>Texte en <em>italique</em>.</p>\n<blockquote><p><strong>Remarque.</strong> Important.</p></blockquote>\n<p>I. Point.</p>"), french);
    assert.equal(french.match(/<h2>/g)!.length, 1);
  });

  test("l'aperçu en texte seul garde le Markdown tel quel, ligne par ligne", () => {
    assert.deepEqual(render(MARKDOWN, "ru").parts.at(-1), { type: "text", paragraphs: ["# Глава", "Текст с *курсивом*.", "> **Замечание.** Важно.", "I. Пункт."] });
  });

  test("sans balisage déclaré par le profil, rien n'est interprété", () => {
    assert.ok(render(RULES, "ru").html.endsWith("<p># Глава</p>\n<p>Текст с *курсивом*.</p>\n<p>&gt; **Замечание.** Важно.</p>\n<p>I. Пункт.</p>"));
  });

  test("un texte sans marque donne le même article, avec ou sans balisage : même empreinte", () => {
    const plain = source({ text: "Первый абзац.\nВторой <b>абзац</b> [x].", extraTexts: { text_old: { text: "Первый абзацъ.\nВторой абзацъ.", complete: true, missing: [] } } });
    assert.equal(render(MARKDOWN, "ru", plain).html, render(RULES, "ru", plain).html);
    assert.equal(render(MARKDOWN, "ru", plain).sha256, render(RULES, "ru", plain).sha256);
  });

  test("un texte hostile venu d'une traduction ne produit aucune balise à lui", () => {
    const hostile = source({ transforms: [done("fr", `# <script>x</script>\n*[fusion_code]*\n> **https://exemple.test** <a href="x">`)] });
    const french = render(MARKDOWN, "fr", hostile).html;
    assert.ok(french.endsWith(`<h3>&lt;script&gt;x&lt;/script&gt;</h3>\n<p><em>&#91;fusion_code&#93;</em></p>\n<blockquote><p><strong>https:&#47;&#47;exemple.test</strong> &lt;a href=&quot;x&quot;&gt;</p></blockquote>`), french);
  });

  test("le titre d'un article n'est jamais du Markdown", () => {
    const starred = source({ key: { number: null, date: "03/05/1930", title: "*x*", title_old: "*x*" } });
    const template: PublishTemplate = { ...TEMPLATE, languages: { ru: { ...TEMPLATE.languages.ru!, title: ["{title_old}"], body: [{ type: "heading", sameAsTitle: true }, { type: "text", field: "text" }] } } };
    const result = renderArticle(template, MARKDOWN, "ru", starred);
    assert.equal(result.ok, true);
    const { article } = result as Extract<typeof result, { ok: true }>;
    assert.equal(article.titleHtml, "*x*");
    assert.ok(article.html.startsWith("<h2>*x*</h2>"));
  });
});
