// Gabarit de publication : validation à la lecture du profil, rendu d'un bloc en article, échappement,
// date et numéro. Données fictives, aucun réseau.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, test } from "node:test";
import { loadProfiles } from "../src/profiles/index.ts";
import { escapeText, paragraphsOf, parseBlockDate, renderArticle, titleNumber } from "../src/publishing/template.ts";
import type { ArticleSource } from "../src/publishing/template.ts";
import type { AssemblyRules, BlockTransform, PublishTemplate } from "../src/types.ts";

const RULES: AssemblyRules = {
  textField: "text", continuesField: "suite", keyFields: ["number", "date"], extraKeyFields: ["title", "title_old"], extraTextFields: ["text_old"],
};
const TEMPLATE: PublishTemplate = {
  source: "ru", dateField: "date",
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
      title: ["Prikaz n° {number|digits}", "{transform:title-fr}"],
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

  test("numéro tiré d'un titre, quelle que soit sa forme", () => {
    for (const title of ["Приказъ № 86.", "Приказ № 86", "Prikaz n° 86", "Prikaz No. 86", "PRIKAZ N°86", "Приказ №86 от 4 октября 1928 г."]) {
      assert.equal(titleNumber(title), "86", title);
    }
    assert.equal(titleNumber("Приказ 1928 года № 5"), "5");
    assert.equal(titleNumber("Приказ 12"), "12");
    assert.equal(titleNumber("Предисловие"), null);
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

  test("français : numéro en chiffres, intertitre identique au titre, traduction", () => {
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
      transforms: [done("fr", `Traduction <script>x</script> [vc_row] "cité" 'cité'`)],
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
