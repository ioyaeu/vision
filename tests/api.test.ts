import { after, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import type { Server } from "node:http";
import { connect } from "node:net";
import { setTimeout as sleep } from "node:timers/promises";
import { createApiServer } from "../src/api/server.ts";
import type { ApiDeps } from "../src/api/server.ts";
import { assertLoopbackHost, listenLoopback } from "../src/api/loopback.ts";
import { detectImageMime } from "../src/api/images.ts";
import type { ServiceStore } from "../src/api/modules.ts";
import { FakeStore, GIF, JPEG, PNG, WEBP, call, getProvider, listProviders, profiles } from "./api-helpers.ts";

const servers: Server[] = [];
async function start(overrides: Partial<ApiDeps> = {}): Promise<{ url: string; store: FakeStore; logs: string[] }> {
  const store = new FakeStore();
  const logs: string[] = [];
  const server = createApiServer({
    store, profiles, listProviders, getProvider, defaultProvider: "ollama",
    origins: ["http://autorisee.test"], maxImageBytes: 64, logError: (m) => logs.push(m), ...overrides,
  });
  servers.push(server);
  const url = await listenLoopback(server, "127.0.0.1", 0);
  return { url, store, logs };
}
after(() => {
  for (const s of servers) { s.closeAllConnections(); s.close(); }
});

const page = (name: string, bytes: Buffer = PNG, extra: object = {}) => ({ name, data: bytes.toString("base64"), ...extra });
const submit = (url: string, body: unknown, headers: Record<string, string> = {}) =>
  call(`${url}/documents`, { method: "POST", body, headers });

describe("listes", () => {
  test("profils avec identifiant, version et schéma", async () => {
    const { url } = await start();
    const res = await call(`${url}/profiles`);
    assert.equal(res.status, 200);
    assert.deepEqual(res.body.profiles.map((p: any) => [p.id, p.version]), [["fiche", "2"], ["distant", "1"]]);
    assert.deepEqual(res.body.profiles[0].schema, { type: "object" });
    assert.equal(res.headers["cache-control"], "no-store");
  });

  test("fournisseurs, avec le choix par défaut", async () => {
    const { url } = await start();
    const res = await call(`${url}/providers`);
    assert.deepEqual(res.body.providers, [
      { id: "ollama", local: true, defaultModel: "ollama-defaut", default: true },
      { id: "gemini", local: false, defaultModel: "gemini-defaut", default: false },
    ]);
  });
});

describe("soumission", () => {
  test("une page par image, format reconnu par les octets, auteur local", async () => {
    const { url, store } = await start();
    const res = await submit(url, {
      profile: "fiche",
      author: "usurpateur",
      pages: [page("a.jpg", PNG, { sourceUrl: "https://exemple.test/a" }), page("b.png", JPEG), page("c", WEBP)],
    });
    assert.equal(res.status, 201);
    assert.deepEqual(res.body, { documentId: 1, jobIds: [1, 2, 3] });
    const [doc] = store.submissions;
    assert.equal(doc.author, "local");
    assert.equal(doc.profileId, "fiche");
    assert.equal(doc.profileVersion, "2");
    assert.equal(doc.provider, "ollama");
    assert.equal(doc.model, undefined);
    assert.deepEqual(doc.pages.map((p) => [p.name, p.mime]), [["a.jpg", "image/png"], ["b.png", "image/jpeg"], ["c", "image/webp"]]);
    assert.deepEqual(doc.pages[0].bytes, PNG);
    assert.equal(doc.pages[0].sourceUrl, "https://exemple.test/a");
  });

  test("fournisseur et modèle : la demande prime sur le profil", async () => {
    const { url, store } = await start();
    await submit(url, { profile: "distant", pages: [page("a")] });
    await submit(url, { profile: "distant", provider: "ollama", pages: [page("a")] });
    await submit(url, { profile: "distant", model: "autre", pages: [page("a")] });
    assert.deepEqual(store.submissions.map((d) => [d.provider, d.model]), [
      ["gemini", "gemini-profil"], ["ollama", undefined], ["gemini", "autre"],
    ]);
  });

  test("demandes invalides refusées sans écriture", async () => {
    const { url, store } = await start();
    const cases: [unknown, number, string][] = [
      [{ profile: "nul", pages: [page("a")] }, 400, "unknown_profile"],
      [{ profile: "fiche", provider: "nul", pages: [page("a")] }, 400, "unknown_provider"],
      [{ profile: "fiche", pages: [] }, 400, "invalid_request"],
      [{ profile: "fiche" }, 400, "invalid_request"],
      [{ profile: "fiche", pages: [{ name: "a" }] }, 400, "invalid_request"],
      [{ profile: "fiche", pages: [{ data: PNG.toString("base64") }] }, 400, "invalid_request"],
      [{ profile: "fiche", pages: [{ name: "a", data: "pas du base64 !" }] }, 400, "invalid_request"],
      [{ profile: "fiche", model: 3, pages: [page("a")] }, 400, "invalid_request"],
      [[1, 2], 400, "invalid_request"],
    ];
    for (const [body, status, code] of cases) {
      const res = await submit(url, body);
      assert.equal(res.status, status, JSON.stringify(body));
      assert.equal(res.body.error.code, code, JSON.stringify(body));
    }
    assert.equal(store.submissions.length, 0);
  });

  test("JSON illisible et type de contenu non JSON", async () => {
    const { url, store } = await start();
    const bad = await call(`${url}/documents`, { method: "POST", raw: "{pas json" });
    assert.equal(bad.status, 400);
    const form = await submit(url, { profile: "fiche", pages: [page("a")] }, { "content-type": "text/plain" });
    assert.equal(form.status, 415);
    assert.equal(store.submissions.length, 0);
  });

  test("format non pris en charge : tout le lot est refusé", async () => {
    const { url, store } = await start();
    const res = await submit(url, { profile: "fiche", pages: [page("a"), page("b.png", GIF)] });
    assert.equal(res.status, 415);
    assert.equal(res.body.error.code, "unsupported_format");
    assert.match(res.body.error.message, /b\.png/);
    assert.equal(store.submissions.length, 0);
  });

  test("nom de page avec caractères de contrôle : refusé sans écriture", async () => {
    const { url, store } = await start();
    for (const name of ["a\u001b[2J", "a\nb", "a\u009bb", "a\u007f"]) {
      const res = await submit(url, { profile: "fiche", pages: [page(name)] });
      assert.equal(res.status, 400, JSON.stringify(name));
      assert.equal(res.body.error.code, "invalid_request");
    }
    assert.equal(store.submissions.length, 0);
  });

  test("envoi abandonné par le client : pas une erreur du service", async () => {
    const { url, store, logs } = await start();
    const socket = connect(Number(new URL(url).port), "127.0.0.1");
    socket.write("POST /documents HTTP/1.1\r\nHost: localhost\r\nContent-Type: application/json\r\nContent-Length: 1000\r\n\r\n{\"a\":");
    await sleep(50);
    socket.destroy();
    await sleep(100);
    assert.deepEqual(logs, []);
    assert.equal(store.submissions.length, 0);
    assert.equal((await call(`${url}/jobs`)).status, 200);
  });

  test("image trop grosse refusée sans écriture", async () => {
    const { url, store } = await start();
    const big = Buffer.concat([PNG, Buffer.alloc(64)]);
    const res = await submit(url, { profile: "fiche", pages: [page("a"), page("gros", big)] });
    assert.equal(res.status, 413);
    assert.equal(res.body.error.code, "image_too_large");
    assert.equal(store.submissions.length, 0);
  });

  test("requête trop grosse refusée, avec ou sans longueur annoncée", async () => {
    const { url, store } = await start({ maxBodyBytes: 1000 });
    for (const chunked of [false, true]) {
      const res = await call(`${url}/documents`, { method: "POST", raw: " ".repeat(300_000), chunked });
      assert.equal(res.status, 413);
      assert.equal(res.body.error.code, "body_too_large");
    }
    assert.equal(store.submissions.length, 0);
  });
});

describe("travaux", () => {
  let url: string;
  let store: FakeStore;
  beforeEach(async () => {
    ({ url, store } = await start());
    store.submit({
      profileId: "fiche", profileVersion: "2", provider: "ollama", author: "local",
      pages: [{ name: "a", bytes: PNG, mime: "image/png" }, { name: "b", bytes: PNG, mime: "image/png" }],
    });
    store.finish(1);
  });

  test("suivi : état, progression du document et extraction", async () => {
    const done = await call(`${url}/jobs/1`);
    assert.equal(done.status, 200);
    assert.equal(done.body.state, "done");
    assert.deepEqual(done.body.progress, { done: 1, total: 2 });
    assert.deepEqual(done.body.extraction.data, { nom: "Exemple" });
    const pending = await call(`${url}/jobs/2`);
    assert.equal(pending.body.state, "pending");
    assert.equal(pending.body.extraction, undefined);
  });

  test("suivi : différence après relecture, quand la base la fournit", async () => {
    assert.equal((await call(`${url}/jobs/2`)).body.diff, undefined);
    const difference = [{ path: "nom", extracted: "a", reviewed: "b" }];
    Object.assign(store, { diff: (id) => (id === 1 ? difference : null) } satisfies Pick<ServiceStore, "diff">);
    assert.equal((await call(`${url}/jobs/2`)).body.diff, undefined);
    assert.deepEqual((await call(`${url}/jobs/1`)).body.diff, difference);
  });

  test("suivi : les autres travaux de la base ne sont pas relus", async () => {
    store.listJobs = () => { throw new Error("toute la base a été lue"); };
    const res = await call(`${url}/jobs/1`);
    assert.equal(res.status, 200);
    assert.deepEqual(res.body.progress, { done: 1, total: 2 });
  });

  test("liste paginée par limit et offset ; valeurs invalides refusées", async () => {
    const ids = async (query: string) => (await call(`${url}/jobs?${query}`)).body.jobs.map((j: any) => j.id);
    assert.deepEqual(await ids("limit=1"), [1]);
    assert.deepEqual(await ids("offset=1"), [2]);
    assert.deepEqual(await ids("limit=1&offset=1&state=pending"), []);
    for (const query of ["limit=0", "limit=-1", "limit=1001", "limit=abc", "offset=-1", "offset=1.5"]) {
      const res = await call(`${url}/jobs?${query}`);
      assert.equal(res.status, 400, query);
      assert.equal(res.body.error.code, "invalid_request");
    }
  });

  test("liste, filtrée par état, sans les réponses des modèles", async () => {
    const all = await call(`${url}/jobs`);
    assert.deepEqual(all.body.jobs.map((j: any) => j.id), [1, 2]);
    assert.equal(all.body.jobs[0].extraction, undefined);
    assert.equal(all.body.jobs[0].reviews, 0, "un nombre, pas les relectures");
    assert.equal(all.body.total, 2);
    const pending = await call(`${url}/jobs?state=pending`);
    assert.deepEqual(pending.body.jobs.map((j: any) => j.id), [2]);
    assert.equal((await call(`${url}/jobs?state=nimporte`)).status, 400);
  });

  test("lecture d'une extraction", async () => {
    const res = await call(`${url}/jobs/1/extraction`);
    assert.equal(res.status, 200);
    assert.equal(res.body.model, "m");
    const none = await call(`${url}/jobs/2/extraction`);
    assert.equal(none.status, 404);
    assert.equal(none.body.error.code, "not_found");
  });

  test("identifiant inconnu : introuvable", async () => {
    for (const [method, path] of [
      ["GET", "/jobs/99"], ["GET", "/jobs/abc"], ["GET", "/jobs/99/extraction"],
      ["POST", "/jobs/99/cancel"], ["POST", "/jobs/99/retry"], ["GET", "/rien"],
    ]) {
      const res = await call(`${url}${path}`, { method });
      assert.equal(res.status, 404, `${method} ${path}`);
      assert.equal(res.body.error.code, "not_found");
    }
    const review = await call(`${url}/jobs/99/reviews`, { method: "POST", body: { data: {} } });
    assert.equal(review.status, 404);
  });

  test("méthode non prévue", async () => {
    const res = await call(`${url}/jobs/1`, { method: "PUT" });
    assert.equal(res.status, 405);
    assert.equal(res.headers.allow, "GET, DELETE");
  });

  test("relecture enregistrée avec l'auteur local", async () => {
    const res = await call(`${url}/jobs/1/reviews`, { method: "POST", body: { data: { nom: "Corrigé" }, author: "x" } });
    assert.equal(res.status, 201);
    assert.equal(res.body.reviews.length, 1);
    assert.equal(res.body.reviews[0].author, "local");
    assert.deepEqual(res.body.extraction.data, { nom: "Exemple" });
  });

  test("relecture invalide refusée avec les erreurs", async () => {
    const res = await call(`${url}/jobs/1/reviews`, { method: "POST", body: { data: { inconnu: 1 } } });
    assert.equal(res.status, 422);
    assert.equal(res.body.error.code, "invalid_review");
    assert.deepEqual(res.body.error.details, ["champ non prévu : inconnu"]);
    assert.equal(store.jobs.get(1)!.reviews.length, 0);
    const missing = await call(`${url}/jobs/1/reviews`, { method: "POST", body: {} });
    assert.equal(missing.status, 400);
  });

  test("annulation puis relance, et conflits", async () => {
    const cancelled = await call(`${url}/jobs/2/cancel`, { method: "POST" });
    assert.equal(cancelled.status, 200);
    assert.equal(cancelled.body.state, "cancelled");
    const retried = await call(`${url}/jobs/2/retry`, { method: "POST" });
    assert.equal(retried.status, 200);
    assert.equal(retried.body.state, "pending");
    for (const action of ["cancel", "retry"]) {
      const res = await call(`${url}/jobs/1/${action}`, { method: "POST" });
      assert.equal(res.status, 409);
      assert.equal(res.body.error.code, "conflict");
    }
  });
});

describe("accès", () => {
  test("origine non autorisée refusée sans effet", async () => {
    const { url, store } = await start();
    for (const origin of ["http://pirate.test", "null", "http://autorisee.test.pirate.test"]) {
      const get = await call(`${url}/jobs`, { headers: { origin } });
      assert.equal(get.status, 403, origin);
      assert.equal(get.body.error.code, "forbidden_origin");
      assert.equal(get.headers["access-control-allow-origin"], undefined);
      assert.equal((await submit(url, { profile: "fiche", pages: [page("a")] }, { origin })).status, 403);
      assert.equal((await call(`${url}/documents`, { method: "OPTIONS", headers: { origin } })).status, 403);
    }
    assert.equal(store.submissions.length, 0);
  });

  test("origine autorisée : en-têtes CORS et pré-requête", async () => {
    const { url } = await start();
    const origin = "http://autorisee.test";
    const preflight = await call(`${url}/documents`, {
      method: "OPTIONS", headers: { origin, "access-control-request-method": "POST" },
    });
    assert.equal(preflight.status, 204);
    assert.equal(preflight.headers["access-control-allow-origin"], origin);
    assert.match(String(preflight.headers["access-control-allow-headers"]), /content-type/i);
    const res = await submit(url, { profile: "fiche", pages: [page("a")] }, { origin });
    assert.equal(res.status, 201);
    assert.equal(res.headers["access-control-allow-origin"], origin);
    assert.equal(res.headers.vary, "Origin");
  });

  test("client sans origine accepté", async () => {
    const { url } = await start();
    assert.equal((await call(`${url}/jobs`)).status, 200);
  });

  test("en-tête Host étranger refusé (DNS rebinding)", async () => {
    const { url, store } = await start();
    const port = new URL(url).port;
    for (const host of ["pirate.test", `pirate.test:${port}`, "127.0.0.1.pirate.test", "localhost.pirate.test", `192.168.1.2:${port}`, "a@localhost"]) {
      const res = await call(`${url}/jobs`, { headers: { host } });
      assert.equal(res.status, 403, host);
      assert.equal(res.body.error.code, "forbidden_host");
    }
    assert.equal((await submit(url, { profile: "fiche", pages: [page("a")] }, { host: "pirate.test" })).status, 403);
    assert.equal(store.submissions.length, 0);
    for (const host of ["localhost", `localhost:${port}`, `127.0.0.1:${port}`, `[::1]:${port}`, "LOCALHOST:9000"]) {
      assert.equal((await call(`${url}/jobs`, { headers: { host } })).status, 200, host);
    }
  });

  test("erreur interne : aucun détail dans la réponse", async () => {
    const { url, store, logs } = await start();
    store.listJobs = () => { throw new Error("détail interne"); };
    const res = await call(`${url}/jobs`);
    assert.equal(res.status, 500);
    assert.equal(res.body.error.code, "internal");
    assert.doesNotMatch(res.text, /détail interne/);
    assert.equal(logs.length, 1);
  });
});

describe("boucle locale", () => {
  test("adresses acceptées", () => {
    for (const host of ["127.0.0.1", "127.1.2.3", "::1", "0:0:0:0:0:0:0:1", "localhost"]) assertLoopbackHost(host);
  });

  test("toute autre adresse est refusée en expliquant pourquoi", () => {
    for (const host of ["0.0.0.0", "::", "192.168.1.10", "10.0.0.1", "exemple.test", "", "127.0.0.1.pirate.test"]) {
      assert.throws(() => assertLoopbackHost(host), /authentification/, host);
    }
  });

  test("listenLoopback refuse avant d'écouter", async () => {
    const server = createApiServer({
      store: new FakeStore(), profiles, listProviders, getProvider,
      defaultProvider: "ollama", origins: [], maxImageBytes: 64,
    });
    await assert.rejects(listenLoopback(server, "0.0.0.0", 0), /authentification/);
    assert.equal(server.listening, false);
  });
});

test("formats reconnus par les octets", () => {
  assert.equal(detectImageMime(PNG), "image/png");
  assert.equal(detectImageMime(JPEG), "image/jpeg");
  assert.equal(detectImageMime(WEBP), "image/webp");
  assert.equal(detectImageMime(GIF), null);
  assert.equal(detectImageMime(Buffer.from("RIFF\x04\x00\x00\x00WAVE", "latin1")), null);
  assert.equal(detectImageMime(Buffer.alloc(0)), null);
});
