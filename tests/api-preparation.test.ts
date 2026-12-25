// API de préparation des pages, sur une vraie base temporaire et des images de synthèse.
import assert from "node:assert/strict";
import type { Server } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, afterEach, beforeEach, describe, test } from "node:test";
import sharp from "sharp";

import { listenLoopback } from "../src/api/loopback.ts";
import { createApiServer } from "../src/api/server.ts";
import type { ApiDeps } from "../src/api/server.ts";
import { ImageError } from "../src/images/index.ts";
import { openStore } from "../src/store/index.ts";
import type { LocalStore } from "../src/store/index.ts";
import { call, getProvider, listProviders, profiles } from "./api-helpers.ts";
import { QUADRANTS, fractions, near, pixel, png, quadrants } from "./images-helpers.ts";
import type { Scene } from "./images-helpers.ts";

const servers: Server[] = [];
let root: string;
let store: LocalStore;
let image: Buffer; // 80 × 40, quatre quadrants de couleur
let sheetImage: Buffer; // feuille claire sur fond sombre
const sheet = { cx: 300, cy: 220, w: 300, h: 340, value: 235 };
const scene: Scene = { width: 600, height: 440, background: 25, shapes: [sheet] };

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "vision-api-preparation-"));
  image = await quadrants(80, 40).png().toBuffer();
  sheetImage = await png(scene);
});
afterEach(() => {
  store?.close();
  rmSync(root, { recursive: true, force: true });
});
after(() => {
  for (const server of servers) { server.closeAllConnections(); server.close(); }
});

async function start(overrides: Partial<ApiDeps> = {}, storeDeps: Partial<Parameters<typeof openStore>[1]> = {}): Promise<string> {
  store = openStore(join(root, "data"), { profiles, ...storeDeps });
  const server = createApiServer({
    store, profiles, listProviders, getProvider, defaultProvider: "ollama",
    origins: [], maxImageBytes: 1024 * 1024, logError: () => {}, ...overrides,
  });
  servers.push(server);
  return listenLoopback(server, "127.0.0.1", 0);
}

const page = (name: string, bytes: Buffer, preparation?: unknown) =>
  ({ name, data: bytes.toString("base64"), ...(preparation !== undefined && { preparation }) });
const post = (url: string, body: unknown) => call(url, { method: "POST", body });
const put = (url: string, body: unknown) => call(url, { method: "PUT", body });
const size = async (bytes: Buffer) => {
  const { width, height } = await sharp(bytes).metadata();
  return [width, height];
};
const RIGHT_HALF = { rotation: 0, crop: { x: 0.5, y: 0, width: 0.5, height: 1 } };
const NONE = { rotation: 0, crop: null };

describe("soumission avec préparation", () => {
  test("POST /documents et POST /documents/:id/pages enregistrent la préparation de chaque page", async () => {
    const url = await start();
    const created = await post(`${url}/documents`, {
      profile: "fiche", pages: [page("a.png", image, { rotation: 90 }), page("b.png", sheetImage), page("c.png", Buffer.concat([image, Buffer.from("c")]), RIGHT_HALF)],
    });
    assert.equal(created.status, 201);
    const [a, b, c] = created.body.jobIds;
    assert.deepEqual((await call(`${url}/jobs/${a}`)).body.preparation, { rotation: 90, crop: null });
    assert.deepEqual((await call(`${url}/jobs/${b}`)).body.preparation, NONE);
    assert.deepEqual((await call(`${url}/jobs/${c}`)).body.preparation, RIGHT_HALF);
    const added = await post(`${url}/documents/${created.body.documentId}/pages`, {
      pages: [page("d.png", Buffer.concat([image, Buffer.from("d")]), { crop: { x: 0, y: 0.5, width: 1, height: 0.5 } })],
    });
    assert.equal(added.status, 201);
    assert.deepEqual((await call(`${url}/jobs/${added.body.jobIds[0]}`)).body.preparation, { rotation: 0, crop: { x: 0, y: 0.5, width: 1, height: 0.5 } });
    // Le résumé de la file la porte aussi.
    assert.deepEqual((await call(`${url}/jobs`)).body.jobs.map((job: any) => job.preparation.rotation), [90, 0, 0, 0]);
  });

  test("une préparation invalide refuse toute la soumission, avant la moindre écriture", async () => {
    const url = await start();
    for (const preparation of [{ rotation: 45 }, { crop: { x: 0.8, y: 0, width: 0.5, height: 1 } }, "tout", { rotation: 0, zoom: 2 }, null]) {
      const res = await post(`${url}/documents`, { profile: "fiche", pages: [page("a.png", image), page("b.png", sheetImage, preparation)] });
      assert.equal(res.status, 400, JSON.stringify(preparation));
      assert.equal(res.body.error.code, "invalid_request");
      assert.match(res.body.error.message, /Page 2/);
    }
    assert.equal(store.countJobs(), 0);
  });
});

describe("PUT /jobs/:id/preparation", () => {
  test("remplace la préparation et rend le travail ; rien n'est relancé", async () => {
    const url = await start();
    const { jobIds: [id] } = store.submit({
      profileId: "fiche", profileVersion: "2", provider: "ollama", author: "local", pages: [{ name: "a.png", bytes: image, mime: "image/png" }],
    });
    store.queue.claim();
    store.queue.complete(id!, { data: {}, raw: "{}", provider: "ollama", model: "m", profileId: "fiche", profileVersion: "2", durationMs: 1, preparation: NONE as any });

    const res = await put(`${url}/jobs/${id}/preparation`, { rotation: 180, crop: { x: 0.25, y: 0.25, width: 0.5, height: 0.5 } });
    assert.equal(res.status, 200);
    assert.equal(res.body.id, id);
    assert.deepEqual(res.body.preparation, { rotation: 180, crop: { x: 0.25, y: 0.25, width: 0.5, height: 0.5 } });
    assert.equal(res.body.state, "done");
    assert.equal(res.body.attempts, 1);
    assert.deepEqual(res.body.extraction.preparation, NONE);
    assert.equal(store.queueStatus().pending, 0);
    // Remplacement entier : un champ absent revient à sa valeur neutre.
    assert.deepEqual((await put(`${url}/jobs/${id}/preparation`, { rotation: 90 })).body.preparation, { rotation: 90, crop: null });
    assert.deepEqual((await put(`${url}/jobs/${id}/preparation`, {})).body.preparation, NONE);
  });

  test("entrées refusées", async () => {
    const url = await start();
    const { jobIds: [id] } = store.submit({
      profileId: "fiche", profileVersion: "2", provider: "ollama", author: "local", pages: [{ name: "a.png", bytes: image, mime: "image/png" }],
    });
    for (const body of [{ rotation: 30 }, { crop: { x: 0, y: 0, width: 2, height: 1 } }, { rotation: 0, autre: 1 }, [], "x", null]) {
      const res = await put(`${url}/jobs/${id}/preparation`, body);
      assert.equal(res.status, 400, JSON.stringify(body));
      assert.equal(res.body.error.code, "invalid_request");
    }
    assert.deepEqual(store.getJob(id!)!.preparation, NONE);
    assert.equal((await put(`${url}/jobs/999/preparation`, { rotation: 90 })).status, 404);
    assert.equal((await put(`${url}/jobs/abc/preparation`, { rotation: 90 })).status, 404);
    assert.equal((await call(`${url}/jobs/${id}/preparation`, { method: "PUT", raw: "{", headers: { "content-type": "application/json" } })).status, 400);
    assert.equal((await call(`${url}/jobs/${id}/preparation`, { method: "PUT", raw: "{}", headers: { "content-type": "text/plain" } })).status, 415);
    assert.equal((await call(`${url}/jobs/${id}/preparation`)).status, 405);
  });
});

describe("GET /jobs/:id/image?prepared=1", () => {
  test("rend l'image préparée ; sans le paramètre, l'originale", async () => {
    const url = await start();
    const { jobIds: [id] } = (await post(`${url}/documents`, { profile: "fiche", pages: [page("a.png", image, RIGHT_HALF)] })).body;
    const original = await call(`${url}/jobs/${id}/image`);
    assert.deepEqual(original.bytes, image);
    assert.deepEqual((await call(`${url}/jobs/${id}/image?prepared=0`)).bytes, image);
    const prepared = await call(`${url}/jobs/${id}/image?prepared=1`);
    assert.equal(prepared.status, 200);
    assert.equal(prepared.headers["content-type"], "image/png");
    assert.equal(prepared.headers["x-content-type-options"], "nosniff");
    assert.match(String(prepared.headers["cache-control"]), /no-store|no-cache/);
    assert.deepEqual(await size(prepared.bytes), [40, 40]);
    assert.ok(near(await pixel(prepared.bytes, 0.5, 0.25), QUADRANTS.topRight));
    // Après modification, l'image suit.
    await put(`${url}/jobs/${id}/preparation`, { rotation: 90 });
    assert.deepEqual(await size((await call(`${url}/jobs/${id}/image?prepared=1`)).bytes), [40, 80]);
    await put(`${url}/jobs/${id}/preparation`, {});
    assert.deepEqual((await call(`${url}/jobs/${id}/image?prepared=1`)).bytes, image);
  });

  test("paramètre invalide, travail inconnu, sharp absent", async () => {
    const message = "La préparation des images demande la bibliothèque sharp.";
    const url = await start({}, { prepareImage: async () => { throw new ImageError("unavailable", message); } });
    const { jobIds: [id, broken] } = (await post(`${url}/documents`, { profile: "fiche", pages: [page("a.png", image, RIGHT_HALF), page("b.png", sheetImage, RIGHT_HALF)] })).body;
    assert.equal((await call(`${url}/jobs/${id}/image?prepared=oui`)).status, 400);
    assert.equal((await call(`${url}/jobs/999/image?prepared=1`)).status, 404);
    const missing = await call(`${url}/jobs/${id}/image?prepared=1`);
    assert.equal(missing.status, 503);
    assert.deepEqual(missing.body.error, { code: "image_unavailable", message });
    // L'originale reste servie.
    assert.equal((await call(`${url}/jobs/${id}/image`)).status, 200);
    assert.equal((await call(`${url}/jobs/${broken}/image`)).status, 200);
  });
});

test("image préparée d'un contenu illisible : 422, sans détail du serveur", async () => {
  const url = await start();
  const header = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
  const { jobIds: [id] } = (await post(`${url}/documents`, { profile: "fiche", pages: [page("a.png", header, RIGHT_HALF)] })).body;
  const res = await call(`${url}/jobs/${id}/image?prepared=1`);
  assert.equal(res.status, 422);
  assert.equal(res.body.error.code, "image_unreadable");
  assert.equal(res.text.includes(root), false);
  assert.deepEqual((await call(`${url}/jobs/${id}/image`)).bytes, header);
});

describe("POST /images/detect", () => {
  const expected = fractions(scene, sheet);
  const close = (box: any, margin = 0.04) =>
    Math.abs(box.x - expected.x) <= margin && Math.abs(box.y - expected.y) <= margin &&
    Math.abs(box.x + box.width - expected.x - expected.width) <= margin && Math.abs(box.y + box.height - expected.y - expected.height) <= margin;

  test("image en base64 : cadre de la feuille et confiance", async () => {
    const url = await start();
    const res = await post(`${url}/images/detect`, { data: sheetImage.toString("base64") });
    assert.equal(res.status, 200);
    assert.deepEqual(Object.keys(res.body).sort(), ["box", "confidence"]);
    assert.ok(close(res.body.box), JSON.stringify(res.body.box));
    assert.ok(res.body.confidence >= 0.6 && res.body.confidence <= 1);
  });

  test("rien de sûr : { box: null }", async () => {
    const url = await start();
    const flat = await png({ width: 200, height: 200, background: 128, shapes: [] });
    assert.deepEqual((await post(`${url}/images/detect`, { data: flat.toString("base64") })).body, { box: null });
    // Les quadrants de couleur n'ont pas de feuille non plus.
    const res = await post(`${url}/images/detect`, { data: image.toString("base64") });
    assert.equal(res.status, 200);
    assert.equal(res.body.box, null);
  });

  test("par travail : l'image enregistrée, dans la rotation enregistrée ou demandée", async () => {
    const url = await start();
    const { jobIds: [id] } = (await post(`${url}/documents`, { profile: "fiche", pages: [page("a.png", sheetImage, { rotation: 90 })] })).body;
    const stored = await post(`${url}/images/detect`, { jobId: id });
    assert.equal(stored.status, 200);
    // Tournée d'un quart de tour, la feuille (300 × 340 dans 600 × 440) occupe 340 × 300 dans 440 × 600.
    assert.ok(Math.abs(stored.body.box.width - 340 / 440) < 0.08 && Math.abs(stored.body.box.height - 300 / 600) < 0.08, JSON.stringify(stored.body.box));
    const upright = await post(`${url}/images/detect`, { jobId: id, rotation: 0 });
    assert.ok(close(upright.body.box), JSON.stringify(upright.body.box));
    const turned = await post(`${url}/images/detect`, { data: sheetImage.toString("base64"), rotation: 90 });
    assert.deepEqual(turned.body.box, stored.body.box);
    assert.equal((await post(`${url}/images/detect`, { jobId: 999 })).status, 404);
  });

  test("entrées refusées", async () => {
    const url = await start({ maxImageBytes: 2048, maxBodyBytes: 1024 * 1024 });
    const data = image.toString("base64");
    const refused: [unknown, number, string][] = [
      [{}, 400, "invalid_request"],
      [{ data, jobId: 1 }, 400, "invalid_request"],
      [{ data: "pas du base64 !" }, 400, "invalid_request"],
      [{ data: 12 }, 400, "invalid_request"],
      [{ jobId: "1" }, 400, "invalid_request"],
      [{ jobId: 1.5 }, 400, "invalid_request"],
      [{ jobId: 0 }, 400, "invalid_request"],
      [{ data, rotation: 45 }, 400, "invalid_request"],
      [{ data, margin: 0.1 }, 400, "invalid_request"],
      [[data], 400, "invalid_request"],
      [{ data: Buffer.from("GIF89a-fictif").toString("base64") }, 415, "unsupported_format"],
      [{ data: sheetImage.toString("base64") }, 413, "image_too_large"],
      // En-tête de PNG sans image derrière.
      [{ data: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]).toString("base64") }, 422, "image_unreadable"],
    ];
    for (const [body, status, code] of refused) {
      const res = await post(`${url}/images/detect`, body);
      assert.equal(res.status, status, JSON.stringify(body).slice(0, 80));
      assert.equal(res.body.error.code, code);
    }
    assert.equal((await call(`${url}/images/detect`)).status, 405);
  });

  test("origine étrangère refusée, comme pour toute écriture", async () => {
    const url = await start();
    const res = await call(`${url}/images/detect`, { method: "POST", body: { data: image.toString("base64") }, headers: { origin: "http://ailleurs.test" } });
    assert.equal(res.status, 403);
  });
});
