// Routes de l'interface de relecture, sur une vraie base temporaire et un faux fournisseur.
import { after, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApiServer } from "../src/api/server.ts";
import { listenLoopback } from "../src/api/loopback.ts";
import { createRunner, openStore } from "../src/store/index.ts";
import type { LocalStore } from "../src/store/index.ts";
import type { Profile, Provider, Runner } from "../src/types.ts";
import { GIF, JPEG, PNG, WEBP, call } from "./api-helpers.ts";

const fiche: Profile = {
  id: "fiche", version: "2", prompt: "Lis.", settings: {},
  schema: { type: "object", additionalProperties: false, properties: { nom: { type: ["string", "null"] } } },
  labels: { fr: { nom: { label: "Nom", help: "Tel qu'écrit." } }, en: { nom: { label: "Name" } } },
};
const sansLibelles: Profile = { id: "nu", version: "1", prompt: "Lis.", settings: {}, schema: { type: "object" } };
const profiles = new Map([[fiche.id, fiche], [sansLibelles.id, sansLibelles]]);
const provider: Provider = {
  id: "ollama", local: true, defaultModel: "faux-modele",
  extract: async (request) => ({ data: { nom: "Valeur extraite" }, raw: "{}", model: request.model ?? "faux-modele", durationMs: 9 }),
};
const getProvider = (id: string): Provider => {
  if (id !== provider.id) throw new Error(`Fournisseur inconnu : ${id}`);
  return provider;
};

const root = mkdtempSync(join(tmpdir(), "vision-api-review-"));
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
    origins: [], maxImageBytes: 64, maxBodyBytes: 4096, logError: () => {}, webDir: join(root, "web"),
  });
  servers.push(server);
  url = await listenLoopback(server, "127.0.0.1", 0);
});

// Images fictives distinctes : un en-tête reconnu suivi d'un octet.
const image = (n: number, header: Buffer = PNG) => Buffer.concat([header, Buffer.from([n])]);
const sha = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
const page = (n: number, name = `page-${n}.png`) => ({ name, data: image(n).toString("base64") });
const post = (path: string, body?: unknown) => call(`${url}${path}`, { method: "POST", body });
const review = (id: number) => post(`/jobs/${id}/reviews`, { data: { nom: "Valeur relue" } });

test("profils : libellés par langue, objet vide quand le profil n'en a pas", async () => {
  const res = await call(`${url}/profiles`);
  assert.deepEqual(res.body.profiles.map((p: any) => [p.id, p.labels]), [["fiche", fiche.labels], ["nu", {}]]);
});

describe("documents", () => {
  test("nom et référence à la soumission ; visibles dans le résumé et le détail des travaux", async () => {
    const res = await post("/documents", { profile: "fiche", name: "  Registre 12 ", reference: "AB-7", pages: [page(1)] });
    assert.equal(res.status, 201);
    const [id] = res.body.jobIds;
    const detail = (await call(`${url}/jobs/${id}`)).body;
    assert.equal(detail.documentName, "Registre 12");
    assert.equal(detail.documentReference, "AB-7");
    const [summary] = (await call(`${url}/jobs`)).body.jobs;
    assert.equal(summary.documentName, "Registre 12");
    assert.equal(summary.documentReference, "AB-7");
  });

  test("nom ou référence invalides : refus sans écriture ; vides : ignorés", async () => {
    for (const extra of [{ name: 3 }, { reference: ["a"] }, { name: "x".repeat(201) }, { reference: "y".repeat(201) }, { name: "a\u001b[2J" }]) {
      const res = await post("/documents", { profile: "fiche", pages: [page(1)], ...extra });
      assert.equal(res.status, 400, JSON.stringify(extra));
      assert.equal(res.body.error.code, "invalid_request");
    }
    assert.equal(store.countJobs(), 0);
    const res = await post("/documents", { profile: "fiche", name: "x".repeat(200), reference: "  ", pages: [page(1, "seule.png")] });
    assert.equal(res.status, 201);
    assert.equal("documentReference" in store.getJob(res.body.jobIds[0])!, false);
    const unnamed = await post("/documents", { profile: "fiche", name: "", pages: [page(2, "premiere.png")] });
    assert.equal(store.getJob(unnamed.body.jobIds[0])!.documentName, "premiere.png");
  });

  test("ajout de pages par lots : à la suite, et sans doublon quand un lot est renvoyé", async () => {
    const created = await post("/documents", { profile: "fiche", name: "Dossier", pages: [page(1), page(2)] });
    const { documentId, jobIds } = created.body;
    const lot = { pages: [page(3), page(4)] };
    const added = await post(`/documents/${documentId}/pages`, lot);
    assert.equal(added.status, 201);
    assert.deepEqual(Object.keys(added.body), ["jobIds"]);
    assert.equal(added.body.jobIds.length, 2);
    const again = await post(`/documents/${documentId}/pages`, lot);
    assert.equal(again.status, 201);
    assert.deepEqual(again.body, added.body);
    const overlap = await post(`/documents/${documentId}/pages`, { pages: [page(2, "autre-nom.png"), page(5)] });
    assert.equal(overlap.body.jobIds[0], jobIds[1]);

    const listed = (await call(`${url}/jobs?document=${documentId}`)).body;
    assert.equal(listed.total, 5);
    assert.deepEqual(listed.jobs.map((j: any) => [j.pageIndex, j.pageName]), [
      [0, "page-1.png"], [1, "page-2.png"], [2, "page-3.png"], [3, "page-4.png"], [4, "page-5.png"],
    ]);
  });

  test("ajout de pages : document inconnu, lot invalide, format refusé", async () => {
    const { documentId } = (await post("/documents", { profile: "fiche", pages: [page(1)] })).body;
    for (const id of ["999", "abc", "0", "1.5"]) {
      const res = await post(`/documents/${id}/pages`, { pages: [page(2)] });
      assert.equal(res.status, 404, id);
      assert.equal(res.body.error.code, "not_found");
    }
    const cases: [unknown, number, string][] = [
      [{}, 400, "invalid_request"], [{ pages: [] }, 400, "invalid_request"], [[page(2)], 400, "invalid_request"],
      [{ pages: [{ name: "a" }] }, 400, "invalid_request"],
      [{ pages: [page(2), { name: "b.gif", data: GIF.toString("base64") }] }, 415, "unsupported_format"],
      [{ pages: [page(2), { name: "gros", data: Buffer.concat([PNG, Buffer.alloc(64)]).toString("base64") }] }, 413, "image_too_large"],
    ];
    for (const [body, status, code] of cases) {
      const res = await post(`/documents/${documentId}/pages`, body);
      assert.equal(res.status, status, JSON.stringify(body).slice(0, 80));
      assert.equal(res.body.error.code, code);
    }
    assert.equal(store.countJobs(), 1);
    assert.equal((await call(`${url}/documents/${documentId}/pages`)).status, 405);
  });

  test("liste des documents avec avancement, pages relues, recherche et pagination", async () => {
    const a = (await post("/documents", { profile: "fiche", name: "Registre École", reference: "AB-7", model: "demande", pages: [page(1), page(2)] })).body;
    const b = (await post("/documents", { profile: "fiche", pages: [page(3, "isolee.png")] })).body;
    await runner.drain();
    await review(a.jobIds[0]);

    const all = await call(`${url}/documents`);
    assert.equal(all.status, 200);
    assert.equal(all.body.total, 2);
    const { createdAt, ...first } = all.body.documents[1];
    assert.ok(!Number.isNaN(Date.parse(createdAt)));
    assert.deepEqual(first, {
      id: a.documentId, name: "Registre École", reference: "AB-7", profileId: "fiche", provider: "ollama",
      model: "demande", progress: { done: 2, total: 2 }, reviewed: 1,
    });
    assert.equal(all.body.documents[0].id, b.documentId);
    assert.equal(all.body.documents[0].name, "isolee.png");
    assert.doesNotMatch(all.text, /Valeur/);

    const ids = async (query: string) => (await call(`${url}/documents?${query}`)).body.documents.map((d: any) => d.id);
    assert.deepEqual(await ids(`q=${encodeURIComponent("école")}`), [a.documentId]);
    assert.deepEqual(await ids("q=ab-7"), [a.documentId]);
    assert.deepEqual(await ids("q=rien"), []);
    assert.deepEqual(await ids("limit=1&offset=1"), [a.documentId]);
    assert.equal((await call(`${url}/documents?limit=1`)).body.total, 2);
    for (const query of ["limit=0", "offset=-1", `q=${"x".repeat(201)}`]) {
      assert.equal((await call(`${url}/documents?${query}`)).status, 400, query);
    }
  });
});

describe("reconnaissance par empreinte", () => {
  test("empreintes connues avec document, travail et état, sans donnée extraite", async () => {
    const a = (await post("/documents", { profile: "fiche", name: "Premier", pages: [page(1), page(2)] })).body;
    await runner.drain();
    await review(a.jobIds[0]);
    const b = (await post("/documents", { profile: "fiche", name: "Second", pages: [page(2)] })).body;

    const inconnue = "0".repeat(64);
    const res = await post("/pages/lookup", { sha256: [sha(image(1)), inconnue, sha(image(2))] });
    assert.equal(res.status, 200);
    assert.deepEqual(Object.keys(res.body), ["known"]);
    assert.equal(res.body.known.length, 2);
    const [first, second] = [sha(image(1)), sha(image(2))].map((h) => res.body.known.find((k: any) => k.sha256 === h));
    const { createdAt, ...rest } = first;
    assert.ok(!Number.isNaN(Date.parse(createdAt)));
    assert.deepEqual(rest, {
      sha256: sha(image(1)), documentId: a.documentId, documentName: "Premier", jobId: a.jobIds[0],
      state: "done", reviews: 1, profileId: "fiche", provider: "ollama", usedModel: "faux-modele",
    });
    assert.equal(second.jobId, b.jobIds[0], "le travail le plus récent");
    assert.equal(second.state, "pending");
    assert.doesNotMatch(res.text, /Valeur/);
    assert.deepEqual((await post("/pages/lookup", { sha256: [] })).body, { known: [] });
  });

  test("demande invalide refusée", async () => {
    const good = "a".repeat(64);
    const cases: unknown[] = [
      {}, [], { sha256: "abc" }, { sha256: [good.toUpperCase()] }, { sha256: [good.slice(1)] }, { sha256: [good + "0"] },
      { sha256: [12] }, { sha256: ["../" + good.slice(3)] }, { sha256: Array.from({ length: 1001 }, () => good) },
    ];
    for (const body of cases) {
      const res = await post("/pages/lookup", body);
      assert.equal(res.status, 400, JSON.stringify(body).slice(0, 80));
      assert.equal(res.body.error.code, "invalid_request");
    }
    assert.equal((await post("/pages/lookup", { sha256: Array.from({ length: 1000 }, () => good) })).status, 200);
    assert.equal((await call(`${url}/pages/lookup`)).status, 405);
  });
});

describe("travaux", () => {
  test("résumé enrichi dans la liste et le détail, sans donnée relue dans la liste", async () => {
    const { jobIds } = (await post("/documents", { profile: "fiche", model: "demande", name: "Dossier", pages: [page(1), page(2)] })).body;
    await runner.drain();
    await review(jobIds[0]);

    const list = await call(`${url}/jobs`);
    assert.equal(list.body.total, 2);
    const { createdAt, ...summary } = list.body.jobs[0];
    assert.ok(!Number.isNaN(Date.parse(createdAt)));
    assert.deepEqual(summary, {
      id: jobIds[0], documentId: 1, pageIndex: 0, pageName: "page-1.png", state: "done", tries: 1, retainedAttemptId: jobIds[0], attemptCount: 1, author: "local",
      profileId: "fiche", profileVersion: "2", provider: "ollama", model: "demande", usedModel: "demande",
      durationMs: 9, reviews: 1, documentName: "Dossier", errors: [], preparation: { rotation: 0, crop: null },
    });
    assert.equal(list.body.jobs[1].reviews, 0);
    assert.doesNotMatch(list.text, /Valeur/);

    const detail = (await call(`${url}/jobs/${jobIds[0]}`)).body;
    for (const [key, value] of Object.entries({ ...summary, reviews: undefined })) {
      if (value !== undefined) assert.deepEqual(detail[key], value, key);
    }
    assert.equal(detail.createdAt, createdAt);
    assert.equal(detail.reviews.length, 1, "le détail garde les relectures elles-mêmes");
    assert.deepEqual(detail.reviews[0].data, { nom: "Valeur relue" });
  });

  test("filtres reviewed, document et q ; total avant limit et offset", async () => {
    const a = (await post("/documents", { profile: "fiche", name: "Registre École", reference: "AB-7", pages: [page(1), page(2), page(3)] })).body;
    const b = (await post("/documents", { profile: "fiche", name: "Autre", pages: [page(4, "Annexe.png")] })).body;
    await runner.drain();
    await review(a.jobIds[1]);
    await post("/documents", { profile: "fiche", name: "Tardif", pages: [page(5)] });

    const list = async (query: string) => {
      const { body } = await call(`${url}/jobs?${query}`);
      return [body.jobs.map((j: any) => j.id), body.total];
    };
    assert.deepEqual(await list("reviewed=true"), [[a.jobIds[1]], 1]);
    assert.deepEqual(await list("reviewed=false&state=done"), [[a.jobIds[0], a.jobIds[2], b.jobIds[0]], 3]);
    assert.deepEqual(await list(`document=${b.documentId}`), [b.jobIds, 1]);
    assert.deepEqual(await list(`q=${encodeURIComponent("ÉCOLE")}`), [a.jobIds, 3]);
    assert.deepEqual(await list("q=ab-7&limit=1&offset=1"), [[a.jobIds[1]], 3]);
    assert.deepEqual(await list("q=annexe"), [b.jobIds, 1]);
    assert.deepEqual(await list("q=introuvable"), [[], 0]);
    assert.deepEqual(await list("q="), [[1, 2, 3, 4, 5], 5]);
    assert.deepEqual(await list("state=pending&limit=1"), [[5], 1]);
    assert.deepEqual(await list("document=999"), [[], 0]);
    for (const query of ["reviewed=oui", "reviewed=", "document=abc", "document=0", "document=-1", `q=${"x".repeat(201)}`]) {
      const res = await call(`${url}/jobs?${query}`);
      assert.equal(res.status, 400, query);
      assert.equal(res.body.error.code, "invalid_request");
    }
  });

  test("image d'une page : octets d'origine et type réel, quel que soit le nom", async () => {
    const pages = [
      { name: "a.png", data: image(1, JPEG).toString("base64") },
      { name: "b.jpg", data: WEBP.toString("base64") },
    ];
    const { jobIds } = (await post("/documents", { profile: "fiche", pages })).body;
    const jpeg = await call(`${url}/jobs/${jobIds[0]}/image`);
    assert.equal(jpeg.status, 200);
    assert.deepEqual(jpeg.bytes, image(1, JPEG));
    assert.equal(jpeg.headers["content-type"], "image/jpeg");
    assert.equal(jpeg.headers["cache-control"], "no-store");
    assert.equal(jpeg.headers["x-content-type-options"], "nosniff");
    const webp = await call(`${url}/jobs/${jobIds[1]}/image`);
    assert.deepEqual(webp.bytes, WEBP);
    assert.equal(webp.headers["content-type"], "image/webp");
    assert.equal((await call(`${url}/jobs/99/image`)).status, 404);
  });

  test("travail suivant à relire : suite du document, puis le plus ancien ailleurs, puis rien", async () => {
    const a = (await post("/documents", { profile: "fiche", pages: [page(1), page(2)] })).body.jobIds;
    const b = (await post("/documents", { profile: "fiche", pages: [page(3)] })).body.jobIds;
    assert.deepEqual((await call(`${url}/jobs/${a[0]}/next?reviewed=false`)).body, { id: null });
    await runner.drain();
    const next = async (id: number, query = "?reviewed=false") => (await call(`${url}/jobs/${id}/next${query}`)).body;
    assert.deepEqual(await next(b[0]), { id: a[0] });
    assert.deepEqual(await next(a[0]), { id: a[1] });
    assert.deepEqual(await next(a[0], ""), { id: a[1] });
    await review(a[1]);
    assert.deepEqual(await next(a[0]), { id: b[0] });
    await review(b[0]);
    assert.deepEqual(await next(a[0]), { id: null });
    assert.equal((await call(`${url}/jobs/99/next?reviewed=false`)).status, 404);
    assert.equal((await call(`${url}/jobs/${a[0]}/next?reviewed=true`)).status, 400);
  });
});

describe("file", () => {
  test("état : travaux restants, durée médiane par modèle utilisé, rien en cours", async () => {
    await post("/documents", { profile: "fiche", pages: [page(1), page(2)] });
    assert.deepEqual((await call(`${url}/queue`)).body, { paused: false, current: null, pending: 2, medianDurationMs: {} });
    await runner.drain();
    assert.deepEqual((await call(`${url}/queue`)).body, {
      paused: false, current: null, pending: 0, medianDurationMs: { "faux-modele": 9 },
    });
  });

  test("pause puis reprise : aucun travail ne démarre en pause, le premier en attente démarre à la reprise", async () => {
    const paused = await post("/queue/pause");
    assert.equal(paused.status, 200);
    assert.deepEqual(paused.body, { paused: true, current: null, pending: 0, medianDurationMs: {} });
    const { jobIds } = (await post("/documents", { profile: "fiche", pages: [page(1), page(2)] })).body;
    runner.start();
    try {
      await new Promise((resolve) => setTimeout(resolve, 60));
      assert.deepEqual((await call(`${url}/queue`)).body, { paused: true, current: null, pending: 2, medianDurationMs: {} });
      assert.equal((await post("/queue/pause")).body.paused, true);

      const resumed = await post("/queue/resume");
      assert.equal(resumed.status, 200);
      assert.equal(resumed.body.paused, false);
      for (let i = 0; i < 400 && store.getJob(jobIds[1])!.state !== "done"; i++) await new Promise((resolve) => setTimeout(resolve, 5));
      assert.equal(store.getJob(jobIds[0])!.state, "done");
      assert.equal(store.getJob(jobIds[1])!.state, "done");
    } finally {
      await runner.stop();
    }
  });

  test("travail en cours : identifiant, fournisseur, modèle et heure de début", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const slow: Provider = { ...provider, extract: async (request) => { await gate; return provider.extract(request); } };
    const waiting = createRunner(store, { profiles, getProvider: () => slow, pollMs: 10, log: () => {} });
    const { jobIds } = (await post("/documents", { profile: "fiche", model: "demande", pages: [page(1), page(2)] })).body;
    waiting.start();
    try {
      let body: any;
      for (let i = 0; i < 400 && !(body = (await call(`${url}/queue`)).body).current; i++) await new Promise((resolve) => setTimeout(resolve, 5));
      const { startedAt, ...current } = body.current;
      assert.deepEqual(current, { jobId: jobIds[0], attemptId: jobIds[0], provider: "ollama", model: "demande" });
      assert.ok(!Number.isNaN(Date.parse(startedAt)));
      assert.equal(body.pending, 1);
    } finally {
      release();
      await waiting.stop();
    }
  });

  test("méthodes non prévues", async () => {
    assert.equal((await post("/queue")).status, 405);
    assert.equal((await call(`${url}/queue/pause`)).status, 405);
    assert.equal((await call(`${url}/queue/resume`)).status, 405);
  });
});
