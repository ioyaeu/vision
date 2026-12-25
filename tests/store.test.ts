import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import {
  existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync,
} from "node:fs";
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
  createRunner(store, { profiles, getProvider: () => provider, log: () => {} }).drain();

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
    assert.equal(job.tries, 0);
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
  assert.ok(!("extraction" in a!));
  assert.equal(a!.reviews, 1, "un nombre, pas les relectures");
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

// --- Interface de relecture : résumé enrichi, documents, empreintes, pause, migration ---

const quiet = (store: ReturnType<typeof openStore>) =>
  createRunner(store, { profiles, getProvider: () => provider, log: () => {} });

test("le résumé d'un travail porte profil, modèles, durée, relectures et document, sans donnée relue", async () => {
  const store = openStore(dataDir, { profiles });
  const [id, other] = store.submit(doc(["a", "b"], { model: "demande", name: "Dossier A", reference: "cote 12" })).jobIds as [number, number];
  const before = store.listJobs()[0]!;
  assert.equal(before.reviews, 0);
  assert.equal(before.usedModel, undefined);
  assert.equal(before.durationMs, undefined);
  await quiet(store).drain();
  store.addReview(id, proposal, "bob");

  const [summary, second] = store.listJobs();
  assert.equal(summary!.profileId, "fiche");
  assert.equal(summary!.profileVersion, "3");
  assert.equal(summary!.provider, "ollama");
  assert.equal(summary!.model, "demande");
  assert.equal(summary!.usedModel, "faux-modele");
  assert.equal(summary!.durationMs, 12);
  assert.equal(summary!.reviews, 1);
  assert.equal(summary!.documentName, "Dossier A");
  assert.equal(summary!.documentReference, "cote 12");
  assert.ok(!Number.isNaN(Date.parse(summary!.createdAt)));
  assert.equal(second!.id, other);
  assert.equal(second!.reviews, 0);
  assert.doesNotMatch(JSON.stringify(summary), /Martin|Lyon/);

  const job = store.getJob(id)!;
  assert.equal(job.documentName, "Dossier A");
  assert.equal(job.usedModel, "faux-modele");
  assert.equal(job.reviews.length, 1);
  store.close();
});

test("un document sans nom prend celui de sa première page ; sans référence ni modèle, ces champs manquent", () => {
  const store = openStore(dataDir, { profiles });
  store.submit(doc(["a", "b"]));
  const [summary] = store.listJobs();
  assert.equal(summary!.documentName, "page-1.jpg");
  assert.ok(!("documentReference" in summary!));
  assert.ok(!("model" in summary!));
  store.close();
});

test("liste des travaux filtrée par relecture, document et texte, avec le total avant pagination", async () => {
  const store = openStore(dataDir, { profiles });
  const first = store.submit(doc(["a", "b", "c"], { name: "Registre École", reference: "AB-7" }));
  const second = store.submit(doc(["d"], { name: "Приказ 1941" }));
  await quiet(store).drain();
  store.addReview(first.jobIds[1]!, proposal, "bob");
  const ids = (...args: Parameters<typeof store.listJobs>) => store.listJobs(...args).map((job) => job.id);

  assert.deepEqual(ids({ reviewed: true }), [first.jobIds[1]]);
  assert.deepEqual(ids({ reviewed: false }), [first.jobIds[0], first.jobIds[2], second.jobIds[0]]);
  assert.deepEqual(ids({ documentId: second.documentId }), second.jobIds);
  assert.deepEqual(ids({ q: "école" }), first.jobIds);
  assert.deepEqual(ids({ q: "ab-7" }), first.jobIds);
  assert.deepEqual(ids({ q: "ПРИКАЗ" }), second.jobIds);
  assert.deepEqual(ids({ q: "PAGE-2" }), [first.jobIds[1]]);
  assert.deepEqual(ids({ q: "%" }), []);
  assert.deepEqual(ids({ q: "école", reviewed: false, state: "done" }, { limit: 1, offset: 1 }), [first.jobIds[2]]);
  assert.equal(store.countJobs({ q: "école", reviewed: false, state: "done" }), 2);
  assert.equal(store.countJobs(), 4);
  assert.equal(store.countJobs({ state: "pending" }), 0);
  assert.deepEqual(ids("done", { limit: 1 }), [first.jobIds[0]]);
  store.close();
});

test("ajout de pages : à la suite, sans doublon quand le lot est renvoyé", () => {
  const store = openStore(dataDir, { profiles });
  const { documentId, jobIds } = store.submit(doc(["a", "b"]));
  const other = store.submit(doc(["c"]));
  const lot = doc(["b", "c", "d", "d"]).pages;
  const added = store.addPages(documentId, lot)!.jobIds;
  assert.equal(added[0], jobIds[1], "image déjà dans le document : son travail existant");
  assert.notEqual(added[1], other.jobIds[0], "la même image dans un autre document ne compte pas");
  assert.equal(added[2], added[3], "doublon dans le lot");
  assert.equal(new Set(added).size, 3);

  const again = store.addPages(documentId, doc(["b", "c", "d", "d"]).pages)!.jobIds;
  assert.deepEqual(again, added);
  const pages = store.listJobs({ documentId });
  assert.deepEqual(pages.map((job) => job.pageIndex), [0, 1, 2, 3]);
  assert.deepEqual(pages.map((job) => job.state), ["pending", "pending", "pending", "pending"]);
  assert.deepEqual(store.documentProgress(documentId), { done: 0, total: 4 });
  assert.equal(store.addPages(999, doc(["z"]).pages), null);
  assert.equal(existsSync(join(dataDir, "store", sha("z"))), false);
  assert.throws(() => store.addPages(documentId, []), /page/);
  store.close();
});

test("ajout de pages : les nouvelles pages réveillent la file", async () => {
  const store = openStore(dataDir, { profiles });
  const { documentId } = store.submit(doc(["a"]));
  let woken = 0;
  store.queue.onQueued(() => woken++);
  store.addPages(documentId, doc(["a"]).pages);
  assert.equal(woken, 0);
  store.addPages(documentId, doc(["b"]).pages);
  assert.equal(woken, 1);
  store.close();
});

test("liste des documents : plus récent d'abord, avancement, pages relues, recherche et total", async () => {
  const store = openStore(dataDir, { profiles });
  const a = store.submit(doc(["a", "b"], { name: "Registre École", reference: "AB-7", model: "demande" }));
  const b = store.submit(doc(["c"]));
  await quiet(store).drain();
  store.addReview(a.jobIds[0]!, proposal, "bob");
  store.addReview(a.jobIds[0]!, proposal, "bob");
  store.addPages(a.documentId, doc(["d"]).pages);

  const { documents, total } = store.listDocuments();
  assert.equal(total, 2);
  assert.deepEqual(documents.map((d) => d.id), [b.documentId, a.documentId]);
  const { createdAt, ...rest } = documents[1]!;
  assert.ok(!Number.isNaN(Date.parse(createdAt)));
  assert.deepEqual(rest, {
    id: a.documentId, name: "Registre École", reference: "AB-7", profileId: "fiche", provider: "ollama",
    model: "demande", progress: { done: 2, total: 3 }, reviewed: 1,
  });
  assert.equal(documents[0]!.name, "page-1.jpg");
  assert.ok(!("reference" in documents[0]!) && !("model" in documents[0]!));

  assert.deepEqual(store.listDocuments({ q: "ÉCOLE" }).documents.map((d) => d.id), [a.documentId]);
  assert.deepEqual(store.listDocuments({ q: "ab-7" }).documents.map((d) => d.id), [a.documentId]);
  assert.deepEqual(store.listDocuments({ q: "rien" }), { documents: [], total: 0 });
  const paged = store.listDocuments({}, { limit: 1, offset: 1 });
  assert.deepEqual(paged.documents.map((d) => d.id), [a.documentId]);
  assert.equal(paged.total, 2);
  store.close();
});

test("reconnaissance par empreinte : le travail le plus récent de chaque image connue, sans donnée extraite", async () => {
  const store = openStore(dataDir, { profiles });
  const first = store.submit(doc(["a", "b"], { name: "Premier" }));
  await quiet(store).drain();
  store.addReview(first.jobIds[1]!, proposal, "bob");
  const second = store.submit(doc(["a"], { name: "Second" }));

  const known = store.lookupPages([sha("b"), sha("inconnue"), sha("a"), sha("b")]);
  assert.equal(known.length, 2);
  const b = known.find((page) => page.sha256 === sha("b"))!;
  const { createdAt, ...rest } = b;
  assert.ok(!Number.isNaN(Date.parse(createdAt)));
  assert.deepEqual(rest, {
    sha256: sha("b"), documentId: first.documentId, documentName: "Premier", jobId: first.jobIds[1],
    state: "done", reviews: 1, profileId: "fiche", provider: "ollama", usedModel: "faux-modele",
  });
  const a = known.find((page) => page.sha256 === sha("a"))!;
  assert.equal(a.jobId, second.jobIds[0]);
  assert.equal(a.state, "pending");
  assert.equal(a.documentName, "Second");
  assert.ok(!("usedModel" in a));
  assert.doesNotMatch(JSON.stringify(known), /Martin|Lyon/);
  assert.deepEqual(store.lookupPages([]), []);
  store.close();
});

test("page suivante à relire : suite du même document, puis le plus ancien ailleurs", async () => {
  const store = openStore(dataDir, { profiles });
  const a = store.submit(doc(["a", "b", "c"])).jobIds as [number, number, number];
  const b = store.submit(doc(["d", "e"])).jobIds as [number, number];
  assert.equal(store.nextToReview(a[0]), null, "rien n'est terminé");
  await quiet(store).drain();

  assert.equal(store.nextToReview(b[0]), b[1]);
  assert.equal(store.nextToReview(b[1]), a[0], "fin du document : le plus ancien ailleurs");
  store.addReview(a[1], proposal, "bob");
  assert.equal(store.nextToReview(a[0]), a[2], "une page relue est sautée");
  assert.equal(store.nextToReview(a[2]), a[0]);
  for (const id of [a[0], a[2], b[0]]) store.addReview(id, proposal, "bob");
  assert.equal(store.nextToReview(a[0]), b[1]);
  assert.equal(store.nextToReview(b[1]), null, "le travail lui-même n'est pas proposé");
  store.close();
});

test("image d'une page : octets d'origine ; travail inconnu, fichier absent ou lien : rien", () => {
  const store = openStore(dataDir, { profiles });
  const [first, second, third] = store.submit(doc(["contenu a", "contenu b", "contenu c"])).jobIds as [number, number, number];
  assert.deepEqual(store.readPageImage(first), Buffer.from("contenu a"));
  assert.equal(store.readPageImage(999), null);
  rmSync(join(dataDir, "store", sha("contenu b")));
  assert.equal(store.readPageImage(second), null);
  const secret = join(root, "secret.txt");
  writeFileSync(secret, "hors du dossier");
  rmSync(join(dataDir, "store", sha("contenu c")));
  symlinkSync(secret, join(dataDir, "store", sha("contenu c")));
  assert.equal(store.readPageImage(third), null);
  store.close();
});

test("image d'une page : une empreinte altérée en base ne fait lire aucun autre fichier", () => {
  const store = openStore(dataDir, { profiles });
  const [id] = store.submit(doc(["a"])).jobIds as [number];
  writeFileSync(join(root, "secret.txt"), "hors du dossier");
  const db = new DatabaseSync(join(dataDir, "vision.sqlite"));
  db.prepare("UPDATE pages SET sha256 = ?").run("../../secret.txt");
  db.close();
  assert.equal(store.readPageImage(id), null);
  store.close();
});

test("pause : état de la file, persistant après fermeture ; la reprise réveille la file", async () => {
  const store = openStore(dataDir, { profiles });
  store.submit(doc(["a", "b"]));
  assert.deepEqual(store.queueStatus(), { paused: false, current: null, pending: 2, medianDurationMs: {} });
  let woken = 0;
  store.queue.onQueued(() => woken++);
  store.setPaused(true);
  store.setPaused(true);
  assert.equal(store.queueStatus().paused, true);
  assert.equal(store.queue.claim(), null, "en pause, aucun travail ne démarre");
  assert.equal(woken, 0);
  store.close();

  const reopened = openStore(dataDir, { profiles });
  assert.equal(reopened.queueStatus().paused, true);
  reopened.queue.onQueued(() => woken++);
  reopened.setPaused(false);
  assert.equal(woken, 1);
  assert.equal(reopened.queueStatus().paused, false);
  assert.notEqual(reopened.queue.claim(), null);
  reopened.close();
});

test("état de la file : travail en cours avec son modèle, restants et durée médiane par modèle utilisé", () => {
  const store = openStore(dataDir, { profiles });
  store.submit(doc(["a", "b", "c", "d", "e"], { model: "demande" }));
  const finish = (model: string, durationMs: number) => store.queue.complete(store.queue.claim()!.jobId, {
    data: proposal, raw: "", provider: "ollama", model, profileId: "fiche", profileVersion: "3", durationMs,
  });
  finish("m1", 100);
  finish("m1", 300);
  finish("m1", 1000);
  finish("m2", 40);
  const task = store.queue.claim()!;
  const { current, ...rest } = store.queueStatus();
  assert.deepEqual(rest, { paused: false, pending: 0, medianDurationMs: { m1: 300, m2: 40 } });
  assert.equal(current!.jobId, task.jobId);
  assert.equal(current!.provider, "ollama");
  assert.equal(current!.model, "demande");
  assert.ok(!Number.isNaN(Date.parse(current!.startedAt)));
  store.queue.track(task.jobId, new AbortController(), "modele-resolu");
  assert.equal(store.queueStatus().current!.model, "modele-resolu");
  store.queue.complete(task.jobId, {
    data: proposal, raw: "", provider: "ollama", model: "m2", profileId: "fiche", profileVersion: "3", durationMs: 60,
  });
  assert.equal(store.queueStatus().current, null);
  assert.equal(store.queueStatus().medianDurationMs.m2, 50);
  store.close();
});

// Schéma de la première version du service, avant l'interface de relecture.
const OLD_SCHEMA = `
CREATE TABLE documents (id INTEGER PRIMARY KEY, profile_id TEXT NOT NULL, profile_version TEXT NOT NULL,
  provider TEXT NOT NULL, model TEXT, author TEXT NOT NULL, created_at TEXT NOT NULL);
CREATE TABLE pages (id INTEGER PRIMARY KEY, document_id INTEGER NOT NULL REFERENCES documents(id),
  page_index INTEGER NOT NULL, name TEXT NOT NULL, sha256 TEXT NOT NULL, mime TEXT NOT NULL, source_url TEXT,
  UNIQUE (document_id, page_index));
CREATE INDEX pages_sha256 ON pages (sha256);
CREATE TABLE jobs (id INTEGER PRIMARY KEY, page_id INTEGER NOT NULL UNIQUE REFERENCES pages(id),
  state TEXT NOT NULL CHECK (state IN ('pending', 'running', 'done', 'error', 'cancelled')),
  attempts INTEGER NOT NULL DEFAULT 0);
CREATE INDEX jobs_state ON jobs (state, id);
CREATE TABLE job_errors (id INTEGER PRIMARY KEY, job_id INTEGER NOT NULL REFERENCES jobs(id),
  code TEXT NOT NULL, message TEXT NOT NULL, raw TEXT, at TEXT NOT NULL);
CREATE INDEX job_errors_job ON job_errors (job_id);
CREATE TABLE extractions (job_id INTEGER PRIMARY KEY REFERENCES jobs(id), data TEXT NOT NULL, raw TEXT NOT NULL,
  provider TEXT NOT NULL, model TEXT NOT NULL, profile_id TEXT NOT NULL, profile_version TEXT NOT NULL,
  duration_ms INTEGER NOT NULL, created_at TEXT NOT NULL);
CREATE TRIGGER extractions_no_update BEFORE UPDATE ON extractions
  BEGIN SELECT RAISE(ABORT, 'proposition immuable'); END;
CREATE TRIGGER extractions_no_delete BEFORE DELETE ON extractions
  BEGIN SELECT RAISE(ABORT, 'proposition immuable'); END;
CREATE TABLE reviews (id INTEGER PRIMARY KEY, job_id INTEGER NOT NULL REFERENCES extractions(job_id),
  data TEXT NOT NULL, author TEXT NOT NULL, created_at TEXT NOT NULL);
CREATE INDEX reviews_job ON reviews (job_id);
`;

test("une base de l'ancien schéma s'ouvre : colonnes ajoutées une fois, données gardées", () => {
  mkdirSync(dataDir);
  const old = new DatabaseSync(join(dataDir, "vision.sqlite"));
  old.exec("PRAGMA journal_mode = WAL");
  old.exec(OLD_SCHEMA);
  old.exec(`
    INSERT INTO documents VALUES (1, 'fiche', '3', 'ollama', NULL, 'local', '2026-01-02T03:04:05.000Z');
    INSERT INTO pages VALUES (1, 1, 0, 'ancienne-1.jpg', '${sha("x")}', 'image/jpeg', NULL);
    INSERT INTO pages VALUES (2, 1, 1, 'ancienne-2.jpg', '${sha("y")}', 'image/jpeg', NULL);
    INSERT INTO jobs VALUES (1, 1, 'done', 1);
    INSERT INTO jobs VALUES (2, 2, 'pending', 0);
    INSERT INTO extractions VALUES (1, '${JSON.stringify(proposal)}', 'brut', 'ollama', 'ancien-modele', 'fiche', '3', 77,
      '2026-01-02T03:05:00.000Z');
    INSERT INTO reviews VALUES (1, 1, '${JSON.stringify(proposal)}', 'bob', '2026-01-02T04:00:00.000Z');
  `);
  old.close();

  for (let pass = 0; pass < 2; pass++) {
    const store = openStore(dataDir, { profiles });
    const [done, pending] = store.listJobs();
    assert.equal(done!.createdAt, "2026-01-02T03:04:05.000Z");
    assert.equal(done!.documentName, "ancienne-1.jpg");
    assert.equal(done!.usedModel, "ancien-modele");
    assert.equal(done!.durationMs, 77);
    assert.equal(done!.reviews, 1);
    assert.equal(pending!.state, "pending");
    assert.deepEqual(store.getJob(1)!.extraction!.data, proposal);
    assert.deepEqual(store.queueStatus(), {
      paused: false, current: null, pending: 1 + pass, medianDurationMs: { "ancien-modele": 77 },
    });
    assert.equal(store.listDocuments().documents.at(-1)!.name, "ancienne-1.jpg");
    assert.equal(store.addPages(1, doc(["x"]).pages)!.jobIds[0], 1, "empreinte déjà connue du document");
    if (pass === 0) {
      const added = store.submit(doc(["z"], { name: "Nouveau" })).jobIds[0]!;
      assert.equal(store.getJob(added)!.documentName, "Nouveau");
    }
    store.close();
  }
  const db = new DatabaseSync(join(dataDir, "vision.sqlite"));
  const columns = (table: string) => db.prepare(`PRAGMA table_info(${table})`).all().map((row) => row.name);
  assert.deepEqual(columns("documents").filter((name) => name === "name" || name === "reference"), ["name", "reference"]);
  assert.equal(columns("jobs").filter((name) => name === "created_at").length, 1);
  db.close();
});
