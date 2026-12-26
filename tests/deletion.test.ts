// Suppression de documents et de pages : base, fichiers, travail en cours (données fictives).
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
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
  prompt: "Lis la page.", settings: {},
};
const profiles = new Map([[profile.id, profile]]);

// Les images de test sont du texte : le « nom » lu est leur contenu.
function fake(wait?: (request: ExtractRequest) => Promise<unknown>): Provider {
  return {
    id: "ollama", local: true, defaultModel: "faux-modele",
    async extract(request) {
      await wait?.(request);
      const data = { nom: request.image.toString() };
      return { data, raw: JSON.stringify(data), model: "faux-modele", durationMs: 7 };
    },
  };
}

let root: string;
let dataDir: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "vision-suppression-"));
  dataDir = join(root, "data");
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const doc = (contents: string[], extra: Partial<NewDocument> = {}): NewDocument => ({
  profileId: "fiche", profileVersion: "3", provider: "ollama", author: "local",
  pages: contents.map((content, i) => ({ name: `page-${i + 1}.jpg`, bytes: Buffer.from(content), mime: "image/jpeg" })),
  ...extra,
});
const sha = (content: string) => createHash("sha256").update(content).digest("hex");
const open = (logs: string[] = []) => openStore(dataDir, { profiles, logError: (message) => logs.push(message) });
const drain = (store: ReturnType<typeof openStore>, provider = fake()) =>
  createRunner(store, { profiles, getProvider: () => provider, log: () => {} }).drain();
const image = (content: string) => join(dataDir, "store", sha(content));
const KEY = "0123456789abcdef"; // forme d'une clé de préparation dans le cache

function counts(): Record<string, number> {
  const db = new DatabaseSync(join(dataDir, "vision.sqlite"));
  const tables = ["documents", "pages", "jobs", "job_errors", "extractions", "reviews", "deletions"];
  const found = Object.fromEntries(tables.map((table) =>
    [table, (db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n]));
  db.close();
  return found;
}

/** Un UPDATE et un DELETE directs sur les propositions sont refusés. */
function assertImmutable(): void {
  const db = new DatabaseSync(join(dataDir, "vision.sqlite"));
  try {
    const { id } = db.prepare("SELECT MIN(attempt_id) AS id FROM extractions").get() as { id: number | null };
    assert.ok(id !== null, "il reste une proposition à protéger");
    assert.throws(() => db.exec("UPDATE extractions SET data = '{}'"), /immuable/);
    assert.throws(() => db.exec("DELETE FROM extractions"), /immuable/);
    assert.throws(() => db.prepare("DELETE FROM extractions WHERE attempt_id = ?").run(id), /immuable/);
    assert.throws(() => db.prepare("UPDATE extractions SET raw = '' WHERE attempt_id = ?").run(id), /immuable/);
    assert.equal((db.prepare("SELECT COUNT(*) AS n FROM deletions").get() as { n: number }).n, 0, "aucune suppression déclarée ne reste");
  } finally {
    db.close();
  }
}

describe("suppression d'un document", () => {
  test("supprime pages, travaux, erreurs, propositions et relectures, et rend le compte", async () => {
    const store = open();
    const kept = store.submit(doc(["k1"]));
    const gone = store.submit(doc(["a", "b", "c"]));
    await drain(store);
    store.addReview(gone.jobIds[0], { nom: "Martin" }, "local");
    store.addReview(gone.jobIds[0], { nom: "Martine" }, "local");
    store.addReview(kept.jobIds[0], { nom: "Durand" }, "local");

    assert.deepEqual(store.getDocument(gone.documentId)!.counts, { pages: 3, extractions: 3, reviews: 2 });
    assert.deepEqual(store.deleteDocument(gone.documentId),
      { ok: true, deleted: { documents: 1, pages: 3, extractions: 3, reviews: 2 } });

    assert.equal(store.getDocument(gone.documentId), null);
    for (const id of gone.jobIds) assert.equal(store.getJob(id), null);
    assert.equal(store.getJob(kept.jobIds[0])!.reviews.length, 1);
    assert.deepEqual(store.listDocuments().documents.map((d) => d.id), [kept.documentId]);
    store.close();
    assert.deepEqual(counts(), { documents: 1, pages: 1, jobs: 1, job_errors: 0, extractions: 1, reviews: 1, deletions: 0 });
  });

  test("document inconnu : rien n'est supprimé", () => {
    const store = open();
    store.submit(doc(["a"]));
    assert.deepEqual(store.deleteDocument(999), { ok: false, reason: "missing", missing: [999] });
    assert.equal(store.listDocuments().total, 1);
    store.close();
  });

  test("les erreurs d'un travail partent avec lui", async () => {
    const store = open();
    const { documentId } = store.submit(doc(["a"]));
    await drain(store, { ...fake(), extract: async () => { throw new Error("panne fictive"); } });
    assert.equal(counts().job_errors, 1);
    assert.deepEqual(store.deleteDocument(documentId), { ok: true, deleted: { documents: 1, pages: 1, extractions: 0, reviews: 0 } });
    store.close();
    assert.equal(counts().job_errors, 0);
  });

  test("garde-fou : un document relu n'est pas supprimé si l'appelant le demande", async () => {
    const store = open();
    const { documentId, jobIds } = store.submit(doc(["a", "b"]));
    await drain(store);
    store.addReview(jobIds[1], { nom: "Martin" }, "local");
    assert.deepEqual(store.deleteDocument(documentId, { unlessReviewed: true }),
      { ok: false, reason: "has_reviews", reviews: 1, documents: [{ id: documentId, reviews: 1 }] });
    assert.equal(store.getJob(jobIds[1])!.reviews.length, 1);
    assert.equal(store.deleteDocument(documentId).ok, true);
    store.close();
  });

  test("suppression groupée : tout ou rien", async () => {
    const store = open();
    const a = store.submit(doc(["a"]));
    const b = store.submit(doc(["b1", "b2"]));
    const c = store.submit(doc(["c"]));
    await drain(store);
    store.addReview(b.jobIds[0], { nom: "Martin" }, "local");

    assert.deepEqual(store.deleteDocuments([a.documentId, 999, b.documentId]), { ok: false, reason: "missing", missing: [999] });
    assert.deepEqual(store.deleteDocuments([a.documentId, b.documentId], { unlessReviewed: true }),
      { ok: false, reason: "has_reviews", reviews: 1, documents: [{ id: b.documentId, reviews: 1 }] });
    assert.equal(store.listDocuments().total, 3);

    assert.deepEqual(store.deleteDocuments([a.documentId, b.documentId, a.documentId]), {
      ok: true,
      deleted: { documents: 2, pages: 3, extractions: 3, reviews: 1 },
      documents: [
        { id: a.documentId, deleted: { documents: 1, pages: 1, extractions: 1, reviews: 0 } },
        { id: b.documentId, deleted: { documents: 1, pages: 2, extractions: 2, reviews: 1 } },
      ],
    });
    assert.deepEqual(store.listDocuments().documents.map((d) => d.id), [c.documentId]);
    store.close();
  });

  test("un identifiant supprimé n'est jamais réattribué", async () => {
    const store = open();
    const first = store.submit(doc(["a", "b"]));
    assert.equal(store.deleteDocument(first.documentId).ok, true);
    const second = store.submit(doc(["c"]));
    assert.ok(second.documentId > first.documentId);
    assert.ok(second.jobIds[0] > Math.max(...first.jobIds));
    store.close();
    // Y compris après un redémarrage.
    const reopened = open();
    assert.equal(reopened.deleteDocument(second.documentId).ok, true);
    reopened.close();
    const again = open();
    const third = again.submit(doc(["d"]));
    assert.ok(third.documentId > second.documentId && third.jobIds[0] > second.jobIds[0]);
    again.close();
  });
});

describe("suppression d'une page", () => {
  test("resserre les index des pages suivantes", async () => {
    const store = open();
    const { documentId, jobIds } = store.submit(doc(["a", "b", "c", "d"]));
    await drain(store);
    store.addReview(jobIds[1], { nom: "Martin" }, "local");
    assert.deepEqual(store.deletePage(jobIds[1], { unlessReviewed: true }),
      { ok: false, reason: "has_reviews", reviews: 1, documents: [{ id: documentId, reviews: 1 }] });
    assert.deepEqual(store.deletePage(jobIds[1]), { ok: true, deleted: { documents: 0, pages: 1, extractions: 1, reviews: 1 } });
    assert.equal(store.getJob(jobIds[1]), null);
    assert.deepEqual(store.listJobs({ documentId }).map((job) => [job.id, job.pageIndex]),
      [[jobIds[0], 0], [jobIds[2], 1], [jobIds[3], 2]]);
    // Une page ajoutée ensuite prend la suite, sans trou ni collision.
    const added = store.addPages(documentId, doc(["e"]).pages)!;
    assert.equal(store.getJob(added.jobIds[0])!.pageIndex, 3);
    assert.deepEqual(store.deletePage(999), { ok: false, reason: "missing", missing: [999] });
    store.close();
  });

  test("un document vidé de sa dernière page est supprimé", () => {
    const store = open();
    const { documentId, jobIds } = store.submit(doc(["a", "b"]));
    assert.deepEqual(store.deletePage(jobIds[0]), { ok: true, deleted: { documents: 0, pages: 1, extractions: 0, reviews: 0 } });
    assert.deepEqual(store.deletePage(jobIds[1]), { ok: true, deleted: { documents: 1, pages: 1, extractions: 0, reviews: 0 } });
    assert.equal(store.getDocument(documentId), null);
    store.close();
    assert.deepEqual(counts(), { documents: 0, pages: 0, jobs: 0, job_errors: 0, extractions: 0, reviews: 0, deletions: 0 });
  });
});

describe("immuabilité des propositions", () => {
  test("UPDATE et DELETE directs refusés avant et après une suppression de document", async () => {
    const store = open();
    const a = store.submit(doc(["a"]));
    store.submit(doc(["b"]));
    await drain(store);
    store.close();
    assertImmutable();

    const reopened = open();
    assert.equal(reopened.deleteDocument(a.documentId).ok, true);
    reopened.close();
    assert.equal(counts().extractions, 1);
    assertImmutable();
  });

  test("suppression qui échoue en cours de route : tout est annulé, l'interdit tient toujours", async () => {
    const store = open();
    const { documentId, jobIds } = store.submit(doc(["a", "b"]));
    store.submit(doc(["autre"]));
    await drain(store);
    store.addReview(jobIds[0], { nom: "Martin" }, "local");
    const before = counts();

    // Panne provoquée après la suppression des propositions : les pages refusent de partir.
    const db = new DatabaseSync(join(dataDir, "vision.sqlite"));
    db.exec("CREATE TRIGGER panne BEFORE DELETE ON pages BEGIN SELECT RAISE(ABORT, 'panne fictive'); END");
    db.close();
    assert.throws(() => store.deleteDocument(documentId), /panne fictive/);
    assert.throws(() => store.deletePage(jobIds[1]), /panne fictive/);
    assert.deepEqual(counts(), before);
    assert.equal(store.getJob(jobIds[0])!.reviews.length, 1);
    assert.ok(existsSync(image("a")) && existsSync(image("b")), "aucune image effacée");
    assertImmutable();

    const repair = new DatabaseSync(join(dataDir, "vision.sqlite"));
    repair.exec("DROP TRIGGER panne");
    repair.close();
    assert.equal(store.deleteDocument(documentId).ok, true);
    store.close();
    assertImmutable();
  });

  test("une déclaration de suppression laissée à la main est effacée à l'ouverture", async () => {
    const store = open();
    const { jobIds } = store.submit(doc(["a"]));
    await drain(store);
    store.close();
    const db = new DatabaseSync(join(dataDir, "vision.sqlite"));
    db.prepare("INSERT INTO deletions (attempt_id) VALUES (?)").run(jobIds[0]);
    db.close();
    open().close();
    assertImmutable();
  });

  test("une base de la version précédente reçoit le nouveau déclencheur", async () => {
    const store = open();
    store.submit(doc(["a"]));
    await drain(store);
    store.close();
    const db = new DatabaseSync(join(dataDir, "vision.sqlite"));
    db.exec(`DROP TRIGGER extractions_no_delete; DROP TABLE deletions;
             CREATE TRIGGER extractions_no_delete BEFORE DELETE ON extractions
               BEGIN SELECT RAISE(ABORT, 'proposition immuable'); END;
             PRAGMA user_version = 4`);
    db.close();
    const migrated = open();
    assert.equal(migrated.deleteDocument(1).ok, true);
    migrated.close();
    const check = new DatabaseSync(join(dataDir, "vision.sqlite"));
    assert.equal((check.prepare("PRAGMA user_version").get() as { user_version: number }).user_version, 14);
    check.close();
  });
});

describe("fichiers", () => {
  test("l'image n'est effacée que si plus aucune page ne la référence", () => {
    const store = open();
    const first = store.submit(doc(["commune", "seule"]));
    const second = store.submit(doc(["commune"]));
    assert.equal(store.deleteDocument(first.documentId).ok, true);
    assert.ok(existsSync(image("commune")), "encore référencée par l'autre document");
    assert.ok(!existsSync(image("seule")));
    assert.ok(store.readPageImage(second.jobIds[0])!.equals(Buffer.from("commune")));
    assert.equal(store.deleteDocument(second.documentId).ok, true);
    assert.ok(!existsSync(image("commune")));
    assert.deepEqual(readdirSync(join(dataDir, "store")), []);
    store.close();
  });

  test("les images préparées en cache partent avec l'image d'origine", async () => {
    const store = openStore(dataDir, { profiles, prepareImage: async (bytes) => Buffer.concat([bytes, Buffer.from("+")]) });
    const kept = store.submit(doc(["k"]));
    const gone = store.submit(doc(["a"]));
    for (const id of [kept.jobIds[0], gone.jobIds[0]]) {
      store.setPreparation(id, { rotation: 90, crop: null });
      await store.readPreparedImage(id);
      store.setPreparation(id, { rotation: 180, crop: null });
      await store.readPreparedImage(id);
    }
    const prepared = () => readdirSync(join(dataDir, "prepared"));
    assert.equal(prepared().length, 4);
    assert.equal(store.deletePage(gone.jobIds[0]).ok, true);
    assert.equal(prepared().length, 2);
    assert.ok(prepared().every((name) => name.startsWith(`${sha("k")}.`)));
    store.close();
  });

  test("empreinte forgée : rien n'est effacé hors du dossier de données", () => {
    const store = open();
    const { documentId } = store.submit(doc(["a", "b", "c"]));
    const outside = join(root, "hors-donnees.txt");
    const inside = join(dataDir, "secret.key");
    writeFileSync(outside, "à garder");
    writeFileSync(inside, "à garder");
    mkdirSync(join(dataDir, "prepared"), { recursive: true });
    const db = new DatabaseSync(join(dataDir, "vision.sqlite"));
    const forge = db.prepare("UPDATE pages SET sha256 = ? WHERE document_id = ? AND page_index = ?");
    forge.run("../../hors-donnees.txt", documentId, 0);
    forge.run("../secret.key", documentId, 1);
    forge.run(outside, documentId, 2);
    db.close();
    assert.equal(store.deleteDocument(documentId).ok, true);
    assert.ok(existsSync(outside) && existsSync(inside));
    assert.ok(existsSync(join(dataDir, "vision.sqlite")));
    store.close();
  });

  test("une erreur d'effacement ne fait pas échouer la suppression ; le ramassage reprend plus tard",
    { skip: process.getuid?.() === 0 }, () => {
      const logs: string[] = [];
      const store = open(logs);
      const { documentId } = store.submit(doc(["page-au-nom-secret"], { name: "Dossier Martin" }));
      const kept = store.submit(doc(["gardee"]));
      chmodSync(join(dataDir, "store"), 0o500); // dossier en lecture seule : l'effacement échoue
      try {
        assert.deepEqual(store.deleteDocument(documentId), { ok: true, deleted: { documents: 1, pages: 1, extractions: 0, reviews: 0 } });
      } finally {
        chmodSync(join(dataDir, "store"), 0o700);
      }
      assert.ok(existsSync(image("page-au-nom-secret")), "le fichier est resté");
      assert.equal(logs.length, 1);
      assert.doesNotMatch(logs[0], /Martin|page-1|page-au-nom-secret/);
      assert.ok(!logs[0].includes(sha("page-au-nom-secret")) && !logs[0].includes(dataDir));
      store.close();

      // Au démarrage suivant, les orphelins sont ramassés ; ce qui est référencé reste.
      const reopened = open(logs);
      writeFileSync(join(dataDir, "store", "notes.txt"), "pas une image du service");
      mkdirSync(join(dataDir, "prepared"), { recursive: true });
      writeFileSync(join(dataDir, "prepared", `${sha("page-au-nom-secret")}.${KEY}`), "cache orphelin");
      writeFileSync(join(dataDir, "prepared", `${sha("gardee")}.${KEY}`), "cache utile");
      assert.deepEqual(reopened.sweepFiles(), { removed: 2, failed: 0 });
      assert.ok(!existsSync(image("page-au-nom-secret")));
      assert.ok(existsSync(image("gardee")));
      assert.ok(existsSync(join(dataDir, "store", "notes.txt")), "un fichier qui n'est pas une empreinte n'est pas touché");
      assert.deepEqual(readdirSync(join(dataDir, "prepared")), [`${sha("gardee")}.${KEY}`]);
      assert.ok(reopened.readPageImage(kept.jobIds[0]));
      reopened.close();
    });

  test("une image remise entre-temps par une nouvelle soumission n'est pas perdue", () => {
    const store = open();
    const first = store.submit(doc(["a"]));
    assert.equal(store.deleteDocument(first.documentId).ok, true);
    const second = store.submit(doc(["a"]));
    assert.ok(store.readPageImage(second.jobIds[0])!.equals(Buffer.from("a")));
    assert.deepEqual(store.sweepFiles(), { removed: 0, failed: 0 });
    assert.ok(existsSync(image("a")));
    store.close();
  });
});

describe("travail en cours", () => {
  // Reste en cours jusqu'à l'interruption, comme un vrai fournisseur.
  const untilAborted = (request: ExtractRequest) => new Promise((_resolve, reject) => {
    request.signal!.addEventListener("abort", () => reject(Object.assign(new Error("appel interrompu"), { code: "aborted" })));
  });

  test("supprimer un document interrompt l'appel en cours et vide la file de ses travaux", async () => {
    const store = open();
    const signals: AbortSignal[] = [];
    const provider = fake((request) => {
      signals.push(request.signal!);
      return request.image.toString() === "autre" ? Promise.resolve() : untilAborted(request);
    });
    const logs: string[] = [];
    const runner = createRunner(store, { profiles, getProvider: () => provider, pollMs: 5, log: (m) => logs.push(m), logError: (m) => logs.push(m) });
    const { documentId, jobIds } = store.submit(doc(["a", "b", "c"]));
    const other = store.submit(doc(["autre"]));
    runner.start();
    while (store.queueStatus().current === null) await sleep(2);
    assert.equal(store.queueStatus().current!.jobId, jobIds[0]);
    assert.equal(store.queueStatus().pending, 3);

    assert.deepEqual(store.deleteDocument(documentId), { ok: true, deleted: { documents: 1, pages: 3, extractions: 0, reviews: 0 } });
    assert.equal(signals[0].aborted, true, "l'appel en cours est interrompu");
    while (store.getJob(other.jobIds[0])!.state !== "done") await sleep(2);
    await runner.stop();

    assert.equal(signals.length, 2, "aucune des pages en attente du document n'a été appelée");
    for (const id of jobIds) assert.equal(store.getJob(id), null);
    assert.deepEqual(store.queueStatus().pending, 0);
    assert.deepEqual(store.listJobs().map((job) => job.id), other.jobIds);
    assert.ok(!logs.some((line) => /erreur/.test(line)), logs.join("\n"));
    store.close();
    assert.deepEqual(counts(), { documents: 1, pages: 1, jobs: 1, job_errors: 0, extractions: 1, reviews: 0, deletions: 0 });
  });

  test("un résultat tardif (fournisseur sourd à l'interruption) ne recrée rien", async () => {
    const store = open();
    let release: (() => void) | undefined;
    // Seul le premier appel traîne, et il ignore l'interruption.
    const provider = fake(() => (release ? Promise.resolve() : new Promise<void>((resolve) => { release = resolve; })));
    const runner = createRunner(store, { profiles, getProvider: () => provider, pollMs: 5, log: () => {} });
    const { jobIds } = store.submit(doc(["a", "b"]));
    runner.start();
    while (store.queueStatus().current === null) await sleep(2);
    assert.equal(store.deletePage(jobIds[0]).ok, true);
    // Une nouvelle soumission arrive avant le résultat tardif : il ne doit pas s'y accrocher.
    const next = store.submit(doc(["n"]));
    release!();
    while (store.getJob(next.jobIds[0])!.state !== "done") await sleep(2);
    await runner.stop();
    assert.equal(store.getJob(jobIds[0]), null);
    assert.deepEqual(store.getJob(jobIds[1])!.extraction!.data, { nom: "b" });
    assert.deepEqual(store.getJob(next.jobIds[0])!.extraction!.data, { nom: "n" });
    store.close();
    assert.equal(counts().extractions, 2);
  });
});
