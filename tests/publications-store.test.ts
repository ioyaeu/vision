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
  test("version 10 : table des intentions de liaison ajoutée à une base de version 9, liens et destinations intacts", () => {
    const created = store.publications.destinations.create({ ...DESTINATION, name: "Avant la version 10" });
    assert.ok(created.ok);
    store.close();
    const db = new DatabaseSync(join(dataDir, "vision.sqlite"));
    db.exec("DROP TABLE publish_intents; PRAGMA user_version = 9");
    db.close();
    store = openStore(dataDir, { profiles });
    assert.equal(store.publications.destinations.get(created.destination.id)!.name, "Avant la version 10");
    assert.equal(store.publications.intent(1, "j1:x:1", "fr"), null);
    store.publications.destinations.delete(created.destination.id);
  });

  test("version 9 : tables créées, opération idempotente, données d'avant intactes", () => {
    const { documentId } = document([segments(["1", "Texte."])]);
    store.close();
    const db = new DatabaseSync(join(dataDir, "vision.sqlite"));
    assert.equal((db.prepare("PRAGMA user_version").get() as { user_version: number }).user_version, 15);
    // Base revenue à la version 8, sans les tables : la réouverture les recrée sans toucher au reste.
    db.exec("DROP TABLE publications; DROP TABLE publish_jobs; DROP TABLE destinations; DROP TABLE publish_intents; PRAGMA user_version = 8");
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

  test("jeton : seul le chiffré est gardé ; il ne survit pas à un changement d'origine ou de compte", () => {
    const { destinations } = store.publications;
    const created = destinations.create(DESTINATION);
    const id = (created as Extract<typeof created, { ok: true }>).destination.id;
    assert.equal(destinations.setToken(999, "v1.x.y.z"), null);
    const { updatedAt } = destinations.setToken(id, "v1.x.y.z")!;
    assert.deepEqual(destinations.get(id)!.token, { sealed: "v1.x.y.z", updatedAt });
    // Nom, chemin de l'adresse ou sites modifiés : le jeton reste.
    const renamed = destinations.update(id, { ...DESTINATION, name: "Autre nom", baseUrl: `${DESTINATION.baseUrl}/blog`, sites: {} });
    assert.deepEqual([renamed.ok && renamed.tokenCleared, destinations.get(id)!.token!.sealed], [false, "v1.x.y.z"]);
    // Origine (schéma, hôte, port) ou compte modifiés : le jeton est effacé dans la même écriture.
    for (const change of [{ account: "autre" }, { baseUrl: DESTINATION.baseUrl.replace("https://", "https://autre.") }, { baseUrl: `${new URL(DESTINATION.baseUrl).origin}:8443` }]) {
      destinations.update(id, DESTINATION);
      destinations.setToken(id, "v1.x.y.z");
      const changed = destinations.update(id, { ...DESTINATION, ...change });
      assert.deepEqual([changed.ok && changed.tokenCleared, destinations.get(id)!.token], [true, null], JSON.stringify(change));
    }
    assert.equal((destinations.update(id, DESTINATION) as { tokenCleared?: boolean }).tokenCleared, false, "pas de jeton : rien à effacer");
    destinations.setToken(id, "v1.x.y.z");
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
    assert.ok(Number.isInteger(records[0]!.id) && records[0]!.id !== records[1]!.id, "chaque lien porte sa propre clé");
    assert.deepEqual({ ...records[0], id: undefined }, record(documentId, "j1-s1", "ru", 1, { id: undefined, link: "https://exemple.test/ru/?p=41", remoteStatus: "draft", remoteModified: "2026-01-01T00:00:00", sentSha256: "abc", sentAt: "2026-01-01T00:00:01.000Z" }));
    assert.deepEqual([records[1]!.attached, records[1]!.postId, records[1]!.sentSha256], [true, 77, undefined]);
    assert.equal(publications.publishedBlocks(documentId), 2);
    assert.equal(publications.countForDestination(1), 2);
    assert.equal(publications.forget(documentId, keyOf(documentId, "j1-s1"), "ru"), true);
    assert.equal(publications.forget(documentId, keyOf(documentId, "j1-s1"), "ru"), false);
    assert.equal(publications.publishedBlocks(documentId), 1);
    assert.equal(publications.forgetDestination(1), 1);
    assert.deepEqual(publications.records(documentId), []);
  });

  test("l'oubli des liens d'une destination se fait dans l'écriture qui la modifie ou la supprime : tout ou rien", () => {
    const { documentId } = document([segments(["1", "Un."], ["2", "Deux."])]);
    const { publications } = store;
    const { destinations } = publications;
    destinations.create(DESTINATION);
    destinations.create({ ...DESTINATION, name: "Autre site fictif" });
    publications.saveRecord(record(documentId, "j1-s1", "ru", 1));
    publications.saveRecord(record(documentId, "j1-s2", "fr", 1, { postId: 77, sitePath: "", blogId: 1 }));
    const moved = { ...DESTINATION, baseUrl: "https://ailleurs.exemple.test" };
    // Nom déjà pris : la modification est refusée, l'oubli qui l'accompagnait est annulé avec elle.
    assert.deepEqual(destinations.update(1, { ...moved, name: "AUTRE site fictif" }, { forgetPublications: true }), { ok: false, reason: "name_taken" });
    assert.equal(publications.countForDestination(1), 2);
    assert.equal(destinations.get(1)!.baseUrl, DESTINATION.baseUrl);
    const updated = destinations.update(1, moved, { forgetPublications: true });
    assert.equal(updated.ok && updated.destination.baseUrl, moved.baseUrl);
    assert.equal(publications.countForDestination(1), 0);
    publications.saveRecord(record(documentId, "j1-s1", "ru", 1));
    assert.equal(destinations.delete(1, { forgetPublications: true }), true);
    assert.deepEqual([destinations.get(1), publications.records(documentId)], [null, []]);
  });

  test("un lien s'oublie par sa propre clé, dans son document seulement", () => {
    const { documentId } = document([segments(["1", "Un."], ["2", "Deux."])]);
    const other = document([segments(["3", "Trois."])]);
    const { publications } = store;
    publications.saveRecord(record(documentId, "j1-s1", "ru", 1));
    publications.saveRecord(record(documentId, "j1-s2", "ru", 1, { postId: 42 }));
    const [first, second] = publications.records(documentId);
    assert.equal(publications.forgetRecord(other.documentId, first!.id!), false, "pas depuis un autre document");
    assert.equal(publications.forgetRecord(documentId, first!.id!), true);
    assert.equal(publications.forgetRecord(documentId, first!.id!), false);
    assert.deepEqual(publications.records(documentId).map((item) => item.id), [second!.id]);
    // Remplacer un lien garde sa clé.
    publications.saveRecord({ ...second!, postId: 43 });
    assert.deepEqual(publications.records(documentId).map((item) => [item.id, item.postId]), [[second!.id, 43]]);
  });

  test("rattacher : refusé dans la même transaction si une demande attend ou tourne pour ce bloc, ou si un lien existe", () => {
    const { documentId } = document([segments(["1", "Un."], ["2", "Deux."])]);
    const { publications } = store;
    assert.equal(publications.request(documentId, "j1-s1", { destinationId: 1, languages: ["ru"], confirm: {} }), "queued");
    assert.equal(publications.attach(record(documentId, "j1-s1", "ru", 1, { attached: true })), "busy");
    assert.deepEqual(publications.records(documentId), []);
    assert.equal(publications.attach(record(documentId, "j1-s2", "ru", 1, { attached: true })), "saved", "un autre bloc n'est pas concerné");
    assert.equal(publications.attach(record(documentId, "j1-s2", "ru", 1, { attached: true, postId: 99 })), "exists");
    assert.deepEqual(publications.records(documentId).map((item) => item.postId), [41]);
    assert.equal(publications.cancel(documentId, "j1-s1"), true);
    assert.equal(publications.attach(record(documentId, "j1-s1", "ru", 1, { attached: true })), "saved");
  });

  test("intention de liaison : gardée avec sa date jusqu'à ce qu'elle aboutisse, effacée avec le lien, la page ou le document", () => {
    const { documentId, jobIds } = document([segments(["1", "Un."]), segments(["2", "Deux."])]);
    const { publications } = store;
    const [one, two] = [keyOf(documentId, `j${jobIds[0]}-s1`), keyOf(documentId, `j${jobIds[1]}-s1`)];
    assert.equal(publications.intent(documentId, one, "fr"), null);
    const saved = publications.saveIntent({ documentId, blockKey: one, language: "fr", destinationId: 1, sourcePostId: 41 });
    assert.match(saved.startedAt, /^\d{4}-\d\d-\d\dT/);
    // Un nouvel essai ne rajeunit pas l'intention : sa date borne la recherche du brouillon provisoire.
    assert.deepEqual(publications.saveIntent({ documentId, blockKey: one, language: "fr", destinationId: 1, sourcePostId: 41 }), saved);
    assert.deepEqual(publications.intent(documentId, one, "fr"), saved);
    // Autre article source ou autre destination : c'est une autre liaison.
    assert.equal(publications.saveIntent({ documentId, blockKey: one, language: "fr", destinationId: 1, sourcePostId: 42 }).sourcePostId, 42);
    publications.clearIntent(documentId, one, "fr");
    assert.equal(publications.intent(documentId, one, "fr"), null);
    publications.saveIntent({ documentId, blockKey: one, language: "fr", destinationId: 1, sourcePostId: 41 });
    publications.saveIntent({ documentId, blockKey: two, language: "fr", destinationId: 2, sourcePostId: 7 });
    publications.saveRecord(record(documentId, `j${jobIds[0]}-s1`, "fr", 1));
    assert.equal(publications.forget(documentId, one, "fr"), true);
    assert.equal(publications.intent(documentId, one, "fr"), null, "oublier le lien efface l'intention");
    publications.forgetDestination(2);
    assert.equal(publications.intent(documentId, two, "fr"), null);
    publications.saveIntent({ documentId, blockKey: one, language: "fr", destinationId: 1, sourcePostId: 41 });
    assert.equal(store.deleteDocument(documentId).ok, true);
    assert.equal(publications.intent(documentId, one, "fr"), null);
  });

  test("intention de liaison : le relevé du site pris avant l'appel est gardé avec elle, et ne change pas à la reprise", () => {
    const { documentId, jobIds } = document([segments(["1", "Un."])]);
    const { publications } = store;
    const key = keyOf(documentId, `j${jobIds[0]}-s1`);
    const saved = publications.saveIntent({ documentId, blockKey: key, language: "fr", destinationId: 1, sourcePostId: 41, baseline: { maxPostId: 57 } });
    assert.deepEqual(saved.baseline, { maxPostId: 57 });
    assert.deepEqual(publications.saveIntent({ documentId, blockKey: key, language: "fr", destinationId: 1, sourcePostId: 41, baseline: { maxPostId: 99 } }), saved, "la reprise garde le premier relevé");
    assert.deepEqual(publications.intent(documentId, key, "fr"), saved);
    // Autre article source : autre liaison, autre relevé ; la liste des brouillons déjà présents se garde de même.
    assert.deepEqual(publications.saveIntent({ documentId, blockKey: key, language: "fr", destinationId: 1, sourcePostId: 42, baseline: { draftIds: [3, 8] } }).baseline, { draftIds: [3, 8] });
    assert.equal(publications.saveIntent({ documentId, blockKey: key, language: "fr", destinationId: 1, sourcePostId: 43 }).baseline, undefined);
    // Une valeur illisible dans la base ne vaut pas relevé.
    store.close();
    const db = new DatabaseSync(join(dataDir, "vision.sqlite"));
    db.exec("UPDATE publish_intents SET baseline = '{\"maxPostId\":\"x\"}'");
    db.close();
    store = openStore(dataDir, { profiles });
    assert.equal(store.publications.intent(documentId, key, "fr")!.baseline, undefined);
  });

  test("migration vers la version 14 : la colonne du relevé est ajoutée, les intentions gardées restent ; rouvrir ne change rien", () => {
    const { documentId, jobIds } = document([segments(["1", "Un."])]);
    const key = keyOf(documentId, `j${jobIds[0]}-s1`);
    store.publications.saveIntent({ documentId, blockKey: key, language: "fr", destinationId: 1, sourcePostId: 41 });
    store.close();
    const version = (db: DatabaseSync) => (db.prepare("PRAGMA user_version").get() as { user_version: number }).user_version;
    let db = new DatabaseSync(join(dataDir, "vision.sqlite"));
    db.exec("ALTER TABLE publish_intents DROP COLUMN baseline; PRAGMA user_version = 13");
    db.close();
    store = openStore(dataDir, { profiles });
    const kept = store.publications.intent(documentId, key, "fr")!;
    assert.deepEqual([kept.sourcePostId, kept.baseline], [41, undefined], "intention d'avant : sans relevé");
    assert.deepEqual(store.publications.saveIntent({ documentId, blockKey: key, language: "en", destinationId: 1, sourcePostId: 41, baseline: { maxPostId: 5 } }).baseline, { maxPostId: 5 });
    store.close();
    // Idempotente : une base à jour dont la version a été perdue se rouvre sans erreur, sans rien perdre.
    db = new DatabaseSync(join(dataDir, "vision.sqlite"));
    assert.equal(version(db), 15);
    db.exec("PRAGMA user_version = 13");
    db.close();
    store = openStore(dataDir, { profiles });
    assert.deepEqual(store.publications.intent(documentId, key, "en")!.baseline, { maxPostId: 5 });
    store.close();
    db = new DatabaseSync(join(dataDir, "vision.sqlite"));
    assert.equal(version(db), 15);
    db.close();
    store = openStore(dataDir, { profiles });
  });

  test("migration vers la version 15 : date vue sur le site, liens gardés intacts ; rouvrir ne change rien", () => {
    const { documentId, jobIds } = document([segments(["1", "Un."])]);
    const blockId = `j${jobIds[0]}-s1`;
    store.publications.saveRecord(record(documentId, blockId, "ru", 1, { remoteStatus: "publish", sentSha256: "a".repeat(64), sentAt: "2099-01-01T00:00:00.000Z" }));
    store.publications.saveRecord(record(documentId, blockId, "fr", 1, { remoteStatus: "publish", attached: true }));
    store.close();
    let db = new DatabaseSync(join(dataDir, "vision.sqlite"));
    const created = (db.prepare("SELECT created_at FROM documents WHERE id = ?").get(documentId) as { created_at: string }).created_at;
    for (const column of ["remote_date", "sent_date", "sent_date_at"]) db.exec(`ALTER TABLE publications DROP COLUMN ${column}`);
    db.exec("PRAGMA user_version = 14");
    db.close();
    store = openStore(dataDir, { profiles });
    const [kept] = store.publications.records(documentId);
    // Quand la date a été envoyée n'est pas su : après l'arrivée du document, c'est sûr. Un lien jamais envoyé n'en reçoit pas.
    assert.deepEqual([kept!.postId, kept!.remoteStatus, kept!.remoteDate, kept!.sentDate, kept!.sentDateAt], [41, "publish", undefined, undefined, created]);
    assert.equal(store.publications.records(documentId).find((candidate) => candidate.language === "fr")!.sentDateAt, undefined);
    const dated = { remoteDate: "2026-12-26T12:00:00", sentDate: "1928-10-04T12:00:00", sentDateAt: "2026-12-20T12:00:00.000Z" };
    store.publications.saveRecord({ ...kept!, ...dated });
    store.close();
    db = new DatabaseSync(join(dataDir, "vision.sqlite"));
    db.exec("PRAGMA user_version = 14");
    db.close();
    store = openStore(dataDir, { profiles });
    const [again] = store.publications.records(documentId);
    assert.deepEqual({ remoteDate: again!.remoteDate, sentDate: again!.sentDate, sentDateAt: again!.sentDateAt }, dated);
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
