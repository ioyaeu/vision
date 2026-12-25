// Routes de suppression, sur une vraie base temporaire et un faux fournisseur (données fictives).
import { after, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApiServer } from "../src/api/server.ts";
import { listenLoopback } from "../src/api/loopback.ts";
import { createRunner, openStore } from "../src/store/index.ts";
import type { LocalStore } from "../src/store/index.ts";
import type { Profile, Provider, Runner } from "../src/types.ts";
import { PNG, call } from "./api-helpers.ts";

const fiche: Profile = {
  id: "fiche", version: "2", prompt: "Lis.", settings: {},
  schema: { type: "object", additionalProperties: false, properties: { nom: { type: ["string", "null"] } } },
};
const profiles = new Map([[fiche.id, fiche]]);
const provider: Provider = {
  id: "ollama", local: true, defaultModel: "faux-modele",
  extract: async (request) => ({ data: { nom: "Valeur extraite" }, raw: "{}", model: request.model ?? "faux-modele", durationMs: 9 }),
};
const getProvider = (): Provider => provider;

const root = mkdtempSync(join(tmpdir(), "vision-api-suppression-"));
const servers: Server[] = [];
const stores: LocalStore[] = [];
after(() => {
  for (const s of servers) { s.closeAllConnections(); s.close(); }
  for (const s of stores) s.close();
  rmSync(root, { recursive: true, force: true });
});

let count = 0;
let url: string;
let store: LocalStore;
let runner: Runner;
beforeEach(async () => {
  store = openStore(join(root, `data-${++count}`), { profiles });
  stores.push(store);
  runner = createRunner(store, { profiles, getProvider, pollMs: 10, log: () => {} });
  const server = createApiServer({
    store, profiles, listProviders: () => [provider], getProvider, defaultProvider: "ollama",
    origins: ["http://autorisee.test"], maxImageBytes: 64, maxBodyBytes: 4096, logError: () => {}, webDir: join(root, "web"),
  });
  servers.push(server);
  url = await listenLoopback(server, "127.0.0.1", 0);
});

let serial = 0;
// Images fictives distinctes : un en-tête reconnu suivi de deux octets.
const page = (name = `page-${serial}.png`) =>
  ({ name, data: Buffer.concat([PNG, Buffer.from([++serial >> 8, serial & 255])]).toString("base64") });
const post = (path: string, body?: unknown) => call(`${url}${path}`, { method: "POST", body });
const del = (path: string, headers: Record<string, string> = {}) => call(`${url}${path}`, { method: "DELETE", headers });
const review = (id: number) => post(`/jobs/${id}/reviews`, { data: { nom: "Valeur relue" } });

/** Soumet un document de `pages` pages, les extrait, et relit les `reviewed` premières. */
async function document(pages: number, reviewed = 0): Promise<{ documentId: number; jobIds: number[] }> {
  const res = await post("/documents", { profile: "fiche", pages: Array.from({ length: pages }, () => page()) });
  assert.equal(res.status, 201);
  await runner.drain();
  for (const id of res.body.jobIds.slice(0, reviewed)) assert.equal((await review(id)).status, 201);
  return res.body;
}

describe("GET /documents/:id", () => {
  test("rend le document et les comptes de ce qu'une suppression emporterait", async () => {
    const { documentId, jobIds } = await document(3, 1);
    await review(jobIds[0]);
    const res = await call(`${url}/documents/${documentId}`);
    assert.equal(res.status, 200);
    assert.equal(res.body.id, documentId);
    assert.deepEqual(res.body.progress, { done: 3, total: 3 });
    assert.deepEqual(res.body.counts, { pages: 3, extractions: 3, reviews: 2 });
    assert.ok(!JSON.stringify(res.body).includes("Valeur"), "aucune donnée extraite ou relue");
  });

  test("404 si inconnu ou mal formé", async () => {
    for (const id of ["999", "abc", "0", "1.5"]) assert.equal((await call(`${url}/documents/${id}`)).status, 404, id);
  });
});

describe("DELETE /documents/:id", () => {
  test("supprime un document sans relecture et rend le compte", async () => {
    const { documentId, jobIds } = await document(2);
    const res = await del(`/documents/${documentId}`);
    assert.equal(res.status, 200);
    assert.deepEqual(res.body, { deleted: { documents: 1, pages: 2, extractions: 2, reviews: 0 } });
    assert.equal((await call(`${url}/jobs/${jobIds[0]}`)).status, 404);
    assert.equal((await call(`${url}/jobs/${jobIds[0]}/image`)).status, 404);
    assert.equal((await call(`${url}/documents`)).body.total, 0);
    assert.equal((await del(`/documents/${documentId}`)).status, 404);
  });

  test("404 si inconnu ou mal formé", async () => {
    for (const id of ["999", "abc", "0", "-1"]) {
      const res = await del(`/documents/${id}`);
      assert.equal(res.status, 404, id);
      assert.equal(res.body.error.code, "not_found");
    }
  });

  test("garde-fou : refus s'il y a des relectures, sauf reviews=delete", async () => {
    const { documentId, jobIds } = await document(2, 1);
    await review(jobIds[0]);
    const refused = await del(`/documents/${documentId}`);
    assert.equal(refused.status, 409);
    assert.equal(refused.body.error.code, "has_reviews");
    assert.deepEqual(refused.body.error.details, { reviews: 2, documents: [{ id: documentId, reviews: 2 }] });
    assert.equal((await call(`${url}/jobs/${jobIds[0]}`)).body.reviews.length, 2, "rien n'a été supprimé");

    for (const value of ["1", "true", "DELETE", ""]) {
      assert.equal((await del(`/documents/${documentId}?reviews=${value}`)).status, 400, value);
    }
    assert.equal((await call(`${url}/documents`)).body.total, 1);

    const done = await del(`/documents/${documentId}?reviews=delete`);
    assert.equal(done.status, 200);
    assert.deepEqual(done.body, { deleted: { documents: 1, pages: 2, extractions: 2, reviews: 2 } });
  });

  test("une origine non autorisée est refusée", async () => {
    const { documentId } = await document(1);
    assert.equal((await del(`/documents/${documentId}`, { origin: "http://ailleurs.test" })).status, 403);
    assert.equal((await call(`${url}/documents`)).body.total, 1);
  });
});

describe("DELETE /jobs/:id", () => {
  test("supprime une page ; la dernière emporte son document", async () => {
    const { documentId, jobIds } = await document(2);
    const first = await del(`/jobs/${jobIds[0]}`);
    assert.equal(first.status, 200);
    assert.deepEqual(first.body, { deleted: { documents: 0, pages: 1, extractions: 1, reviews: 0 } });
    assert.equal((await call(`${url}/jobs/${jobIds[1]}`)).body.pageIndex, 0);
    assert.deepEqual((await del(`/jobs/${jobIds[1]}`)).body, { deleted: { documents: 1, pages: 1, extractions: 1, reviews: 0 } });
    assert.equal((await call(`${url}/documents/${documentId}`)).status, 404);
    assert.equal((await del(`/jobs/${jobIds[1]}`)).status, 404);
    assert.equal((await del("/jobs/abc")).status, 404);
  });

  test("garde-fou des relectures", async () => {
    const { jobIds } = await document(2, 1);
    const refused = await del(`/jobs/${jobIds[0]}`);
    assert.equal(refused.status, 409);
    assert.equal(refused.body.error.code, "has_reviews");
    assert.equal(refused.body.error.details.reviews, 1);
    assert.equal((await del(`/jobs/${jobIds[1]}`)).status, 200, "une page non relue du même document part sans confirmation");
    assert.deepEqual((await del(`/jobs/${jobIds[0]}?reviews=delete`)).body,
      { deleted: { documents: 1, pages: 1, extractions: 1, reviews: 1 } });
  });
});

describe("POST /documents/delete", () => {
  test("suppression groupée, réponse détaillée", async () => {
    const a = await document(1);
    const b = await document(2);
    const c = await document(1);
    const res = await post("/documents/delete", { ids: [b.documentId, a.documentId] });
    assert.equal(res.status, 200);
    assert.deepEqual(res.body, {
      deleted: { documents: 2, pages: 3, extractions: 3, reviews: 0 },
      documents: [
        { id: b.documentId, deleted: { documents: 1, pages: 2, extractions: 2, reviews: 0 } },
        { id: a.documentId, deleted: { documents: 1, pages: 1, extractions: 1, reviews: 0 } },
      ],
    });
    assert.deepEqual((await call(`${url}/documents`)).body.documents.map((d: any) => d.id), [c.documentId]);
  });

  test("tout ou rien : un inconnu ou une relecture non confirmée, et rien ne part", async () => {
    const a = await document(1);
    const b = await document(2, 2);
    const missing = await post("/documents/delete", { ids: [a.documentId, 999] });
    assert.equal(missing.status, 404);
    assert.deepEqual(missing.body.error.details, { missing: [999] });

    const refused = await post("/documents/delete", { ids: [a.documentId, b.documentId] });
    assert.equal(refused.status, 409);
    assert.equal(refused.body.error.code, "has_reviews");
    assert.deepEqual(refused.body.error.details, { reviews: 2, documents: [{ id: b.documentId, reviews: 2 }] });
    assert.equal((await call(`${url}/documents`)).body.total, 2);

    const done = await post("/documents/delete?reviews=delete", { ids: [a.documentId, b.documentId] });
    assert.equal(done.status, 200);
    assert.deepEqual(done.body.deleted, { documents: 2, pages: 3, extractions: 3, reviews: 2 });
    assert.equal((await call(`${url}/documents`)).body.total, 0);
  });

  test("corps vérifié : liste de 1 à 500 identifiants", async () => {
    const { documentId } = await document(1);
    const bad: unknown[] = [
      {}, { ids: [] }, { ids: "1" }, { ids: [0] }, { ids: [1.5] }, { ids: ["1"] }, { ids: [-1] }, { ids: [null] }, [documentId],
      { ids: Array.from({ length: 501 }, (_, i) => i + 1) }, { ids: [documentId], autre: true },
    ];
    for (const body of bad) {
      const res = await post("/documents/delete", body);
      assert.equal(res.status, 400, JSON.stringify(body).slice(0, 60));
    }
    assert.equal((await call(`${url}/documents/delete`, { method: "POST", raw: "ids=1", headers: { "content-type": "text/plain" } })).status, 415);
    assert.equal((await call(`${url}/documents`)).body.total, 1);
    // 500 identifiants sont acceptés (ici inconnus pour la plupart : 404, rien ne part).
    const many = await post("/documents/delete", { ids: Array.from({ length: 500 }, (_, i) => i + 1) });
    assert.equal(many.status, 404);
    assert.equal(many.body.error.details.missing.length, 499);
    assert.equal((await call(`${url}/documents`)).body.total, 1);
  });
});

test("les routes annoncent leurs méthodes", async () => {
  const res = await call(`${url}/documents/1`, { method: "PUT" });
  assert.equal(res.status, 405);
  assert.equal(res.headers.allow, "GET, DELETE");
  assert.equal((await call(`${url}/documents/delete`)).status, 405);
});
