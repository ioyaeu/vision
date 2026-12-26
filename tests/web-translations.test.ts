// Écran des ordres : une carte par langue, consentement demandé une fois, lots de traductions. Données fictives.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { blockTranslationPlan, cardView, consentNeeds, translationPlan } from "../web/assets/js/lib/blocks.js";

const result = (outputs: Record<string, string>, extra = {}) => ({ text: outputs.text ?? "", outputs, model: "m", createdAt: "2026-01-01T00:00:00.000Z", stale: false, uncertain: false, ...extra });
const FR = { id: "fr", label: { fr: "Français" }, language: "fr", outputs: { title: { source: "title" }, text: {} } };
const EN = { id: "en", label: { fr: "English" }, language: "en", outputs: { title: { source: "title" }, text: {} } };
const block = (id: string, overrides: Record<string, unknown> = {}) => ({
  id, title: "", text: "Текст.", key: { number: "7", title: null }, parts: [], uncertain: [],
  transforms: [{ id: "fr", state: "absent" }, { id: "en", state: "absent" }], ...overrides,
});
const view = (blocks: unknown[], overrides: Record<string, unknown> = {}) => ({
  transforms: [FR, EN], blocks,
  transformTargets: { fr: { provider: "gemini", model: "gemini-x", local: false }, en: { provider: "gemini", model: "gemini-x", local: false } },
  titles: {}, ...overrides,
});

describe("carte d'une langue", () => {
  test("titre composé à partir du numéro : aucune traduction du titre n'est attendue", () => {
    const one = block("j1-s1", { transforms: [{ id: "fr", state: "done", result: result({ text: "Texte." }) }, { id: "en", state: "absent" }] });
    const shown = cardView(view([one], { titles: { "j1-s1": { fr: { origin: "composed", text: "Prikaz n° 7" } } } }), one, FR, new Set(["gemini"]));
    assert.deepEqual([shown.state, shown.action, shown.translation, shown.text], ["done", "redo", true, "Texte."]);
    assert.deepEqual(shown.title, { text: "Prikaz n° 7", origin: "composed" });
    assert.equal(shown.ownTitle, null);
    assert.equal(shown.locked, false);
  });

  test("titre traduit ; un ordre numéroté garde son numéro, le titre traduit est montré à part", () => {
    const free = block("j2-s1", { key: { number: null, title: "О лагере" }, transforms: [{ id: "fr", state: "done", result: result({ title: "Du camp", text: "Texte." }) }] });
    const shown = cardView(view([free], { titles: { "j2-s1": { fr: { origin: "translated", text: "Du camp" } } } }), free, FR, new Set(["gemini"]));
    assert.deepEqual(shown.title, { text: "Du camp", origin: "translated" });
    assert.equal(shown.ownTitle, null, "le titre publié est déjà le titre traduit");
    const both = block("j3-s1", { key: { number: "9", title: "О лагере" }, transforms: [{ id: "fr", state: "done", result: result({ title: "Du camp", text: "Texte." }) }] });
    const numbered = cardView(view([both], { titles: { "j3-s1": { fr: { origin: "composed", text: "Prikaz n° 9" } } } }), both, FR, new Set(["gemini"]));
    assert.deepEqual([numbered.title, numbered.ownTitle], [{ text: "Prikaz n° 9", origin: "composed" }, "Du camp"]);
    // Pas encore traduit : le titre viendra avec la traduction.
    const waiting = cardView(view([free], { titles: { "j2-s1": { en: { origin: "translated", pending: "translation_absent" } } } }), free, EN, new Set());
    assert.deepEqual(waiting.title, { text: null, origin: "translated" });
    assert.equal(cardView(view([free]), free, FR, new Set()).title, null);
  });

  test("consentement : sans lui, le bouton d'une cible distante est verrouillé ; annuler ne l'est jamais", () => {
    const one = block("j1-s1");
    assert.equal(cardView(view([one]), one, FR, new Set()).locked, true);
    assert.equal(cardView(view([one]), one, FR, new Set(["gemini"])).locked, false);
    const local = view([one], { transformTargets: { fr: { provider: "ollama", model: "m", local: true } } });
    assert.equal(cardView(local, one, FR, new Set()).locked, false);
    const running = block("j1-s1", { transforms: [{ id: "fr", state: "running" }] });
    assert.deepEqual([cardView(view([running]), running, FR, new Set()).action, cardView(view([running]), running, FR, new Set()).locked], ["cancel", false]);
    // Sans cible utilisable, rien ne se lance.
    assert.equal(cardView(view([one], { transformTargets: { fr: null } }), one, FR, new Set()).action, null);
  });

  test("erreur : son motif et la réponse refusée ; transformation sans langue : pas une traduction", () => {
    const failed = block("j1-s1", { transforms: [{ id: "fr", state: "error", error: { code: "invalid_output", message: "Réponse non conforme.", raw: "Voici…" } }] });
    const shown = cardView(view([failed]), failed, FR, new Set(["gemini"]));
    assert.deepEqual([shown.state, shown.action, shown.error], ["error", "run", { code: "invalid_output", message: "Réponse non conforme.", raw: "Voici…" }]);
    const plain = { id: "resume", label: { fr: "Résumé" } };
    assert.equal(cardView(view([block("j1-s1", { transforms: [] })], { transforms: [plain] }), block("j1-s1"), plain, new Set()).translation, false);
  });
});

describe("consentement à la transmission", () => {
  test("une demande par fournisseur distant, avec ses modèles ; rien pour une cible locale ou déjà autorisée", () => {
    const shown = view([], { transformTargets: { fr: { provider: "gemini", model: "gemini-x", local: false }, en: { provider: "gemini", model: "gemini-y", local: false }, old: null } });
    assert.deepEqual(consentNeeds(shown, new Set()), { targets: [{ provider: "gemini", models: ["gemini-x", "gemini-y"], remote: true }], pending: ["gemini"] });
    assert.deepEqual(consentNeeds(shown, new Set(["gemini"])).pending, []);
    const local = view([], { transformTargets: { fr: { provider: "ollama", model: "m", local: true } } });
    assert.deepEqual(consentNeeds(local, new Set()), { targets: [{ provider: "ollama", models: ["m"], remote: false }], pending: [] });
    assert.deepEqual(consentNeeds(undefined, new Set()), { targets: [], pending: [] });
  });
});

describe("lots de traductions", () => {
  const done = { id: "fr", state: "done", result: result({ text: "Texte." }) };
  const blocks = [
    block("j1-s1", { transforms: [done, { id: "en", state: "stale", result: result({ text: "Text." }, { stale: true }) }] }),
    block("j1-s2", { transforms: [done, { ...done, id: "en" }] }),
    block("j2-s1", { uncertain: [{ reason: "missing_page" }] }),
    block("j3-s1", { extraTexts: { text_old: { text: "[…]", complete: false, missing: [] } } }),
    block("j4-s1", { text: "", key: { number: "5", title: null } }),
    block("j5-s1", { transforms: [{ id: "fr", state: "pending" }, { id: "en", state: "error" }] }),
  ];

  test("un bloc : les langues manquantes, périmées ou en erreur ; rien si tout est à jour ou en cours", () => {
    const shown = view(blocks);
    assert.deepEqual(blocks.map((item) => blockTranslationPlan(shown, item)), [["en"], [], ["fr", "en"], ["fr", "en"], [], ["en"]]);
  });

  test("tous les ordres complets : incertains et incomplets exclus par défaut et nommés ; une case les inclut", () => {
    const plan = translationPlan(view(blocks), { includeDoubtful: false });
    assert.deepEqual([plan.blocks, plan.count, plan.doubtful.map((item: { id: string }) => item.id)], [["j1-s1", "j5-s1"], 2, ["j2-s1", "j3-s1"]]);
    const all = translationPlan(view(blocks), { includeDoubtful: true });
    assert.deepEqual([all.blocks, all.count], [["j1-s1", "j2-s1", "j3-s1", "j5-s1"], 6]);
    assert.deepEqual(translationPlan(view([]), {}), { blocks: [], count: 0, doubtful: [], languages: 2 });
    // Aucune traduction déclarée : rien à proposer.
    assert.equal(translationPlan(view(blocks, { transforms: [{ id: "resume", label: { fr: "Résumé" } }] }), {}).languages, 0);
  });
});
