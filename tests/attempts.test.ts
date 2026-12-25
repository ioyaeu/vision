// Essais multiples par page : file, essai retenu, suppression d'un essai, migration (données fictives).
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";

import { createRunner, openStore } from "../src/store/index.ts";
import type { ExtractRequest, NewDocument, Profile, Provider } from "../src/types.ts";

const profile: Profile = {
  id: "fiche", version: "3",
  schema: { type: "object", additionalProperties: false, required: ["nom"], properties: { nom: { type: ["string", "null"] } } },
  prompt: "Lis la page. Page précédente : {{previous}}", settings: {},
};
const profiles = new Map([[profile.id, profile]]);

type Handler = (request: ExtractRequest, page: string) => unknown;
// Les images de test sont du texte ; la réponse dépend du modèle demandé : « modèle:page ».
function fake(handler: Handler = (request, page) => ({ nom: `${request.model ?? "defaut"}:${page}` })) {
  const calls: (ExtractRequest & { page: string })[] = [];
  const provider: Provider = {
    id: "ollama", local: true, defaultModel: "faux-modele",
    async extract(request) {
      const page = request.image.toString();
      calls.push({ ...request, page });
      const data = await handler(request, page);
      return { data, raw: JSON.stringify(data), model: request.model ?? "faux-modele", durationMs: 7 };
    },
  };
  return { provider, calls };
}
const untilAborted = (request: ExtractRequest) =>
  new Promise((_resolve, reject) => {
    request.signal!.addEventListener("abort", () => reject(Object.assign(new Error("appel interrompu"), { code: "aborted" })));
  });
async function until(condition: () => boolean): Promise<void> {
  for (let i = 0; i < 500 && !condition(); i++) await sleep(5);
  assert.ok(condition(), "condition jamais remplie");
}

let root: string;
let dataDir: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "vision-essais-"));
  dataDir = join(root, "data");
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const doc = (contents: string[], extra: Partial<NewDocument> = {}): NewDocument => ({
  profileId: "fiche", profileVersion: "3", provider: "ollama", author: "local",
  pages: contents.map((content, i) => ({ name: `page-${i + 1}.jpg`, bytes: Buffer.from(content), mime: "image/jpeg" })),
  ...extra,
});
const sha = (content: string) => createHash("sha256").update(content).digest("hex");
const open = () => openStore(dataDir, { profiles, logError: () => {} });
type S = ReturnType<typeof openStore>;
const runnerFor = (store: S, provider: Provider) =>
  createRunner(store, { profiles, getProvider: () => provider, pollMs: 10, log: () => {}, logError: () => {} });
const nom = (store: S, jobId: number) => (store.getJob(jobId)!.extraction!.data as { nom: string }).nom;
const created = (store: S, jobIds: number[], model: string) => {
  const result = store.createAttempts(jobIds.map((jobId) => ({ jobId, provider: "ollama", model })));
  assert.ok(result.ok);
  return result.attempts.map((attempt) => attempt.attemptId);
};

describe("relance d'une page avec un autre modèle", () => {
  test("le premier essai porte l'identifiant du travail ; un nouvel essai s'ajoute sans rien effacer", async () => {
    const store = open();
    const { provider } = fake();
    const [id] = store.submit(doc(["a"], { model: "m1" })).jobIds as [number];
    await runnerFor(store, provider).drain();
    let job = store.getJob(id)!;
    assert.equal(job.retainedAttemptId, id);
    assert.deepEqual(job.attempts.map((a) => [a.id, a.state, a.model, a.usedModel, a.retained, a.durationMs]), [[id, "done", "m1", "m1", true, 7]]);

    const [second] = created(store, [id], "m2") as [number];
    assert.notEqual(second, id);
    job = store.getJob(id)!;
    assert.equal(job.state, "done", "l'essai retenu reste celui qui est terminé");
    assert.equal(nom(store, id), "m1:a");
    assert.deepEqual(job.attempts.map((a) => [a.id, a.state, a.retained]), [[id, "done", true], [second, "pending", false]]);
    const [summary] = store.listJobs();
    assert.equal(summary!.attemptCount, 2);
    assert.deepEqual(summary!.activeAttempt, { id: second, state: "pending", provider: "ollama", model: "m2" });
    assert.equal(store.queueStatus().pending, 1);
    assert.deepEqual(store.listJobs({ state: "pending" }).map((j) => j.id), [id], "un essai en attente se trouve par le filtre d'état");
    assert.equal(store.countJobs({ state: "pending" }), 1);

    await runnerFor(store, provider).drain();
    job = store.getJob(id)!;
    assert.equal(job.retainedAttemptId, second, "sans relecture, l'essai terminé devient retenu");
    assert.equal(nom(store, id), "m2:a");
    assert.equal(job.model, "m2");
    assert.equal(job.usedModel, "m2");
    assert.equal(store.listJobs()[0]!.activeAttempt, undefined);
    // L'essai précédent reste consultable, avec sa proposition.
    const first = store.getAttempt(id, id)!;
    assert.deepEqual(first.extraction!.data, { nom: "m1:a" });
    assert.equal(first.retained, false);
    assert.equal(store.getAttempt(id, 9999), null);
    assert.equal(store.getAttempt(id + 1000, id), null);
    assert.deepEqual(store.documentProgress(job.documentId), { done: 1, total: 1 });
    store.close();
  });

  test("page déjà relue : l'essai retenu ne change pas tout seul, l'utilisateur choisit", async () => {
    const store = open();
    const { provider } = fake();
    const [id] = store.submit(doc(["a"], { model: "m1" })).jobIds as [number];
    await runnerFor(store, provider).drain();
    assert.equal(store.addReview(id, { nom: "relu" }, "bob").ok, true);
    const [second, third] = created(store, [id, id], "m2") as [number, number];
    store.cancelAttempt(id, third);
    await runnerFor(store, provider).drain();
    assert.equal(store.getJob(id)!.retainedAttemptId, id);
    assert.equal(nom(store, id), "m1:a");
    assert.equal(store.getJob(id)!.reviews.length, 1, "la relecture reste rattachée à la page");

    assert.deepEqual(store.retainAttempt(id, third), { ok: false, reason: "not_done" });
    assert.deepEqual(store.retainAttempt(id, 9999), { ok: false, reason: "missing" });
    assert.deepEqual(store.retainAttempt(id, second), { ok: true });
    assert.equal(nom(store, id), "m2:a");
    assert.equal(store.getJob(id)!.reviews.length, 1);
    assert.deepEqual(store.diff(id), [{ path: "nom", extracted: "m2:a", reviewed: "relu" }]);
    store.close();
  });

  test("plusieurs pages : tout ou rien, puis un essai à la fois dans l'ordre", async () => {
    const store = open();
    const { provider, calls } = fake();
    const ids = store.submit(doc(["a", "b", "c"], { model: "m1" })).jobIds;
    await runnerFor(store, provider).drain();
    const refused = store.createAttempts([ids[0]!, 9999, ids[1]!].map((jobId) => ({ jobId, provider: "ollama", model: "m2" })));
    assert.deepEqual(refused, { ok: false, missing: [9999] });
    assert.equal(store.queueStatus().pending, 0, "rien n'est créé");
    calls.length = 0;
    created(store, [ids[2]!, ids[0]!], "m2");
    await runnerFor(store, provider).drain();
    assert.deepEqual(calls.map((c) => `${c.model}:${c.page}`), ["m2:c", "m2:a"]);
    assert.deepEqual(ids.map((id) => nom(store, id)), ["m2:a", "m1:b", "m2:c"]);
    assert.deepEqual(store.documentJobIds(store.getJob(ids[0]!)!.documentId), ids);
    assert.equal(store.documentJobIds(9999), null);
    store.close();
  });

  test("essai en erreur : ses erreurs lui restent, l'essai retenu ne change pas ; relancé, il aboutit", async () => {
    const store = open();
    let broken = true;
    const { provider } = fake((request, page) => {
      if (request.model === "m2" && broken) throw Object.assign(new Error("panne fictive"), { code: "provider", raw: "brut" });
      return { nom: `${request.model}:${page}` };
    });
    const [id] = store.submit(doc(["a"], { model: "m1" })).jobIds as [number];
    await runnerFor(store, provider).drain();
    const [second] = created(store, [id], "m2") as [number];
    await runnerFor(store, provider).drain();
    let job = store.getJob(id)!;
    assert.equal(job.state, "done");
    assert.deepEqual(job.errors, [], "les erreurs d'un autre essai ne sont pas celles de l'essai retenu");
    assert.equal(job.retainedAttemptId, id);
    const failed = store.getAttempt(id, second)!;
    assert.equal(failed.state, "error");
    assert.deepEqual(failed.errors.map((e) => [e.code, e.raw]), [["provider", "brut"]]);
    assert.deepEqual(job.attempts[1]!.errors.map((e) => Object.keys(e).sort()), [["at", "code", "message"]]);

    assert.equal(store.retryAttempt(id, id), false, "un essai terminé ne se relance pas");
    assert.equal(store.retryAttempt(id, 9999), null);
    broken = false;
    assert.equal(store.retryAttempt(id, second), true);
    await runnerFor(store, provider).drain();
    job = store.getJob(id)!;
    assert.equal(job.retainedAttemptId, second);
    assert.equal(store.getAttempt(id, second)!.tries, 2);
    store.close();
  });

  test("premier essai en erreur : un second, abouti, devient retenu", async () => {
    const store = open();
    const { provider } = fake((request, page) => {
      if (request.model === "m1") throw Object.assign(new Error("panne fictive"), { code: "provider" });
      return { nom: `${request.model}:${page}` };
    });
    const [id] = store.submit(doc(["a"], { model: "m1" })).jobIds as [number];
    await runnerFor(store, provider).drain();
    assert.equal(store.getJob(id)!.state, "error");
    created(store, [id], "m2");
    await runnerFor(store, provider).drain();
    assert.equal(store.getJob(id)!.state, "done");
    assert.equal(nom(store, id), "m2:a");
    store.close();
  });

  test("annulation d'un essai en cours, et reprise après un arrêt du service", async () => {
    let store = open();
    const { provider, calls } = fake(async (request, page) => {
      if (request.model === "m2") await untilAborted(request);
      return { nom: `${request.model}:${page}` };
    });
    const [id] = store.submit(doc(["a"], { model: "m1" })).jobIds as [number];
    await runnerFor(store, provider).drain();
    const [second] = created(store, [id], "m2") as [number];
    let runner = runnerFor(store, provider);
    runner.start();
    await until(() => store.getAttempt(id, second)!.state === "running");
    const current = store.queueStatus().current!;
    assert.deepEqual([current.jobId, current.attemptId, current.model], [id, second, "m2"]);
    // Arrêt du service : l'essai en cours retourne en attente.
    await runner.stop();
    assert.equal(store.getAttempt(id, second)!.state, "pending");
    store.close();

    store = open();
    runner = runnerFor(store, provider);
    runner.start();
    await until(() => store.getAttempt(id, second)!.state === "running");
    assert.equal(store.cancelAttempt(id, second), true);
    await until(() => calls.at(-1)!.signal!.aborted);
    await runner.stop();
    assert.equal(store.getAttempt(id, second)!.state, "cancelled");
    assert.equal(store.cancelAttempt(id, second), false);
    assert.equal(store.cancelAttempt(id, 9999), null);
    assert.equal(store.getJob(id)!.state, "done");
    // « Annuler » sur la page vise ses essais en attente ou en cours.
    const [third] = created(store, [id], "m3") as [number];
    assert.equal(store.cancel(id), true);
    assert.equal(store.getAttempt(id, third)!.state, "cancelled");
    assert.equal(store.cancel(id), false);
    store.close();
  });
});

describe("contexte de la page précédente", () => {
  test("relecture d'abord, sinon l'essai retenu de la page précédente", async () => {
    const store = open();
    const { provider, calls } = fake();
    const [first, second] = store.submit(doc(["a", "b"], { model: "m1" })).jobIds as [number, number];
    await runnerFor(store, provider).drain();
    const previousOf = (index: number) => /précédente : (.*)$/s.exec(calls.at(index)!.prompt)![1];

    created(store, [first], "m2");
    await runnerFor(store, provider).drain();
    created(store, [second], "m2");
    await runnerFor(store, provider).drain();
    assert.match(previousOf(-1)!, /m2:a/, "l'essai retenu de la page précédente, pas son premier essai");
    assert.deepEqual(store.getJob(second)!.extraction!.context, { data: "extraction", tail: null });

    store.addReview(first, { nom: "relu" }, "bob");
    const [again] = created(store, [second], "m3") as [number];
    await runnerFor(store, provider).drain();
    assert.match(previousOf(-1)!, /relu/);
    assert.deepEqual(store.getAttempt(second, again)!.extraction!.context, { data: "review", tail: null });
    store.close();
  });
});

describe("suppression d'un essai", () => {
  function tables(): Record<string, number> {
    const db = new DatabaseSync(join(dataDir, "vision.sqlite"));
    const found = Object.fromEntries(["jobs", "attempts", "job_errors", "extractions", "reviews", "deletions"].map((table) =>
      [table, (db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n]));
    db.close();
    return found;
  }

  test("le dernier essai d'une page ne se supprime pas ; l'essai retenu supprimé cède au plus récent terminé", async () => {
    const store = open();
    const { provider } = fake((request, page) => {
      if (request.model === "m4") throw Object.assign(new Error("panne fictive"), { code: "provider" });
      return { nom: `${request.model}:${page}` };
    });
    const [id] = store.submit(doc(["a"], { model: "m1" })).jobIds as [number];
    await runnerFor(store, provider).drain();
    assert.deepEqual(store.deleteAttempt(id, id), { ok: false, reason: "last" });
    assert.deepEqual(store.deleteAttempt(id, 9999), { ok: false, reason: "missing" });

    const [second] = created(store, [id], "m2") as [number];
    await runnerFor(store, provider).drain();
    const [third] = created(store, [id], "m3") as [number];
    await runnerFor(store, provider).drain();
    const [fourth] = created(store, [id], "m4") as [number];
    await runnerFor(store, provider).drain();
    store.addReview(id, { nom: "relu" }, "bob");
    assert.equal(store.getJob(id)!.retainedAttemptId, third);
    assert.deepEqual(tables(), { jobs: 1, attempts: 4, job_errors: 1, extractions: 3, reviews: 1, deletions: 0 });

    assert.deepEqual(store.deleteAttempt(id, third), { ok: true, retainedAttemptId: second });
    assert.equal(nom(store, id), "m2:a");
    assert.deepEqual(store.deleteAttempt(id, fourth), { ok: true, retainedAttemptId: second });
    assert.deepEqual(store.getJob(id)!.attempts.map((a) => a.id), [id, second]);
    assert.equal(store.getJob(id)!.reviews.length, 1, "la relecture de la page reste");
    assert.deepEqual(tables(), { jobs: 1, attempts: 2, job_errors: 0, extractions: 2, reviews: 1, deletions: 0 });

    // Hors de ce chemin, une proposition reste immuable.
    const db = new DatabaseSync(join(dataDir, "vision.sqlite"));
    assert.throws(() => db.exec("DELETE FROM extractions"), /immuable/);
    assert.throws(() => db.exec("UPDATE extractions SET data = '{}'"), /immuable/);
    db.close();

    // Un identifiant d'essai supprimé n'est jamais réattribué, ni à un essai ni à un travail.
    const [next] = created(store, [id], "m5") as [number];
    assert.ok(next > fourth);
    const [other] = store.submit(doc(["z"])).jobIds as [number];
    assert.ok(other > next);
    store.close();
  });

  test("un essai en cours supprimé est interrompu", async () => {
    const store = open();
    const { provider, calls } = fake(async (request, page) => {
      if (request.model === "m2") await untilAborted(request);
      return { nom: `${request.model}:${page}` };
    });
    const [id] = store.submit(doc(["a"], { model: "m1" })).jobIds as [number];
    await runnerFor(store, provider).drain();
    const [second] = created(store, [id], "m2") as [number];
    const runner = runnerFor(store, provider);
    runner.start();
    await until(() => store.queueStatus().current !== null);
    assert.equal(store.deleteAttempt(id, second).ok, true);
    await until(() => calls.at(-1)!.signal!.aborted);
    await runner.stop();
    assert.deepEqual(store.getJob(id)!.attempts.map((a) => a.id), [id]);
    assert.equal(store.queueStatus().pending, 0);
    store.close();
  });

  test("supprimer la page ou le document emporte tous les essais", async () => {
    const store = open();
    const { provider } = fake();
    const [first, second] = store.submit(doc(["a", "b"], { model: "m1" })).jobIds as [number, number];
    await runnerFor(store, provider).drain();
    created(store, [first, second, first], "m2");
    await runnerFor(store, provider).drain();
    store.addReview(first, { nom: "relu" }, "bob");
    assert.equal(store.getDocument(1)!.counts.extractions, 5);
    assert.deepEqual(store.deletePage(first, { unlessReviewed: true }).ok, false);
    const removed = store.deletePage(first);
    assert.deepEqual(removed, { ok: true, deleted: { documents: 0, pages: 1, extractions: 3, reviews: 1 } });
    assert.deepEqual(tables(), { jobs: 1, attempts: 2, job_errors: 0, extractions: 2, reviews: 0, deletions: 0 });
    assert.deepEqual(store.deleteDocument(1), { ok: true, deleted: { documents: 1, pages: 1, extractions: 2, reviews: 0 } });
    assert.deepEqual(tables(), { jobs: 0, attempts: 0, job_errors: 0, extractions: 0, reviews: 0, deletions: 0 });
    assert.equal(existsSync(join(dataDir, "store", sha("a"))), false);
    store.close();
  });
});

// Schéma de la version 5, tel que le service le laissait avant les essais multiples.
const SCHEMA_V5 = `
CREATE TABLE documents (id INTEGER PRIMARY KEY, profile_id TEXT NOT NULL, profile_version TEXT NOT NULL,
  provider TEXT NOT NULL, model TEXT, author TEXT NOT NULL, created_at TEXT NOT NULL, name TEXT, reference TEXT);
CREATE TABLE pages (id INTEGER PRIMARY KEY, document_id INTEGER NOT NULL REFERENCES documents(id),
  page_index INTEGER NOT NULL, name TEXT NOT NULL, sha256 TEXT NOT NULL, mime TEXT NOT NULL, source_url TEXT,
  rotation INTEGER NOT NULL DEFAULT 0, crop TEXT, UNIQUE (document_id, page_index));
CREATE INDEX pages_sha256 ON pages (sha256);
CREATE TABLE jobs (id INTEGER PRIMARY KEY, page_id INTEGER NOT NULL UNIQUE REFERENCES pages(id),
  state TEXT NOT NULL CHECK (state IN ('pending', 'running', 'done', 'error', 'cancelled')),
  attempts INTEGER NOT NULL DEFAULT 0, created_at TEXT, started_at TEXT);
CREATE INDEX jobs_state ON jobs (state, id);
CREATE TABLE job_errors (id INTEGER PRIMARY KEY, job_id INTEGER NOT NULL REFERENCES jobs(id),
  code TEXT NOT NULL, message TEXT NOT NULL, raw TEXT, at TEXT NOT NULL);
CREATE INDEX job_errors_job ON job_errors (job_id);
CREATE TABLE extractions (job_id INTEGER PRIMARY KEY REFERENCES jobs(id), data TEXT NOT NULL, raw TEXT NOT NULL,
  provider TEXT NOT NULL, model TEXT NOT NULL, profile_id TEXT NOT NULL, profile_version TEXT NOT NULL,
  duration_ms INTEGER NOT NULL, created_at TEXT NOT NULL, rotation INTEGER NOT NULL DEFAULT 0, crop TEXT, context TEXT);
CREATE TRIGGER extractions_no_update BEFORE UPDATE ON extractions
  BEGIN SELECT RAISE(ABORT, 'proposition immuable'); END;
CREATE TABLE reviews (id INTEGER PRIMARY KEY, job_id INTEGER NOT NULL REFERENCES extractions(job_id),
  data TEXT NOT NULL, author TEXT NOT NULL, created_at TEXT NOT NULL);
CREATE INDEX reviews_job ON reviews (job_id);
CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE provider_keys (provider TEXT PRIMARY KEY, sealed TEXT NOT NULL, updated_at TEXT NOT NULL);
CREATE TABLE presets (id INTEGER PRIMARY KEY, name TEXT NOT NULL, name_key TEXT NOT NULL UNIQUE, provider TEXT NOT NULL,
  model TEXT, reader TEXT, with_image INTEGER NOT NULL DEFAULT 0, updated_at TEXT NOT NULL);
CREATE TABLE deletions (job_id INTEGER PRIMARY KEY);
CREATE TRIGGER extractions_no_delete BEFORE DELETE ON extractions
  WHEN NOT EXISTS (SELECT 1 FROM deletions WHERE job_id = OLD.job_id)
  BEGIN SELECT RAISE(ABORT, 'proposition immuable'); END;
PRAGMA user_version = 5;
`;

describe("migration depuis « un travail = une proposition »", () => {
  const CROP = '{"x":0.1,"y":0.2,"width":0.5,"height":0.6}';
  function oldBase(): void {
    mkdirSync(dataDir);
    const old = new DatabaseSync(join(dataDir, "vision.sqlite"));
    old.exec("PRAGMA journal_mode = WAL");
    old.exec(SCHEMA_V5);
    old.exec(`
      INSERT INTO documents VALUES (3, 'fiche', '3', 'ollama', 'ancien-modele', 'local', '2026-01-02T03:04:05.000Z', 'Registre', 'cote 7');
      INSERT INTO documents VALUES (4, 'fiche', '3', 'gemini', NULL, 'local', '2026-01-03T00:00:00.000Z', NULL, NULL);
      INSERT INTO pages VALUES (11, 3, 0, 'p1.jpg', '${sha("x")}', 'image/jpeg', NULL, 90, '${CROP}');
      INSERT INTO pages VALUES (12, 3, 1, 'p2.jpg', '${sha("y")}', 'image/jpeg', NULL, 0, NULL);
      INSERT INTO pages VALUES (13, 3, 2, 'p3.jpg', '${sha("z")}', 'image/jpeg', NULL, 0, NULL);
      INSERT INTO pages VALUES (14, 4, 0, 'q1.jpg', '${sha("q")}', 'image/jpeg', NULL, 0, NULL);
      INSERT INTO jobs VALUES (21, 11, 'done', 1, '2026-01-02T03:04:05.000Z', '2026-01-02T03:04:06.000Z');
      INSERT INTO jobs VALUES (22, 12, 'error', 2, '2026-01-02T03:04:05.000Z', '2026-01-02T03:05:06.000Z');
      INSERT INTO jobs VALUES (25, 13, 'running', 1, '2026-01-02T03:04:05.000Z', '2026-01-02T03:06:06.000Z');
      INSERT INTO jobs VALUES (27, 14, 'pending', 0, '2026-01-03T00:00:00.000Z', NULL);
      INSERT INTO job_errors VALUES (1, 22, 'provider', 'panne un', 'brut un', '2026-01-02T03:05:00.000Z');
      INSERT INTO job_errors VALUES (2, 22, 'invalid_output', 'panne deux', NULL, '2026-01-02T03:05:30.000Z');
      INSERT INTO extractions VALUES (21, '{"nom":"Proposé"}', 'brut', 'ollama', 'ancien-modele', 'fiche', '3', 77,
        '2026-01-02T03:05:00.000Z', 90, '${CROP}', '{"data":"review","tail":null}');
      INSERT INTO reviews VALUES (5, 21, '{"nom":"Relu une fois"}', 'bob', '2026-01-02T04:00:00.000Z');
      INSERT INTO reviews VALUES (6, 21, '{"nom":"Relu deux fois"}', 'bob', '2026-01-02T05:00:00.000Z');
      INSERT INTO settings VALUES ('last_id.jobs', '30');
      INSERT INTO presets VALUES (1, 'Rapide', 'rapide', 'ollama', 'm', NULL, 0, '2026-01-01T00:00:00.000Z');
    `);
    old.close();
  }

  test("chaque travail devient le premier essai, retenu, de sa page : identifiants, relectures, erreurs et préparations gardés", async () => {
    oldBase();
    for (let pass = 0; pass < 2; pass++) {
      const store = open();
      assert.deepEqual(store.listJobs().map((j) => [j.id, j.state, j.tries, j.attemptCount, j.reviews]),
        [[21, "done", 1, 1, 2], [22, "error", 2, 1, 0], [25, "running", 1, 1, 0], [27, "pending", 0, 1, 0]]);
      const done = store.getJob(21)!;
      assert.equal(done.retainedAttemptId, 21);
      assert.deepEqual(done.attempts.map((a) => [a.id, a.provider, a.model, a.usedModel, a.state, a.retained, a.durationMs, a.createdAt]),
        [[21, "ollama", "ancien-modele", "ancien-modele", "done", true, 77, "2026-01-02T03:04:05.000Z"]]);
      assert.deepEqual(done.extraction, {
        data: { nom: "Proposé" }, raw: "brut", provider: "ollama", model: "ancien-modele", profileId: "fiche", profileVersion: "3",
        durationMs: 77, createdAt: "2026-01-02T03:05:00.000Z",
        preparation: { rotation: 90, crop: { x: 0.1, y: 0.2, width: 0.5, height: 0.6 } }, context: { data: "review", tail: null },
      });
      assert.deepEqual(done.preparation, { rotation: 90, crop: { x: 0.1, y: 0.2, width: 0.5, height: 0.6 } });
      assert.deepEqual(done.reviews, [
        { data: { nom: "Relu une fois" }, author: "bob", createdAt: "2026-01-02T04:00:00.000Z" },
        { data: { nom: "Relu deux fois" }, author: "bob", createdAt: "2026-01-02T05:00:00.000Z" },
      ]);
      assert.equal(done.documentName, "Registre");
      assert.deepEqual(store.getJob(22)!.errors, [
        { code: "provider", message: "panne un", raw: "brut un", at: "2026-01-02T03:05:00.000Z" },
        { code: "invalid_output", message: "panne deux", at: "2026-01-02T03:05:30.000Z" },
      ]);
      assert.equal(store.getJob(27)!.provider, "gemini");
      assert.equal(store.presets.list()[0]!.name, "Rapide");
      store.close();
    }
    const db = new DatabaseSync(join(dataDir, "vision.sqlite"));
    assert.equal((db.prepare("PRAGMA user_version").get() as { user_version: number }).user_version, 6);
    assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), []);
    assert.equal((db.prepare("PRAGMA integrity_check").get() as { integrity_check: string }).integrity_check, "ok");
    assert.throws(() => db.exec("DELETE FROM extractions"), /immuable/);
    assert.throws(() => db.exec("UPDATE extractions SET data = '{}'"), /immuable/);
    db.close();
    // Copie de la base d'avant, faite avant de migrer.
    const backup = new DatabaseSync(join(dataDir, "vision-avant-essais.sqlite"), { readOnly: true });
    assert.equal((backup.prepare("PRAGMA user_version").get() as { user_version: number }).user_version, 5);
    assert.equal((backup.prepare("SELECT COUNT(*) AS n FROM reviews").get() as { n: number }).n, 2);
    backup.close();
  });

  test("la base migrée se relance, se relit et se supprime ; les identifiants suivent ceux d'avant", async () => {
    oldBase();
    const store = open();
    const { provider } = fake();
    store.cancel(27);
    store.cancel(25);
    // Les images des pages ne sont pas sur le disque de ce test : la page relancée échoue, sans rien perdre.
    const [attempt] = created(store, [21], "m2") as [number];
    assert.ok(attempt > 30, "au-delà du dernier identifiant déjà attribué");
    await runnerFor(store, provider).drain();
    assert.equal(store.getAttempt(21, attempt)!.state, "error");
    assert.equal(store.getJob(21)!.retainedAttemptId, 21);
    assert.equal(store.addReview(21, { nom: "Relu trois fois" }, "bob").ok, true);
    assert.equal(store.getJob(21)!.reviews.length, 3);
    assert.equal(store.retry(22), true);
    assert.deepEqual(store.deleteDocument(3, { unlessReviewed: true }).ok, false);
    assert.deepEqual(store.deleteDocument(3), { ok: true, deleted: { documents: 1, pages: 3, extractions: 1, reviews: 3 } });
    assert.deepEqual(store.listJobs().map((j) => j.id), [27]);
    store.close();
  });

  test("une migration qui échoue ne change rien", () => {
    oldBase();
    const db = new DatabaseSync(join(dataDir, "vision.sqlite"));
    // Travail sans page : la migration ne saurait pas à quoi rattacher son essai.
    db.exec("PRAGMA foreign_keys = OFF; INSERT INTO jobs VALUES (99, 999, 'pending', 0, NULL, NULL)");
    db.close();
    assert.throws(() => open(), /migration/);
    const check = new DatabaseSync(join(dataDir, "vision.sqlite"));
    assert.equal((check.prepare("PRAGMA user_version").get() as { user_version: number }).user_version, 5);
    assert.equal((check.prepare("SELECT COUNT(*) AS n FROM jobs").get() as { n: number }).n, 5);
    assert.equal((check.prepare("SELECT COUNT(*) AS n FROM reviews WHERE job_id = 21").get() as { n: number }).n, 2);
    assert.deepEqual(check.prepare("SELECT name FROM sqlite_master WHERE name = 'attempts'").all(), []);
    check.close();
  });
});
