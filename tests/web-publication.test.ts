// Écran du document et onglet Publication : règles d'affichage sans document ni réseau (données fictives).
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  batchPlan, blockWord, cellView, confirmationsFor, declaresPublish, isBusy, nextTab, parseSiteCategories, reviewView, safeLink, siteCategoriesText, tabsFor,
} from "../web/assets/js/lib/publication.js";

const cell = (state: string, extra: Record<string, unknown> = {}) => ({ state, blockers: [], action: null, ...extra });
const block = (id: string, languages: Record<string, unknown>, extra: Record<string, unknown> = {}) =>
  ({ id, title: id, uncertain: false, unreviewed: [], languages, ...extra });

describe("onglets d'un document", () => {
  const profiles = [
    { id: "ordres", assembly: { textField: "t", blockLabel: { fr: { one: "ordre", other: "ordres" } } }, publish: { source: "ru", languages: ["ru", "fr"] } },
    { id: "blocs", assembly: { textField: "t" } }, { id: "fiche" },
  ];

  test("Pages toujours ; les blocs si le profil assemble ; Publication si le profil publie", () => {
    assert.deepEqual(tabsFor(profiles, "ordres"), ["pages", "blocks", "publication"]);
    assert.deepEqual(tabsFor(profiles, "blocs"), ["pages", "blocks"]);
    assert.deepEqual(tabsFor(profiles, "fiche"), ["pages"]);
    assert.deepEqual(tabsFor(profiles, "inconnu"), ["pages"]);
    assert.deepEqual(tabsFor(undefined, "ordres"), ["pages"]);
    assert.equal(declaresPublish(profiles, "ordres"), true);
    assert.equal(declaresPublish(profiles, "blocs"), false);
    assert.equal(declaresPublish(profiles, "fiche"), false);
  });

  test("flèches : l'onglet suivant, le précédent, le premier, le dernier, en boucle", () => {
    const tabs = ["pages", "blocks", "publication"];
    assert.equal(nextTab(tabs, "pages", "ArrowRight"), "blocks");
    assert.equal(nextTab(tabs, "publication", "ArrowRight"), "pages");
    assert.equal(nextTab(tabs, "pages", "ArrowLeft"), "publication");
    assert.equal(nextTab(tabs, "blocks", "Home"), "pages");
    assert.equal(nextTab(tabs, "blocks", "End"), "publication");
    assert.equal(nextTab(tabs, "blocks", "Enter"), null);
  });

  test("nom d'un bloc selon le profil et la langue, au singulier et au pluriel", () => {
    const label = { fr: { one: "ordre", other: "ordres" }, en: { one: "order", other: "orders" } };
    assert.equal(blockWord(label, "fr", 1), "ordre");
    assert.equal(blockWord(label, "fr", 5), "ordres");
    assert.equal(blockWord(label, "en", 1), "order");
    assert.equal(blockWord({ fr: label.fr }, "en", 2), "ordres", "repli sur le français");
    assert.equal(blockWord(undefined, "fr", 2), null);
  });
});

describe("case d'une langue", () => {
  test("chaque état a son libellé et sa pastille : jamais la couleur seule", () => {
    const states = ["to_translate", "translating", "translation_stale", "ready", "draft", "online", "modified", "attached", "blocked"];
    const views = states.map((state) => cellView(cell(state)));
    assert.deepEqual(views.map((view) => view.label), states.map((state) => `publication.state.${state}`));
    assert.deepEqual(views.map((view) => view.badge), ["neutral", "accent", "warning", "accent", "success", "success", "warning", "neutral", "danger"]);
    assert.equal(cellView(cell("futur")).label, "publication.state.blocked");
    assert.equal(cellView(undefined).label, "publication.state.blocked");
  });

  test("à mettre à jour : l'article existe et le contenu a changé", () => {
    assert.equal(cellView(cell("draft", { action: "update", article: { postId: 4 } })).outdated, true);
    assert.equal(cellView(cell("draft", { article: { postId: 4 } })).outdated, false);
    assert.equal(cellView(cell("ready", { action: "create" })).outdated, false);
    assert.equal(cellView(cell("attached", { action: "update", article: { postId: 4, attached: true } })).outdated, false, "rattaché, jamais envoyé : rien n'a été « corrigé depuis l'envoi »");
  });

  test("raisons : les blocages, puis la dernière issue non aboutie", () => {
    const view = cellView(cell("blocked", {
      blockers: [{ code: "no_date", detail: "date" }],
      outcome: { language: "ru", result: "blocked", reason: "equivalent_found", detail: "attach", candidates: [{ postId: 9, title: "Приказ № 1", status: "publish" }] },
    }));
    assert.deepEqual(view.reasons, [{ code: "no_date", detail: "date" }, { code: "equivalent_found", detail: "attach" }]);
    assert.deepEqual(view.candidates, [{ postId: 9, title: "Приказ № 1", status: "publish" }]);
    assert.deepEqual(cellView(cell("ready", { outcome: { result: "failed", reason: "unreachable", message: "Site injoignable." } })).reasons, [{ code: "unreachable", detail: "", message: "Site injoignable." }]);
    // Même raison dans le blocage et dans l'issue : dite une fois.
    assert.deepEqual(cellView(cell("blocked", { blockers: [{ code: "remote_missing", detail: "fr" }], outcome: { result: "blocked", reason: "remote_missing", detail: "fr" } })).reasons.length, 1);
  });

  test("ce qu'on peut faire : publier, traduire ou refaire la traduction", () => {
    assert.deepEqual(cellView(cell("ready", { action: "create" })).canPublish, true);
    assert.deepEqual(cellView(cell("draft", { article: { postId: 1 } })).canPublish, false);
    assert.deepEqual(cellView(cell("attached", { action: "update", article: { postId: 1, attached: true } })).canPublish, true);
    assert.equal(cellView(cell("to_translate", { translation: "absent", transforms: ["fr"] })).translate, "run");
    assert.equal(cellView(cell("to_translate", { translation: "error", transforms: ["fr"] })).translate, "run");
    assert.equal(cellView(cell("translation_stale", { translation: "stale", transforms: ["fr"] })).translate, "redo");
    assert.equal(cellView(cell("ready", { translation: "done" })).translate, "redo");
    assert.equal(cellView(cell("translating", { translation: "pending", transforms: ["fr"] })).translate, null);
    assert.equal(cellView(cell("ready")).translate, null, "langue sans traduction");
  });

  test("confirmations que demande une issue : écraser, créer les rubriques, rattacher", () => {
    assert.deepEqual(confirmationsFor(block("a", {}), cell("modified", { outcome: { reason: "modified_remotely", detail: "overwrite" } })), ["overwrite"]);
    assert.deepEqual(confirmationsFor(block("a", {}), cell("attached", { action: "update", article: { postId: 1, attached: true } })), ["overwrite"]);
    assert.deepEqual(confirmationsFor(block("a", {}), cell("modified", { action: "update" })), ["overwrite"]);
    assert.deepEqual(confirmationsFor(block("a", {}), cell("ready", { outcome: { reason: "categories_missing", detail: "createCategories" } })), ["createCategories"]);
    assert.deepEqual(confirmationsFor(block("a", {}, { uncertain: true, unreviewed: [{ jobId: 1 }] }), cell("ready", { action: "create" })), ["uncertain", "unreviewed"]);
    assert.deepEqual(confirmationsFor(block("a", {}), cell("ready", { action: "create" })), []);
  });
});

describe("relecture d'un bloc", () => {
  test("relu, à relire, incertain", () => {
    assert.deepEqual(reviewView(block("a", {})), { state: "reviewed", badge: "success", pages: 0 });
    assert.deepEqual(reviewView(block("a", {}, { unreviewed: [{ jobId: 1 }, { jobId: 2 }] })), { state: "unreviewed", badge: "warning", pages: 2 });
    assert.deepEqual(reviewView(block("a", {}, { uncertain: true })), { state: "uncertain", badge: "danger", pages: 0 });
  });
});

describe("publier tous les blocs prêts", () => {
  const view = {
    languages: ["ru", "fr"],
    blocks: [
      block("pret", { ru: cell("ready", { action: "create" }), fr: cell("ready", { action: "create" }) }),
      block("a-jour", { ru: cell("draft", { article: { postId: 1 } }), fr: cell("online", { article: { postId: 2 } }) }),
      block("partiel", { ru: cell("ready", { action: "create" }), fr: cell("to_translate", { blockers: [{ code: "translation_absent", detail: "fr" }] }) }),
      block("incertain", { ru: cell("ready", { action: "create" }), fr: cell("draft", { article: { postId: 3 } }) }, { uncertain: true }),
      block("non-relu", { ru: cell("draft", { action: "update", article: { postId: 4 } }), fr: cell("ready", { action: "create" }) }, { unreviewed: [{ jobId: 7 }] }),
      block("en-cours", { ru: cell("ready", { action: "create" }), fr: cell("ready", { action: "create" }) }, { job: { state: "pending" } }),
    ],
  };

  test("ce qui partira, ce qui est bloqué, et les confirmations nécessaires", () => {
    const plan = batchPlan(view, {});
    assert.deepEqual(plan.ready.map((item: any) => item.id), ["pret"]);
    assert.deepEqual(plan.blocked.map((item: any) => [item.id, item.reasons.map((reason: any) => reason.code)]), [
      ["partiel", ["translation_absent"]], ["incertain", ["uncertain"]], ["non-relu", ["unreviewed"]], ["en-cours", ["busy"]],
    ]);
    assert.deepEqual(plan.upToDate, ["a-jour"]);
    assert.deepEqual(plan.confirmations, { uncertain: 1, unreviewed: 1 });
  });

  test("une confirmation cochée fait partir les blocs qu'elle concerne", () => {
    assert.deepEqual(batchPlan(view, { uncertain: true }).ready.map((item: any) => item.id), ["pret", "incertain"]);
    assert.deepEqual(batchPlan(view, { uncertain: true, unreviewed: true }).ready.map((item: any) => item.id), ["pret", "incertain", "non-relu"]);
    assert.deepEqual(batchPlan(undefined, {}), { ready: [], blocked: [], upToDate: [], confirmations: { uncertain: 0, unreviewed: 0 } });
  });

  test("rafraîchir tant qu'une publication ou une traduction attend ou tourne", () => {
    assert.equal(isBusy(view), true);
    assert.equal(isBusy({ blocks: [block("a", { fr: cell("translating") })] }), true);
    assert.equal(isBusy({ blocks: [block("a", { fr: cell("ready") }, { job: { state: "done" } })] }), false);
    assert.equal(isBusy(undefined), false);
  });
});

describe("liens et rubriques", () => {
  test("« Voir sur le site » : une adresse http(s) seulement", () => {
    assert.equal(safeLink("https://exemple.test/ru/?p=4"), "https://exemple.test/ru/?p=4");
    assert.equal(safeLink("http://127.0.0.1:8080/?p=4"), "http://127.0.0.1:8080/?p=4");
    for (const link of ["javascript:alert(1)", "data:text/html,x", "//exemple.test", "", undefined, 5]) assert.equal(safeLink(link), null, String(link));
  });

  test("rubriques propres à un site : « Mère > Fille », séparées par « ; »", () => {
    assert.deepEqual(parseSiteCategories(" Приказы > Старшего скаута ; Archives "), [{ name: "Старшего скаута", parent: "Приказы" }, { name: "Archives" }]);
    assert.deepEqual(parseSiteCategories("  "), []);
    assert.equal(siteCategoriesText([{ name: "Старшего скаута", parent: "Приказы" }, { name: "Archives" }]), "Приказы > Старшего скаута ; Archives");
    assert.equal(siteCategoriesText(undefined), "");
  });
});
