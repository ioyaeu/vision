// Écran d'un document monté sur un faux document : onglets selon le profil, aucun élément de publication
// pour un profil qui ne publie pas, bloc présenté en texte seul, envoi nommé (données fictives).
import assert from "node:assert/strict";
import { describe, test } from "node:test";
// @ts-expect-error doublures sans types
import { El, install, stub, t } from "./web-dom/fake-dom.mjs";

const dom = install();
stub("/screens/blocks.js", ["../rerun-dialog.js"]);
dom.holdTimers();
const { mount } = await import(new URL("../web/assets/js/screens/document.js", import.meta.url).href);

const PROFILES = [
  { id: "ordres", assembly: { textField: "t", blockLabel: { fr: { one: "ordre", other: "ordres" } } }, publish: { source: "ru", languages: ["ru", "fr"] } },
  { id: "blocs", assembly: { textField: "t" } },
  { id: "fiche" },
];
const HOSTILE = `Приказъ № 1. <img src=x onerror="alert(1)">`;
const cell = (state: string, extra: Record<string, unknown> = {}) => ({ state, blockers: [], action: null, ...extra });
const overview = () => ({
  documentId: 7, name: "Recueil", profileId: "ordres", languages: ["ru", "fr"], source: "ru", blockLabel: PROFILES[0]!.assembly!.blockLabel,
  destinations: [{ id: 3, name: "Site fictif", ready: true, languages: ["ru", "fr"] }], destinationId: 3, orphans: [], counts: { blocks: 2, published: 1 },
  blocks: [
    { id: "j1-s1", title: "№ 1", uncertain: false, unreviewed: [], languages: {
      ru: cell("draft", { title: HOSTILE, article: { postId: 41, status: "draft", link: "https://exemple.test/ru/?p=41", attached: false, provisional: false, linked: null } }),
      fr: cell("to_translate", { blockers: [{ code: "translation_absent", detail: "fr" }], translation: "absent", transforms: ["fr"] }),
    } },
    { id: "j1-s2", title: "№ 2", uncertain: true, unreviewed: [{ jobId: 1, pageIndex: 0, name: "p1.png" }], languages: {
      ru: cell("ready", { title: "Приказъ № 2.", action: "create" }), fr: cell("blocked", { blockers: [{ code: "no_date", detail: "date" }] }),
    } },
  ],
});

function setup(profileId: string, parts: string[]) {
  const calls: string[] = [];
  const sent: unknown[] = [];
  const hashes: string[] = [];
  const api = {
    document: async () => ({ id: 7, name: "Recueil", reference: "Cote 12", profileId, progress: { done: 3, total: 3 }, ...(profileId === "ordres" && { publication: { blocks: 2, published: 1 } }), ...(profileId !== "fiche" && { blocks: 2 }) }),
    jobs: async () => { calls.push("jobs"); return { jobs: [{ id: 1, pageName: "p1.png", state: "done", reviews: 0, provider: "faux" }] }; },
    blocks: async () => { calls.push("blocks"); return { documentId: 7, name: "Recueil", progress: { done: 3, total: 3 }, transforms: [{ id: "fr", label: { fr: "Français" } }], transformTargets: { fr: { provider: "faux", model: "m", local: true } }, blocks: [] }; },
    publication: async () => { calls.push("publication"); return overview(); },
    publicationPreview: async () => { calls.push("preview"); return { title: HOSTILE, parts: [{ type: "text", paragraphs: ["Ancien <b>texte</b>."] }, { type: "separator" }, { type: "heading", text: "Приказ № 1" }, { type: "text", paragraphs: ["Texte [code]."] }] }; },
    publishBlock: async (...args: unknown[]) => { sent.push(args); return {}; },
    blocksExportUrl: () => "x",
  };
  const root = new El("main");
  const screen = mount(root, {
    t, api, locale: "fr", profiles: async () => PROFILES, setTitle() {}, toast() {}, navigate() {}, replaceHash: (hash: string) => hashes.push(hash),
  }, { parts: ["documents", "7", ...parts] });
  const all = () => [...root.walk()] as any[];
  const tabs = () => all().filter((element) => element.attrs.role === "tab");
  return { root, screen, calls, sent, hashes, all, tabs };
}
const texts = (elements: any[]) => elements.map((element) => element.textContent);

describe("onglets selon le profil", () => {
  test("profil qui publie : Pages, les blocs sous le nom du profil, Publication ; rôles et sélection", async () => {
    const s = setup("ordres", []);
    await dom.tick();
    assert.deepEqual(texts(s.tabs()), ["document.tab.pages", "Ordres", "document.tab.publication"]);
    assert.deepEqual(s.tabs().map((tab) => tab.attrs["aria-selected"]), ["true", "false", "false"]);
    assert.deepEqual(s.tabs().map((tab) => tab.tabIndex), [0, -1, -1]);
    assert.equal(s.all().filter((element) => element.attrs.role === "tablist").length, 1);
    const [panel] = s.all().filter((element) => element.attrs.role === "tabpanel");
    assert.deepEqual([panel.attrs.id, panel.attrs["aria-labelledby"]], ["document-panel-pages", "document-tab-pages"]);
    assert.equal(s.tabs()[0].attrs["aria-controls"], "document-panel-pages");
    // En-tête : nom et référence, puis pages, blocs et publiés.
    const heading = s.all().find((element) => element.tagName === "H1");
    assert.equal(heading.textContent, "Recueil — Cote 12");
    const summary = s.all().find((element) => element.className === "blocks__summary");
    assert.equal(summary.textContent, 'document.pages {"count":3} · 2 ordres · document.published {"count":1}');
    s.screen.destroy();
  });

  test("les flèches changent d'onglet ; l'adresse suit ; l'onglet demandé par l'adresse s'ouvre", async () => {
    const s = setup("ordres", []);
    await dom.tick();
    const tablist = s.all().find((element) => element.attrs.role === "tablist");
    tablist.fire("keydown", { key: "ArrowRight" });
    await dom.tick();
    assert.deepEqual(s.tabs().map((tab) => tab.attrs["aria-selected"]), ["false", "true", "false"]);
    assert.equal(s.hashes.at(-1), "#/documents/7/blocs");
    tablist.fire("keydown", { key: "End" });
    await dom.tick();
    assert.equal(s.hashes.at(-1), "#/documents/7/publication");
    assert.equal(s.all().find((element) => element.attrs.role === "tabpanel").attrs.id, "document-panel-publication");
    s.screen.destroy();
    const direct = setup("ordres", ["blocs"]);
    await dom.tick();
    assert.deepEqual(direct.tabs().map((tab) => tab.attrs["aria-selected"]), ["false", "true", "false"]);
    assert.ok(direct.calls.includes("blocks"));
    direct.screen.destroy();
  });

  test("profil sans publication : aucun élément de publication, même si l'adresse le demande", async () => {
    for (const [profileId, expected] of [["blocs", ["document.tab.pages", "document.tab.blocks"]], ["fiche", ["document.tab.pages"]]] as const) {
      for (const parts of [[], ["publication"]]) {
        const s = setup(profileId, parts);
        await dom.tick();
        assert.deepEqual(texts(s.tabs()), expected, profileId);
        assert.equal(s.calls.includes("publication"), false, "l'état de publication n'est jamais demandé");
        const shown = s.all().map((element) => `${element.textContent} ${element.attrs["aria-label"] ?? ""} ${element.attrs.href ?? ""}`).join("\n");
        assert.equal(/publi/i.test(shown), false, shown.match(/.*publi.*/i)?.[0]);
        assert.equal(s.all().find((element) => element.attrs.role === "tabpanel").attrs.id, "document-panel-pages");
        s.screen.destroy();
      }
    }
  });
});

describe("onglet Publication", () => {
  async function open() {
    const s = setup("ordres", ["publication"]);
    await dom.tick();
    const cells = () => s.all().filter((element) => element.className === "publication__open");
    return { ...s, cells };
  }
  const dialog = () => dom.body.children.find((element: any) => element.tagName === "DIALOG") as any;
  const within = (element: any) => [...element.walk()] as any[];

  test("une ligne par bloc, une colonne de relecture puis une par langue ; chaque case dit son état en toutes lettres", async () => {
    const s = await open();
    const headers = s.all().filter((element) => element.tagName === "TH" && element.attrs.scope === "col").map((element) => element.textContent);
    assert.deepEqual(headers, ["Ordre", "publication.col.review", "RU", "FR"]);
    assert.equal(s.cells().length, 4);
    // Le traducteur d'essai rend la clé : l'état est en tête de chaque case, la première raison le suit.
    assert.deepEqual(s.cells().map((button) => button.text),
      ["publication.state.draft", "publication.state.to_translatetranslation_absent", "publication.state.ready", "publication.state.blockedno_date"]);
    assert.match(s.cells()[0].attrs["aria-label"], /publication\.open\.label/);
    const reviews = s.all().filter((element) => element.tagName === "TD").map((element) => element.text).filter((text) => text.includes("publication.review"));
    assert.match(reviews[0]!, /publication\.review\.reviewed/);
    assert.match(reviews[1]!, /publication\.review\.uncertain/);
    s.screen.destroy();
  });

  test("le bloc s'ouvre présenté comme sur le site, en texte seul ; lien vers l'article sans référent", async () => {
    const s = await open();
    s.cells()[0].fire("click");
    await dom.tick();
    const box = dialog();
    assert.equal(box.open, true);
    const inside = within(box);
    assert.equal(inside.find((element) => element.className === "article__title").textContent, HOSTILE, "le titre est du texte, jamais du balisage");
    assert.deepEqual(inside.filter((element) => element.className === "article__text").map((element) => element.textContent), ["Ancien <b>texte</b>.", "Texte [code]."]);
    assert.equal(inside.filter((element) => element.tagName === "HR").length, 1);
    assert.equal(inside.find((element) => element.className === "article__heading").textContent, "Приказ № 1");
    assert.equal(inside.some((element) => ["IMG", "B", "SCRIPT"].includes(element.tagName)), false);
    const link = inside.find((element) => element.tagName === "A" && element.textContent === "publication.view");
    assert.deepEqual([link.attrs.href, link.attrs.rel, link.attrs.target], ["https://exemple.test/ru/?p=41", "noopener noreferrer", "_blank"]);
    // Rien à envoyer (à jour) : pas de bouton de publication.
    assert.equal(inside.some((element) => element.dataset.key === "article-publish"), false);
    inside.find((element) => element.textContent === "publication.close").fire("click");
    await dom.tick();
    assert.equal(dialog(), undefined);
    s.screen.destroy();
  });

  test("à traduire : le bouton « Traduire » ; rien à publier tant que la traduction manque", async () => {
    const s = await open();
    s.cells()[1].fire("click");
    await dom.tick();
    const inside = within(dialog());
    assert.ok(inside.some((element) => element.dataset.key === "article-translate-fr" && element.textContent === "publication.translate"));
    assert.equal(inside.some((element) => element.dataset.key === "article-publish"), false);
    inside.find((element) => element.textContent === "publication.close").fire("click");
    await dom.tick();
    s.screen.destroy();
  });

  test("premier envoi de l'écran : le bouton nomme la destination ; un bloc incertain demande ses cases cochées", async () => {
    const s = await open();
    s.cells()[2].fire("click");
    await dom.tick();
    const inside = within(dialog());
    const publish = inside.find((element) => element.dataset.key === "article-publish");
    assert.equal(publish.textContent, 'publication.send.to {"destination":"Site fictif"}');
    const boxes = inside.filter((element) => element.tagName === "INPUT" && element.attrs.type === "checkbox");
    assert.deepEqual(boxes.map((box) => box.dataset.confirm), ["uncertain", "unreviewed"]);
    assert.equal(publish.disabled, true, "sans les confirmations, rien ne part");
    assert.equal(inside.find((element) => element.textContent === "publication.close").tagName, "BUTTON");
    dialog().fire("cancel");
    await dom.tick();
    assert.equal(dialog(), undefined);
    assert.deepEqual(s.sent, [], "fermer la boîte n'envoie rien");
    s.screen.destroy();
  });
});
