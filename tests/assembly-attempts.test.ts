// Assemblage et transformations face aux essais multiples : essai retenu, pages manquantes, ordre de la
// file, suppressions. Base réelle, fournisseur fictif dont la lecture dépend du modèle.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";

import { createRunner, openStore } from "../src/store/index.ts";
import type { NewDocument, Profile, Provider } from "../src/types.ts";

const profile: Profile = {
  id: "ordres", version: "1", prompt: "Lis la page.", settings: { textField: "texte" },
  schema: {
    type: "array",
    items: {
      type: "object", additionalProperties: false, required: ["numero", "texte", "suite"],
      properties: { numero: { type: ["string", "null"] }, texte: { type: "string" }, suite: { type: "boolean" } },
    },
  },
  assembly: { textField: "texte", continuesField: "suite", keyFields: ["numero"] },
  transforms: [{ id: "capitales", label: { fr: "En capitales" }, prompt: "Écris en capitales :\n{{text}}" }],
};
const profiles = new Map([[profile.id, profile]]);

type Segment = { numero: string | null; texte: string; suite: boolean };
const page = (...segments: [numero: string | null, texte: string, suite?: boolean][]) =>
  JSON.stringify(segments.map(([numero, texte, suite = false]) => ({ numero, texte, suite })));
const PAGES = [
  page(["1", "Premier ordre."], ["2", "Le second commence et"]),
  page([null, "se poursuit sur la page deux", true]),
  page([null, "puis il finit.", true], ["3", "Troisième ordre."]),
];
const SECOND = "Le second commence et se poursuit sur la page deux puis il finit.";
const SECOND_M2 = "Le second commence et SE POURSUIT SUR LA PAGE DEUX puis il finit.";

let root: string;
let dataDir: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "vision-assembly-attempts-"));
  dataDir = join(root, "data");
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

/**
 * La « page » est le JSON de ses segments. Le modèle « m2 » lit en capitales, « casse » échoue,
 * « lent » ne répond qu'une fois relâché (ou interrompu). `order` : suite des appels.
 */
function fake() {
  const order: string[] = [];
  let release: () => void = () => {};
  const held = (signal: AbortSignal | undefined) => new Promise<void>((resolve, reject) => {
    release = resolve;
    signal?.addEventListener("abort", () => reject(Object.assign(new Error("interrompu"), { code: "aborted" })));
  });
  const provider: Provider = {
    id: "ollama", local: true, defaultModel: "m1",
    async extract(request) {
      order.push(`page:${request.model ?? "m1"}`);
      if (request.model === "casse") throw new Error("panne fictive");
      if (request.model === "lent") await held(request.signal);
      const segments = JSON.parse(request.image.toString()) as Segment[];
      const data = request.model === "m2" ? segments.map((s) => ({ ...s, texte: s.texte.toUpperCase() })) : segments;
      return { data, raw: JSON.stringify(data), model: request.model ?? "m1", durationMs: 3 };
    },
    async generateText(request) {
      order.push(`texte:${request.model ?? "m1"}`);
      if (request.model === "lent") await held(request.signal);
      return { text: request.prompt.toUpperCase(), model: request.model ?? "m1", durationMs: 7 };
    },
  };
  return { provider, order, release: () => release() };
}

const doc = (pages: string[] = PAGES, extra: Partial<NewDocument> = {}): NewDocument => ({
  profileId: "ordres", profileVersion: "1", provider: "ollama", author: "local",
  pages: pages.map((content, index) => ({ name: `page-${index + 1}.png`, bytes: Buffer.from(content), mime: "image/png" })),
  ...extra,
});
const open = () => openStore(dataDir, { profiles });
type OpenStore = ReturnType<typeof open>;
const runnerFor = (store: OpenStore, provider: Provider) => createRunner(store, {
  profiles, pollMs: 10, log: () => {}, logError: () => {}, getProvider: () => provider,
});
const blocksOf = (store: OpenStore, documentId: number) => store.blocks.list(documentId)!.blocks;
const transformOf = (store: OpenStore, documentId: number, blockId: string) =>
  blocksOf(store, documentId).find((block) => block.id === blockId)!.transforms[0]!;
const rerun = (store: OpenStore, jobId: number, model: string) => {
  const result = store.createAttempts([{ jobId, provider: "ollama", model }]);
  assert.ok(result.ok);
  return result.attempts[0]!.attemptId;
};
async function until(condition: () => boolean) {
  for (let i = 0; i < 400; i++) {
    if (condition()) return;
    await sleep(5);
  }
  assert.fail("condition jamais atteinte");
}

test("changer d'essai retenu recompose le bloc et périme sa transformation ; la provenance désigne le travail", async () => {
  const store = open();
  const { provider } = fake();
  const { documentId, jobIds } = store.submit(doc());
  const runner = runnerFor(store, provider);
  await runner.drain();
  store.blocks.request(documentId, "j1-s2", "capitales", { provider: "ollama" });
  store.blocks.request(documentId, "j1-s1", "capitales", { provider: "ollama" });
  await runner.drain();
  assert.equal(transformOf(store, documentId, "j1-s2").state, "done");

  // Page non relue : l'essai qui se termine devient l'essai retenu, et le texte du bloc change.
  const second = rerun(store, jobIds[1]!, "m2");
  await runner.drain();
  assert.equal(store.getJob(jobIds[1]!)!.retainedAttemptId, second);
  let block = blocksOf(store, documentId)[1]!;
  assert.equal(block.text, SECOND_M2);
  assert.deepEqual(block.parts.map((part) => part.jobId), jobIds, "le travail, pas l'essai");
  assert.deepEqual(block.uncertain.map((u) => u.jobId), []);
  assert.deepEqual([block.transforms[0]!.state, block.transforms[0]!.result?.stale], ["stale", true]);
  assert.equal(transformOf(store, documentId, "j1-s1").state, "done", "les autres blocs ne bougent pas");

  // Retenir de nouveau le premier essai : même texte qu'à la transformation, elle redevient à jour.
  assert.deepEqual(store.retainAttempt(jobIds[1]!, jobIds[1]!), { ok: true });
  block = blocksOf(store, documentId)[1]!;
  assert.deepEqual([block.text, block.transforms[0]!.state], [SECOND, "done"]);
  assert.deepEqual(store.retainAttempt(jobIds[1]!, second), { ok: true });
  assert.equal(transformOf(store, documentId, "j1-s2").state, "stale");

  // La relecture de la page passe avant la proposition de l'essai retenu, quel qu'il soit.
  assert.equal(store.addReview(jobIds[1]!, JSON.parse(PAGES[1]!), "bob").ok, true);
  assert.equal(transformOf(store, documentId, "j1-s2").state, "done");
  store.retainAttempt(jobIds[1]!, jobIds[1]!);
  assert.equal(blocksOf(store, documentId)[1]!.text, SECOND);
  store.close();
});

test("essai retenu en erreur ou annulé : page manquante ; une relance à côté d'un essai retenu terminé ne l'est pas", async () => {
  const store = open();
  const { provider, release } = fake();
  const { documentId, jobIds } = store.submit(doc(PAGES, { model: "casse" }));
  const runner = runnerFor(store, provider);
  await runner.drain();
  // Rien de lu : aucun bloc.
  assert.deepEqual(blocksOf(store, documentId), []);
  assert.deepEqual(store.blocks.list(documentId)!.progress, { done: 0, total: 3 });
  for (const id of [jobIds[0]!, jobIds[2]!]) rerun(store, id, "m1");
  await runner.drain();
  // Page 2 : essai retenu en erreur. Le bloc qui la traverse est incertain, la page en cause est citée.
  let blocks = blocksOf(store, documentId);
  assert.deepEqual(store.blocks.list(documentId)!.progress, { done: 2, total: 3 });
  assert.deepEqual(blocks.map((block) => block.id), ["j1-s1", "j1-s2", "j3-s2"]);
  assert.deepEqual(blocks[1]!.uncertain.map((u) => [u.reason, u.jobId]), [["missing_page", jobIds[1]]]);
  assert.deepEqual(blocks[1]!.parts.map((part) => part.jobId), [jobIds[0], jobIds[2]]);

  // Annulé : toujours manquante.
  assert.equal(store.retry(jobIds[1]!), true);
  assert.equal(store.cancel(jobIds[1]!), true);
  assert.equal(store.getJob(jobIds[1]!)!.state, "cancelled");
  assert.equal(blocksOf(store, documentId)[1]!.uncertain[0]!.reason, "missing_page");

  // Une relance aboutie la rend présente.
  rerun(store, jobIds[1]!, "m1");
  await runner.drain();
  assert.deepEqual([blocksOf(store, documentId)[1]!.text, blocksOf(store, documentId)[1]!.uncertain], [SECOND, []]);

  // Relance en attente, puis en cours, puis en erreur, à côté de l'essai retenu terminé : la page reste lue.
  const slow = rerun(store, jobIds[1]!, "lent");
  assert.equal(blocksOf(store, documentId)[1]!.text, SECOND);
  runner.start();
  await until(() => store.getAttempt(jobIds[1]!, slow)!.state === "running");
  assert.deepEqual([blocksOf(store, documentId)[1]!.text, blocksOf(store, documentId)[1]!.uncertain], [SECOND, []]);
  assert.deepEqual(store.blocks.list(documentId)!.progress, { done: 3, total: 3 });
  release();
  await until(() => store.getAttempt(jobIds[1]!, slow)!.state === "done");
  await runner.stop();
  const failed = rerun(store, jobIds[0]!, "casse");
  await runner.drain();
  assert.equal(store.getAttempt(jobIds[0]!, failed)!.state, "error");
  assert.deepEqual(blocksOf(store, documentId)[1]!.uncertain, []);
  store.close();
});

test("file : les essais de pages passent avant les transformations, même demandées plus tôt", async () => {
  const store = open();
  const { provider, order } = fake();
  const { documentId, jobIds } = store.submit(doc());
  const runner = runnerFor(store, provider);
  await runner.drain();
  order.length = 0;
  store.blocks.request(documentId, "j1-s1", "capitales", { provider: "ollama" });
  store.blocks.request(documentId, "j1-s2", "capitales", { provider: "ollama" });
  rerun(store, jobIds[1]!, "m2");
  rerun(store, jobIds[2]!, "m2");
  // Tant qu'un essai attend, aucune transformation n'est prise, quel que soit l'appelant.
  assert.equal(store.queue.claimTransform(), null);
  assert.deepEqual(store.queueStatus().pending, 2);
  assert.deepEqual(store.queueStatus().transforms, { pending: 2, current: null });
  await runner.drain();
  assert.deepEqual(order, ["page:m2", "page:m2", "texte:m1", "texte:m1"]);
  // La transformation a lu le bloc tel que les essais retenus le donnent au moment où elle est prise.
  const kept = transformOf(store, documentId, "j1-s2");
  assert.deepEqual([kept.state, kept.result?.stale], ["done", false]);
  assert.match(kept.result!.text, /SE POURSUIT SUR LA PAGE DEUX PUIS IL FINIT\./);
  assert.equal(store.queueStatus().transforms, undefined);
  store.close();
});

test("file : essai en cours ou transformation en cours dans l'état ; un essai soumis pendant une transformation passe juste après", async () => {
  const store = open();
  const { provider, order, release } = fake();
  const { documentId, jobIds } = store.submit(doc());
  const runner = runnerFor(store, provider);
  await runner.drain();
  order.length = 0;
  store.blocks.request(documentId, "j1-s1", "capitales", { provider: "ollama", model: "lent" });
  store.blocks.request(documentId, "j3-s2", "capitales", { provider: "ollama" });
  runner.start();
  await until(() => store.queueStatus().transforms?.current != null);
  let status = store.queueStatus();
  assert.equal(status.current, null);
  assert.deepEqual([status.transforms!.current!.blockId, status.transforms!.current!.model, status.transforms!.pending], ["j1-s1", "lent", 1]);
  const attempt = rerun(store, jobIds[0]!, "lent");
  release();
  await until(() => store.queueStatus().current !== null);
  status = store.queueStatus();
  assert.deepEqual([status.current!.jobId, status.current!.attemptId, status.current!.model], [jobIds[0], attempt, "lent"]);
  assert.deepEqual(status.transforms, { pending: 1, current: null }, "la seconde transformation attend l'essai");
  release();
  await until(() => transformOf(store, documentId, "j3-s2").state === "done");
  await runner.stop();
  assert.deepEqual(order, ["texte:lent", "page:lent", "texte:m1"]);
  store.close();
});

test("pause, annulation et reprise après arrêt valent pour les essais comme pour les transformations", async () => {
  let store = open();
  const first = fake();
  const { documentId, jobIds } = store.submit(doc());
  let runner = runnerFor(store, first.provider);
  await runner.drain();

  // Pause : ni essai ni transformation ne démarre.
  store.setPaused(true);
  const paused = rerun(store, jobIds[0]!, "m2");
  store.blocks.request(documentId, "j3-s2", "capitales", { provider: "ollama" });
  first.order.length = 0;
  await runner.drain();
  assert.deepEqual(first.order, []);
  assert.deepEqual([store.getAttempt(jobIds[0]!, paused)!.state, transformOf(store, documentId, "j3-s2").state], ["pending", "pending"]);
  // Annulation en attente, des deux côtés.
  assert.equal(store.cancelAttempt(jobIds[0]!, paused), true);
  assert.equal(store.blocks.cancel(documentId, "j3-s2", "capitales"), true);
  store.setPaused(false);
  await runner.drain();
  assert.deepEqual(first.order, []);
  assert.deepEqual([store.getAttempt(jobIds[0]!, paused)!.state, transformOf(store, documentId, "j3-s2").state], ["cancelled", "absent"]);

  // Annulation en cours : l'appel est interrompu, rien n'est écrit.
  const slow = rerun(store, jobIds[0]!, "lent");
  runner.start();
  await until(() => store.queueStatus().current !== null);
  assert.equal(store.cancelAttempt(jobIds[0]!, slow), true);
  await until(() => store.queueStatus().current === null);
  store.blocks.request(documentId, "j3-s2", "capitales", { provider: "ollama", model: "lent" });
  await until(() => store.queueStatus().transforms?.current != null);
  assert.equal(store.blocks.cancel(documentId, "j3-s2", "capitales"), true);
  await until(() => store.queueStatus().transforms === undefined);
  assert.deepEqual([store.getAttempt(jobIds[0]!, slow)!.state, transformOf(store, documentId, "j3-s2").state], ["cancelled", "absent"]);
  assert.equal(store.getJob(jobIds[0]!)!.retainedAttemptId, jobIds[0]);

  // Arrêt pendant un essai, une transformation en attente derrière : les deux repartent au redémarrage.
  const resumed = rerun(store, jobIds[0]!, "lent");
  store.blocks.request(documentId, "j3-s2", "capitales", { provider: "ollama" });
  await until(() => store.getAttempt(jobIds[0]!, resumed)!.state === "running");
  await runner.stop();
  assert.deepEqual([store.getAttempt(jobIds[0]!, resumed)!.state, transformOf(store, documentId, "j3-s2").state], ["pending", "pending"]);
  store.close();

  store = open();
  const second = fake();
  runner = runnerFor(store, second.provider);
  runner.start();
  await until(() => store.getAttempt(jobIds[0]!, resumed)!.state === "running");
  assert.deepEqual(store.queueStatus().transforms, { pending: 1, current: null });
  second.release();
  await until(() => transformOf(store, documentId, "j3-s2").state === "done");
  await runner.stop();
  assert.deepEqual(second.order, ["page:lent", "texte:m1"]);
  assert.equal(store.getAttempt(jobIds[0]!, resumed)!.state, "done");
  store.close();
});

test("supprimer l'essai retenu change la proposition : le bloc est recomposé, sa transformation périmée", async () => {
  const store = open();
  const { provider } = fake();
  const { documentId, jobIds } = store.submit(doc());
  const runner = runnerFor(store, provider);
  await runner.drain();
  const second = rerun(store, jobIds[1]!, "m2");
  await runner.drain();
  store.blocks.request(documentId, "j1-s2", "capitales", { provider: "ollama" });
  await runner.drain();
  assert.deepEqual([blocksOf(store, documentId)[1]!.text, transformOf(store, documentId, "j1-s2").state], [SECOND_M2, "done"]);

  // Supprimer un essai non retenu ne change rien au bloc.
  const third = rerun(store, jobIds[1]!, "casse");
  await runner.drain();
  assert.equal(store.deleteAttempt(jobIds[1]!, third).ok, true);
  assert.equal(transformOf(store, documentId, "j1-s2").state, "done");

  // Demande en attente au moment de la suppression : elle n'est pas annulée, elle lira le nouveau texte.
  store.blocks.request(documentId, "j3-s2", "capitales", { provider: "ollama" });
  assert.deepEqual(store.deleteAttempt(jobIds[1]!, second), { ok: true, retainedAttemptId: jobIds[1] });
  const block = blocksOf(store, documentId)[1]!;
  assert.deepEqual([block.text, block.transforms[0]!.state, block.transforms[0]!.result?.stale], [SECOND, "stale", true]);
  assert.deepEqual(block.parts.map((part) => part.jobId), jobIds);
  assert.equal(transformOf(store, documentId, "j3-s2").state, "pending");
  await runner.drain();
  assert.equal(transformOf(store, documentId, "j3-s2").state, "done");

  // L'essai retenu supprimé laisse la place à un essai en erreur : la page manque à l'assemblage.
  const { jobIds: [lone] } = store.submit(doc([PAGES[0]!]));
  await runner.drain();
  const broken = rerun(store, lone!, "casse");
  await runner.drain();
  assert.deepEqual(store.deleteAttempt(lone!, lone!), { ok: true, retainedAttemptId: broken });
  assert.deepEqual(store.blocks.list(documentId + 1)!.blocks, []);
  store.close();
});

test("supprimer une page aux essais multiples annule les transformations qui attendent et garde les résultats", async () => {
  const store = open();
  const { provider } = fake();
  const { documentId, jobIds } = store.submit(doc());
  const runner = runnerFor(store, provider);
  await runner.drain();
  rerun(store, jobIds[2]!, "m2");
  await runner.drain();
  store.blocks.request(documentId, "j1-s1", "capitales", { provider: "ollama" });
  await runner.drain();
  store.blocks.request(documentId, "j1-s2", "capitales", { provider: "ollama" });
  assert.equal(store.deletePage(jobIds[2]!).ok, true);
  assert.deepEqual(blocksOf(store, documentId).map((block) => [block.id, block.transforms[0]!.state]),
    [["j1-s1", "done"], ["j1-s2", "absent"]]);
  assert.equal(store.queueStatus().transforms, undefined);
  // Le document entier : plus aucune transformation.
  assert.equal(store.deleteDocument(documentId).ok, true);
  assert.equal(store.blocks.list(documentId), null);
  assert.equal(store.queue.hasPending(), false);
  store.close();
});
