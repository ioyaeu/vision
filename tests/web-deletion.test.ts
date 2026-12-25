// Règles de la suppression dans l'interface : comptes annoncés, garde-fou des relectures, sélection.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  canConfirm, documentCounts, pageCounts, pruneSelection, selectionState, sumCounts, toggleAll,
} from "../web/assets/js/lib/deletion.js";

describe("comptes annoncés avant de confirmer", () => {
  test("un document : ses pages, propositions et relectures", () => {
    assert.deepEqual(documentCounts({ id: 4, counts: { pages: 3, extractions: 2, reviews: 5 } }),
      { documents: 1, pages: 3, extractions: 2, reviews: 5 });
  });

  test("une page : la dernière du document emporte le document", () => {
    const job = { extraction: { data: {} }, reviews: [{}, {}], progress: { done: 1, total: 3 } };
    assert.deepEqual(pageCounts(job), { documents: 0, pages: 1, extractions: 1, reviews: 2 });
    assert.deepEqual(pageCounts({ reviews: [], progress: { done: 0, total: 1 } }), { documents: 1, pages: 1, extractions: 0, reviews: 0 });
    // Travail d'un service plus ancien, sans avancement : le document n'est pas annoncé supprimé.
    assert.deepEqual(pageCounts({}), { documents: 0, pages: 1, extractions: 0, reviews: 0 });
  });

  test("somme d'une sélection", () => {
    assert.deepEqual(sumCounts([]), { documents: 0, pages: 0, extractions: 0, reviews: 0 });
    assert.deepEqual(sumCounts([
      { documents: 1, pages: 3, extractions: 2, reviews: 5 }, { documents: 1, pages: 1, extractions: 1, reviews: 0 },
    ]), { documents: 2, pages: 4, extractions: 3, reviews: 5 });
  });
});

describe("garde-fou", () => {
  test("avec des relectures, la case supplémentaire est exigée", () => {
    assert.equal(canConfirm({ reviews: 0 }, false), true);
    assert.equal(canConfirm({ reviews: 2 }, false), false);
    assert.equal(canConfirm({ reviews: 2 }, true), true);
  });
});

describe("sélection", () => {
  test("état de « tout sélectionner » sur la liste affichée", () => {
    assert.equal(selectionState([1, 2, 3], new Set()), "none");
    assert.equal(selectionState([1, 2, 3], new Set([2])), "some");
    assert.equal(selectionState([1, 2, 3], new Set([1, 2, 3])), "all");
    assert.equal(selectionState([], new Set()), "none");
    // Un document coché qui n'est plus affiché ne compte pas.
    assert.equal(selectionState([1], new Set([9])), "none");
  });

  test("tout cocher, tout décocher", () => {
    assert.deepEqual([...toggleAll([1, 2, 3], new Set([2]))].sort(), [1, 2, 3]);
    assert.deepEqual([...toggleAll([1, 2, 3], new Set([1, 2, 3]))], []);
    assert.deepEqual([...toggleAll([], new Set())], []);
  });

  test("un document qui n'est plus affiché quitte la sélection", () => {
    assert.deepEqual([...pruneSelection(new Set([1, 2, 9]), [2, 1, 3])].sort(), [1, 2]);
  });
});
