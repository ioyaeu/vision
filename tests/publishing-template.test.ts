// Gabarit de publication : validation à la lecture du profil, rendu d'un bloc en article, échappement,
// date et numéro. Données fictives, aucun réseau.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, test } from "node:test";
import { loadProfiles } from "../src/profiles/index.ts";
import { escapeText, numberOf, orderTitleNumber, paragraphsOf, parseBlockDate, publishErrors, renderArticle, transformReferences } from "../src/publishing/template.ts";
import type { ArticleSource } from "../src/publishing/template.ts";
import type { AssemblyRules, BlockTransform, PublishTemplate } from "../src/types.ts";

const RULES: AssemblyRules = {
  textField: "text", continuesField: "suite", keyFields: ["number", "date"], extraKeyFields: ["title", "title_old"], extraTextFields: ["text_old"],
};
const TEMPLATE: PublishTemplate = {
  source: "ru", dateField: "date", numberField: "number",
  languages: {
    ru: {
      title: ["Приказъ {number}.", "{title_old}"],
      body: [
        { type: "text", field: "text_old" }, { type: "separator" },
        { type: "heading", templates: ["Приказ {number}", "{title}"] }, { type: "text", field: "text" },
      ],
      categories: [{ name: "Приказы" }],
    },
    fr: {
      title: ["Prikaz n° {number|number}", "{transform:title-fr}"],
      body: [{ type: "text", field: "text_old" }, { type: "separator" }, { type: "heading", sameAsTitle: true }, { type: "text", transform: "fr" }],
      categories: [{ name: "Prikazy" }],
    },
  },
};
const done = (id: string, text: string, stale = false): BlockTransform => ({
  id, state: stale ? "stale" : "done",
  result: { text, sourceSha256: "x", provider: "faux", model: "m", durationMs: 1, createdAt: "2026-01-01T00:00:00.000Z", stale, uncertain: false },
});
const block = (overrides: Partial<ArticleSource> = {}): ArticleSource => ({
  key: { number: "№ 86", date: "04/10/1928", title: null, title_old: null },
  text: "Первый абзац.\nВторой абзац.",
  extraTexts: { text_old: { text: "Первый абзацъ.\nВторой абзацъ.", complete: true, missing: [] } },
  transforms: [done("fr", "Premier paragraphe.\n\nSecond paragraphe.")],
  ...overrides,
});
const article = (language: string, source = block()) => {
  const result = renderArticle(TEMPLATE, RULES, language, source);
  assert.equal(result.ok, true, JSON.stringify(result));
  return (result as Extract<typeof result, { ok: true }>).article;
};
const blockers = (language: string, source: ArticleSource) => {
  const result = renderArticle(TEMPLATE, RULES, language, source);
  assert.equal(result.ok, false);
  return (result as Extract<typeof result, { ok: false }>).blockers;
};

describe("échappement", () => {
  test("balisage, guillemets droits et crochets neutralisés ; le reste tel quel", () => {
    assert.equal(escapeText(`<script>alert("x")</script> & 'y'`), "&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt; &amp; &#039;y&#039;");
    assert.equal(escapeText("[fusion_code]x[/fusion_code]"), "&#91;fusion_code&#93;x&#91;/fusion_code&#93;");
    assert.equal(escapeText("« Приказъ » — “quoted” ‘x’ № 7 ѣ"), "« Приказъ » — “quoted” ‘x’ № 7 ѣ");
  });

  test("une entité déjà présente est montrée telle qu'elle est écrite, jamais interprétée", () => {
    assert.equal(escapeText("&amp; &lt;b&gt; &#91; &#x5B;"), "&amp;amp; &amp;lt;b&amp;gt; &amp;#91; &amp;#x5B;");
  });

  test("paragraphes : un par ligne non vide", () => {
    assert.deepEqual(paragraphsOf(" Un. \n\n\n Deux.\r\nTrois. "), ["Un.", "Deux.", "Trois."]);
    assert.deepEqual(paragraphsOf(""), []);
    assert.deepEqual(paragraphsOf(" \n "), []);
  });
});

describe("date et numéro", () => {
  test("JJ/MM/AAAA devient une date ISO à midi ; rien n'est inventé", () => {
    assert.equal(parseBlockDate("04/10/1928"), "1928-10-04T12:00:00");
    assert.equal(parseBlockDate(" 4/1/1925 "), "1925-01-04T12:00:00");
    for (const value of ["", null, undefined, "4 октября 1928 г.", "31/02/1928", "00/10/1928", "04/13/1928", "04/10/28", "1928-10-04", "04/10/19280"]) {
      assert.equal(parseBlockDate(value as string | null), null, String(value));
    }
  });

  test("numéro d'un bloc : sa marque retirée, son suffixe gardé ; un texte libre n'est pas un numéro", () => {
    for (const [value, number] of [["№ 86", "86"], ["№86.", "86"], [" 86 ", "86"], ["N° 86", "86"], ["No. 86", "86"], ["# 86", "86"], ["№ 7а", "7а"], ["№ 7 А", "7А"], ["№ 12-bis", "12-bis"], ["№ 3/2", "3/2"], ["№ 32ª", "32ª"], ["№ 186¹", "186¹"], ["№ 214²", "214²"], ["№ 5 ³", "5³"]]) {
      assert.equal(numberOf(value), number, value);
    }
    for (const value of ["", null, undefined, "О 2-мъ слетѣ", "Приказ 12", "№", "12 октября 1928 г.", "№ 7 а б в г", "№ 186\u2072"]) assert.equal(numberOf(value as string | null), null, String(value));
  });

  test("titre distant : son numéro n'est lu que s'il a la forme d'un titre d'ordre du gabarit", () => {
    const wide: PublishTemplate = { ...TEMPLATE, languages: { ...TEMPLATE.languages, en: { ...TEMPLATE.languages.fr!, title: ["Prikaz No. {number|number}"] } } };
    for (const title of ["Приказъ № 86.", "Приказ № 86", "Prikaz n° 86", "Prikaz No. 86", "PRIKAZ N°86", "приказъ №86", "  Приказ   № 86. "]) {
      assert.equal(orderTitleNumber(wide, title), "86", title);
    }
    assert.equal(orderTitleNumber(wide, "Приказъ № 7а."), "7а");
    assert.equal(orderTitleNumber(wide, "Prikaz n° 7А"), "7а", "comparé sans tenir compte de la casse");
    // Un numéro donné deux fois dans le recueil est distingué par un chiffre en exposant : il fait partie du numéro.
    assert.equal(orderTitleNumber(wide, "Приказ № 214²"), "214²");
    assert.equal(orderTitleNumber(wide, "Prikaz No. 186¹"), "186¹");
    assert.notEqual(orderTitleNumber(wide, "Prikaz n° 186¹"), orderTitleNumber(wide, "Prikaz n° 186"));
    // Un chiffre dans un titre libre, un numéro noyé dans une phrase, une date : ce ne sont pas des titres d'ordre.
    for (const title of ["О 2-мъ слетѣ", "Приказ №86 от 4 октября 1928 г.", "Приказ 1928 года № 5", "Отчётъ о приказѣ № 7", "Prikaz", "86", "Предисловие", ""]) {
      assert.equal(orderTitleNumber(wide, title), null, title);
    }
    // Sans champ de numéro déclaré, aucun titre n'a de numéro.
    const { numberField: _none, ...bare } = wide;
    assert.equal(orderTitleNumber(bare, "Приказъ № 86."), null);
  });
});

describe("rendu d'un article", () => {
  test("russe : titre ancien, texte ancien, séparateur, intertitre moderne, texte moderne", () => {
    const rendered = article("ru");
    assert.equal(rendered.title, "Приказъ № 86.");
    assert.equal(rendered.html, [
      "<p>Первый абзацъ.</p>", "<p>Второй абзацъ.</p>", "<hr />", "<h2>Приказ № 86</h2>", "<p>Первый абзац.</p>", "<p>Второй абзац.</p>",
    ].join("\n"));
    assert.equal(rendered.date, "1928-10-04T12:00:00");
    assert.deepEqual(rendered.categories, [{ name: "Приказы" }]);
    assert.deepEqual(rendered.parts, [
      { type: "text", paragraphs: ["Первый абзацъ.", "Второй абзацъ."] }, { type: "separator" },
      { type: "heading", text: "Приказ № 86" }, { type: "text", paragraphs: ["Первый абзац.", "Второй абзац."] },
    ]);
    assert.match(rendered.sha256, /^[0-9a-f]{64}$/);
  });

  test("déclarer le slug d'une rubrique ne change pas l'empreinte : aucun article envoyé ne devient « à mettre à jour »", () => {
    const named = article("ru");
    const slugged = renderArticle({ ...TEMPLATE, languages: { ...TEMPLATE.languages, ru: { ...TEMPLATE.languages.ru!, categories: [{ name: "Приказы", slug: "prikaz" }] } } }, RULES, "ru", block());
    assert.ok(slugged.ok);
    assert.deepEqual(slugged.article.categories, [{ name: "Приказы", slug: "prikaz" }]);
    assert.equal(slugged.article.sha256, named.sha256);
  });

  test("le numéro passe tel quel dans les titres de toutes les langues, suffixe compris", () => {
    const lettered = block({ key: { number: "№ 7а", date: "04/10/1928", title: null, title_old: null } });
    assert.deepEqual([article("ru", lettered).title, article("fr", lettered).title], ["Приказъ № 7а.", "Prikaz n° 7а"]);
    assert.notEqual(article("fr", lettered).title, article("fr", block({ key: { number: "№ 7", date: "04/10/1928", title: null, title_old: null } })).title);
    // Un chiffre en exposant ne fait pas retomber sur le titre traduit : les trois langues nomment le même ordre.
    const marked = block({ key: { number: "№ 214²", date: "25/09/1928", title: "Памятка.", title_old: null } });
    assert.deepEqual([article("ru", marked).title, article("fr", marked).title], ["Приказъ № 214².", "Prikaz n° 214²"]);
    // Un champ « numéro » qui porte un texte libre n'est pas réduit à ses premiers chiffres : le modèle suivant s'applique.
    const free = block({ key: { number: "О 2-мъ слетѣ", date: "04/10/1928", title: "О слете", title_old: null }, transforms: [done("fr", "Texte."), done("title-fr", "Du rassemblement")] });
    assert.equal(article("fr", free).title, "Du rassemblement");
  });

  test("adresse web : jamais telle quelle dans le contenu, où le site l'embarquerait", () => {
    assert.equal(escapeText("https://exemple.test/a?b=1&c=2"), "https:&#47;&#47;exemple.test/a?b=1&amp;c=2");
    assert.equal(escapeText("ftp://x et HTTP://Y"), "ftp:&#47;&#47;x et HTTP:&#47;&#47;Y");
    const linked = block({
      key: { number: null, date: "04/10/1928", title: "http://exemple.test/titre", title_old: "https://exemple.test/titre-ancien" },
      text: "https://exemple.test/seule\n   https://exemple.test/entouree   \nVoir à la fin https://exemple.test/fin",
    });
    const rendered = article("ru", linked);
    assert.equal(rendered.html.includes("://"), false, rendered.html);
    assert.equal(rendered.titleHtml, "https:&#47;&#47;exemple.test/titre-ancien");
    assert.match(rendered.html, /<h2>http:&#47;&#47;exemple\.test\/titre<\/h2>/);
    assert.match(rendered.html, /<p>https:&#47;&#47;exemple\.test\/seule<\/p>\n<p>https:&#47;&#47;exemple\.test\/entouree<\/p>\n<p>Voir à la fin https:&#47;&#47;exemple\.test\/fin<\/p>$/);
    // Ce qu'un écran montre reste le texte tel qu'il est écrit.
    assert.deepEqual(rendered.parts.at(-1), { type: "text", paragraphs: ["https://exemple.test/seule", "https://exemple.test/entouree", "Voir à la fin https://exemple.test/fin"] });
    assert.equal(rendered.title, "https://exemple.test/titre-ancien");
  });

  test("titre : une ligne, sans caractère de contrôle, 300 caractères au plus", () => {
    const messy = block({ key: { number: null, date: "04/10/1928", title: "О лагере", title_old: null }, transforms: [done("fr", "Texte."), done("title-fr", "Du\u0000 camp\r\n\td'été\u2028suite\u007f")] });
    assert.equal(article("fr", messy).title, "Du camp d'été suite");
    const long = (length: number) => block({ key: { number: null, date: "04/10/1928", title: "О лагере", title_old: null }, transforms: [done("fr", "Texte."), done("title-fr", "x".repeat(length))] });
    assert.equal(article("fr", long(300)).title.length, 300);
    assert.deepEqual(blockers("fr", long(301)), [{ code: "title_too_long", detail: "fr" }]);
    assert.deepEqual(blockers("ru", block({ key: { number: null, date: "04/10/1928", title: "О лагере", title_old: "ѣ".repeat(5000) } })), [{ code: "title_too_long", detail: "ru" }]);
  });

  test("français : numéro sans sa marque, intertitre identique au titre, traduction", () => {
    const rendered = article("fr");
    assert.equal(rendered.title, "Prikaz n° 86");
    assert.equal(rendered.html, [
      "<p>Первый абзацъ.</p>", "<p>Второй абзацъ.</p>", "<hr />", "<h2>Prikaz n° 86</h2>", "<p>Premier paragraphe.</p>", "<p>Second paragraphe.</p>",
    ].join("\n"));
  });

  test("sans numéro : le titre ancien, le titre moderne, le titre traduit", () => {
    const untitled = block({ key: { number: null, date: "04/10/1928", title: "О лагере", title_old: "О лагерѣ" }, transforms: [done("fr", "Texte."), done("title-fr", " Du camp \n")] });
    assert.equal(article("ru", untitled).title, "О лагерѣ");
    assert.match(article("ru", untitled).html, /<h2>О лагере<\/h2>/);
    assert.equal(article("fr", untitled).title, "Du camp");
    assert.match(article("fr", untitled).html, /<h2>Du camp<\/h2>/);
    // Ni numéro ni titre : aucun titre possible, rien n'est inventé.
    assert.deepEqual(blockers("ru", block({ key: { number: null, date: "04/10/1928", title: null, title_old: null } })).map((b) => b.code), ["no_title", "no_heading"]);
    assert.deepEqual(blockers("fr", block({ key: { number: null, date: "04/10/1928", title: "О лагере", title_old: null } })), [{ code: "translation_absent", detail: "title-fr" }]);
  });

  test("tout texte venu du document ou du modèle est échappé, titre compris", () => {
    const hostile = block({
      key: { number: `№ 7 <b>[x]</b>`, date: "04/10/1928", title: null, title_old: null },
      text: `Texte <img src=x onerror="alert(1)"> [fusion_text]exécuté[/fusion_text] & fin.`,
      extraTexts: { text_old: { text: "Ancien [gallery] &amp; <hr />", complete: true, missing: [] } },
      // Le champ du numéro, pollué, n'a plus la forme d'un numéro : le titre français vient de la transformation, hostile elle aussi.
      transforms: [done("fr", `Traduction <script>x</script> [vc_row] "cité" 'cité'`), done("title-fr", "Titre <i>[y]</i> & fin")],
    });
    for (const language of ["ru", "fr"]) {
      const rendered = article(language, hostile);
      assert.equal(/[[\]]/.test(rendered.html), false, rendered.html);
      assert.equal(/[[\]<>]/.test(rendered.titleHtml), false, rendered.titleHtml);
      // Seules balises : celles que le gabarit pose.
      assert.deepEqual([...new Set(rendered.html.match(/<[^>]*>/g))].sort(), ["</h2>", "</p>", "<h2>", "<hr />", "<p>"]);
    }
    assert.match(article("ru", hostile).html, /Ancien &#91;gallery&#93; &amp;amp; &lt;hr \/&gt;/);
    assert.match(article("fr", hostile).html, /&lt;script&gt;x&lt;\/script&gt; &#91;vc_row&#93; &quot;cité&quot; &#039;cité&#039;/);
    assert.equal(article("ru", hostile).titleHtml, "Приказъ № 7 &lt;b&gt;&#91;x&#93;&lt;/b&gt;.");
    assert.equal(article("ru", hostile).title, "Приказъ № 7 <b>[x]</b>.");
    assert.equal(article("fr", hostile).titleHtml, "Titre &lt;i&gt;&#91;y&#93;&lt;/i&gt; &amp; fin");
  });

  test("texte manquant, incomplet, traduction absente, en attente, en erreur ou périmée : la langue n'est pas rendue", () => {
    assert.deepEqual(blockers("ru", block({ text: "  " })), [{ code: "missing_text", detail: "text" }]);
    assert.deepEqual(blockers("ru", block({ extraTexts: {} })), [{ code: "missing_text", detail: "text_old" }]);
    assert.deepEqual(blockers("ru", block({ extraTexts: { text_old: { text: "[…] конецъ.", complete: false, missing: [] } } })), [{ code: "incomplete_text", detail: "text_old" }]);
    assert.deepEqual(blockers("fr", block({ transforms: [] })), [{ code: "translation_absent", detail: "fr" }]);
    assert.deepEqual(blockers("fr", block({ transforms: [{ id: "fr", state: "pending" }] })), [{ code: "translation_pending", detail: "fr" }]);
    assert.deepEqual(blockers("fr", block({ transforms: [{ id: "fr", state: "running" }] })), [{ code: "translation_pending", detail: "fr" }]);
    assert.deepEqual(blockers("fr", block({ transforms: [{ id: "fr", state: "error", error: { code: "timeout", message: "x", at: "" } }] })), [{ code: "translation_error", detail: "fr" }]);
    assert.deepEqual(blockers("fr", block({ transforms: [done("fr", "Vieux texte.", true)] })), [{ code: "translation_stale", detail: "fr" }]);
    // Le russe ne dépend d'aucune traduction.
    assert.equal(renderArticle(TEMPLATE, RULES, "ru", block({ transforms: [] })).ok, true);
  });

  test("date absente ou illisible : refus avec la raison, pas de date inventée", () => {
    assert.deepEqual(blockers("ru", block({ key: { number: "№ 86", date: null, title: null, title_old: null } })), [{ code: "no_date", detail: "date" }]);
    assert.deepEqual(blockers("fr", block({ key: { number: "№ 86", date: "4 октября 1928 г.", title: null, title_old: null } })), [{ code: "bad_date", detail: "date" }]);
  });

  test("langue inconnue du gabarit", () => {
    assert.deepEqual(blockers("de", block()), [{ code: "unknown_language", detail: "de" }]);
  });

  test("même contenu, même empreinte ; un caractère change, l'empreinte aussi", () => {
    assert.equal(article("ru").sha256, article("ru").sha256);
    assert.notEqual(article("ru").sha256, article("ru", block({ text: "Первый абзац.\nВторой абзац!" })).sha256);
    assert.notEqual(article("ru").sha256, article("fr").sha256);
  });
});

describe("gabarit déclaré par le profil", () => {
  const root = mkdtempSync(join(tmpdir(), "vision-gabarit-"));
  after(() => rmSync(root, { recursive: true, force: true }));
  let count = 0;
  const SCHEMA = {
    type: "array",
    items: {
      type: "object",
      properties: {
        number: { type: ["string", "null"] }, title: { type: ["string", "null"] }, title_old: { type: ["string", "null"] }, date: { type: ["string", "null"] },
        text: { type: "string" }, text_old: { type: ["string", "null"] }, suite: { type: "boolean" },
      },
    },
  };
  function load(publish: unknown, extra: Record<string, unknown> = {}) {
    const dir = join(root, `p${++count}`);
    mkdirSync(join(dir, "essai"), { recursive: true });
    writeFileSync(join(dir, "essai", "schema.json"), JSON.stringify(SCHEMA));
    writeFileSync(join(dir, "essai", "prompt.md"), "Lis.");
    writeFileSync(join(dir, "essai", "fr.md"), "Traduis.\n{{text}}");
    writeFileSync(join(dir, "essai", "profile.json"), JSON.stringify({
      version: "1", assembly: RULES,
      transforms: [{ id: "fr", label: { fr: "Français" }, prompt: "fr.md" }, { id: "title-fr", label: { fr: "Titre" }, prompt: "fr.md", source: "title" }],
      ...(publish !== undefined && { publish }), ...extra,
    }));
    return loadProfiles(dir).get("essai")!;
  }

  test("gabarit valide : rendu tel quel dans le profil ; sans gabarit, le profil ne publie pas", () => {
    assert.deepEqual(load(TEMPLATE).publish, TEMPLATE);
    assert.equal(load(undefined).publish, undefined);
  });

  test("libellé des blocs et champs gardés avec le bloc", () => {
    const profile = load(TEMPLATE, { assembly: { ...RULES, blockLabel: { fr: { one: "ordre", other: "ordres" } } } });
    assert.deepEqual(profile.assembly!.blockLabel, { fr: { one: "ordre", other: "ordres" } });
    assert.deepEqual(profile.assembly!.extraKeyFields, ["title", "title_old"]);
    assert.equal(profile.transforms!.find((transform) => transform.id === "title-fr")!.source, "title");
    assert.throws(() => load(TEMPLATE, { assembly: { ...RULES, extraKeyFields: ["inconnu"] } }), /Profil « essai ».*extraKeyFields/);
  });

  test("gabarit invalide : erreur qui nomme le profil et le point en cause", () => {
    const withRu = (language: unknown) => ({ ...TEMPLATE, languages: { ...TEMPLATE.languages, ru: language } });
    const ru = TEMPLATE.languages.ru!;
    const cases: [unknown, RegExp][] = [
      [{ ...TEMPLATE, source: "de" }, /\/publish\/source/],
      [{ ...TEMPLATE, dateField: "inconnu" }, /\/publish\/dateField/],
      [{ ...TEMPLATE, numberField: "inconnu" }, /\/publish\/numberField/],
      [{ ...TEMPLATE, numberField: 7 }, /\/publish\/numberField/],
      [withRu({ ...ru, title: ["Prikaz {number|digits}"] }), /\/publish\/languages\/ru\/title.*digits.*number/],
      [{ ...TEMPLATE, languages: {} }, /\/publish\/languages/],
      [{ ...TEMPLATE, languages: { "Français !": ru, ru } }, /\/publish\/languages/],
      [withRu({ ...ru, title: [] }), /\/publish\/languages\/ru\/title/],
      [withRu({ ...ru, title: ["{inconnu}"] }), /\/publish\/languages\/ru\/title.*inconnu/],
      [withRu({ ...ru, title: ["{transform:absente}"] }), /\/publish\/languages\/ru\/title.*absente/],
      [withRu({ ...ru, title: ["{number|majuscules}"] }), /\/publish\/languages\/ru\/title/],
      [withRu({ ...ru, body: [] }), /\/publish\/languages\/ru\/body/],
      [withRu({ ...ru, body: [{ type: "separator" }] }), /\/publish\/languages\/ru\/body/],
      [withRu({ ...ru, body: [{ type: "text", field: "number" }] }), /\/publish\/languages\/ru\/body\/0.*number/],
      [withRu({ ...ru, body: [{ type: "text", transform: "absente" }] }), /\/publish\/languages\/ru\/body\/0.*absente/],
      [withRu({ ...ru, body: [{ type: "image" }, { type: "text", field: "text" }] }), /\/publish\/languages\/ru\/body\/0/],
      [withRu({ ...ru, body: [{ type: "heading", templates: ["{inconnu}"] }, { type: "text", field: "text" }] }), /\/publish\/languages\/ru\/body\/0.*inconnu/],
      [withRu({ ...ru, categories: [{ name: "" }] }), /\/publish\/languages\/ru\/categories/],
      ...["приказы", "Prikaz", "a b", "a--b", "-a", "", "a/b", 5].map((slug) => [withRu({ ...ru, categories: [{ name: "Приказы", slug }] }), /\/publish\/languages\/ru\/categories\/0.*slug/] as [unknown, RegExp]),
      [withRu({ ...ru, categories: [{ name: "Sous", parent: "Absente" }] }), /\/publish\/languages\/ru\/categories.*Absente/],
      ["oui", /\/publish/],
    ];
    for (const [publish, pattern] of cases) {
      assert.throws(() => load(publish), (error: Error) => /Profil « essai »/.test(error.message) && pattern.test(error.message), JSON.stringify(publish));
    }
  });

  test("un gabarit demande un assemblage ; une transformation de champ nomme un champ gardé", () => {
    assert.throws(() => load(TEMPLATE, { assembly: undefined, transforms: undefined }), /Profil « essai ».*\/publish.*assembly/);
    assert.throws(() => load(undefined, { transforms: [{ id: "t", label: { fr: "T" }, prompt: "fr.md", source: "text_old" }] }), /Profil « essai ».*\/transforms.*source/);
  });
});

describe("ligne de fin (line)", () => {
  const SIGNED: PublishTemplate = {
    source: "ru", dateField: "date", numberField: "number",
    languages: {
      ru: { title: ["Приказ {number}"], body: [{ type: "text", field: "text" }, { type: "line", templates: ["{title}"], align: "right" }, { type: "line", templates: ["{title_old}"] }], categories: [] },
      fr: { title: ["Prikaz n° {number|number}"], body: [{ type: "text", transform: "fr" }, { type: "line", templates: ["{transform:title-fr}"], align: "right" }], categories: [] },
    },
  };
  const key = { number: "№ 86", date: "04/10/1928", title: "Н. <Петров> [x]", title_old: "*Н.* Петровъ" };
  const render = (language: string, source: ArticleSource) => renderArticle(SIGNED, { ...RULES, markup: "markdown" }, language, source);
  const html = (language: string, source: ArticleSource) => {
    const result = render(language, source);
    assert.equal(result.ok, true, JSON.stringify(result));
    return (result as Extract<typeof result, { ok: true }>).article;
  };

  test("un paragraphe échappé, jamais du Markdown ; aligné à droite par une classe fixe quand le gabarit le demande", () => {
    const article = html("ru", block({ key }));
    assert.ok(article.html.endsWith('<p class="has-text-align-right">Н. &lt;Петров&gt; &#91;x&#93;</p>\n<p>*Н.* Петровъ</p>'), article.html);
    assert.deepEqual(article.parts.slice(-2), [{ type: "line", text: "Н. <Петров> [x]", align: "right" }, { type: "line", text: "*Н.* Петровъ" }]);
  });

  test("champ vide : la ligne est omise, sans blocage", () => {
    const article = html("ru", block());
    assert.equal(article.html, "<p>Первый абзац.</p>\n<p>Второй абзац.</p>");
    assert.deepEqual(article.parts.map((part) => part.type), ["text"]);
  });

  test("ligne tirée d'une traduction : rendue si elle existe, bloquante si la traduction manque ou est périmée", () => {
    assert.ok(html("fr", block({ transforms: [done("fr", "Texte."), done("title-fr", "N. Petrov")] })).html.endsWith('<p>Texte.</p>\n<p class="has-text-align-right">N. Petrov</p>'));
    assert.deepEqual(render("fr", block({ transforms: [done("fr", "Texte.")] })), { ok: false, blockers: [{ code: "translation_absent", detail: "title-fr" }] });
    assert.deepEqual(render("fr", block({ transforms: [done("fr", "Texte."), done("title-fr", "N. Petrov", true)] })), { ok: false, blockers: [{ code: "translation_stale", detail: "title-fr" }] });
  });

  test("validation : modèles connus, alignement « right » ou rien, rien d'autre", () => {
    const context = { assembly: RULES, transforms: [{ id: "fr" }, { id: "title-fr", source: "title" }] };
    assert.deepEqual(publishErrors(SIGNED, context), []);
    const withLine = (line: unknown) => ({ ...SIGNED, languages: { ru: { ...SIGNED.languages.ru, body: [{ type: "text", field: "text" }, line] } } });
    assert.match(publishErrors(withLine({ type: "line", templates: ["{inconnu}"] }), context).join(" "), /body\/1\/templates\/0 : « inconnu »/);
    assert.match(publishErrors(withLine({ type: "line", templates: ["{title}"], align: "left" }), context).join(" "), /body\/1 : .*align/);
    assert.match(publishErrors(withLine({ type: "line", templates: ["{title}"], style: "color:red" }), context).join(" "), /body\/1 : /);
    assert.match(publishErrors(withLine({ type: "line" }), context).join(" "), /body\/1/);
    assert.match(publishErrors(withLine({ type: "line", templates: ["{transform:inconnue}"] }), context).join(" "), /transformation inconnue/);
    assert.deepEqual(transformReferences(SIGNED.languages.fr!).sort(), ["fr", "title-fr"]);
  });
});

describe("partie repliée (details)", () => {
  const FOLDED: PublishTemplate = {
    source: "ru", dateField: "date", numberField: "number",
    languages: {
      ru: {
        title: ["Приказ {number}", "{title}"],
        body: [
          { type: "text", field: "text" },
          { type: "details", summary: "Текст в <старой> [орфографии]", body: [{ type: "heading", templates: ["Приказъ {number}.", "{title_old}"] }, { type: "text", field: "text_old" }] },
        ],
        categories: [{ name: "Приказы" }],
      },
      fr: { title: ["Prikaz n° {number|number}", "{transform:title-fr}"], body: [{ type: "text", transform: "fr" }], categories: [{ name: "Prikazy" }] },
    },
  };
  const render = (language: string, source = block(), rules = RULES) => renderArticle(FOLDED, rules, language, source);
  const rendered = (language: string, source = block(), rules = RULES) => {
    const result = render(language, source, rules);
    assert.equal(result.ok, true, JSON.stringify(result));
    return (result as Extract<typeof result, { ok: true }>).article;
  };
  const context = { assembly: RULES, transforms: [{ id: "fr" }, { id: "title-fr", source: "title" }] };
  const withBody = (body: unknown) => ({ ...FOLDED, languages: { ...FOLDED.languages, ru: { ...FOLDED.languages.ru, body } } });

  test("langue du site d'abord, puis le texte d'origine replié sous son résumé ; le résumé est échappé", () => {
    const article = rendered("ru");
    assert.equal(article.title, "Приказ № 86");
    assert.equal(article.html, [
      "<p>Первый абзац.</p>", "<p>Второй абзац.</p>",
      "<details>", "<summary>Текст в &lt;старой&gt; &#91;орфографии&#93;</summary>", "<h2>Приказъ № 86.</h2>", "<p>Первый абзацъ.</p>", "<p>Второй абзацъ.</p>", "</details>",
    ].join("\n"));
    assert.deepEqual(article.parts, [
      { type: "text", paragraphs: ["Первый абзац.", "Второй абзац."] }, { type: "separator" },
      { type: "heading", text: "Текст в <старой> [орфографии]" }, { type: "heading", text: "Приказъ № 86." }, { type: "text", paragraphs: ["Первый абзацъ.", "Второй абзацъ."] },
    ], "aperçu en texte seul : la partie repliée à plat, sous son résumé");
  });

  test("une langue sans partie repliée ne porte que son texte", () => {
    assert.equal(rendered("fr").html, "<p>Premier paragraphe.</p>\n<p>Second paragraphe.</p>");
  });

  test("le texte replié passe par le même convertisseur et le même échappement", () => {
    const source = block({ extraTexts: { text_old: { text: "# Глава\n*<b>* [code]", complete: true, missing: [] } } });
    assert.ok(rendered("ru", source, { ...RULES, markup: "markdown" }).html.endsWith("<h2>Приказъ № 86.</h2>\n<h3>Глава</h3>\n<p><em>&lt;b&gt;</em> &#91;code&#93;</p>\n</details>"));
  });

  test("ce qui manque dans la partie repliée empêche l'article, comme ailleurs", () => {
    const result = render("ru", block({ extraTexts: { text_old: { text: "[…] конецъ.", complete: false, missing: [] } } }));
    assert.deepEqual(result, { ok: false, blockers: [{ code: "incomplete_text", detail: "text_old" }] });
  });

  test("intertitre d'une partie repliée dont aucun modèle ne peut être rempli : omis, le texte suit le résumé", () => {
    const untitled = rendered("ru", block({ key: { number: null, date: "04/10/1928", title: "О лагере", title_old: null } }));
    assert.equal(untitled.title, "О лагере");
    assert.equal(untitled.html, ["<p>Первый абзац.</p>", "<p>Второй абзац.</p>", "<details>", "<summary>Текст в &lt;старой&gt; &#91;орфографии&#93;</summary>", "<p>Первый абзацъ.</p>", "<p>Второй абзацъ.</p>", "</details>"].join("\n"));
    assert.deepEqual(untitled.parts.map((part) => part.type), ["text", "separator", "heading", "text"]);
    // Hors d'une partie repliée, un intertitre sans modèle applicable reste une erreur, comme avant.
    const flat: PublishTemplate = { ...FOLDED, languages: { ru: { ...FOLDED.languages.ru!, body: [{ type: "heading", templates: ["{title_old}"] }, { type: "text", field: "text" }] } } };
    assert.deepEqual(renderArticle(flat, RULES, "ru", block({ key: { number: null, date: "04/10/1928", title: "О лагере", title_old: null } })), { ok: false, blockers: [{ code: "no_heading", detail: "ru" }] });
    // Sans numéro ni titre : c'est le TITRE de l'article qui manque.
    assert.deepEqual(render("ru", block({ key: { number: null, date: "04/10/1928", title: null, title_old: null } })), { ok: false, blockers: [{ code: "no_title", detail: "ru" }] });
    // Un intertitre replié qui attend une traduction bloque toujours.
    const pending: PublishTemplate = { ...FOLDED, languages: { ru: { ...FOLDED.languages.ru!, body: [{ type: "text", field: "text" }, { type: "details", summary: "s", body: [{ type: "heading", templates: ["{transform:fr}"] }, { type: "text", field: "text_old" }] }] } } };
    assert.deepEqual(renderArticle(pending, RULES, "ru", block({ transforms: [] })), { ok: false, blockers: [{ code: "translation_absent", detail: "fr" }] });
  });

  test("validation : résumé d'une ligne, corps non vide, champs connus, pas de repli dans un repli", () => {
    assert.deepEqual(publishErrors(FOLDED, context), []);
    const details = (overrides: Record<string, unknown>) => withBody([{ type: "text", field: "text" }, { type: "details", summary: "Résumé", body: [{ type: "text", field: "text_old" }], ...overrides }]);
    assert.match(publishErrors(details({ summary: "" }), context).join(" "), /body\/1 : .*résumé/);
    assert.match(publishErrors(details({ summary: "deux\nlignes" }), context).join(" "), /body\/1 : .*résumé/);
    assert.match(publishErrors(details({ summary: "x".repeat(201) }), context).join(" "), /body\/1 : .*résumé/);
    assert.match(publishErrors(details({ body: [] }), context).join(" "), /body\/1\/body : au moins un texte/);
    assert.match(publishErrors(details({ body: [{ type: "heading", templates: ["{title_old}"] }] }), context).join(" "), /body\/1\/body : au moins un texte/);
    assert.match(publishErrors(details({ body: [{ type: "text", field: "inconnu" }] }), context).join(" "), /body\/1\/body\/0 : « inconnu »/);
    assert.match(publishErrors(details({ body: [{ type: "text", field: "text_old" }, { type: "details", summary: "x", body: [{ type: "text", field: "text" }] }] }), context).join(" "), /body\/1\/body\/1 : .*repli/);
    assert.match(publishErrors(details({ autre: 1 }), context).join(" "), /body\/1 : /);
    assert.match(publishErrors(details({ body: [{ type: "text", transform: "inconnue" }] }), context).join(" "), /transformation inconnue/);
  });

  test("un titre de l'ancienne forme, cité dans la partie repliée, rapproche encore un article déjà en ligne", () => {
    assert.equal(orderTitleNumber(FOLDED, "Приказъ № 86."), "86");
    assert.equal(orderTitleNumber(FOLDED, "Приказ № 86"), "86");
  });

  test("les transformations citées dans une partie repliée sont comptées", () => {
    const language = { title: ["x"], body: [{ type: "text" as const, field: "text" }, { type: "details" as const, summary: "s", body: [{ type: "heading" as const, templates: ["{transform:title-fr}"] }, { type: "text" as const, transform: "fr" }] }], categories: [] };
    assert.deepEqual(transformReferences(language).sort(), ["fr", "title-fr"]);
  });
});

describe("intertitre facultatif : le titre propre d'un ordre numéroté ouvre son texte", () => {
  const OWN: PublishTemplate = {
    source: "ru", dateField: "date", numberField: "number",
    languages: {
      ru: {
        title: ["Приказ {number}", "{title}"],
        body: [
          { type: "heading", templates: ["{title}"], optional: true }, { type: "text", field: "text" },
          { type: "details", summary: "Старая орфография", body: [
            { type: "heading", templates: ["Приказъ {number}.", "{title_old}"] }, { type: "heading", templates: ["{title_old}"], optional: true }, { type: "text", field: "text_old" },
          ] },
        ],
        categories: [],
      },
      fr: { title: ["Prikaz n° {number|number}", "{transform:fr.title}"], body: [{ type: "heading", templates: ["{transform:fr.title}"], optional: true }, { type: "text", transform: "fr.text" }], categories: [] },
    },
  };
  /** Traduction à sorties nommées : le texte et, s'il y en a un, le titre propre. */
  const fr = (text: string, title: string): BlockTransform => ({ ...done("fr", text), result: { ...done("fr", text).result!, outputs: { text, title } } });
  const render = (language: string, source: ArticleSource) => {
    const result = renderArticle(OWN, RULES, language, source);
    assert.equal(result.ok, true, JSON.stringify(result));
    return (result as Extract<typeof result, { ok: true }>).article;
  };
  const titled = block({ key: { number: "№ 43", date: "04/10/1928", title: "Игры для <клуба>.", title_old: "Игры для клуба." }, transforms: [fr("Texte.", "Jeux pour le club.")] });

  test("numéro et titre : l'article porte le numéro, son texte s'ouvre sur le titre propre, dans chaque langue et dans la partie repliée", () => {
    const ru = render("ru", titled);
    assert.equal(ru.title, "Приказ № 43");
    assert.ok(ru.html.startsWith("<h2>Игры для &lt;клуба&gt;.</h2>\n<p>Первый абзац.</p>"), ru.html);
    assert.match(ru.html, /<summary>Старая орфография<\/summary>\n<h2>Приказъ № 43\.<\/h2>\n<h2>Игры для клуба\.<\/h2>\n<p>Первый абзацъ\.<\/p>/);
    const french = render("fr", titled);
    assert.equal(french.title, "Prikaz n° 43");
    assert.ok(french.html.startsWith("<h2>Jeux pour le club.</h2>\n<p>Texte.</p>"), french.html);
    assert.deepEqual(french.parts.slice(0, 2).map((part) => part.type), ["heading", "text"]);
  });

  test("numéro sans titre : aucun intertitre, l'article est celui d'avant, même empreinte", () => {
    const plain = block({ transforms: [fr("Texte.", "")] });
    const without: PublishTemplate = { ...OWN, languages: { ...OWN.languages, fr: { ...OWN.languages.fr!, body: [{ type: "text", transform: "fr.text" }] } } };
    const before = renderArticle(without, RULES, "fr", plain);
    assert.equal(before.ok, true);
    assert.equal(render("fr", plain).sha256, (before as Extract<typeof before, { ok: true }>).article.sha256);
    assert.ok(render("ru", block()).html.startsWith("<p>Первый абзац.</p>"));
  });

  test("titre sans numéro : il est déjà le titre de l'article, il n'est pas répété ; ni deux fois de suite dans la partie repliée", () => {
    const untitledNumber = block({ key: { number: null, date: "04/10/1928", title: "О лагере", title_old: "О лагерѣ" }, transforms: [fr("Texte.", "Du camp")] });
    const ru = render("ru", untitledNumber);
    assert.equal(ru.title, "О лагере");
    assert.ok(ru.html.startsWith("<p>Первый абзац.</p>"), ru.html);
    assert.equal(ru.html.split("<h2>О лагерѣ</h2>").length, 2, "une seule fois dans la partie repliée");
    const french = render("fr", untitledNumber);
    assert.equal(french.title, "Du camp");
    assert.ok(french.html.startsWith("<p>Texte.</p>"), french.html);
  });

  test("traduction du titre en attente : l'article attend, il ne part pas sans son intertitre", () => {
    const pending = block({ key: { number: "№ 43", date: "04/10/1928", title: "Игры.", title_old: null }, transforms: [{ id: "fr", state: "pending" }] });
    const result = renderArticle(OWN, RULES, "fr", pending);
    assert.equal(result.ok, false);
    assert.ok((result as Extract<typeof result, { ok: false }>).blockers.every((blocker) => blocker.code === "translation_pending"));
  });

  test("un titre propre très long ouvre le texte sans bloquer l'article : la limite ne vaut que pour le titre de l'article", () => {
    const long = "Очень длинное название ".repeat(20).trim();
    assert.ok(long.length > 300);
    const article = render("ru", block({ key: { number: "№ 43", date: "04/10/1928", title: long, title_old: null } }));
    assert.equal(article.title, "Приказ № 43");
    assert.ok(article.html.startsWith(`<h2>${long}</h2>`));
    // Sans numéro, ce titre serait celui de l'article : trop long, comme avant.
    const result = renderArticle(OWN, RULES, "ru", block({ key: { number: null, date: "04/10/1928", title: long, title_old: null } }));
    assert.deepEqual(result, { ok: false, blockers: [{ code: "title_too_long", detail: "ru" }] });
  });

  test("« optional » ne vaut que true, sur un intertitre à modèles", () => {
    const context = { assembly: RULES, transforms: [{ id: "fr" }, { id: "title-fr", source: "title" }] };
    const withFirst = (part: unknown) => ({ ...OWN, languages: { ru: { ...OWN.languages.ru!, body: [part, { type: "text", field: "text" }] } } });
    assert.deepEqual(publishErrors(withFirst({ type: "heading", templates: ["{title}"], optional: true }), context), []);
    assert.match(publishErrors(withFirst({ type: "heading", templates: ["{title}"], optional: false }), context).join(" "), /body\/0 : .*optional/);
    assert.match(publishErrors(withFirst({ type: "heading", sameAsTitle: true, optional: true }), context).join(" "), /body\/0 : /);
    assert.match(publishErrors(withFirst({ type: "heading", templates: ["{inconnu}"], optional: true }), context).join(" "), /body\/0\/templates\/0 : « inconnu »/);
  });
});

