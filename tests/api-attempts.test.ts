// Routes des essais : relance, essai retenu, suppression, comparaison — vraie base temporaire et faux
// fournisseurs dont la réponse dépend du modèle demandé (données fictives).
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
  schema: { type: "object", additionalProperties: false, properties: { nom: { type: ["string", "null"] }, lieu: { type: ["string", "null"] } } },
};
const profiles = new Map([[fiche.id, fiche]]);
// « nom » dépend du modèle ; le modèle « panne » échoue.
const fakeProvider = (id: string, local: boolean, doublePassOf?: string): Provider => ({
  id, local, defaultModel: `${id}-defaut`, ...(doublePassOf && { doublePassOf }),
  extract: async (request) => {
    if (request.model === "panne") throw Object.assign(new Error("panne fictive"), { code: "provider" });
    const model = request.model ?? `${id}-defaut`;
    return { data: { nom: `Lu par ${model}`, lieu: "Paris" }, raw: "{}", model, durationMs: 9 };
  },
});
const providers = [fakeProvider("ollama", true), fakeProvider("gemini", false), fakeProvider("ollama-ocr", true, "ollama")];
const getProvider = (id: string): Provider => {
  const found = providers.find((provider) => provider.id === id);
  if (!found) throw new Error(`Fournisseur inconnu : ${id}`);
  return found;
};

const root = mkdtempSync(join(tmpdir(), "vision-api-essais-"));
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
  runner = createRunner(store, { profiles, getProvider, pollMs: 10, log: () => {}, logError: () => {} });
  const server = createApiServer({
    store, profiles, listProviders: () => providers, getProvider, defaultProvider: "ollama", presets: store.presets,
    origins: [], maxImageBytes: 64, maxBodyBytes: 65536, logError: () => {}, webDir: join(root, "web"),
  });
  servers.push(server);
  url = await listenLoopback(server, "127.0.0.1", 0);
});

let serial = 0;
const page = () => ({ name: `page-${serial}.png`, data: Buffer.concat([PNG, Buffer.from([++serial >> 8, serial & 255])]).toString("base64") });
const get = (path: string) => call(`${url}${path}`);
const post = (path: string, body: unknown = {}) => call(`${url}${path}`, { method: "POST", body });
const put = (path: string, body: unknown) => call(`${url}${path}`, { method: "PUT", body });
const del = (path: string) => call(`${url}${path}`, { method: "DELETE" });

async function document(pages: number, model = "m1"): Promise<{ documentId: number; jobIds: number[] }> {
  const res = await post("/documents", { profile: "fiche", model, pages: Array.from({ length: pages }, page) });
  assert.equal(res.status, 201);
  await runner.drain();
  return res.body;
}
/** Relance et attend la fin ; rend l'identifiant de l'essai. */
async function rerun(jobId: number, body: unknown): Promise<number> {
  const res = await post(`/jobs/${jobId}/attempts`, body);
  assert.equal(res.status, 201, res.text);
  await runner.drain();
  return res.body.attempts[0].attemptId;
}

describe("POST /jobs/:id/attempts", () => {
  test("relance avec un autre modèle : 201, deux essais visibles, le nouveau devient retenu", async () => {
    const { jobIds: [id] } = await document(1);
    const res = await post(`/jobs/${id}/attempts`, { model: "m2" });
    assert.equal(res.status, 201);
    assert.deepEqual(Object.keys(res.body), ["attempts"]);
    const { attemptId } = res.body.attempts[0];
    assert.deepEqual(res.body.attempts, [{ jobId: id, attemptId }]);

    let job = (await get(`/jobs/${id}`)).body;
    assert.equal(job.state, "done");
    assert.equal(job.extraction.data.nom, "Lu par m1");
    assert.deepEqual(job.attempts.map((a: any) => [a.id, a.provider, a.model, a.state, a.retained]),
      [[id, "ollama", "m1", "done", true], [attemptId, "ollama", "m2", "pending", false]]);
    assert.equal("extraction" in job.attempts[0], false, "résumés sans données");
    const listed = (await get("/jobs")).body.jobs[0];
    assert.equal(listed.attemptCount, 2);
    assert.equal(listed.activeAttempt.state, "pending");

    await runner.drain();
    job = (await get(`/jobs/${id}`)).body;
    assert.equal(job.retainedAttemptId, attemptId);
    assert.equal(job.extraction.data.nom, "Lu par m2");
    assert.equal(job.attempts[1].durationMs, 9);
    const first = await get(`/jobs/${id}/attempts/${id}`);
    assert.equal(first.status, 200);
    assert.equal(first.body.extraction.data.nom, "Lu par m1");
    assert.equal(first.body.retained, false);
    assert.equal((await get(`/jobs/${id}/attempts/999`)).status, 404);
    assert.equal((await get(`/jobs/${id}/attempts/abc`)).status, 404);
  });

  test("sans cible : celle de l'essai retenu ; fournisseur seul : son modèle par défaut", async () => {
    const { jobIds: [id] } = await document(1);
    await rerun(id!, {});
    await rerun(id!, { provider: "gemini" });
    const job = (await get(`/jobs/${id}`)).body;
    assert.deepEqual(job.attempts.map((a: any) => [a.provider, a.model, a.usedModel]),
      [["ollama", "m1", "m1"], ["ollama", "m1", "m1"], ["gemini", undefined, "gemini-defaut"]]);
  });

  test("double passe et montage : mêmes règles qu'à la soumission", async () => {
    const { jobIds: [id] } = await document(1);
    await rerun(id!, { provider: "ollama-ocr", reader: "lecteur", model: "interprete", withImage: true });
    const preset = store.presets.create({ name: "Distant", provider: "gemini", model: "gemini-rapide" });
    assert.ok(preset.ok);
    await rerun(id!, { preset: preset.preset.id });
    const { attempts } = (await get(`/jobs/${id}`)).body;
    assert.deepEqual([attempts[1].provider, attempts[1].model, attempts[1].reader, attempts[1].interpreter, attempts[1].withImage],
      ["ollama-ocr", "lecteur+interprete+image", "lecteur", "interprete", true]);
    assert.deepEqual([attempts[2].provider, attempts[2].model], ["gemini", "gemini-rapide"]);
  });

  test("demandes refusées sans rien créer", async () => {
    const { jobIds: [id] } = await document(1);
    const refused = async (body: unknown, status: number, code: string) => {
      const res = await post(`/jobs/${id}/attempts`, body);
      assert.deepEqual([res.status, res.body.error.code], [status, code], JSON.stringify(body));
    };
    await refused({ provider: "inconnu" }, 400, "unknown_provider");
    await refused({ provider: "ollama", reader: "lecteur", model: "m" }, 400, "invalid_request");
    await refused({ provider: "ollama-ocr", model: "seul" }, 400, "invalid_request");
    await refused({ model: "" }, 400, "invalid_request");
    await refused({ withImage: "oui" }, 400, "invalid_request");
    await refused({ preset: 999 }, 400, "unknown_preset");
    await refused({ preset: 1, model: "m2" }, 400, "invalid_request");
    await refused({ modele: "m2" }, 400, "invalid_request");
    await refused([], 400, "invalid_request");
    assert.equal((await post("/jobs/999/attempts", { model: "m2" })).status, 404);
    assert.equal((await get(`/jobs/${id}`)).body.attempts.length, 1);
  });
});

describe("relance d'un document ou d'une sélection de pages", () => {
  test("POST /documents/:id/attempts : toutes les pages, dans l'ordre", async () => {
    const { documentId, jobIds } = await document(3);
    const res = await post(`/documents/${documentId}/attempts`, { model: "m2" });
    assert.equal(res.status, 201);
    assert.deepEqual(res.body.attempts.map((a: any) => a.jobId), jobIds);
    assert.equal((await get("/queue")).body.pending, 3);
    await runner.drain();
    for (const id of jobIds) assert.equal((await get(`/jobs/${id}`)).body.extraction.data.nom, "Lu par m2");
    assert.equal((await post("/documents/999/attempts", { model: "m2" })).status, 404);
    assert.equal((await post(`/documents/${documentId}/attempts`, { provider: "inconnu" })).status, 400);
  });

  test("POST /attempts : une sélection, tout ou rien, 500 au plus", async () => {
    const { jobIds } = await document(3);
    const missing = await post("/attempts", { jobIds: [jobIds[0], 999], model: "m2" });
    assert.equal(missing.status, 404);
    assert.deepEqual(missing.body.error.details, { missing: [999] });
    assert.equal((await get("/queue")).body.pending, 0);
    for (const bad of [{}, { jobIds: [] }, { jobIds: [0] }, { jobIds: ["1"] }, { jobIds: Array.from({ length: 501 }, (_, i) => i + 1) }, { jobIds: [jobIds[0]], autre: 1 }]) {
      assert.equal((await post("/attempts", bad)).status, 400, JSON.stringify(bad).slice(0, 60));
    }
    const res = await post("/attempts", { jobIds: [jobIds[2], jobIds[0], jobIds[2]], provider: "gemini", model: "g1" });
    assert.equal(res.status, 201);
    assert.deepEqual(res.body.attempts.map((a: any) => a.jobId), [jobIds[2], jobIds[0]], "une page citée deux fois n'est relancée qu'une fois");
    await runner.drain();
    assert.deepEqual((await get("/jobs")).body.jobs.map((j: any) => [j.usedModel, j.attemptCount]), [["g1", 2], ["m1", 1], ["g1", 2]]);
  });
});

describe("essai retenu, annulation, suppression", () => {
  test("page relue : le nouvel essai ne devient pas retenu ; PUT /jobs/:id/retained le désigne", async () => {
    const { jobIds: [id] } = await document(1);
    assert.equal((await post(`/jobs/${id}/reviews`, { data: { nom: "Relu", lieu: "Paris" } })).status, 201);
    const second = await rerun(id!, { model: "m2" });
    const failed = await rerun(id!, { model: "panne" });
    assert.equal((await get(`/jobs/${id}`)).body.retainedAttemptId, id);

    assert.equal((await put(`/jobs/${id}/retained`, { attemptId: failed })).status, 409);
    assert.equal((await put(`/jobs/${id}/retained`, { attemptId: 999 })).status, 404);
    assert.equal((await put(`/jobs/${id}/retained`, { attemptId: "x" })).status, 400);
    const res = await put(`/jobs/${id}/retained`, { attemptId: second });
    assert.equal(res.status, 200);
    assert.equal(res.body.retainedAttemptId, second);
    assert.equal(res.body.extraction.data.nom, "Lu par m2");
    assert.equal(res.body.reviews.length, 1);
    assert.deepEqual(res.body.diff, [{ path: "nom", extracted: "Lu par m2", reviewed: "Relu" }]);

    // Essai en erreur : relancé, puis annulé.
    const retried = await post(`/jobs/${id}/attempts/${failed}/retry`);
    assert.equal(retried.status, 200);
    assert.equal(retried.body.attempts[2].state, "pending");
    assert.equal((await post(`/jobs/${id}/attempts/${failed}/cancel`)).body.attempts[2].state, "cancelled");
    assert.equal((await post(`/jobs/${id}/attempts/${failed}/cancel`)).status, 409);
    assert.equal((await post(`/jobs/${id}/attempts/${second}/retry`)).status, 409);
    assert.equal((await post(`/jobs/${id}/attempts/999/retry`)).status, 404);
  });

  test("DELETE /jobs/:id/attempts/:attemptId : jamais le dernier ; l'essai retenu supprimé cède sa place", async () => {
    const { jobIds: [id] } = await document(1);
    const last = await del(`/jobs/${id}/attempts/${id}`);
    assert.deepEqual([last.status, last.body.error.code], [409, "last_attempt"]);
    const second = await rerun(id!, { model: "m2" });
    assert.equal((await del(`/jobs/${id}/attempts/999`)).status, 404);
    const res = await del(`/jobs/${id}/attempts/${second}`);
    assert.equal(res.status, 200);
    assert.deepEqual(res.body, { retainedAttemptId: id });
    const job = (await get(`/jobs/${id}`)).body;
    assert.deepEqual(job.attempts.map((a: any) => a.id), [id]);
    assert.equal(job.extraction.data.nom, "Lu par m1");
    // La suppression de la page emporte tout, comme avant.
    await rerun(id!, { model: "m3" });
    assert.deepEqual((await del(`/jobs/${id}`)).body, { deleted: { documents: 1, pages: 1, extractions: 2, reviews: 0 } });
  });
});

describe("GET /jobs/:id/compare", () => {
  test("valeur de chaque essai terminé et de la relecture, avec un état par essai", async () => {
    const { jobIds: [id] } = await document(1);
    const second = await rerun(id!, { model: "m2" });
    await rerun(id!, { model: "panne" });
    let res = await get(`/jobs/${id}/compare`);
    assert.equal(res.status, 200);
    assert.equal(res.body.review, null);
    assert.deepEqual(res.body.fields, ["nom", "lieu"]);
    assert.deepEqual(res.body.attempts.map((a: any) => [a.id, a.model, a.retained]), [[id, "m1", false], [second, "m2", true]], "essais terminés seulement");
    assert.deepEqual(res.body.persons, [{
      review: null,
      attempts: {
        [id!]: { present: true, values: { nom: "Lu par m1", lieu: "Paris" } },
        [second]: { present: true, values: { nom: "Lu par m2", lieu: "Paris" } },
      },
    }]);

    await post(`/jobs/${id}/reviews`, { data: { nom: "Ancienne relecture", lieu: null } });
    await post(`/jobs/${id}/reviews`, { data: { nom: "lu par M2", lieu: null } });
    res = await get(`/jobs/${id}/compare`);
    assert.deepEqual(Object.keys(res.body.review).sort(), ["author", "createdAt"]);
    assert.deepEqual(res.body.persons[0].review, { nom: "lu par M2", lieu: null }, "la dernière relecture");
    assert.deepEqual(res.body.persons[0].attempts[id!].statuses, { nom: "different", lieu: "extra" });
    assert.deepEqual(res.body.persons[0].attempts[second].statuses, { nom: "form", lieu: "extra" });
    assert.equal((await get("/jobs/999/compare")).status, 404);
  });
});
