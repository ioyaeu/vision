// Chargement progressif de la file : fenêtres demandées, fusion du rafraîchissement, pas de requête en double.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { createAutoLoader, firstWindow, matchesFilter, mergeTail, olderWindow, staleRunning, summaryOf } from "../web/assets/js/lib/paging.js";

const job = (id: number, state = "done", extra: Record<string, unknown> = {}) =>
  ({ id, documentId: 1, pageIndex: id, pageName: `p${id}`, state, reviews: 0, ...extra });
const entriesOf = (jobs: ReturnType<typeof job>[], source = 0) => new Map(jobs.map((item) => [item.id, { job: item, source }]));
const ids = (entries: Map<number, unknown>) => [...entries.keys()].sort((a, b) => a - b);

describe("fenêtres", () => {
  test("d'abord les plus récents, puis en remontant, jusqu'au début", () => {
    assert.deepEqual(firstWindow(1240, 100), { offset: 1140, limit: 100 });
    assert.deepEqual(firstWindow(40, 100), { offset: 0, limit: 40 });
    assert.equal(firstWindow(0, 100), null);
    assert.deepEqual(olderWindow(1140, 100), { offset: 1040, limit: 100 });
    assert.deepEqual(olderWindow(40, 100), { offset: 0, limit: 40 });
    assert.equal(olderWindow(0, 100), null, "tout est chargé");
  });
});

describe("rafraîchissement de la partie récente", () => {
  test("les lignes récentes sont mises à jour, les plus anciennes gardées telles quelles", () => {
    const loaded = entriesOf([job(1), job(2), job(3, "pending"), job(4, "pending")]);
    const { entries, touched } = mergeTail(loaded, 0, [job(3, "running"), job(4, "pending"), job(5, "pending")], false);
    assert.deepEqual(ids(entries), [1, 2, 3, 4, 5]);
    assert.equal(entries.get(3)!.job.state, "running");
    assert.equal(entries.get(1), loaded.get(1), "ligne ancienne inchangée");
    assert.deepEqual([...touched].sort(), [3, 4, 5]);
    assert.equal(loaded.size, 4, "l'état d'avant n'est pas modifié");
  });

  test("ce qui a disparu de la partie relue est retiré : page supprimée, ou qui ne répond plus au filtre", () => {
    const loaded = entriesOf([job(1), job(2), job(3), job(4)]);
    assert.deepEqual(ids(mergeTail(loaded, 0, [job(2), job(4)], false).entries), [1, 2, 4]);
    // La partie relue couvre toute la requête : tout ce qui n'y est plus part.
    assert.deepEqual(ids(mergeTail(loaded, 0, [job(4)], true).entries), [4]);
    assert.deepEqual(ids(mergeTail(loaded, 0, [], true).entries), []);
  });

  test("deux requêtes (en cours, en attente) : chacune ne retire que ses lignes", () => {
    const loaded = new Map([...entriesOf([job(1, "running")], 0), ...entriesOf([job(2, "pending"), job(3, "pending")], 1)]);
    // Le travail 1 a fini, le 2 a démarré.
    let { entries } = mergeTail(loaded, 0, [job(2, "running")], true);
    ({ entries } = mergeTail(entries, 1, [job(3, "pending")], true));
    assert.deepEqual(ids(entries), [2, 3]);
    assert.deepEqual([entries.get(2)!.job.state, entries.get(2)!.source], ["running", 0]);
  });

  test("ligne ancienne restée « en cours » hors de la partie relue : à relire une à une", () => {
    const loaded = entriesOf([job(1, "running"), job(2, "done", { activeAttempt: { id: 9, state: "running" } }), job(3, "pending"), job(4, "running")]);
    const { entries, touched } = mergeTail(loaded, 0, [job(4, "done")], false);
    assert.deepEqual(staleRunning(entries, touched), [1, 2]);
    assert.deepEqual(staleRunning(entries, new Set([1, 2, 4])), []);
  });

  test("filtre appliqué à une ligne relue seule ; résumé tiré du détail d'un travail", () => {
    assert.equal(matchesFilter(job(1, "done"), "all"), true);
    assert.equal(matchesFilter(job(1, "done"), "review"), true);
    assert.equal(matchesFilter(job(1, "done", { reviews: 1 }), "review"), false);
    assert.equal(matchesFilter(job(1, "done"), "active"), false);
    assert.equal(matchesFilter(job(1, "done", { activeAttempt: { id: 2, state: "pending" } }), "active"), true);
    assert.equal(matchesFilter(job(1, "error"), "error"), true);
    const summary = summaryOf({
      ...job(7, "done"), reviews: [{ data: { nom: "x" } }], extraction: { data: { nom: "x" }, raw: "brut" },
      errors: [{ code: "provider", message: "panne", raw: "brut", at: "t" }], progress: { done: 1, total: 1 }, diff: [],
      attempts: [{ id: 7, state: "done", provider: "ollama" }, { id: 9, state: "pending", provider: "gemini", model: "g" }],
    });
    assert.deepEqual(summary, {
      ...job(7, "done"), reviews: 1, errors: [{ code: "provider", message: "panne", at: "t" }], attemptCount: 2,
      activeAttempt: { id: 9, state: "pending", provider: "gemini", model: "g" },
    });
  });
});

describe("chargement automatique à l'approche de la fin", () => {
  test("une seule requête à la fois, même si la fin reste visible ; arrêt quand tout est chargé", async () => {
    let remaining = 3;
    let running = 0;
    let calls = 0;
    const releases: (() => void)[] = [];
    const loader = createAutoLoader({
      hasMore: () => remaining > 0,
      isNear: () => true,
      load: async () => {
        calls++;
        assert.equal(++running, 1, "pas de requête en double");
        await new Promise<void>((resolve) => releases.push(resolve));
        running--;
        remaining--;
      },
    });
    const first = loader.poke();
    assert.equal(loader.poke(), first, "sollicité pendant un chargement : le même");
    assert.equal(loader.busy, true);
    for (let i = 0; i < 3; i++) {
      while (releases.length === 0) await new Promise((resolve) => setImmediate(resolve));
      loader.poke();
      releases.shift()!();
    }
    await first;
    assert.equal(calls, 3);
    assert.equal(loader.busy, false);
    await loader.poke();
    assert.equal(calls, 3, "tout est chargé : plus aucune requête");
  });

  test("la fin de liste hors de vue : rien ne se charge ; un échec arrête sans boucler", async () => {
    let calls = 0;
    let near = false;
    const loader = createAutoLoader({ hasMore: () => true, isNear: () => near, load: async () => { calls++; near = false; } });
    await loader.poke();
    assert.equal(calls, 0);
    near = true;
    await loader.poke();
    assert.equal(calls, 1);
    const failing = createAutoLoader({ hasMore: () => true, isNear: () => true, load: async () => { calls++; throw new Error("panne"); } });
    await assert.rejects(failing.poke(), /panne/);
    assert.equal(calls, 2);
    assert.equal(failing.busy, false);
  });
});
