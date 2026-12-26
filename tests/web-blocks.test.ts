// Écran des blocs : règles d'affichage sans document ni réseau (données fictives).
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { blockPages, columnsOf, countUncertain, declaresAssembly, documentTitle, hasRunning, labelOf, retiredResults, sortBlocks, transformView } from "../web/assets/js/lib/blocks.js";

const block = (id: string, uncertain: unknown[] = [], transforms: { id: string; state: string }[] = []) =>
  ({ id, title: "", text: "Texte.", parts: [], uncertain, transforms });
const FLAG = { reason: "missing_page", pageIndex: 1, jobId: 12, name: "page-2.png" };

describe("liste des blocs", () => {
  test("incertains d'abord, chaque groupe dans l'ordre du document", () => {
    const sorted = sortBlocks([block("j1-s1"), block("j1-s2", [FLAG]), block("j2-s2"), block("j3-s1", [FLAG])]);
    assert.deepEqual(sorted.map((item: { id: string }) => item.id), ["j1-s2", "j3-s1", "j1-s1", "j2-s2"]);
    assert.equal(countUncertain(sorted), 2);
    assert.deepEqual(sortBlocks(undefined), []);
  });

  test("pages d'un bloc : sans doublon, dans l'ordre, numérotées à partir de 1", () => {
    const parts = [
      { pageIndex: 0, jobId: 10, name: "a.png" }, { pageIndex: 1, jobId: 11, name: "b.png" }, { pageIndex: 1, jobId: 11, name: "b.png" },
    ];
    assert.deepEqual(blockPages({ parts }), [{ jobId: 10, name: "a.png", number: 1 }, { jobId: 11, name: "b.png", number: 2 }]);
    assert.deepEqual(blockPages({}), []);
  });

  test("rafraîchir tant qu'une transformation est en attente ou en cours", () => {
    assert.equal(hasRunning([block("a", [], [{ id: "t", state: "done" }, { id: "u", state: "absent" }])]), false);
    assert.equal(hasRunning([block("a", [], [{ id: "t", state: "error" }]), block("b", [], [{ id: "t", state: "pending" }])]), true);
    assert.equal(hasRunning([block("a", [], [{ id: "t", state: "running" }])]), true);
    assert.equal(hasRunning(undefined), false);
  });
});

describe("état d'une transformation", () => {
  const result = { text: "Texte réécrit.", stale: false, uncertain: false };
  const view = (transform: unknown) => {
    const { badge, action, busy, text, stale } = transformView(transform);
    return { badge, action, busy, text, stale };
  };

  test("absente : à lancer", () => {
    assert.deepEqual(view({ id: "t", state: "absent" }), { badge: "neutral", action: "run", busy: false, text: null, stale: false });
    assert.deepEqual(view(undefined), { badge: "neutral", action: "run", busy: false, text: null, stale: false });
  });

  test("en attente ou en cours : à annuler, l'ancien résultat reste lisible", () => {
    assert.deepEqual(view({ id: "t", state: "pending" }), { badge: "neutral", action: "cancel", busy: true, text: null, stale: false });
    assert.deepEqual(view({ id: "t", state: "running", result: { ...result, stale: true } }),
      { badge: "accent", action: "cancel", busy: true, text: "Texte réécrit.", stale: true });
  });

  test("à jour : à refaire si on veut ; périmée : à refaire", () => {
    assert.deepEqual(view({ id: "t", state: "done", result }), { badge: "success", action: "redo", busy: false, text: "Texte réécrit.", stale: false });
    assert.deepEqual(view({ id: "t", state: "stale", result: { ...result, stale: true } }),
      { badge: "warning", action: "redo", busy: false, text: "Texte réécrit.", stale: true });
  });

  test("en erreur : à relancer, avec le message ; état inconnu : traité comme absent", () => {
    const failed = transformView({ id: "t", state: "error", error: { code: "timeout", message: "Délai dépassé." } });
    assert.deepEqual([failed.badge, failed.action, failed.error], ["danger", "run", { code: "timeout", message: "Délai dépassé." }]);
    assert.equal(transformView({ id: "t", state: "futur" }).state, "absent");
  });
});

describe("profils", () => {
  test("un lien vers les blocs seulement si le profil déclare un assemblage", () => {
    const profiles = [{ id: "ordres", assembly: { textField: "texte" } }, { id: "fiche" }];
    assert.equal(declaresAssembly(profiles, "ordres"), true);
    assert.equal(declaresAssembly(profiles, "fiche"), false);
    assert.equal(declaresAssembly(profiles, "inconnu"), false);
    assert.equal(declaresAssembly(undefined, "ordres"), false);
  });

  test("libellé d'une transformation : langue demandée, français, puis identifiant", () => {
    const transform = { id: "capitales", label: { fr: "En capitales", en: "Upper case" } };
    assert.equal(labelOf(transform, "en"), "Upper case");
    assert.equal(labelOf({ id: "resume", label: { fr: "Résumé" } }, "en"), "Résumé");
    assert.equal(labelOf({ id: "nu" }, "fr"), "nu");
  });
});

describe("colonnes de transformation", () => {
  const result = { text: "Ancien résultat.", model: "m", createdAt: "2026-01-01T00:00:00.000Z", stale: false, uncertain: false };
  const view = {
    transforms: [
      { id: "fr", label: { fr: "Traduction française" } }, { id: "titre-fr", label: { fr: "Titre en français" }, source: "titre" },
      { id: "old-orthography", label: { fr: "old-orthography" }, retired: true },
    ],
  };
  const withResult = { key: { titre: null }, transforms: [{ id: "fr", state: "absent" }, { id: "titre-fr", state: "absent" }, { id: "old-orthography", state: "done", result }] };
  const without = { key: { titre: "О лагере" }, transforms: [{ id: "fr", state: "absent" }, { id: "titre-fr", state: "absent" }, { id: "old-orthography", state: "absent" }] };

  test("une transformation retirée du profil n'a jamais de colonne", () => {
    assert.deepEqual(columnsOf(view, withResult).map((transform: { id: string }) => transform.id), ["fr"]);
    assert.deepEqual(columnsOf(view, without).map((transform: { id: string }) => transform.id), ["fr", "titre-fr"]);
  });

  test("profil sans transformation active : aucune colonne de transformation", () => {
    const retiredOnly = { transforms: [{ id: "old-orthography", label: { fr: "old-orthography" }, retired: true }] };
    assert.deepEqual(columnsOf(retiredOnly, withResult), []);
    assert.deepEqual(columnsOf(retiredOnly, without), []);
    assert.deepEqual(columnsOf({ transforms: [] }, without), []);
    assert.deepEqual(columnsOf(undefined, without), []);
  });

  test("transformation d'un champ du bloc : sa colonne n'apparaît que si ce champ a une valeur ou un résultat", () => {
    const kept = { key: { titre: null }, transforms: [{ id: "titre-fr", state: "stale", result }] };
    assert.deepEqual(columnsOf(view, kept).map((transform: { id: string }) => transform.id), ["fr", "titre-fr"]);
  });

  test("résultats d'une ancienne version du profil : seulement sur les blocs qui en gardent un", () => {
    assert.deepEqual(retiredResults(view, withResult), [{ id: "old-orthography", label: { fr: "old-orthography" }, result }]);
    assert.deepEqual(retiredResults(view, without), []);
    assert.deepEqual(retiredResults(undefined, withResult), []);
  });

  test("titre de l'écran : le nom du document, et sa référence si elle existe", () => {
    assert.equal(documentTitle({ name: "page-001.png", reference: "Recueil 1928" }), "page-001.png — Recueil 1928");
    assert.equal(documentTitle({ name: "page-001.png" }), "page-001.png");
    assert.equal(documentTitle({ name: "Recueil", reference: "  " }), "Recueil");
    assert.equal(documentTitle(undefined), "");
  });
});

describe("ligne de fin d'un texte (signature)", async () => {
  const { endLine, translatedEndLine } = await import("../web/assets/js/lib/blocks.js");
  const view = { endFields: { text: "signature", text_old: "signature_old" }, transforms: [{ id: "fr", language: "fr", outputs: { title: { source: "title" }, text: {}, signature: { source: "signature" } } }, { id: "resume" }] };
  const signed = { key: { signature: "Начальник отряда Н. Петров", signature_old: " Начальникъ отряда Н. Петровъ " } };

  test("champ du bloc montré à la fin de chaque texte, selon les règles du profil", () => {
    assert.equal(endLine(view, signed, "text"), "Начальник отряда Н. Петров");
    assert.equal(endLine(view, signed, "text_old"), "Начальникъ отряда Н. Петровъ");
    assert.equal(endLine(view, { key: { signature: null } }, "text"), null);
    assert.equal(endLine(view, { key: { signature: "  " } }, "text"), null);
    assert.equal(endLine(view, signed, "autre"), null);
    assert.equal(endLine({}, signed, "text"), null, "profil sans la règle : rien");
    assert.equal(endLine(view, {}, "text"), null);
  });

  test("traduction : la sortie qui traduit ce champ, si le résultat la porte", () => {
    const [fr, resume] = view.transforms;
    assert.equal(translatedEndLine(view, "text", fr, { outputs: { text: "Texte.", signature: "Le chef de troupe N. Petrov" } }), "Le chef de troupe N. Petrov");
    assert.equal(translatedEndLine(view, "text", fr, { outputs: { text: "Texte." } }), null);
    assert.equal(translatedEndLine(view, "text", fr, { text: "Texte." }), null);
    assert.equal(translatedEndLine(view, "text", resume, { outputs: { signature: "x" } }), null, "transformation sans sortie pour ce champ");
    assert.equal(translatedEndLine({}, "text", fr, { outputs: { signature: "x" } }), null);
    assert.equal(translatedEndLine(view, "text", fr, null), null);
  });
});
