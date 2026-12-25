// Règles de la file et de la relecture : état « à relire », groupes, page suivante, erreurs par champ.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { formatBytes, formatDuration, formatPercent } from "../web/assets/js/lib/format.js";
import {
  displayState, estimateRemainingMs, fieldErrors, groupByDocument, hasActive, needsReview, neighbor,
  nextToReview, parseRaw, queriesFor, shouldRefresh,
} from "../web/assets/js/lib/jobs.js";
import type { JobLike } from "../web/assets/js/lib/jobs.js";

let nextId = 1;
function job(overrides: Partial<JobLike> = {}): JobLike {
  const id = overrides.id ?? nextId++;
  return { id, documentId: 1, pageIndex: 0, pageName: `page${id}.png`, state: "done", reviews: 0, ...overrides };
}

describe("état affiché", () => {
  test("à relire : terminé sans relecture", () => {
    assert.equal(needsReview(job({ state: "done", reviews: 0 })), true);
    assert.equal(needsReview(job({ state: "done", reviews: 2 })), false);
    assert.equal(needsReview(job({ state: "error", reviews: 0 })), false);
    assert.equal(needsReview(job({ state: "running" })), false);
    // Résumé d'un service plus ancien, sans compte de relectures.
    assert.equal(needsReview({ ...job(), reviews: undefined }), true);
  });

  test("libellé d'état", () => {
    assert.equal(displayState(job({ state: "done", reviews: 0 })), "review");
    assert.equal(displayState(job({ state: "done", reviews: 1 })), "reviewed");
    for (const state of ["pending", "running", "error", "cancelled"] as const) assert.equal(displayState(job({ state })), state);
  });

  test("travail actif et rafraîchissement", () => {
    const idle = [job(), job({ state: "error" })];
    const busy = [...idle, job({ state: "pending" })];
    assert.equal(hasActive(idle), false);
    assert.equal(hasActive(busy), true);
    assert.equal(hasActive([job({ state: "running" })]), true);
    const quiet = { paused: false, current: null, pending: 0, medianDurationMs: {} };
    assert.equal(shouldRefresh({ jobs: idle, queue: quiet, visible: true }), false);
    assert.equal(shouldRefresh({ jobs: busy, queue: quiet, visible: true }), true);
    assert.equal(shouldRefresh({ jobs: busy, queue: quiet, visible: false }), false, "onglet caché");
    assert.equal(shouldRefresh({ jobs: idle, queue: { ...quiet, pending: 3 }, visible: true }), true);
    assert.equal(shouldRefresh({ jobs: idle, queue: { ...quiet, current: { jobId: 4, provider: "p", startedAt: "2000-01-01T00:00:00Z" } }, visible: true }), true);
    assert.equal(shouldRefresh({ jobs: idle, queue: null, visible: true }), false);
  });

  test("une transformation de bloc en file suffit à rafraîchir", () => {
    const idle = [job()];
    const quiet = { paused: false, current: null, pending: 0, medianDurationMs: {} };
    assert.equal(shouldRefresh({ jobs: idle, queue: { ...quiet, transforms: { pending: 1, current: null } }, visible: true }), true);
    const current = { documentId: 2, provider: "p", startedAt: "2000-01-01T00:00:00Z" };
    assert.equal(shouldRefresh({ jobs: idle, queue: { ...quiet, transforms: { pending: 0, current } }, visible: true }), true);
    assert.equal(shouldRefresh({ jobs: idle, queue: { ...quiet, transforms: { pending: 1, current: null } }, visible: false }), false);
  });
});

describe("requêtes d'un filtre", () => {
  test("tous, à relire, en cours, en erreur", () => {
    assert.deepEqual(queriesFor("all", ""), [{}]);
    assert.deepEqual(queriesFor("review", ""), [{ state: "done", reviewed: "false" }]);
    assert.deepEqual(queriesFor("active", ""), [{ state: "running" }, { state: "pending" }]);
    assert.deepEqual(queriesFor("error", ""), [{ state: "error" }]);
    assert.deepEqual(queriesFor("inconnu", ""), [{}]);
  });

  test("la recherche s'ajoute au filtre", () => {
    assert.deepEqual(queriesFor("review", "  cote 12 "), [{ state: "done", reviewed: "false", q: "cote 12" }]);
  });
});

describe("groupes par document", () => {
  test("document le plus récent en haut, pages dans l'ordre", () => {
    const jobs = [
      job({ id: 1, documentId: 1, pageIndex: 1, documentName: "Liasse A", createdAt: "2000-01-01T10:00:00Z" }),
      job({ id: 2, documentId: 2, pageIndex: 0, documentName: "Liasse B", documentReference: "C-7", createdAt: "2000-01-02T10:00:00Z" }),
      job({ id: 3, documentId: 1, pageIndex: 0, documentName: "Liasse A", createdAt: "2000-01-01T10:00:00Z" }),
    ];
    const groups = groupByDocument(jobs);
    assert.deepEqual(groups.map((group) => group.documentId), [2, 1]);
    assert.deepEqual(groups[1].jobs.map((item) => item.id), [3, 1]);
    assert.equal(groups[0].name, "Liasse B");
    assert.equal(groups[0].reference, "C-7");
    assert.equal(groups[1].reference, "");
  });

  test("sans nom de document : nom vide, pas d'erreur", () => {
    assert.equal(groupByDocument([job({ documentId: 9 })])[0].name, "");
    assert.deepEqual(groupByDocument([]), []);
  });
});

describe("page suivante", () => {
  const jobs = [
    job({ id: 10, documentId: 1, pageIndex: 0, reviews: 1 }),
    job({ id: 11, documentId: 1, pageIndex: 1 }),
    job({ id: 12, documentId: 1, pageIndex: 2, state: "error" }),
    job({ id: 13, documentId: 1, pageIndex: 3 }),
    job({ id: 5, documentId: 0, pageIndex: 0 }),
    job({ id: 20, documentId: 2, pageIndex: 0 }),
  ];
  const byId = (id: number) => jobs.find((item) => item.id === id)!;

  test("à relire : d'abord les pages suivantes du même document", () => {
    assert.equal(nextToReview(jobs, byId(10)), 11);
    assert.equal(nextToReview(jobs, byId(11)), 13);
  });

  test("à relire : puis le plus ancien ailleurs, jamais le travail courant", () => {
    assert.equal(nextToReview(jobs, byId(13)), 5);
    assert.equal(nextToReview([byId(13)], byId(13)), null);
    assert.equal(nextToReview([byId(10), byId(12)], byId(10)), null);
  });

  test("pages voisines d'un document", () => {
    assert.equal(neighbor(jobs, 11, 1), 12);
    assert.equal(neighbor(jobs, 11, -1), 10);
    assert.equal(neighbor(jobs, 10, -1), null);
    assert.equal(neighbor(jobs, 13, 1), null);
    assert.equal(neighbor(jobs, 999, 1), null);
  });
});

describe("erreurs de validation par champ", () => {
  test("racine tableau : fiche et champ", () => {
    const result = fieldErrors(["/1/couleur : valeur non permise", "/0/titre : doit être un texte", "/ : doit être une liste", "/2 : propriété requise absente"], true);
    assert.deepEqual(result.fields, [
      { index: 1, name: "couleur", message: "valeur non permise" },
      { index: 0, name: "titre", message: "doit être un texte" },
    ]);
    assert.deepEqual(result.general, ["/ : doit être une liste", "/2 : propriété requise absente"]);
  });

  test("racine objet : champ seul", () => {
    const result = fieldErrors(["/nom : doit être un texte"], false);
    assert.deepEqual(result.fields, [{ index: 0, name: "nom", message: "doit être un texte" }]);
  });

  test("détails inattendus : tout est général, rien n'est perdu", () => {
    assert.deepEqual(fieldErrors(undefined, true), { fields: [], general: [] });
    assert.deepEqual(fieldErrors("texte", true), { fields: [], general: ["texte"] });
    assert.deepEqual(fieldErrors([{ a: 1 }, "libre"], true).general, ['{"a":1}', "libre"]);
  });

  test("nom de champ échappé en pointeur JSON", () => {
    assert.deepEqual(fieldErrors(["/0/a~1b : x"], true).fields, [{ index: 0, name: "a/b", message: "x" }]);
  });
});

describe("réponse brute", () => {
  test("double passe : transcription et réponse", () => {
    const raw = JSON.stringify({ transcription: "LIGNE 1\nLIGNE 2", answer: "[{\"titre\":\"x\"}]" });
    assert.deepEqual(parseRaw(raw), { transcription: "LIGNE 1\nLIGNE 2", answer: "[{\"titre\":\"x\"}]" });
  });

  test("simple passe : la réponse telle quelle", () => {
    assert.deepEqual(parseRaw("[{\"titre\":\"<b>x</b>\"}]"), { transcription: null, answer: "[{\"titre\":\"<b>x</b>\"}]" });
    assert.deepEqual(parseRaw("pas du JSON"), { transcription: null, answer: "pas du JSON" });
    assert.deepEqual(parseRaw(undefined), { transcription: null, answer: "" });
    assert.deepEqual(parseRaw("{\"transcription\":1,\"answer\":\"a\"}").transcription, null);
  });

  test("réponse structurée de la seconde passe : remise en texte", () => {
    assert.equal(parseRaw(JSON.stringify({ transcription: "t", answer: [{ titre: "x" }] })).answer, JSON.stringify([{ titre: "x" }], null, 2));
  });
});

describe("estimation du temps restant", () => {
  const now = Date.parse("2000-01-01T00:10:00Z");
  test("durée médiane du modèle en cours", () => {
    const queue = {
      paused: false, pending: 3, medianDurationMs: { "modele-a": 60_000, "modele-b": 10_000 },
      current: { jobId: 1, provider: "p", model: "modele-a", startedAt: "2000-01-01T00:09:40Z" },
    };
    // Trois en attente, plus le reste du travail en cours (60 s moins 20 s écoulées).
    assert.equal(estimateRemainingMs(queue, now), 3 * 60_000 + 40_000);
  });

  test("travail en cours plus long que la médiane : jamais de reste négatif", () => {
    const queue = {
      paused: false, pending: 1, medianDurationMs: { "modele-a": 60_000 },
      current: { jobId: 1, provider: "p", model: "modele-a", startedAt: "2000-01-01T00:00:00Z" },
    };
    assert.equal(estimateRemainingMs(queue, now), 60_000);
  });

  test("modèle inconnu : moyenne des médianes ; sans mesure : pas d'estimation", () => {
    assert.equal(estimateRemainingMs({ paused: false, current: null, pending: 2, medianDurationMs: { a: 10_000, b: 30_000 } }, now), 40_000);
    assert.equal(estimateRemainingMs({ paused: false, current: null, pending: 2, medianDurationMs: {} }, now), null);
    assert.equal(estimateRemainingMs({ paused: false, current: null, pending: 0, medianDurationMs: { a: 1 } }, now), null);
    assert.equal(estimateRemainingMs(null, now), null);
  });
});

describe("formatage", () => {
  const plain = (text: string) => text.replace(/[\u00a0\u202f]/g, " ");
  test("durées", () => {
    assert.equal(plain(formatDuration(358_000, "fr")), "5 min 58 s");
    assert.equal(plain(formatDuration(42_400, "fr")), "42 s");
    assert.equal(plain(formatDuration(4_300, "fr")), "4,3 s");
    assert.equal(plain(formatDuration(4_300, "en")), "4.3 sec");
    assert.equal(plain(formatDuration(3_725_000, "fr")), "1 h 2 min");
    assert.equal(plain(formatDuration(0, "fr")), "0 s");
    assert.equal(formatDuration(undefined, "fr"), "");
    assert.equal(formatDuration(Number.NaN, "fr"), "");
  });

  test("tailles", () => {
    assert.equal(plain(formatBytes(2_500_000, "fr")), "2,5 Mo");
    assert.equal(plain(formatBytes(2_500_000, "en")), "2.5 MB");
    assert.equal(plain(formatBytes(900, "fr")), "900 octets");
  });

  test("parts de l'image", () => {
    assert.equal(plain(formatPercent(0.412, "fr")), "41 %");
    assert.equal(plain(formatPercent(0.412, "en")), "41%");
    assert.equal(plain(formatPercent(1, "fr")), "100 %");
    // Jamais « 0 % » ni « 100 % » pour une part qui n'est ni nulle ni entière.
    assert.equal(plain(formatPercent(0.001, "fr")), "1 %");
    assert.equal(plain(formatPercent(0.999, "fr")), "99 %");
    assert.equal(formatPercent(Number.NaN, "fr"), "");
  });
});
