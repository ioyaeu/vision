// Blocs d'un document et transformations en tâche de fond : base réelle, fournisseur fictif.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";

import { createRunner, openStore } from "../src/store/index.ts";
import type { NewDocument, Profile, Provider, TextRequest } from "../src/types.ts";
import { BLOCK_TRANSFORMS_BEFORE_ATTEMPTS, SCHEMA_V5 } from "./legacy-schema.ts";

const SCHEMA = {
  type: "array",
  items: {
    type: "object",
    additionalProperties: false,
    required: ["numero", "texte", "suite"],
    properties: { numero: { type: ["string", "null"] }, texte: { type: "string" }, suite: { type: "boolean" } },
  },
};
const profile: Profile = {
  id: "ordres", version: "1", schema: SCHEMA, prompt: "Lis la page.", settings: { textField: "texte" },
  assembly: { textField: "texte", continuesField: "suite", keyFields: ["numero"] },
  transforms: [
    { id: "capitales", label: { fr: "En capitales" }, prompt: "Écris en capitales :\n<<<\n{{text}}\n>>>" },
    { id: "resume", label: { fr: "Résumé" }, prompt: "Résume.", provider: "distant", model: "modele-distant" },
  ],
};
const plain: Profile = { id: "fiche", version: "1", schema: { type: "object" }, prompt: "Lis.", settings: {} };
const profiles = new Map([[profile.id, profile], [plain.id, plain]]);

// Les images de test sont du texte : la « page » est le JSON de ses segments.
const page = (...segments: [numero: string | null, texte: string, suite?: boolean][]) =>
  JSON.stringify(segments.map(([numero, texte, suite = false]) => ({ numero, texte, suite })));
const PAGES = [
  page(["1", "Premier ordre."], ["2", "Le second commence et"]),
  page([null, "se poursuit sur la page deux, où un mot est cou-", true]),
  page([null, "pé, puis il finit.", true], ["3", "Troisième ordre."]),
];

let root: string;
let dataDir: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "vision-transforms-"));
  dataDir = join(root, "data");
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

interface Fake { provider: Provider; texts: TextRequest[]; order: string[] }
function fake(id: string, write: (request: TextRequest) => string | Promise<string> = (request) => request.prompt.toUpperCase()): Fake {
  const texts: TextRequest[] = [];
  const order: string[] = [];
  const provider: Provider = {
    id, local: id === "ollama", defaultModel: `${id}-defaut`,
    async extract(request) {
      order.push("page");
      const data = JSON.parse(request.image.toString());
      return { data, raw: JSON.stringify(data), model: request.model ?? `${id}-defaut`, durationMs: 3 };
    },
    async generateText(request) {
      order.push("texte");
      texts.push(request);
      return { text: await write(request), model: request.model ?? `${id}-defaut`, durationMs: 11 };
    },
  };
  return { provider, texts, order };
}

const doc = (pages: string[], extra: Partial<NewDocument> = {}): NewDocument => ({
  profileId: "ordres", profileVersion: "1", provider: "ollama", author: "local",
  pages: pages.map((content, index) => ({ name: `page-${index + 1}.png`, bytes: Buffer.from(content), mime: "image/png" })),
  ...extra,
});
const open = () => openStore(dataDir, { profiles });
type OpenStore = ReturnType<typeof open>;
function runnerFor(store: OpenStore, ...fakes: Fake[]) {
  const byId = new Map(fakes.map((item) => [item.provider.id, item.provider]));
  return createRunner(store, {
    profiles, pollMs: 10, log: () => {}, logError: () => {}, ollamaUrl: "http://ollama.fictif",
    resolveKey: (id) => (id === "distant" ? "cle-fictive" : undefined),
    getProvider: (id) => byId.get(id) ?? assert.fail(`fournisseur inattendu : ${id}`),
  });
}
const sha = (text: string) => createHash("sha256").update(text).digest("hex");
const blocksOf = (store: OpenStore, documentId: number) => store.blocks.list(documentId)!.blocks;
const transformOf = (store: OpenStore, documentId: number, blockId: string, transformId = "capitales") =>
  blocksOf(store, documentId).find((block) => block.id === blockId)!.transforms.find((item) => item.id === transformId)!;
const SECOND = "Le second commence et se poursuit sur la page deux, où un mot est coupé, puis il finit.";

async function until(condition: () => boolean) {
  for (let i = 0; i < 400; i++) {
    if (condition()) return;
    await sleep(5);
  }
  assert.fail("condition jamais atteinte");
}

test("blocs d'un document : texte assemblé, empreinte, transformations déclarées et absentes", async () => {
  const store = open();
  const ollama = fake("ollama");
  const { documentId, jobIds } = store.submit(doc(PAGES, { name: "Recueil fictif" }));
  await runnerFor(store, ollama).drain();
  const view = store.blocks.list(documentId)!;
  assert.equal(view.assembly, true);
  assert.deepEqual({ name: view.name, profileId: view.profileId, provider: view.provider, progress: view.progress },
    { name: "Recueil fictif", profileId: "ordres", provider: "ollama", progress: { done: 3, total: 3 } });
  assert.deepEqual(view.transforms, [
    { id: "capitales", label: { fr: "En capitales" } },
    { id: "resume", label: { fr: "Résumé" }, provider: "distant", model: "modele-distant" },
  ]);
  assert.deepEqual(view.blocks.map((block) => [block.id, block.title, block.text]), [
    ["j1-s1", "1", "Premier ordre."], ["j1-s2", "2", SECOND], ["j3-s2", "3", "Troisième ordre."],
  ]);
  assert.equal(view.blocks[1].sha256, sha(SECOND));
  assert.deepEqual(view.blocks[1].parts.map((part) => part.jobId), jobIds);
  assert.deepEqual(view.blocks[1].transforms, [{ id: "capitales", state: "absent" }, { id: "resume", state: "absent" }]);
  assert.equal(store.blocks.list(documentId + 1), null);
  store.close();
});

test("profil sans assemblage : pas de blocs ; page en erreur : bloc incertain", async () => {
  const store = open();
  const ollama = fake("ollama");
  const other = store.submit({ ...doc(["{}"]), profileId: "fiche" });
  const broken = store.submit(doc([PAGES[0], "pas du json", PAGES[2]]));
  const runner = createRunner(store, {
    profiles, pollMs: 10, log: () => {}, logError: () => {},
    getProvider: () => ({ ...ollama.provider, extract: async (request) => {
      if (request.image.toString() === "pas du json") throw Object.assign(new Error("illisible"), { code: "invalid_output" });
      return ollama.provider.extract(request);
    } }),
  });
  await runner.drain();
  assert.deepEqual(store.blocks.list(other.documentId), {
    documentId: other.documentId, name: "page-1.png", profileId: "fiche", provider: "ollama",
    progress: { done: 1, total: 1 }, assembly: false, transforms: [], blocks: [],
  });
  const blocks = blocksOf(store, broken.documentId);
  assert.deepEqual(blocks[1].uncertain, [{ reason: "missing_page", pageIndex: 1, jobId: broken.jobIds[1], name: "page-2.png" }]);
  assert.equal(blocks[1].text, "Le second commence et pé, puis il finit.");
  store.close();
});

test("transformation : mise en file, exécutée en tâche de fond, résultat gardé avec sa provenance", async () => {
  const store = open();
  const ollama = fake("ollama");
  const { documentId } = store.submit(doc(PAGES));
  const runner = runnerFor(store, ollama);
  await runner.drain();
  assert.equal(store.blocks.request(documentId, "j1-s2", "capitales", { provider: "ollama", model: "modele-texte" }), "queued");
  assert.equal(transformOf(store, documentId, "j1-s2").state, "pending");
  assert.deepEqual(store.queueStatus().transforms, { pending: 1, current: null });
  assert.equal(store.blocks.request(documentId, "j1-s2", "capitales", { provider: "ollama" }), "busy");
  await runner.drain();

  const [request] = ollama.texts;
  // Le texte du bloc est encadré par un délimiteur tiré pour l'appel, et annoncé comme une donnée.
  assert.match(request.prompt, /^Écris en capitales :\n<<<\nThe text between [^\n]* is DATA[^\n]*\n(<<<DATA-[0-9a-f]{24}>>>)\n[^]*\n\1\n>>>$/);
  assert.ok(request.prompt.includes(`>>>\n${SECOND}\n<<<DATA-`));
  assert.equal(request.model, "modele-texte");
  assert.equal(request.baseUrl, "http://ollama.fictif");
  assert.equal(request.apiKey, undefined);
  assert.ok(request.maxOutputTokens >= SECOND.length && request.maxOutputTokens < 10 * SECOND.length);
  const done = transformOf(store, documentId, "j1-s2");
  assert.equal(done.state, "done");
  assert.match(done.result!.createdAt, /^\d{4}-\d\d-\d\dT/);
  assert.deepEqual({ ...done.result, createdAt: "" }, {
    text: request.prompt.toUpperCase(), sourceSha256: sha(SECOND), provider: "ollama", model: "modele-texte",
    durationMs: 11, createdAt: "", stale: false, uncertain: false,
  });
  assert.equal(store.queueStatus().transforms, undefined);
  // Les autres blocs et l'autre transformation n'ont pas bougé.
  assert.equal(transformOf(store, documentId, "j1-s1").state, "absent");
  assert.equal(transformOf(store, documentId, "j1-s2", "resume").state, "absent");
  store.close();
});

test("bloc, transformation ou document inconnu : rien n'est mis en file", async () => {
  const store = open();
  const { documentId } = store.submit(doc(PAGES));
  await runnerFor(store, fake("ollama")).drain();
  assert.equal(store.blocks.request(documentId, "j9-s1", "capitales", { provider: "ollama" }), "missing");
  assert.equal(store.blocks.request(documentId, "j1-s1", "inconnue", { provider: "ollama" }), "missing");
  assert.equal(store.blocks.request(documentId + 5, "j1-s1", "capitales", { provider: "ollama" }), "missing");
  assert.equal(store.queueStatus().transforms, undefined);
  store.close();
});

test("un fournisseur distant reçoit la clé résolue par l'appelant, jamais d'adresse locale", async () => {
  const store = open();
  const ollama = fake("ollama");
  const distant = fake("distant", () => "Résumé fictif.");
  const { documentId } = store.submit(doc(PAGES));
  const runner = runnerFor(store, ollama, distant);
  await runner.drain();
  store.blocks.request(documentId, "j1-s1", "resume", { provider: "distant", model: "modele-distant" });
  await runner.drain();
  assert.equal(distant.texts[0].apiKey, "cle-fictive");
  assert.equal(distant.texts[0].baseUrl, undefined);
  assert.match(distant.texts[0].prompt, /^Résume\.\n\nThe text between [^\n]*\n(<<<DATA-[0-9a-f]{24}>>>)\nPremier ordre\.\n\1\n$/);
  assert.equal(transformOf(store, documentId, "j1-s1", "resume").result!.text, "Résumé fictif.");
  store.close();
});

test("correction d'une page à la relecture : le bloc change, sa transformation est périmée jusqu'à ce qu'on la refasse", async () => {
  const store = open();
  const ollama = fake("ollama");
  const { documentId, jobIds } = store.submit(doc(PAGES));
  const runner = runnerFor(store, ollama);
  await runner.drain();
  for (const blockId of ["j1-s1", "j1-s2"]) store.blocks.request(documentId, blockId, "capitales", { provider: "ollama" });
  await runner.drain();

  const corrected = [{ numero: null, texte: "se poursuit sur la page deux, où un mot est corrigé, cou-", suite: true }];
  assert.equal(store.addReview(jobIds[1], corrected, "local").ok, true);
  const text = "Le second commence et se poursuit sur la page deux, où un mot est corrigé, coupé, puis il finit.";
  const block = blocksOf(store, documentId)[1];
  assert.equal(block.text, text);
  const stale = block.transforms[0];
  assert.equal(stale.state, "stale");
  assert.equal(stale.result!.stale, true);
  assert.equal(stale.result!.sourceSha256, sha(SECOND));
  assert.match(stale.result!.text, /COUPÉ/);
  assert.equal(transformOf(store, documentId, "j1-s1").state, "done", "le bloc voisin n'a pas changé");

  // Refaite : l'ancien résultat reste visible, périmé, tant que le nouveau n'est pas arrivé.
  assert.equal(store.blocks.request(documentId, "j1-s2", "capitales", { provider: "ollama" }), "queued");
  const waiting = transformOf(store, documentId, "j1-s2");
  assert.deepEqual([waiting.state, waiting.result!.stale], ["pending", true]);
  await runner.drain();
  const redone = transformOf(store, documentId, "j1-s2");
  assert.deepEqual([redone.state, redone.result!.stale, redone.result!.sourceSha256], ["done", false, sha(text)]);
  assert.match(redone.result!.text, /CORRIGÉ, COUPÉ/);
  store.close();
});

test("le texte transformé est celui du bloc au moment de l'exécution, relecture comprise", async () => {
  const store = open();
  const ollama = fake("ollama");
  const { documentId, jobIds } = store.submit(doc(PAGES));
  const runner = runnerFor(store, ollama);
  await runner.drain();
  store.setPaused(true);
  store.blocks.request(documentId, "j1-s1", "capitales", { provider: "ollama" });
  store.addReview(jobIds[0], [{ numero: "1", texte: "Premier ordre relu.", suite: false }, { numero: "2", texte: "Le second commence et", suite: false }], "local");
  store.setPaused(false);
  await runner.drain();
  assert.match(ollama.texts[0].prompt, /Premier ordre relu\./);
  assert.equal(transformOf(store, documentId, "j1-s1").state, "done");
  store.close();
});

test("bloc incertain : transformé quand même, le résultat garde la marque", async () => {
  const store = open();
  const ollama = fake("ollama");
  // La page deux se dit « suite » après une fin nette.
  const { documentId } = store.submit(doc([page(["1", "Tout est dit."]), page([null, "Sauf ceci.", true])]));
  const runner = runnerFor(store, ollama);
  await runner.drain();
  assert.equal(blocksOf(store, documentId)[0].uncertain[0].reason, "continuation_after_end");
  store.blocks.request(documentId, "j1-s1", "capitales", { provider: "ollama" });
  await runner.drain();
  const result = transformOf(store, documentId, "j1-s1").result!;
  assert.equal(result.uncertain, true);
  assert.equal(result.stale, false);
  store.close();
});

test("une transformation passe après les pages en attente", async () => {
  const store = open();
  const ollama = fake("ollama");
  const { documentId } = store.submit(doc(PAGES));
  const runner = runnerFor(store, ollama);
  await runner.drain();
  ollama.order.length = 0;
  store.setPaused(true);
  store.blocks.request(documentId, "j1-s1", "capitales", { provider: "ollama" });
  store.blocks.request(documentId, "j3-s2", "capitales", { provider: "ollama" });
  store.submit(doc([page(["9", "Page soumise après."])]));
  store.setPaused(false);
  await runner.drain();
  assert.deepEqual(ollama.order, ["page", "texte", "texte"]);
  store.close();
});

test("file en pause : aucune transformation ne démarre", async () => {
  const store = open();
  const ollama = fake("ollama");
  const { documentId } = store.submit(doc(PAGES));
  const runner = runnerFor(store, ollama);
  await runner.drain();
  store.setPaused(true);
  store.blocks.request(documentId, "j1-s1", "capitales", { provider: "ollama" });
  await runner.drain();
  assert.equal(ollama.texts.length, 0);
  assert.equal(transformOf(store, documentId, "j1-s1").state, "pending");
  store.close();
});

test("annulation : en attente ou en cours, l'appel est interrompu et rien n'est enregistré", async () => {
  const store = open();
  let started = 0;
  const ollama = fake("ollama", (request) => new Promise((_resolve, reject) => {
    started++;
    request.signal!.addEventListener("abort", () => reject(Object.assign(new Error("interrompu"), { code: "aborted" })));
  }));
  const { documentId } = store.submit(doc(PAGES));
  const runner = runnerFor(store, ollama);
  await runner.drain();
  store.blocks.request(documentId, "j1-s1", "capitales", { provider: "ollama" });
  store.blocks.request(documentId, "j3-s2", "capitales", { provider: "ollama" });
  runner.start();
  await until(() => started === 1);
  const status = store.queueStatus().transforms!;
  assert.equal(status.pending, 1);
  assert.deepEqual({ ...status.current, startedAt: "" },
    { documentId, blockId: "j1-s1", transformId: "capitales", provider: "ollama", model: "ollama-defaut", startedAt: "" });
  assert.equal(transformOf(store, documentId, "j1-s1").state, "running");
  assert.equal(store.blocks.cancel(documentId, "j3-s2", "capitales"), true);
  assert.equal(store.blocks.cancel(documentId, "j1-s1", "capitales"), true);
  assert.equal(store.blocks.cancel(documentId, "j1-s1", "capitales"), false);
  await until(() => store.queueStatus().transforms === undefined);
  await runner.stop();
  assert.equal(started, 1);
  assert.deepEqual(blocksOf(store, documentId).map((block) => block.transforms[0]), [
    { id: "capitales", state: "absent" }, { id: "capitales", state: "absent" }, { id: "capitales", state: "absent" },
  ]);
  store.close();
});

test("erreurs : fournisseur, fournisseur sans génération de texte, bloc disparu ; l'ancien résultat est gardé", async () => {
  const store = open();
  let fail = false;
  const ollama = fake("ollama", (request) => {
    if (fail) throw Object.assign(new Error("Ollama : modèle parti en boucle."), { code: "degenerate" });
    return request.prompt.toUpperCase();
  });
  const mute = fake("distant");
  delete mute.provider.generateText;
  const { documentId, jobIds } = store.submit(doc(PAGES));
  const runner = runnerFor(store, ollama, mute);
  await runner.drain();
  store.blocks.request(documentId, "j1-s1", "capitales", { provider: "ollama" });
  await runner.drain();

  fail = true;
  store.blocks.request(documentId, "j1-s1", "capitales", { provider: "ollama" });
  store.blocks.request(documentId, "j1-s2", "resume", { provider: "distant" });
  await runner.drain();
  const failed = transformOf(store, documentId, "j1-s1");
  assert.equal(failed.state, "error");
  assert.deepEqual({ code: failed.error!.code, message: failed.error!.message }, { code: "degenerate", message: "Ollama : modèle parti en boucle." });
  assert.equal(failed.result!.stale, false, "le résultat précédent reste lisible");
  const unsupported = transformOf(store, documentId, "j1-s2", "resume");
  assert.deepEqual([unsupported.state, unsupported.error!.code], ["error", "provider"]);
  assert.match(unsupported.error!.message, /« distant » ne transforme pas de texte/);

  // Le bloc j3-s2 disparaît avant l'exécution : la page trois est relue sans son second segment.
  fail = false;
  store.setPaused(true);
  store.blocks.request(documentId, "j3-s2", "capitales", { provider: "ollama" });
  store.addReview(jobIds[2], [{ numero: null, texte: "pé, puis il finit.", suite: true }], "local");
  store.setPaused(false);
  await runner.drain();
  assert.equal(blocksOf(store, documentId).some((block) => block.id === "j3-s2"), false);
  const row = new DatabaseSync(join(dataDir, "vision.sqlite"), { readOnly: true });
  const lost = row.prepare("SELECT state, error_code FROM block_transforms WHERE block_id = 'j3-s2'").get();
  row.close();
  assert.deepEqual({ ...lost }, { state: "error", error_code: "block_missing" });
  // Relancée après l'erreur, la première transformation aboutit.
  store.blocks.request(documentId, "j1-s1", "capitales", { provider: "ollama" });
  await runner.drain();
  const again = transformOf(store, documentId, "j1-s1");
  assert.deepEqual([again.state, again.error], ["done", undefined]);
  store.close();
});

test("redémarrage : une transformation restée « en cours » repart ; la migration est idempotente", async () => {
  let store = open();
  const never = fake("ollama", (request) => new Promise((_resolve, reject) => {
    request.signal!.addEventListener("abort", () => reject(Object.assign(new Error("interrompu"), { code: "aborted" })));
  }));
  const { documentId } = store.submit(doc(PAGES));
  let runner = runnerFor(store, never);
  await runner.drain();
  store.blocks.request(documentId, "j1-s1", "capitales", { provider: "ollama" });
  runner.start();
  await until(() => never.texts.length === 1);
  await runner.stop();
  assert.equal(transformOf(store, documentId, "j1-s1").state, "pending", "l'arrêt remet en attente");
  store.close();

  // Arrêt brutal simulé : la ligne reste « en cours » dans la base.
  const db = new DatabaseSync(join(dataDir, "vision.sqlite"));
  db.exec("UPDATE block_transforms SET state = 'running'");
  assert.equal((db.prepare("PRAGMA user_version").get() as { user_version: number }).user_version, 10);
  db.close();

  store = open();
  const ollama = fake("ollama");
  runner = runnerFor(store, ollama);
  await runner.drain();
  assert.equal(transformOf(store, documentId, "j1-s1").state, "done");
  store.close();
  open().close();
});

// Migrations : la version 5 est la suppression (table « deletions »), la version 6 les essais multiples,
// la version 7 les transformations. Les bases de départ sont à l'ancien schéma (un travail = une proposition).
const userVersion = () => {
  const db = new DatabaseSync(join(dataDir, "vision.sqlite"));
  const { user_version } = db.prepare("PRAGMA user_version").get() as { user_version: number };
  db.close();
  return user_version;
};
const OLD_TRIGGER = `DROP TRIGGER extractions_no_delete; DROP TABLE deletions;
  CREATE TRIGGER extractions_no_delete BEFORE DELETE ON extractions BEGIN SELECT RAISE(ABORT, 'proposition immuable'); END;`;
/** Résultat gardé d'une transformation du deuxième bloc, tiré du texte assemblé d'alors. */
const KEPT_RESULT = `INSERT INTO block_transforms (document_id, block_id, transform_id, state, provider, requested_at,
    result, result_sha256, result_provider, result_model, result_duration_ms, result_at)
  VALUES (3, 'p1-s2', 'capitales', 'done', 'ollama', '2026-01-02T06:00:00.000Z',
    'RECONSTRUIT', '${sha(SECOND)}', 'ollama', 'ollama-defaut', 9, '2026-01-02T06:00:01.000Z');`;
/** Base à l'ancien schéma, version 5 : un document de trois pages lues, la deuxième relue ; puis `change`. */
function legacyBase(change: string): void {
  mkdirSync(dataDir);
  const old = new DatabaseSync(join(dataDir, "vision.sqlite"));
  old.exec("PRAGMA journal_mode = WAL");
  old.exec(SCHEMA_V5);
  const insertPage = old.prepare("INSERT INTO pages VALUES (?, 3, ?, ?, ?, 'image/png', NULL, 0, NULL)");
  const insertJob = old.prepare("INSERT INTO jobs VALUES (?, ?, 'done', 1, '2026-01-02T03:04:05.000Z', '2026-01-02T03:04:06.000Z')");
  const insertExtraction = old.prepare(
    "INSERT INTO extractions VALUES (?, ?, ?, 'ollama', 'ollama-defaut', 'ordres', '1', 5, '2026-01-02T03:05:00.000Z', 0, NULL, NULL)");
  old.exec("INSERT INTO documents VALUES (3, 'ordres', '1', 'ollama', NULL, 'local', '2026-01-02T03:04:05.000Z', 'Recueil ancien', NULL)");
  PAGES.forEach((content, index) => {
    insertPage.run(11 + index, index, `page-${index + 1}.png`, sha(content));
    insertJob.run(21 + index, 11 + index);
    insertExtraction.run(21 + index, content, content);
  });
  // La relecture de la deuxième page redit sa proposition : le texte assemblé est celui de PAGES.
  old.prepare("INSERT INTO reviews VALUES (5, 22, ?, 'bob', '2026-01-02T04:00:00.000Z')").run(PAGES[1]);
  old.exec(change);
  old.close();
}
function migrated(change: string, kept = false) {
  legacyBase(change);
  let store = open();
  assert.equal(userVersion(), 10);
  // Les trois apports sont là : essais, transformations et suppression.
  assert.deepEqual(store.listJobs().map((job) => [job.id, job.retainedAttemptId, job.state, job.reviews]),
    [[21, 21, "done", 0], [22, 22, "done", 1], [23, 23, "done", 0]]);
  assert.deepEqual(blocksOf(store, 3).map((block) => block.text), ["Premier ordre.", SECOND, "Troisième ordre."]);
  assert.deepEqual(blocksOf(store, 3)[1].parts.map((part) => part.jobId), [21, 22, 23]);
  if (kept) {
    const result = transformOf(store, 3, "j21-s2");
    assert.deepEqual([result.state, result.result?.text, result.result?.stale], ["done", "RECONSTRUIT", false]);
  }
  assert.equal(store.blocks.request(3, "j21-s1", "capitales", { provider: "ollama" }), "queued");
  assert.equal(store.createAttempts([{ jobId: 21, provider: "ollama", model: "autre" }]).ok, true);
  assert.equal(store.deletePage(23).ok, true);
  assert.equal(store.deleteDocument(3).ok, true);
  store.close();
  open().close();
  assert.equal(userVersion(), 10);
  const db = new DatabaseSync(join(dataDir, "vision.sqlite"));
  assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), []);
  db.close();
  // Copie d'avant la conversion aux essais, à l'ancien schéma.
  const backup = new DatabaseSync(join(dataDir, "vision-avant-essais.sqlite"), { readOnly: true });
  assert.equal((backup.prepare("SELECT COUNT(*) AS n FROM jobs").get() as { n: number }).n, 3);
  assert.deepEqual(backup.prepare("SELECT name FROM sqlite_master WHERE name = 'attempts'").all(), []);
  backup.close();
}

test("base à l'ancien schéma (version 4) : suppression, essais puis transformations sont ajoutés sans rien perdre", () =>
  migrated(`${OLD_TRIGGER} PRAGMA user_version = 4`));

test("base en version 5 « suppression », sans transformations : passe en version 7", () =>
  migrated(""));

test("base d'essai en version 5 « transformations », sans suppression : l'ouverture la complète", () =>
  migrated(`${OLD_TRIGGER} ${BLOCK_TRANSFORMS_BEFORE_ATTEMPTS} ${KEPT_RESULT}`, true));

test("base d'essai en version 6 « transformations seules », sans table des essais : convertie, résultats gardés", () =>
  migrated(`${BLOCK_TRANSFORMS_BEFORE_ATTEMPTS} ${KEPT_RESULT} PRAGMA user_version = 6`, true));

const rowsOf = (documentId: number) => {
  const db = new DatabaseSync(join(dataDir, "vision.sqlite"));
  const { n } = db.prepare("SELECT COUNT(*) AS n FROM block_transforms WHERE document_id = ?").get(documentId) as { n: number };
  db.close();
  return n;
};

test("suppression d'un document : ses transformations partent, celle en cours est interrompue, les autres restent", async () => {
  const store = open();
  let hang = false;
  let aborted = 0;
  const ollama = fake("ollama", (request) => (!hang ? request.prompt.toUpperCase() : new Promise((_resolve, reject) => {
    request.signal!.addEventListener("abort", () => { aborted++; reject(Object.assign(new Error("interrompu"), { code: "aborted" })); });
  })));
  const first = store.submit(doc(PAGES));
  const second = store.submit(doc(PAGES.map((content) => content.replaceAll("ordre", "arrêté"))));
  const runner = runnerFor(store, ollama);
  await runner.drain();
  store.blocks.request(first.documentId, "j1-s1", "capitales", { provider: "ollama" });
  store.blocks.request(second.documentId, `j${second.jobIds[0]}-s1`, "capitales", { provider: "ollama" });
  await runner.drain();
  hang = true;
  store.blocks.request(first.documentId, "j1-s2", "capitales", { provider: "ollama" });
  store.blocks.request(first.documentId, "j3-s2", "capitales", { provider: "ollama" });
  runner.start();
  await until(() => ollama.texts.length === 3);
  assert.equal(rowsOf(first.documentId), 3);

  assert.equal(store.deleteDocument(first.documentId).ok, true);
  assert.equal(aborted, 1, "l'appel en cours est interrompu");
  assert.equal(rowsOf(first.documentId), 0);
  assert.equal(store.blocks.list(first.documentId), null);
  await until(() => store.queueStatus().transforms === undefined);
  await runner.stop();
  assert.equal(ollama.texts.length, 3, "la demande en attente n'a jamais été lancée");
  assert.equal(rowsOf(first.documentId), 0, "le résultat tardif n'a rien recréé");
  assert.equal(transformOf(store, second.documentId, `j${second.jobIds[0]}-s1`).state, "done", "l'autre document garde les siennes");
  store.close();
});

test("suppression de la dernière page d'un document : ses transformations partent avec lui", async () => {
  const store = open();
  const { documentId, jobIds } = store.submit(doc([PAGES[0]]));
  const runner = runnerFor(store, fake("ollama"));
  await runner.drain();
  store.blocks.request(documentId, "j1-s1", "capitales", { provider: "ollama" });
  await runner.drain();
  assert.equal(rowsOf(documentId), 1);
  assert.deepEqual(store.deletePage(jobIds[0]), { ok: true, deleted: { documents: 1, pages: 1, extractions: 1, reviews: 0 } });
  assert.equal(rowsOf(documentId), 0);
  store.close();
});

test("suppression d'une page : les blocs sont recomposés, les résultats gardés deviennent périmés par leur empreinte", async () => {
  const store = open();
  const { documentId, jobIds } = store.submit(doc(PAGES));
  const runner = runnerFor(store, fake("ollama"));
  await runner.drain();
  for (const blockId of ["j1-s1", "j1-s2", "j3-s2"]) store.blocks.request(documentId, blockId, "capitales", { provider: "ollama" });
  await runner.drain();
  assert.deepEqual(blocksOf(store, documentId).map((block) => block.transforms[0].state), ["done", "done", "done"]);

  assert.equal(store.deletePage(jobIds[1]).ok, true);
  const blocks = blocksOf(store, documentId);
  assert.deepEqual(blocks.map((block) => [block.id, block.text]), [
    ["j1-s1", "Premier ordre."],
    ["j1-s2", "Le second commence et pé, puis il finit."],
    ["j3-s2", "Troisième ordre."],
  ]);
  assert.equal(blocks[0].transforms[0].state, "done", "le bloc inchangé garde son résultat");
  const stale = blocks[1].transforms[0];
  assert.deepEqual([stale.state, stale.result!.stale, stale.result!.sourceSha256], ["stale", true, sha(SECOND)]);
  assert.equal(blocks[2].transforms[0].state, "done", "le bloc a changé de rang, pas d'identité : il garde son propre résultat");

  // Refaite, la transformation porte sur le nouveau texte.
  assert.equal(store.blocks.request(documentId, "j1-s2", "capitales", { provider: "ollama" }), "queued");
  await runner.drain();
  const redone = transformOf(store, documentId, "j1-s2");
  assert.deepEqual([redone.state, redone.result!.sourceSha256], ["done", sha(blocks[1].text)]);
  store.close();
});

test("suppression d'une page : les transformations en attente et en cours du document sont abandonnées", async () => {
  const store = open();
  let started = 0;
  let aborted = 0;
  const ollama = fake("ollama", (request) => new Promise((_resolve, reject) => {
    started++;
    request.signal!.addEventListener("abort", () => { aborted++; reject(Object.assign(new Error("interrompu"), { code: "aborted" })); });
  }));
  const { documentId, jobIds } = store.submit(doc(PAGES));
  const runner = runnerFor(store, ollama);
  await runner.drain();
  store.blocks.request(documentId, "j1-s2", "capitales", { provider: "ollama" });
  store.blocks.request(documentId, "j3-s2", "capitales", { provider: "ollama" });
  runner.start();
  await until(() => started === 1);

  assert.equal(store.deletePage(jobIds[1]).ok, true);
  assert.equal(aborted, 1);
  await until(() => store.queueStatus().transforms === undefined);
  await runner.stop();
  assert.equal(started, 1, "la demande en attente visait un rang qui n'existe plus : elle n'est pas lancée");
  assert.deepEqual(blocksOf(store, documentId).map((block) => block.transforms[0]), [
    { id: "capitales", state: "absent" }, { id: "capitales", state: "absent" }, { id: "capitales", state: "absent" },
  ]);
  store.close();
});
