import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";

import { createRunner, openStore } from "../src/store/index.ts";
import type { ExtractRequest, NewDocument, Profile, Provider } from "../src/types.ts";

const profile: Profile = {
  id: "fiche",
  version: "3",
  schema: {
    type: "object",
    additionalProperties: false,
    required: ["nom"],
    properties: { nom: { type: ["string", "null"] } },
  },
  prompt: "Lis la page. Page précédente : {{previous}}",
  settings: {},
};
const profiles = new Map([[profile.id, profile]]);

let root: string;
let dataDir: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "vision-jobs-"));
  dataDir = join(root, "data");
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

type Handler = (request: ExtractRequest, page: string) => unknown;

// Les images de test sont du texte : la « page » est leur contenu.
function fake(handler: Handler = (_request, page) => ({ nom: page }), id = "ollama") {
  const calls: (ExtractRequest & { page: string })[] = [];
  const provider: Provider = {
    id,
    local: id.startsWith("ollama"),
    defaultModel: "faux-modele",
    async extract(request) {
      const page = request.image.toString();
      calls.push({ ...request, page });
      const data = await handler(request, page);
      return { data, raw: JSON.stringify(data), model: request.model ?? "faux-modele", durationMs: 7 };
    },
  };
  return { provider, calls };
}

// Reste en cours jusqu'à l'interruption, comme un vrai fournisseur.
const untilAborted = (request: ExtractRequest) =>
  new Promise((_resolve, reject) => {
    request.signal!.addEventListener("abort", () =>
      reject(Object.assign(new Error("appel interrompu"), { code: "aborted" })),
    );
  });

function doc(pages: string[], extra: Partial<NewDocument> = {}): NewDocument {
  return {
    profileId: "fiche",
    profileVersion: "3",
    provider: "ollama",
    author: "local",
    pages: pages.map((p) => ({ name: `${p}.png`, bytes: Buffer.from(p), mime: "image/png" })),
    ...extra,
  };
}

const open = () => openStore(dataDir, { profiles });
const runnerFor = (store: ReturnType<typeof openStore>, provider: Provider, ollamaUrl?: string) =>
  createRunner(store, { profiles, getProvider: () => provider, ollamaUrl, pollMs: 10, log: () => {} });

async function until(condition: () => boolean) {
  for (let i = 0; i < 400; i++) {
    if (condition()) return;
    await sleep(5);
  }
  assert.fail("condition jamais atteinte");
}

test("traite les travaux dans l'ordre de soumission, une page à la fois", async () => {
  const store = open();
  let active = 0;
  let peak = 0;
  const { provider, calls } = fake(async (_request, page) => {
    peak = Math.max(peak, ++active);
    await sleep(5);
    active--;
    return { nom: page };
  });
  store.submit(doc(["a", "b"]));
  store.submit(doc(["c"]));
  const runner = runnerFor(store, provider);
  await Promise.all([runner.drain(), runner.drain()]);
  assert.deepEqual(calls.map((c) => c.page), ["a", "b", "c"]);
  assert.equal(peak, 1);
  assert.deepEqual(store.listJobs().map((j) => j.state), ["done", "done", "done"]);
  store.close();
});

test("enregistre la proposition avec sa provenance et normalise les vides", async () => {
  const store = open();
  const { provider, calls } = fake(() => ({ nom: "  " }));
  const id = store.submit(doc(["a"], { model: "petit-modele" })).jobIds[0]!;
  await runnerFor(store, provider, "http://autre-mac:11434").drain();

  const job = store.getJob(id)!;
  assert.equal(job.attempts, 1);
  const { createdAt, ...extraction } = job.extraction!;
  assert.ok(!Number.isNaN(Date.parse(createdAt)));
  assert.deepEqual(extraction, {
    data: { nom: null },
    raw: '{"nom":"  "}',
    provider: "ollama",
    model: "petit-modele",
    profileId: "fiche",
    profileVersion: "3",
    durationMs: 7,
    preparation: { rotation: 0, crop: null },
    context: { data: null, tail: null },
  });
  const call = calls[0]!;
  assert.equal(call.mime, "image/png");
  assert.equal(call.model, "petit-modele");
  assert.equal(call.baseUrl, "http://autre-mac:11434");
  assert.deepEqual(call.schema, profile.schema);
  assert.ok(call.timeoutMs > 5 * 60_000);
  assert.ok(call.signal instanceof AbortSignal);
  store.close();
});

test("réglages du profil appliqués au fournisseur prévu ; l'adresse Ollama ne part pas ailleurs", async () => {
  const tuned = { ...profile, settings: { provider: "ollama", model: "modele-du-profil", timeoutMs: 1234 } };
  const tunedProfiles = new Map([[tuned.id, tuned]]);
  const store = openStore(dataDir, { profiles: tunedProfiles });
  const local = fake();
  const remote = fake(undefined, "gemini");
  store.submit(doc(["a"]));
  store.submit(doc(["b"], { provider: "gemini" }));
  await createRunner(store, {
    profiles: tunedProfiles,
    getProvider: (id) => (id === "ollama" ? local.provider : remote.provider),
    ollamaUrl: "http://autre-mac:11434",
  }).drain();
  assert.equal(local.calls[0]!.model, "modele-du-profil");
  assert.equal(local.calls[0]!.timeoutMs, 1234);
  assert.equal(remote.calls[0]!.model, undefined);
  assert.equal(remote.calls[0]!.baseUrl, undefined);
  store.close();
});

test("tout fournisseur local reçoit l'adresse Ollama", async () => {
  const store = open();
  const { provider, calls } = fake(undefined, "ollama-ocr");
  store.submit(doc(["a"], { provider: "ollama-ocr" }));
  await runnerFor(store, provider, "http://autre-mac:11434").drain();
  assert.equal(calls[0]!.baseUrl, "http://autre-mac:11434");
  store.close();
});

test("la page suivante d'un document reçoit les données de la précédente", async () => {
  const store = open();
  const { provider, calls } = fake();
  store.submit(doc(["Alpha", "Bravo"]));
  store.submit(doc(["Charlie"]));
  await runnerFor(store, provider).drain();
  assert.doesNotMatch(calls[0]!.prompt, /Alpha/);
  assert.match(calls[1]!.prompt, /Alpha/);
  assert.doesNotMatch(calls[2]!.prompt, /Alpha|Bravo/);
  store.close();
});

test("après un arrêt brutal, le travail en cours repasse en attente sans relancer les terminés", async () => {
  const first = open();
  first.submit(doc(["a", "b", "c"]));
  const stuck = fake((request, page) => (page === "b" ? untilAborted(request) : { nom: page }));
  void runnerFor(first, stuck.provider).drain().catch(() => {});
  await until(() => stuck.calls.length === 2);
  first.close(); // le processus disparaît sans rien arrêter proprement

  const second = open();
  const { provider, calls } = fake();
  const runner = runnerFor(second, provider);
  assert.deepEqual(second.listJobs().map((j) => j.state), ["done", "pending", "pending"]);
  await runner.drain();
  assert.deepEqual(calls.map((c) => c.page), ["b", "c"]);
  assert.deepEqual(second.listJobs().map((j) => j.attempts), [1, 2, 1]);
  second.close();
});

test("annuler un travail en attente l'empêche d'être traité", async () => {
  const store = open();
  const [a, b] = store.submit(doc(["a", "b"])).jobIds as [number, number];
  assert.equal(store.cancel(b), true);
  assert.equal(store.cancel(b), false);
  assert.equal(store.cancel(999), false);
  const { provider, calls } = fake();
  await runnerFor(store, provider).drain();
  assert.deepEqual(calls.map((c) => c.page), ["a"]);
  assert.equal(store.getJob(b)!.state, "cancelled");
  assert.equal(store.cancel(a), false);
  store.close();
});

test("annuler un travail en cours interrompt l'appel et la file continue", async () => {
  const store = open();
  const [a, b] = store.submit(doc(["a", "b"])).jobIds as [number, number];
  const { provider, calls } = fake((request, page) => (page === "a" ? untilAborted(request) : { nom: page }));
  const draining = runnerFor(store, provider).drain();
  await until(() => calls.length === 1);
  assert.equal(store.getJob(a)!.state, "running");
  assert.equal(store.cancel(a), true);
  assert.equal(calls[0]!.signal!.aborted, true);
  await draining;
  const job = store.getJob(a)!;
  assert.equal(job.state, "cancelled");
  assert.deepEqual(job.errors, []);
  assert.equal(job.extraction, undefined);
  assert.equal(store.getJob(b)!.state, "done");
  store.close();
});

test("un résultat arrivé après l'annulation est ignoré", async () => {
  const store = open();
  const id = store.submit(doc(["a"])).jobIds[0]!;
  let release!: (value: unknown) => void;
  const { provider, calls } = fake(() => new Promise((resolve) => (release = resolve)));
  const draining = runnerFor(store, provider).drain();
  await until(() => calls.length === 1);
  store.cancel(id);
  release({ nom: "trop tard" });
  await draining;
  assert.equal(store.getJob(id)!.state, "cancelled");
  assert.equal(store.getJob(id)!.extraction, undefined);
  store.close();
});

test("une erreur du fournisseur est conservée ; la relance fait une nouvelle tentative", async () => {
  const store = open();
  const id = store.submit(doc(["a"])).jobIds[0]!;
  assert.equal(store.retry(id), false);
  let failures = 1;
  const { provider } = fake(() => {
    if (failures-- > 0) throw Object.assign(new Error("délai dépassé"), { code: "timeout", raw: "{\"nom" });
    return { nom: "ok" };
  });
  const runner = runnerFor(store, provider);
  await runner.drain();

  let job = store.getJob(id)!;
  assert.equal(job.state, "error");
  assert.equal(job.errors.length, 1);
  const { at, ...error } = job.errors[0]!;
  assert.ok(!Number.isNaN(Date.parse(at)));
  assert.deepEqual(error, { code: "timeout", message: "délai dépassé", raw: "{\"nom" });

  assert.equal(store.retry(id), true);
  assert.equal(store.getJob(id)!.state, "pending");
  await runner.drain();
  job = store.getJob(id)!;
  assert.equal(job.state, "done");
  assert.equal(job.attempts, 2);
  assert.equal(job.errors[0]!.code, "timeout");
  assert.equal(store.retry(id), false);
  store.close();
});

test("un travail annulé peut être relancé", async () => {
  const store = open();
  const id = store.submit(doc(["a"])).jobIds[0]!;
  store.cancel(id);
  assert.equal(store.retry(id), true);
  await runnerFor(store, fake().provider).drain();
  assert.equal(store.getJob(id)!.state, "done");
  store.close();
});

test("sortie non conforme : erreur invalid_output, réponse brute conservée, aucune extraction", async () => {
  const store = open();
  const id = store.submit(doc(["a"])).jobIds[0]!;
  await runnerFor(store, fake(() => ({ nom: 42 })).provider).drain();
  const job = store.getJob(id)!;
  assert.equal(job.state, "error");
  assert.equal(job.errors[0]!.code, "invalid_output");
  assert.equal(job.errors[0]!.raw, '{"nom":42}');
  assert.equal(job.extraction, undefined);
  store.close();
});

test("erreur inattendue ou fournisseur inconnu : erreur « provider » sans bloquer la file", async () => {
  const store = open();
  const [a, b] = [doc(["a"], { provider: "inconnu" }), doc(["b"])].map((d) => store.submit(d).jobIds[0]!);
  const { provider } = fake(() => {
    throw Object.assign(new Error("fichier absent"), { code: "ENOENT" });
  });
  await createRunner(store, {
    profiles,
    getProvider: (id) => {
      if (id !== "ollama") throw new Error(`fournisseur inconnu : ${id}`);
      return provider;
    },
  }).drain();
  assert.equal(store.getJob(a!)!.errors[0]!.message, "fournisseur inconnu : inconnu");
  assert.equal(store.getJob(b!)!.errors[0]!.code, "provider");
  assert.deepEqual(store.listJobs("error").map((j) => j.id), [a, b]);
  store.close();
});

test("start : la soumission répond sans attendre et les nouveaux travaux sont pris", async () => {
  const store = open();
  const { provider } = fake();
  const runner = runnerFor(store, provider);
  runner.start();
  const id = store.submit(doc(["a"])).jobIds[0]!;
  assert.equal(store.getJob(id)!.state, "pending");
  await until(() => store.getJob(id)!.state === "done");
  await runner.stop();
  const later = store.submit(doc(["b"])).jobIds[0]!;
  await sleep(40);
  assert.equal(store.getJob(later)!.state, "pending");
  store.close();
});

test("start : prend aussi les travaux soumis par un autre processus", async () => {
  const store = open();
  const runner = runnerFor(store, fake().provider);
  runner.start();
  const other = open();
  const id = other.submit(doc(["a"])).jobIds[0]!;
  await until(() => other.getJob(id)!.state === "done");
  await runner.stop();
  other.close();
  store.close();
});

test("stop interrompt l'appel en cours et remet le travail en attente", async () => {
  const store = open();
  const [a, b] = store.submit(doc(["a", "b"])).jobIds as [number, number];
  const { provider, calls } = fake(untilAborted);
  const runner = runnerFor(store, provider);
  runner.start();
  await until(() => calls.length === 1);
  await runner.stop();
  assert.equal(calls[0]!.signal!.aborted, true);
  assert.equal(calls.length, 1);
  assert.equal(store.getJob(a)!.state, "pending");
  assert.equal(store.getJob(b)!.state, "pending");
  assert.deepEqual(store.getJob(a)!.errors, []);
  store.close();
});

// Erreur que lève node:sqlite quand la base reste verrouillée au-delà de busy_timeout.
const locked = () => Object.assign(new Error("database is locked"), { code: "ERR_SQLITE_ERROR", errcode: 5 });

test("une écriture momentanément impossible ne fait pas perdre le résultat du modèle", async () => {
  const store = open();
  const id = store.submit(doc(["a"])).jobIds[0]!;
  const { complete } = store.queue;
  let failures = 2;
  store.queue.complete = (...args) => {
    if (failures-- > 0) throw locked();
    complete(...args);
  };
  const { provider, calls } = fake();
  const logs: string[] = [];
  await createRunner(store, {
    profiles, getProvider: () => provider, pollMs: 10, logError: (message) => logs.push(message),
  }).drain();

  const job = store.getJob(id)!;
  assert.equal(job.state, "done");
  assert.deepEqual(job.errors, []);
  assert.deepEqual(job.extraction!.data, { nom: "a" });
  assert.equal(calls.length, 1);
  assert.equal(logs.length, 2);
  store.close();
});

test("écriture impossible jusqu'à l'arrêt : stop() rend la main et le travail repart ensuite", async () => {
  const store = open();
  const id = store.submit(doc(["a"])).jobIds[0]!;
  const { complete } = store.queue;
  let attempts = 0;
  store.queue.complete = () => {
    attempts++;
    throw locked();
  };
  const runner = createRunner(store, { profiles, getProvider: () => fake().provider, pollMs: 10, logError: () => {} });
  runner.start();
  await until(() => attempts > 1);
  await runner.stop();
  assert.notEqual(store.getJob(id)!.state, "error");
  assert.deepEqual(store.getJob(id)!.errors, []);

  store.queue.complete = complete;
  await runnerFor(store, fake().provider).drain();
  assert.equal(store.getJob(id)!.state, "done");
  store.close();
});

test("une écriture refusée pour de bon met le travail en erreur, sans boucler", async () => {
  const store = open();
  const id = store.submit(doc(["a"])).jobIds[0]!;
  store.queue.complete = () => {
    throw new Error("valeur refusée");
  };
  await runnerFor(store, fake().provider).drain();
  assert.equal(store.getJob(id)!.state, "error");
  store.close();
});

test("une erreur système ne cite pas les chemins du serveur ; le détail va au journal", async () => {
  const store = open();
  const id = store.submit(doc(["a"])).jobIds[0]!;
  for (const name of readdirSync(join(dataDir, "store"))) rmSync(join(dataDir, "store", name));
  const logs: string[] = [];
  await createRunner(store, {
    profiles, getProvider: () => fake().provider, logError: (message) => logs.push(message), log: () => {},
  }).drain();

  const [error] = store.getJob(id)!.errors;
  assert.equal(error!.code, "provider");
  assert.match(error!.message, /ENOENT/);
  assert.ok(!error!.message.includes(dataDir), error!.message);
  assert.ok(logs.join("\n").includes(dataDir));
  store.close();
});

// --- Pause, travail en cours et journal ---

test("pause : le travail en cours se termine, aucun autre ne démarre ; la reprise relance la file", async () => {
  const store = open();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  const { provider, calls } = fake(async (_request, page) => {
    if (page === "a") await gate;
    return { nom: page };
  });
  const ids = store.submit(doc(["a", "b"], { model: "petit-modele" })).jobIds;
  const runner = runnerFor(store, provider);
  runner.start();
  await until(() => calls.length === 1);
  const { current } = store.queueStatus();
  assert.equal(current!.jobId, ids[0]);
  assert.equal(current!.model, "petit-modele");

  store.setPaused(true);
  release();
  await until(() => store.getJob(ids[0]!)!.state === "done");
  await sleep(60); // plusieurs interrogations de la file
  assert.equal(calls.length, 1);
  assert.equal(store.getJob(ids[1]!)!.state, "pending");
  assert.deepEqual({ ...store.queueStatus(), medianDurationMs: 0 },
    { paused: true, current: null, pending: 1, medianDurationMs: 0 });

  store.setPaused(false);
  await until(() => store.getJob(ids[1]!)!.state === "done");
  await runner.stop();
  store.close();
});

test("pause : drain rend la main sans traiter ni boucler", async () => {
  const store = open();
  const { provider, calls } = fake();
  store.submit(doc(["a"]));
  store.setPaused(true);
  await runnerFor(store, provider).drain();
  assert.equal(calls.length, 0);
  store.setPaused(false);
  await runnerFor(store, provider).drain();
  assert.equal(calls.length, 1);
  store.close();
});

test("le modèle du travail en cours est celui qui sera appelé, même sans modèle demandé", async () => {
  const store = open();
  const { provider, calls } = fake(untilAborted);
  store.submit(doc(["a"]));
  const runner = runnerFor(store, provider);
  runner.start();
  await until(() => calls.length === 1);
  assert.equal(store.queueStatus().current!.model, "faux-modele");
  await runner.stop();
  store.close();
});

test("journal : une ligne au début et une à la fin de chaque travail, sans nom de page ni donnée", async () => {
  const store = open();
  const { provider } = fake((_request, page) => {
    if (page === "panne") throw Object.assign(new Error("délai dépassé pour panne"), { code: "timeout" });
    if (page === "faux") return { inconnu: "secret" };
    return { nom: "Dupont" };
  });
  const ids = store.submit(doc(["bonne", "panne", "faux"], { model: "modele\u001b[2J-x" })).jobIds;
  const logs: string[] = [];
  await createRunner(store, {
    profiles, getProvider: () => provider, pollMs: 10, log: (line) => logs.push(line), logError: () => {},
  }).drain();
  assert.equal(logs.length, 6);
  assert.equal(logs[0], `travail ${ids[0]} : début, ollama modele [2J-x`);
  assert.match(logs[1]!, new RegExp(`^travail ${ids[0]} : terminé en \\d+ s$`));
  assert.equal(logs[2], `travail ${ids[1]} : début, ollama modele [2J-x`);
  assert.equal(logs[3], `travail ${ids[1]} : en erreur (timeout)`);
  assert.equal(logs[5], `travail ${ids[2]} : en erreur (invalid_output)`);
  assert.doesNotMatch(logs.join("\n"), /bonne|panne|faux|\.png|Dupont|secret|délai/);
  store.close();
});

test("journal : sans modèle demandé, le modèle par défaut du fournisseur ; un travail interrompu n'est ni terminé ni en erreur", async () => {
  const store = open();
  const { provider, calls } = fake(untilAborted);
  const id = store.submit(doc(["a"])).jobIds[0]!;
  const logs: string[] = [];
  const runner = createRunner(store, { profiles, getProvider: () => provider, pollMs: 10, log: (line) => logs.push(line) });
  runner.start();
  await until(() => calls.length === 1);
  await runner.stop();
  assert.deepEqual(logs, [`travail ${id} : début, ollama faux-modele`, `travail ${id} : interrompu`]);
  store.close();
});
