// Destinations, articles connus et demandes de publication dans la base : migration, ordre de la file,
// suppression. Base réelle dans un dossier temporaire, données fictives.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, test } from "node:test";
import { blockKeys } from "../src/assembly/index.ts";
import { openStore } from "../src/store/index.ts";
import type { LocalStore } from "../src/store/index.ts";
import type { NewDestination, Profile, Publication } from "../src/types.ts";

const profile: Profile = {
  id: "ordres", version: "1", prompt: "Lis.", settings: {},
  schema: {
    type: "array",
    items: { type: "object", properties: { numero: { type: ["string", "null"] }, titre: { type: ["string", "null"] }, texte: { type: "string" }, suite: { type: "boolean" } } },
  },
  assembly: { textField: "texte", continuesField: "suite", keyFields: ["numero"], extraKeyFields: ["titre"] },
  transforms: [
    { id: "fr", label: { fr: "Français" }, prompt: "Traduis.\n{{text}}" },
    { id: "titre-fr", label: { fr: "Titre" }, prompt: "Traduis le titre.\n{{text}}", source: "titre" },
  ],
};
const profiles = new Map([[profile.id, profile]]);
const DESTINATION: NewDestination = {
  name: "Site fictif", baseUrl: "https://exemple.test", account: "scribe",
  sites: { ru: { path: "/ru", blogId: 2, categories: [{ name: "Sous-rubrique", parent: "Приказы" }] }, fr: { path: "", blogId: 1 } },
};

let root: string;
let dataDir: string;
let store: LocalStore;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "vision-publications-"));
  dataDir = join(root, "data");
  store = openStore(dataDir, { profiles });
});
afterEach(() => {
  try { store.close(); } catch { /* déjà fermée */ }
  rmSync(root, { recursive: true, force: true });
});

const segments = (...items: [numero: string | null, texte: string, titre?: string | null][]) =>
  items.map(([numero, texte, titre = null]) => ({ numero, titre, texte, suite: false }));
/** Document fictif dont les pages sont lues d'office (une extraction par page). */
function document(pages: unknown[][]): { documentId: number; jobIds: number[] } {
  const submitted = store.submit({
    profileId: "ordres", profileVersion: "1", provider: "faux", author: "essai",
    pages: pages.map((_page, index) => ({ name: `p${index + 1}.png`, bytes: Buffer.from(`image-${index}-${Math.random()}`), mime: "image/png" })),
  });
  for (const data of pages) {
    const task = store.queue.claim()!;
    store.queue.complete(task.attemptId, { data, raw: "[]", provider: "faux", model: "m", profileId: "ordres", profileVersion: "1", durationMs: 1 });
  }
  return submitted;
}
const keyOf = (documentId: number, blockId: string) => {
  const { blocks } = store.blocks.list(documentId)!;
  return blockKeys(blocks)[blocks.findIndex((block) => block.id === blockId)]!;
};
const record = (documentId: number, blockId: string, language: string, destinationId: number, extra: Partial<Publication> = {}): Publication => ({
  documentId, blockKey: keyOf(documentId, blockId), blockId, language, destinationId, sitePath: "/ru", blogId: 2, postId: 41,
  attached: false, provisional: false, linked: null, ...extra,
});

describe("migration", () => {
  test("version 9 : tables créées, opération idempotente, données d'avant intactes", () => {
    const { documentId } = document([segments(["1", "Texte."])]);
    store.close();
    const db = new DatabaseSync(join(dataDir, "vision.sqlite"));
    assert.equal((db.prepare("PRAGMA user_version").get() as { user_version: number }).user_version, 9);
    // Base revenue à la version 8, sans les tables : la réouverture les recrée sans toucher au reste.
    db.exec("DROP TABLE publications; DROP TABLE publish_jobs; DROP TABLE destinations; PRAGMA user_version = 8");
    db.close();
    store = openStore(dataDir, { profiles });
    assert.deepEqual(store.publications.destinations.list(), []);
    assert.equal(store.blocks.list(documentId)!.blocks.length, 1);
    store.close();
    // Version perdue alors que les tables existent : la réouverture ne lève pas.
    const again = new DatabaseSync(join(dataDir, "vision.sqlite"));
    again.exec("PRAGMA user_version = 8");
    again.close();
    store = openStore(dataDir, { profiles });
    assert.deepEqual(store.publications.records(documentId), []);
  });
});

describe("destinations", () => {
  test("créer, lire, modifier, supprimer ; nom unique sans tenir compte de la casse", () => {
    const { destinations } = store.publications;
    const created = destinations.create(DESTINATION);
    assert.equal(created.ok, true);
    const { destination } = created as Extract<typeof created, { ok: true }>;
    assert.deepEqual({ ...destination, updatedAt: "" }, { ...DESTINATION, id: destination.id, token: null, updatedAt: "" });
    assert.deepEqual(destinations.create({ ...DESTINATION, name: "SITE FICTIF" }), { ok: false, reason: "name_taken" });
    const updated = destinations.update(destination.id, { ...DESTINATION, name: "Autre nom", account: "autre" });
    assert.equal(updated.ok && updated.destination.account, "autre");
    assert.deepEqual(destinations.update(999, DESTINATION), { ok: false, reason: "missing" });
    assert.deepEqual(destinations.list().map((item) => item.name), ["Autre nom"]);
    assert.equal(destinations.delete(destination.id), true);
    assert.equal(destinations.delete(destination.id), false);
    assert.equal(destinations.get(destination.id), null);
    // Un identifiant supprimé n'est jamais réattribué : un lien resté en base ne désigne pas une autre destination.
    const next = destinations.create(DESTINATION);
    assert.ok(next.ok && next.destination.id > destination.id);
  });

  test("jeton : seul le chiffré est gardé ; modifier la destination le conserve, la supprimer l'efface", () => {
    const { destinations } = store.publications;
    const created = destinations.create(DESTINATION);
    const id = (created as Extract<typeof created, { ok: true }>).destination.id;
    assert.equal(destinations.setToken(999, "v1.x.y.z"), null);
    const { updatedAt } = destinations.setToken(id, "v1.x.y.z")!;
    assert.deepEqual(destinations.get(id)!.token, { sealed: "v1.x.y.z", updatedAt });
    destinations.update(id, { ...DESTINATION, account: "autre" });
    assert.equal(destinations.get(id)!.token!.sealed, "v1.x.y.z");
    assert.equal(destinations.deleteToken(id), true);
    assert.equal(destinations.deleteToken(id), false);
    assert.equal(destinations.get(id)!.token, null);
  });
});

describe("articles connus", () => {
  test("un article par bloc et par langue : enregistré, remplacé, oublié", () => {
    const { documentId } = document([segments(["1", "Un."], ["2", "Deux."])]);
    const { publications } = store;
    publications.saveRecord(record(documentId, "j1-s1", "ru", 1, { provisional: true, linked: true }));
    publications.saveRecord(record(documentId, "j1-s1", "ru", 1, { link: "https://exemple.test/ru/?p=41", remoteStatus: "draft", remoteModified: "2026-01-01T00:00:00", sentSha256: "abc", sentAt: "2026-01-01T00:00:01.000Z" }));
    publications.saveRecord(record(documentId, "j1-s2", "fr", 1, { postId: 77, sitePath: "", blogId: 1, attached: true }));
    const records = publications.records(documentId);
    assert.equal(records.length, 2);
    assert.deepEqual(records[0], record(documentId, "j1-s1", "ru", 1, { link: "https://exemple.test/ru/?p=41", remoteStatus: "draft", remoteModified: "2026-01-01T00:00:00", sentSha256: "abc", sentAt: "2026-01-01T00:00:01.000Z" }));
    assert.deepEqual([records[1]!.attached, records[1]!.postId, records[1]!.sentSha256], [true, 77, undefined]);
    assert.equal(publications.publishedBlocks(documentId), 2);
    assert.equal(publications.countForDestination(1), 2);
    assert.equal(publications.forget(documentId, keyOf(documentId, "j1-s1"), "ru"), true);
    assert.equal(publications.forget(documentId, keyOf(documentId, "j1-s1"), "ru"), false);
    assert.equal(publications.publishedBlocks(documentId), 1);
    assert.equal(publications.forgetDestination(1), 1);
    assert.deepEqual(publications.records(documentId), []);
  });

  test("supprimer le document efface ses liens ; supprimer une page efface ceux des blocs qu'elle ouvrait", () => {
    const first = document([segments(["1", "Un."]), segments(["2", "Deux."])]);
    const second = document([segments(["9", "Neuf."])]);
    const { publications } = store;
    publications.saveRecord(record(first.documentId, `j${first.jobIds[0]}-s1`, "ru", 1));
    publications.saveRecord(record(first.documentId, `j${first.jobIds[1]}-s1`, "ru", 1, { postId: 42 }));
    publications.saveRecord(record(second.documentId, `j${second.jobIds[0]}-s1`, "ru", 1, { postId: 43 }));
    assert.equal(store.deletePage(first.jobIds[0]!).ok, true);
    assert.deepEqual(publications.records(first.documentId).map((item) => item.postId), [42]);
    assert.equal(store.deleteDocument(second.documentId).ok, true);
    assert.deepEqual(publications.records(second.documentId), []);
    assert.equal(publications.countForDestination(1), 1);
  });

  test("pages relues d'un document", () => {
    const { documentId, jobIds } = document([segments(["1", "Un."]), segments(["2", "Deux."])]);
    assert.deepEqual([...store.publications.reviewedJobs(documentId)], []);
    assert.equal(store.addReview(jobIds[1]!, segments(["2", "Deux."]), "essai").ok, true);
    assert.deepEqual([...store.publications.reviewedJobs(documentId)], [jobIds[1]]);
  });
});

describe("demandes de publication", () => {
  const REQUEST = { destinationId: 1, languages: ["ru", "fr"], confirm: { uncertain: true } };

  test("mise en file, une demande à la fois par bloc, annulation", () => {
    const { documentId } = document([segments(["1", "Un."])]);
    const { publications } = store;
    assert.equal(publications.request(documentId, "j9-s9", REQUEST), "missing");
    assert.equal(publications.request(999, "j1-s1", REQUEST), "missing");
    assert.equal(publications.request(documentId, "j1-s1", REQUEST), "queued");
    assert.equal(publications.request(documentId, "j1-s1", REQUEST), "busy");
    const [job] = publications.jobs(documentId);
    assert.deepEqual([job!.state, job!.blockId, job!.destinationId, job!.languages, job!.confirm], ["pending", "j1-s1", 1, ["ru", "fr"], { uncertain: true }]);
    assert.deepEqual(store.queueStatus().publications, { pending: 1, current: null });
    assert.equal(publications.cancel(documentId, "j1-s1"), true);
    assert.equal(publications.cancel(documentId, "j1-s1"), false);
    assert.equal(publications.jobs(documentId)[0]!.state, "cancelled");
    assert.equal(store.queueStatus().publications, undefined);
    assert.equal(publications.request(documentId, "j1-s1", REQUEST), "queued");
  });

  test("ordre de la file : les essais de pages, puis les transformations, puis les publications", () => {
    const { documentId } = document([segments(["1", "Un."])]);
    assert.equal(store.publications.request(documentId, "j1-s1", REQUEST), "queued");
    assert.equal(store.blocks.request(documentId, "j1-s1", "fr", { provider: "faux" }), "queued");
    store.submit({ profileId: "ordres", profileVersion: "1", provider: "faux", author: "essai", pages: [{ name: "x.png", bytes: Buffer.from("autre"), mime: "image/png" }] });
    assert.equal(store.queue.hasPending(), true);
    assert.equal(store.queue.claimPublication(), null, "une page attend");
    const page = store.queue.claim()!;
    store.queue.fail(page.attemptId, { code: "provider", message: "x" });
    assert.equal(store.queue.claimPublication(), null, "une transformation attend");
    const transform = store.queue.claimTransform()!;
    store.queue.failTransform(transform.id, { code: "provider", message: "x" });
    const task = store.queue.claimPublication()!;
    assert.deepEqual([task.documentId, task.blockId, task.destinationId, task.languages, task.confirm], [documentId, "j1-s1", 1, ["ru", "fr"], { uncertain: true }]);
    assert.equal(task.blockKey, keyOf(documentId, "j1-s1"));
    assert.equal(store.queue.claimPublication(), null);
    assert.equal(store.queueStatus().publications!.current!.blockId, "j1-s1");
    store.queue.completePublication(task.id, [{ language: "ru", result: "created" }, { language: "fr", result: "blocked", reason: "translation_absent", detail: "fr" }]);
    const [job] = store.publications.jobs(documentId);
    assert.equal(job!.state, "done");
    assert.deepEqual(job!.outcomes, [{ language: "ru", result: "created" }, { language: "fr", result: "blocked", reason: "translation_absent", detail: "fr" }]);
    assert.match(job!.finishedAt!, /^\d{4}/);
  });

  test("en pause, rien ne part ; après un arrêt, une demande en cours reprend ; une erreur est gardée", () => {
    const { documentId } = document([segments(["1", "Un."])]);
    store.publications.request(documentId, "j1-s1", REQUEST);
    store.setPaused(true);
    assert.equal(store.queue.claimPublication(), null);
    store.setPaused(false);
    assert.notEqual(store.queue.claimPublication(), null);
    store.queue.recover();
    assert.equal(store.publications.jobs(documentId)[0]!.state, "pending");
    const task = store.queue.claimPublication()!;
    store.queue.failPublication(task.id, { code: "unreachable", message: "Site injoignable." });
    const [job] = store.publications.jobs(documentId);
    assert.deepEqual([job!.state, job!.error!.code, job!.error!.message], ["error", "unreachable", "Site injoignable."]);
  });

  test("bloc disparu avant le traitement : la demande échoue proprement", () => {
    const { documentId, jobIds } = document([segments(["1", "Un."]), segments(["2", "Deux."])]);
    store.publications.request(documentId, `j${jobIds[1]}-s1`, REQUEST);
    // La relecture change l'en-tête : ce n'est plus le même bloc.
    assert.equal(store.addReview(jobIds[1]!, segments(["22", "Deux."]), "essai").ok, true);
    assert.equal(store.queue.claimPublication(), null);
    assert.deepEqual([store.publications.jobs(documentId)[0]!.state, store.publications.jobs(documentId)[0]!.error!.code], ["error", "block_missing"]);
  });
});

describe("transformation d'un champ gardé avec le bloc", () => {
  test("le titre est la source : sa transformation ne périme que si le titre change", () => {
    const { documentId, jobIds } = document([segments(["1", "Un.", "О лагере"])]);
    assert.equal(store.blocks.request(documentId, "j1-s1", "titre-fr", { provider: "faux" }), "queued");
    const task = store.queue.claimTransform()!;
    assert.equal(task.text, "О лагере");
    store.queue.completeTransform(task.id, { text: "Du camp", provider: "faux", model: "m", durationMs: 1, sourceSha256: task.sourceSha256, uncertain: false });
    const state = () => store.blocks.list(documentId)!.blocks[0]!.transforms.find((transform) => transform.id === "titre-fr")!.state;
    assert.equal(state(), "done");
    store.addReview(jobIds[0]!, segments(["1", "Un, corrigé.", "О лагере"]), "essai");
    assert.equal(state(), "done", "le texte a changé, pas le titre");
    store.addReview(jobIds[0]!, segments(["1", "Un, corrigé.", "О летнем лагере"]), "essai");
    assert.equal(state(), "stale");
  });

  test("sans valeur dans ce champ, rien à transformer", () => {
    const { documentId } = document([segments(["1", "Un."])]);
    store.blocks.request(documentId, "j1-s1", "titre-fr", { provider: "faux" });
    assert.equal(store.queue.claimTransform(), null);
    assert.equal(store.blocks.list(documentId)!.blocks[0]!.transforms.find((transform) => transform.id === "titre-fr")!.error!.code, "empty_block");
  });
});
