// Essais d'une page dans l'interface : cible à reprendre, suivi d'un essai en cours, lecture de la comparaison.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  attemptModel, attemptTarget, attemptsSignature, comparisonRows, displayValue, hasActiveAttempt, isDifference, STATUS_MARKS, tally,
} from "../web/assets/js/lib/attempts.js";
import { hasActive, shouldRefresh } from "../web/assets/js/lib/jobs.js";

describe("cible d'un essai", () => {
  test("champs de l'API pour pré-remplir le sélecteur : lecture directe et double passe", () => {
    assert.deepEqual(attemptTarget({ provider: "ollama", model: "m1" }), { provider: "ollama", model: "m1" });
    assert.deepEqual(attemptTarget({ provider: "gemini" }), { provider: "gemini" });
    assert.deepEqual(attemptTarget({ provider: "ollama-ocr", model: "l+i+image", reader: "l", interpreter: "i", withImage: true }),
      { provider: "ollama-ocr", model: "i", reader: "l", withImage: true });
    assert.equal(attemptTarget(null), null);
  });

  test("modèle affiché : celui de la proposition, sinon celui demandé, sinon le fournisseur", () => {
    assert.equal(attemptModel({ provider: "ollama", model: "m1", usedModel: "m1:latest" }), "m1:latest");
    assert.equal(attemptModel({ provider: "ollama", model: "m1" }), "m1");
    assert.equal(attemptModel({ provider: "gemini" }), "gemini");
  });
});

describe("suivi des essais", () => {
  const job = (states: string[], retained = 1) => ({
    id: 1, state: states[0], retainedAttemptId: retained,
    attempts: states.map((state, index) => ({ id: index + 1, state, retained: index + 1 === retained })),
  });
  test("un essai en attente ou en cours garde l'écran à jour", () => {
    assert.equal(hasActiveAttempt(job(["done"])), false);
    assert.equal(hasActiveAttempt(job(["done", "running"])), true);
    assert.equal(hasActiveAttempt(job(["done", "error", "pending"])), true);
    assert.equal(hasActiveAttempt({ state: "pending" }), true, "résumé sans liste d'essais");
    assert.equal(hasActiveAttempt({ state: "done", activeAttempt: { id: 2, state: "running" } }), true);
    assert.equal(hasActiveAttempt(null), false);
  });

  test("la signature change avec l'état d'un essai ou l'essai retenu, pas autrement", () => {
    const before = attemptsSignature(job(["done", "running"]));
    assert.equal(attemptsSignature(job(["done", "running"])), before);
    assert.notEqual(attemptsSignature(job(["done", "done"])), before);
    assert.notEqual(attemptsSignature(job(["done", "running"], 2)), before);
    assert.notEqual(attemptsSignature(job(["done"])), before);
  });

  test("la file se rafraîchit tant qu'une relance n'a pas abouti", () => {
    const row = { id: 1, documentId: 1, pageIndex: 0, pageName: "a", state: "done" as const, activeAttempt: { id: 2, state: "pending" as const } };
    assert.equal(hasActive([row]), true);
    assert.equal(shouldRefresh({ jobs: [row], queue: null, visible: true }), true);
    assert.equal(hasActive([{ ...row, activeAttempt: undefined }]), false);
  });
});

describe("comparaison", () => {
  const comparison = {
    fields: ["nom", "lieu"],
    review: { author: "local", createdAt: "2026-01-01T00:00:00.000Z" },
    attempts: [{ id: 7 }, { id: 9 }],
    persons: [
      { review: { nom: "A", lieu: null }, attempts: {
        7: { present: true, values: { nom: "a", lieu: null }, statuses: { nom: "form", lieu: "both_empty" } },
        9: { present: true, values: { nom: "B", lieu: "Paris" }, statuses: { nom: "different", lieu: "extra" } },
      } },
      { review: null, attempts: {
        7: { present: false, values: { nom: null, lieu: null }, statuses: { nom: "both_empty", lieu: "both_empty" } },
        9: { present: true, values: { nom: "C", lieu: null }, statuses: { nom: "extra", lieu: "both_empty" } },
      } },
    ],
  };

  test("une ligne par personne et par champ ; une différence se voit sur la ligne", () => {
    const rows = comparisonRows(comparison);
    assert.deepEqual(rows.map((row) => [row.person, row.field, row.differs]), [[0, "nom", true], [0, "lieu", true], [1, "nom", true], [1, "lieu", false]]);
    assert.deepEqual(rows[0]!.cells, [
      { attemptId: 7, present: true, value: "a", status: "form" }, { attemptId: 9, present: true, value: "B", status: "different" },
    ]);
    assert.equal(rows[0]!.review, "A");
    assert.equal(rows[2]!.inReview, false);
    assert.equal(rows[2]!.cells[0]!.present, false);
  });

  test("sans relecture : la ligne diffère quand les essais ne disent pas la même chose", () => {
    const rows = comparisonRows({
      fields: ["nom", "lieu"], review: null, attempts: [{ id: 1 }, { id: 2 }],
      persons: [{ review: null, attempts: {
        1: { present: true, values: { nom: "A", lieu: "Paris" } }, 2: { present: true, values: { nom: "A", lieu: "Lyon" } },
      } }],
    });
    assert.deepEqual(rows.map((row) => row.differs), [false, true]);
    assert.equal(rows[0]!.cells[0]!.status, null);
  });

  test("décompte par essai, marques lisibles sans la couleur", () => {
    assert.deepEqual(tally(comparison, 7), { compared: 4, agree: 4 });
    assert.deepEqual(tally(comparison, 9), { compared: 4, agree: 1 });
    assert.equal(tally({ ...comparison, review: null }, 7), null);
    for (const status of ["same", "form", "different", "missing", "extra"]) assert.ok(STATUS_MARKS[status].length === 1, status);
    assert.equal(new Set(Object.values(STATUS_MARKS)).size, Object.keys(STATUS_MARKS).length, "une marque par état");
    assert.deepEqual(["same", "form", "both_empty", "different", "missing", "extra"].map(isDifference), [false, false, false, true, true, true]);
  });

  test("valeur affichée", () => {
    assert.equal(displayValue(null), "");
    assert.equal(displayValue("texte"), "texte");
    assert.equal(displayValue(12), "12");
    assert.equal(displayValue(false), "false");
    assert.equal(displayValue({ a: 1 }), '{"a":1}');
  });
});
