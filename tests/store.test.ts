import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, test } from "node:test";

import { createRunner, openStore } from "../src/store/index.ts";
import type { NewDocument, Profile, Provider } from "../src/types.ts";

const profile: Profile = {
  id: "fiche",
  version: "3",
  schema: {
    type: "object",
    additionalProperties: false,
    required: ["personnes"],
    properties: {
      personnes: {
        type: "array",
        items: {
          type: "object",
          additionalProperties: false,
          required: ["nom", "ville"],
          properties: {
            nom: { type: ["string", "null"] },
            ville: { type: ["string", "null"] },
          },
        },
      },
    },
  },
  prompt: "Lis la page.",
  settings: {},
};
const profiles = new Map([[profile.id, profile]]);

const proposal = { personnes: [{ nom: "Martin", ville: "Lyon" }] };
const provider: Provider = {
  id: "ollama",
  local: true,
  defaultModel: "faux-modele",
  async extract() {
    return { data: structuredClone(proposal), raw: JSON.stringify(proposal), model: "faux-modele", durationMs: 12 };
  },
};

let root: string;
let dataDir: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "vision-store-"));
  dataDir = join(root, "data");
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

function doc(contents: string[], extra: Partial<NewDocument> = {}): NewDocument {
  return {
    profileId: "fiche",
    profileVersion: "3",
    provider: "ollama",
    author: "local",
    pages: contents.map((content, i) => ({ name: `page-${i + 1}.jpg`, bytes: Buffer.from(content), mime: "image/jpeg" })),
    ...extra,
  };
}
const sha = (content: string) => createHash("sha256").update(content).digest("hex");
const drain = (store: ReturnType<typeof openStore>) =>
  createRunner(store, { profiles, getProvider: () => provider }).drain();

test("crée la base et ses tables", () => {
  openStore(dataDir, { profiles }).close();
  const db = new DatabaseSync(join(dataDir, "vision.sqlite"));
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((row) => row.name);
  db.close();
  for (const table of ["documents", "pages", "jobs", "extractions", "reviews"]) assert.ok(tables.includes(table), table);
});

test("soumission d'un lot : un travail en attente par page, avec son auteur", () => {
  const store = openStore(dataDir, { profiles });
  const { documentId, jobIds } = store.submit(doc(["a", "b", "c"], { author: "alice" }));
  assert.equal(jobIds.length, 3);
  const jobs = store.listJobs();
  assert.deepEqual(jobs.map((j) => j.id), jobIds);
  assert.deepEqual(jobs.map((j) => j.pageIndex), [0, 1, 2]);
  assert.deepEqual(jobs.map((j) => j.pageName), ["page-1.jpg", "page-2.jpg", "page-3.jpg"]);
  for (const job of jobs) {
    assert.equal(job.documentId, documentId);
    assert.equal(job.state, "pending");
    assert.equal(job.author, "alice");
    assert.equal(job.attempts, 0);
    assert.deepEqual(job.errors, []);
    assert.equal(job.duplicateOf, undefined);
  }
  assert.equal(store.listJobs("done").length, 0);
  assert.equal(store.getJob(999), null);
  store.close();
});

test("soumission refusée sans rien enregistrer : sans page, sans auteur ou profil inconnu", () => {
  const store = openStore(dataDir, { profiles });
  assert.throws(() => store.submit(doc([])), /page/);
  assert.throws(() => store.submit(doc(["a"], { author: "" })), /auteur/);
  assert.throws(() => store.submit(doc(["a"], { profileId: "absent" })), /absent/);
  assert.deepEqual(store.listJobs(), []);
  assert.equal(existsSync(join(dataDir, "store", sha("a"))), false);
  store.close();
});

test("une image connue n'est pas réécrite", () => {
  const store = openStore(dataDir, { profiles });
  store.submit(doc(["même image", "même image"]));
  const file = join(dataDir, "store", sha("même image"));
  const before = statSync(file, { bigint: true });
  store.submit(doc(["même image"]));
  const after = statSync(file, { bigint: true });
  assert.deepEqual(readdirSync(join(dataDir, "store")), [sha("même image")]);
  assert.equal(after.mtimeNs, before.mtimeNs);
  assert.equal(after.ino, before.ino);
  assert.equal(readFileSync(file, "utf8"), "même image");
  store.close();
});

test("une page soumise de nouveau signale l'extraction existante", async () => {
  const store = openStore(dataDir, { profiles });
  const first = store.submit(doc(["a"])).jobIds[0]!;
  await drain(store);
  const second = store.submit(doc(["a", "b"])).jobIds;
  assert.equal(store.getJob(second[0]!)!.duplicateOf, first);
  assert.equal(store.getJob(second[1]!)!.duplicateOf, undefined);
  assert.equal(store.getJob(first)!.duplicateOf, undefined);
  store.close();
});

test("tout l'état reste sous le dossier de données et survit à la fermeture", async () => {
  const store = openStore(dataDir, { profiles });
  const id = store.submit(doc(["a"])).jobIds[0]!;
  await drain(store);
  store.close();
  assert.deepEqual(readdirSync(root), ["data"]);
  for (const entry of readdirSync(dataDir)) assert.match(entry, /^(store|vision\.sqlite(-wal|-shm)?)$/);

  const reopened = openStore(dataDir, { profiles });
  const job = reopened.getJob(id)!;
  assert.equal(job.state, "done");
  assert.deepEqual(job.extraction!.data, proposal);
  reopened.close();
});

test("relecture : proposition intacte, auteur enregistré, différence consultable", async () => {
  const store = openStore(dataDir, { profiles });
  const id = store.submit(doc(["a"])).jobIds[0]!;
  await drain(store);
  assert.equal(store.diff(id), null);

  const reviewed = { personnes: [{ nom: "Martine", ville: "   " }] };
  const result = store.addReview(id, reviewed, "bob");
  assert.equal(result.ok, true);

  const job = store.getJob(id)!;
  assert.deepEqual(job.extraction!.data, proposal);
  assert.equal(job.reviews.length, 1);
  assert.equal(job.reviews[0]!.author, "bob");
  assert.ok(!Number.isNaN(Date.parse(job.reviews[0]!.createdAt)));
  assert.deepEqual(job.reviews[0]!.data, { personnes: [{ nom: "Martine", ville: null }] });
  assert.deepEqual(store.diff(id), [
    { path: "personnes[0].nom", extracted: "Martin", reviewed: "Martine" },
    { path: "personnes[0].ville", extracted: "Lyon", reviewed: null },
  ]);
  store.close();
});

test("relecture : la différence porte sur la dernière et couvre les personnes ajoutées", async () => {
  const store = openStore(dataDir, { profiles });
  const id = store.submit(doc(["a"])).jobIds[0]!;
  await drain(store);
  store.addReview(id, { personnes: [{ nom: "X", ville: "Lyon" }] }, "bob");
  const added = { nom: "Durand", ville: null };
  store.addReview(id, { personnes: [proposal.personnes[0], added] }, "carol");
  assert.equal(store.getJob(id)!.reviews.length, 2);
  assert.deepEqual(store.diff(id), [{ path: "personnes[1]", extracted: null, reviewed: added }]);
  store.close();
});

test("relecture invalide, travail inconnu ou sans extraction : refus sans écriture", async () => {
  const store = openStore(dataDir, { profiles });
  const [done, pending] = store.submit(doc(["a", "b"])).jobIds as [number, number];
  assert.equal(store.addReview(pending, proposal, "bob").ok, false);
  await drain(store);

  const invalid = store.addReview(done, { personnes: [{ nom: "a", ville: "b", surnom: "c" }] }, "bob");
  assert.equal(invalid.ok, false);
  assert.match(invalid.ok ? "" : invalid.errors.join(" "), /surnom/);
  assert.equal(store.addReview(done, proposal, "").ok, false);
  assert.equal(store.addReview(999, proposal, "bob").ok, false);
  assert.deepEqual(store.getJob(done)!.reviews, []);
  store.close();
});

test("la base interdit de modifier ou supprimer une proposition", async () => {
  const store = openStore(dataDir, { profiles });
  store.submit(doc(["a"]));
  await drain(store);
  store.close();
  const db = new DatabaseSync(join(dataDir, "vision.sqlite"));
  assert.throws(() => db.exec("UPDATE extractions SET data = '{}'"), /immuable/);
  assert.throws(() => db.exec("DELETE FROM extractions"), /immuable/);
  db.close();
});

test("le dossier de données créé n'est lisible que par son propriétaire", () => {
  openStore(dataDir, { profiles }).close();
  assert.equal(statSync(dataDir).mode & 0o777, 0o700);
});

test("les erreurs et les relectures d'un travail sont indexées", () => {
  openStore(dataDir, { profiles }).close();
  const db = new DatabaseSync(join(dataDir, "vision.sqlite"));
  const indexes = db.prepare("SELECT name FROM sqlite_master WHERE type = 'index'").all().map((row) => row.name);
  db.close();
  for (const index of ["job_errors_job", "reviews_job"]) assert.ok(indexes.includes(index), index);
});

test("base neuve verrouillée par un autre processus : l'ouverture attend au lieu d'échouer", async () => {
  mkdirSync(dataDir);
  // Verrou d'écriture tenu 300 ms : le passage en WAL échoue alors sans consulter busy_timeout.
  const holder = spawn(process.execPath, ["--input-type=module", "-e", `
    import { DatabaseSync } from "node:sqlite";
    const db = new DatabaseSync(${JSON.stringify(join(dataDir, "vision.sqlite"))});
    db.exec("BEGIN IMMEDIATE");
    console.log("pris");
    setTimeout(() => { db.exec("COMMIT"); db.close(); }, 300);
  `], { stdio: ["ignore", "pipe", "ignore"] });
  const exited = once(holder, "exit");
  await once(holder.stdout, "data");
  openStore(dataDir, { profiles }).close();
  await exited;
});

test("la liste des travaux est un résumé : ni extraction, ni relectures, ni réponses brutes", async () => {
  const store = openStore(dataDir, { profiles });
  const [done, failed] = store.submit(doc(["a", "b"])).jobIds as [number, number];
  const first = store.queue.claim()!;
  store.queue.complete(first.jobId, {
    data: proposal, raw: "brut", provider: "ollama", model: "m", profileId: "fiche", profileVersion: "3", durationMs: 1,
  });
  const second = store.queue.claim()!;
  store.queue.fail(second.jobId, { code: "provider", message: "panne", raw: "brut" });
  store.addReview(done, proposal, "bob");

  const [a, b] = store.listJobs();
  assert.ok(!("extraction" in a!) && !("reviews" in a!));
  assert.deepEqual(b!.errors.map((error) => Object.keys(error).sort()), [["at", "code", "message"]]);
  assert.equal(store.getJob(done)!.extraction!.raw, "brut");
  assert.equal(store.getJob(failed)!.errors[0]!.raw, "brut");
  store.close();
});

test("la liste des travaux se pagine, avec ou sans filtre d'état", () => {
  const store = openStore(dataDir, { profiles });
  const ids = store.submit(doc(["a", "b", "c", "d"])).jobIds;
  store.cancel(ids[0]!);
  const listed = (...args: Parameters<typeof store.listJobs>) => store.listJobs(...args).map((job) => job.id);
  assert.deepEqual(listed(undefined, { limit: 2, offset: 1 }), [ids[1], ids[2]]);
  assert.deepEqual(listed("pending", { limit: 2 }), [ids[1], ids[2]]);
  assert.deepEqual(listed("pending", { offset: 2 }), [ids[3]]);
  assert.deepEqual(listed(), ids);
  store.close();
});

test("avancement d'un document : pages terminées et total, sans les autres documents", async () => {
  const store = openStore(dataDir, { profiles });
  const { documentId, jobIds } = store.submit(doc(["a", "b", "c"]));
  store.submit(doc(["d"]));
  assert.deepEqual(store.documentProgress(documentId), { done: 0, total: 3 });
  await drain(store);
  store.cancel(jobIds[0]!);
  assert.deepEqual(store.documentProgress(documentId), { done: 3, total: 3 });
  store.close();
});

test("à l'enregistrement, chaque image est lue une seule fois", () => {
  const store = openStore(dataDir, { profiles });
  let reads = 0;
  const lazy = {
    name: "a.jpg",
    mime: "image/jpeg",
    get bytes() {
      reads++;
      return Buffer.from("a");
    },
  };
  store.submit(doc([], { pages: [lazy] }));
  assert.equal(reads, 1);
  store.close();
});

test("quand SQLite annule lui-même la transaction, son erreur n'est pas masquée", () => {
  const store = openStore(dataDir, { profiles });
  store.submit(doc(["a"]));
  const { jobId } = store.queue.claim()!;
  // Comme un disque plein : la transaction est déjà annulée quand l'erreur remonte.
  const db = new DatabaseSync(join(dataDir, "vision.sqlite"));
  db.exec("CREATE TRIGGER plein BEFORE INSERT ON extractions BEGIN SELECT RAISE(ROLLBACK, 'base pleine'); END");
  db.close();
  assert.throws(() => store.queue.complete(jobId, {
    data: proposal, raw: "", provider: "ollama", model: "m", profileId: "fiche", profileVersion: "3", durationMs: 1,
  }), /base pleine/);
  store.close();
});
