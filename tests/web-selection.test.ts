// Sélection des pages à soumettre : cases cochées par défaut sauf pages déjà traitées, commandes, plage,
// et signalement des pages déjà traitées.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  applyAll, applyRange, countSelected, defaultSelected, invert, isSendable, knownKind, knownSummary, pagesToSend, selectByKnown,
} from "../web/assets/js/lib/selection.js";
import type { PageLike } from "../web/assets/js/lib/selection.js";

const page = (name: string, extra: Partial<PageLike> = {}): PageLike => ({ name, status: "ready", known: null, selected: true, ...extra });
const known = (documentId: number, state = "done", reviews = 0) => ({ documentId, state, reviews });

describe("sélection par défaut", () => {
  test("cochée, sauf une page déjà traitée reconnue par son empreinte", () => {
    assert.equal(defaultSelected(page("a.png")), true);
    assert.equal(defaultSelected(page("b.png", { known: known(3) })), false);
  });
});

describe("pages envoyées", () => {
  test("seules les pages cochées partent, dans l'ordre d'origine", () => {
    const pages = [page("p1"), page("p2", { selected: false }), page("p10"), page("p11", { known: known(1), selected: false }), page("p12", { known: known(1) })];
    assert.deepEqual(pagesToSend(pages, { target: "new", existingId: null }).map((item) => item.name), ["p1", "p10", "p12"]);
  });

  test("une page déjà envoyée ou refusée ne repart pas : la reprise ne réintroduit rien", () => {
    const pages = [page("p1", { status: "sent" }), page("p2", { status: "failed" }), page("p3"), page("p4", { selected: false })];
    assert.deepEqual(pagesToSend(pages, { target: "new", existingId: null }).map((item) => item.name), ["p3"]);
  });

  test("en complétant un document, ses propres pages ne se renvoient pas, même cochées", () => {
    const pages = [page("p1", { known: known(7) }), page("p2", { known: known(8) }), page("p3")];
    const options = { target: "existing", existingId: 7 } as const;
    assert.equal(isSendable(pages[0]!, options), false);
    assert.equal(isSendable(pages[1]!, options), true);
    assert.deepEqual(pagesToSend(pages, options).map((item) => item.name), ["p2", "p3"]);
    assert.equal(isSendable(pages[0]!, { target: "new", existingId: 7 }), true);
  });

  test("compte des pages cochées parmi celles qui peuvent partir", () => {
    const pages = [page("p1"), page("p2", { selected: false }), page("p3", { status: "sent" }), page("p4", { known: known(7) })];
    assert.deepEqual(countSelected(pages, { target: "existing", existingId: 7 }), { selected: 1, total: 2 });
    assert.deepEqual(countSelected(pages, { target: "new", existingId: null }), { selected: 2, total: 3 });
  });
});

describe("commandes", () => {
  const changeable = [true, true, false, true, true];

  test("tout sélectionner, tout désélectionner : sans toucher aux pages figées", () => {
    assert.deepEqual(applyAll([false, true, false, false, true], changeable, true), [true, true, false, true, true]);
    assert.deepEqual(applyAll([false, true, true, false, true], changeable, false), [false, false, true, false, false]);
  });

  test("inverser", () => {
    assert.deepEqual(invert([true, false, true, false, false], changeable), [false, true, true, true, true]);
  });

  test("plage entre deux vignettes, dans un sens ou dans l'autre, à l'état de la vignette cliquée", () => {
    const start = [false, false, false, false, false];
    assert.deepEqual(applyRange(start, changeable, 1, 4, true), [false, true, false, true, true]);
    assert.deepEqual(applyRange(start, changeable, 4, 1, true), [false, true, false, true, true]);
    assert.deepEqual(applyRange([true, true, true, true, true], changeable, 0, 3, false), [false, false, true, false, true]);
    // Bornes hors liste : ramenées à la liste.
    assert.deepEqual(applyRange(start, changeable, -3, 99, true), [true, true, false, true, true]);
    assert.deepEqual(applyRange(start, changeable, 2, 2, true), start);
  });

  test("les tableaux d'origine ne sont pas modifiés", () => {
    const start = [false, false];
    applyAll(start, [true, true], true);
    invert(start, [true, true]);
    applyRange(start, [true, true], 0, 1, true);
    assert.deepEqual(start, [false, false]);
  });
});

describe("pages déjà traitées", () => {
  test("libellé selon l'état rendu par la reconnaissance", () => {
    assert.equal(knownKind(known(1, "done", 2)), "reviewed");
    assert.equal(knownKind(known(1, "done", 0)), "extracted");
    assert.equal(knownKind(known(1, "pending")), "running");
    assert.equal(knownKind(known(1, "running")), "running");
    assert.equal(knownKind(known(1, "error")), "error");
    assert.equal(knownKind(known(1, "cancelled")), "error");
    assert.equal(knownKind(null), null);
  });

  test("résumé au-dessus de la grille", () => {
    const pages = [page("p1"), page("p2", { known: known(1, "done", 1) }), page("p3", { known: known(1, "done", 0) }), page("p4", { known: known(2, "error") })];
    assert.deepEqual(knownSummary(pages), { known: 3, total: 4, reviewed: 1 });
    assert.deepEqual(knownSummary([page("p1")]), { known: 0, total: 1, reviewed: 0 });
  });

  test("raccourcis : les nouvelles seulement, ou aussi les déjà traitées", () => {
    const pages = [page("p1", { selected: false }), page("p2", { known: known(1) }), page("p3", { known: known(1), selected: false })];
    const changeable = [true, true, false];
    assert.deepEqual(selectByKnown(pages, changeable, false), [true, false, false]);
    assert.deepEqual(selectByKnown(pages, changeable, true), [true, true, false]);
  });
});
