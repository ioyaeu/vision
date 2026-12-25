// Durcissement de l'API : requêtes d'un autre site, en-têtes des réponses, images démesurées, reprise
// d'une soumission, cible des transformations, appariement d'une relecture (données fictives).
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, beforeEach, describe, test } from "node:test";
import { deflateSync } from "node:zlib";

import { main } from "../src/cli.ts";
import { loadConfig } from "../src/api/config.ts";
import { listenLoopback } from "../src/api/loopback.ts";
import { createApiServer } from "../src/api/server.ts";
import type { ApiDeps } from "../src/api/server.ts";
import { startService } from "../src/api/service.ts";
import { CONTENT_SECURITY_POLICY } from "../src/api/static.ts";
import { MAX_IMAGE_PIXELS, readDimensions } from "../src/images/dimensions.ts";
import { ImageError, prepare } from "../src/images/index.ts";
import { createPreparedCache } from "../src/store/prepared.ts";
import { createRunner, openStore } from "../src/store/index.ts";
import type { LocalStore } from "../src/store/index.ts";
import type { Profile, Provider, Runner } from "../src/types.ts";
import { call } from "./api-helpers.ts";

const ordres: Profile = {
  id: "ordres", version: "1", prompt: "Lis.", settings: {},
  schema: {
    type: "array",
    items: {
      type: "object", additionalProperties: false, required: ["numero", "texte", "suite"],
      properties: { numero: { type: ["string", "null"] }, texte: { type: ["string", "null"] }, suite: { type: "boolean" } },
    },
  },
  assembly: { textField: "texte", continuesField: "suite", keyFields: ["numero"] },
  transforms: [
    { id: "capitales", label: { fr: "En capitales" }, prompt: "CONSIGNE\n{{text}}" },
    { id: "resume", label: { fr: "Résumé" }, prompt: "Résume.", provider: "distant", model: "modele-distant" },
    { id: "muette", label: { fr: "Muette" }, prompt: "x", provider: "muet" },
  ],
};
const personnes: Profile = {
  id: "personnes", version: "1", prompt: "Lis.", settings: {},
  schema: { type: "array", items: { type: "object", additionalProperties: false, properties: { name: { type: ["string", "null"] }, age: { type: ["string", "null"] } } } },
};
const autre: Profile = { ...personnes, id: "autre" };
const profiles = new Map([[ordres.id, ordres], [personnes.id, personnes], [autre.id, autre]]);

/** PNG d'un pixel, avec les dimensions annoncées dans son en-tête ; `mark` distingue les images. */
function png(width = 1, height = 1, mark = 0): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const head = Buffer.alloc(8);
    head.writeUInt32BE(data.length, 0);
    head.write(type, 4, "latin1");
    return Buffer.concat([head, data, Buffer.alloc(4)]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", header),
    chunk("IDAT", deflateSync(Buffer.from([0, mark, mark, mark]))), chunk("IEND", Buffer.alloc(0)),
  ]);
}

const DATA: Record<number, unknown> = {
  1: [{ numero: "1", texte: "Premier ordre.", suite: false }],
  2: [{ name: "DURAND Camille", age: "30" }, { name: "MARTIN Alix", age: "41" }],
};
let providerCalls = 0;
function provider(id: string, extra: Partial<Provider> = {}): Provider {
  return {
    id, local: id.startsWith("ollama"), defaultModel: `${id}-defaut`,
    extract: async (request) => {
      const data = DATA[[1, 2, 3].find((mark) => png(1, 1, mark).equals(request.image)) ?? 0] ?? [];
      return { data, raw: JSON.stringify(data), model: request.model ?? `${id}-defaut`, durationMs: 4 };
    },
    generateText: async (request) => ({ text: "RÉÉCRIT", model: request.model ?? `${id}-defaut`, durationMs: 6 }),
    ...extra,
  };
}
const providers = [provider("ollama"), provider("distant"), provider("muet", { generateText: undefined })];
const getProvider = (id: string): Provider => providers.find((p) => p.id === id) ?? (() => { throw new Error(`Fournisseur inconnu : ${id}`); })();

const root = mkdtempSync(join(tmpdir(), "vision-api-durci-"));
const servers: Server[] = [];
const stores: LocalStore[] = [];
after(() => {
  for (const s of servers) { s.closeAllConnections(); s.close(); }
  for (const s of stores) { try { s.close(); } catch { /* déjà fermée */ } }
  rmSync(root, { recursive: true, force: true });
});

let count = 0;
let url: string;
let store: LocalStore;
let runner: Runner;
async function start(deps: Partial<ApiDeps> = {}): Promise<void> {
  store = openStore(join(root, `data-${++count}`), { profiles });
  stores.push(store);
  runner = createRunner(store, { profiles, getProvider, pollMs: 10, log: () => {}, logError: () => {} });
  const server = createApiServer({
    store, profiles, listProviders: () => providers, getProvider, defaultProvider: "ollama",
    origins: ["http://localhost:5173"], maxImageBytes: 4096, maxBodyBytes: 65536, logError: () => {}, webDir: join(root, "web"), ...deps,
  });
  servers.push(server);
  url = await listenLoopback(server, "127.0.0.1", 0);
}
beforeEach(() => start());

const page = (mark: number, name = `page-${mark}.png`) => ({ name, data: png(1, 1, mark).toString("base64") });
const post = (path: string, body?: unknown, headers: Record<string, string> = {}) => call(`${url}${path}`, { method: "POST", headers, ...(body !== undefined && { body }) });
async function submit(profile: string, marks: number[], extra: Record<string, unknown> = {}) {
  const reply = await post("/documents", { profile, pages: marks.map((mark) => page(mark)), ...extra });
  assert.equal(reply.status, 201, reply.text);
  await runner.drain();
  return reply.body as { documentId: number; jobIds: number[] };
}

describe("requêtes venues d'un autre site", () => {
  test("Sec-Fetch-Site « cross-site » est refusé, lectures comprises", async () => {
    for (const path of ["/jobs", "/documents", "/queue", "/profiles", "/providers/ollama/models"]) {
      const reply = await call(`${url}${path}`, { headers: { "sec-fetch-site": "cross-site" } });
      assert.deepEqual([reply.status, reply.body?.error.code], [403, "forbidden_fetch_site"], path);
    }
    const written = await post("/queue/pause", {}, { "sec-fetch-site": "cross-site" });
    assert.equal(written.status, 403);
    assert.equal(store.queueStatus().paused, false);
  });

  test("« same-site » n'est admis que pour une origine autorisée ; même origine, saisie directe et clients sans en-tête passent", async () => {
    const sameSite = (origin?: string) => call(`${url}/jobs`, { headers: { "sec-fetch-site": "same-site", ...(origin && { origin }) } });
    assert.equal((await sameSite()).status, 403);
    assert.equal((await sameSite("http://localhost:9999")).status, 403);
    assert.equal((await sameSite("http://localhost:5173")).status, 200);
    for (const value of ["same-origin", "none"]) {
      assert.equal((await call(`${url}/jobs`, { headers: { "sec-fetch-site": value } })).status, 200, value);
    }
    assert.equal((await call(`${url}/jobs`)).status, 200, "curl et la ligne de commande n'envoient pas l'en-tête");
  });

  test("toutes les réponses portent Cross-Origin-Resource-Policy: same-origin", async () => {
    const { jobIds } = await submit("ordres", [1]);
    const replies = [
      await call(`${url}/jobs`), await call(`${url}/jobs/${jobIds[0]}/image`), await call(`${url}/inconnu`),
      await call(`${url}/jobs`, { headers: { "sec-fetch-site": "cross-site" } }), await call(`${url}/jobs`, { method: "OPTIONS" }),
    ];
    for (const reply of replies) assert.equal(reply.headers["cross-origin-resource-policy"], "same-origin", String(reply.status));
  });
});

describe("liste des modèles", () => {
  test("GET ne lit que la mémoire et n'appelle jamais le fournisseur ; POST rafraîchit", async () => {
    const settings = {
      models: async (_id: string, refresh?: boolean) => { providerCalls++; return { models: [{ id: "m", local: true, vision: true, thinking: false }], fetchedAt: `appel-${providerCalls}-${refresh}` }; },
    } as unknown as ApiDeps["settings"];
    await start({ settings: { ...settings!, cachedModels: () => null } as ApiDeps["settings"] });
    providerCalls = 0;
    for (const path of ["/providers/ollama/models", "/providers/ollama/models?refresh=1"]) {
      const read = await call(`${url}${path}`);
      assert.deepEqual([read.status, read.body], [200, { fetchedAt: null }], path);
    }
    assert.equal(providerCalls, 0, "aucun appel au fournisseur sur un GET");
    const fresh = await post("/providers/ollama/models");
    assert.deepEqual([fresh.status, fresh.body.fetchedAt, providerCalls], [200, "appel-1-true", 1]);
  });
});

describe("en-têtes des réponses", () => {
  test("l'image d'une page n'est pas gardée par le navigateur", async () => {
    const { jobIds } = await submit("ordres", [1]);
    for (const path of [`/jobs/${jobIds[0]}/image`, `/jobs/${jobIds[0]}/image?prepared=1`]) {
      const reply = await call(`${url}${path}`);
      assert.deepEqual([reply.status, reply.headers["cache-control"]], [200, "no-store"], path);
    }
  });

  test("politique de la page : form-action limité, plus de data: pour les images", () => {
    assert.match(CONTENT_SECURITY_POLICY, /(^|; )form-action 'self'(;|$)/);
    assert.match(CONTENT_SECURITY_POLICY, /(^|; )img-src 'self' blob:(;|$)/);
    assert.doesNotMatch(CONTENT_SECURITY_POLICY, /data:/);
    const css = new URL("../web/assets/css/", import.meta.url);
    const used = readdirSync(css).map((name) => readFileSync(new URL(name, css), "utf8")).join("\n") + readFileSync(new URL("../web/index.html", import.meta.url), "utf8");
    assert.doesNotMatch(used, /url\(\s*["']?data:|src="data:/, "aucune image en data: dans l'interface");
  });

  test("JSON, image et export : Content-Security-Policy « default-src 'none' »", async () => {
    const { documentId, jobIds } = await submit("ordres", [1]);
    const paths = ["/jobs", `/jobs/${jobIds[0]}/image`, `/documents/${documentId}/blocks.txt`, `/documents/${documentId}/blocks.json`, "/inconnu"];
    for (const path of paths) {
      assert.equal((await call(`${url}${path}`)).headers["content-security-policy"], "default-src 'none'", path);
    }
  });
});

describe("images démesurées", () => {
  test("dimensions lues dans l'en-tête, sans décoder : PNG, JPEG, WebP", () => {
    assert.deepEqual(readDimensions(png(640, 480)), { width: 640, height: 480 });
    const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x04, 0x00, 0x00, 0xff, 0xc2, 0x00, 0x0b, 0x08, 0x01, 0xe0, 0x02, 0x80, 0x03, 0x00, 0x00, 0x00]);
    assert.deepEqual(readDimensions(jpeg), { width: 640, height: 480 });
    const vp8x = Buffer.concat([Buffer.from("RIFF\x00\x00\x00\x00WEBPVP8X\x0a\x00\x00\x00", "latin1"), Buffer.from([0, 0, 0, 0, 0x7f, 0x02, 0x00, 0xdf, 0x01, 0x00])]);
    assert.deepEqual(readDimensions(vp8x), { width: 640, height: 480 });
    const vp8l = Buffer.concat([Buffer.from("RIFF\x00\x00\x00\x00WEBPVP8L\x05\x00\x00\x00", "latin1"), Buffer.from([0x2f, 0x7f, 0xc2, 0x77, 0x00])]);
    assert.deepEqual(readDimensions(vp8l), { width: 640, height: 480 });
    const vp8 = Buffer.concat([Buffer.from("RIFF\x00\x00\x00\x00WEBPVP8 \x0a\x00\x00\x00", "latin1"), Buffer.from([0, 0, 0, 0x9d, 0x01, 0x2a, 0x80, 0x02, 0xe0, 0x01])]);
    assert.deepEqual(readDimensions(vp8), { width: 640, height: 480 });
    assert.equal(readDimensions(Buffer.from("pas une image")), null);
    assert.equal(readDimensions(png(640, 480).subarray(0, 12)), null);
  });

  test("soumission, ajout de pages et détection refusent une image de plus de 100 Mpx, avec un message clair", async () => {
    const huge = { name: "geante.png", data: png(20_000, 20_000).toString("base64") };
    const refused = await post("/documents", { profile: "ordres", pages: [page(1), huge] });
    assert.deepEqual([refused.status, refused.body.error.code], [413, "image_too_many_pixels"]);
    assert.match(refused.body.error.message, /geante\.png.*20000 × 20000/);
    assert.equal(store.listJobs().length, 0, "rien n'est enregistré");
    const { documentId } = await submit("ordres", [1]);
    assert.equal((await post(`/documents/${documentId}/pages`, { pages: [huge] })).status, 413);
    assert.equal((await post("/images/detect", { data: huge.data })).status, 413);
    // Juste sous la borne : acceptée.
    assert.equal(10_000 * 10_000 <= MAX_IMAGE_PIXELS, true);
    assert.equal((await post("/documents", { profile: "ordres", pages: [{ name: "grande.png", data: png(10_000, 10_000).toString("base64") }] })).status, 201);
  });

  test("la préparation refuse l'image avant de la décoder", async () => {
    await assert.rejects(prepare(png(20_000, 20_000), { rotation: 90 }), (error: unknown) =>
      error instanceof ImageError && error.code === "too_large" && /100/.test(error.message));
  });

  test("cache des images préparées : un seul calcul à la fois par clé", async () => {
    let running = 0;
    let most = 0;
    let calls = 0;
    const prepared = createPreparedCache(join(root, "cache-unique"), async (image) => {
      calls++;
      most = Math.max(most, ++running);
      await new Promise((resolve) => setTimeout(resolve, 20));
      running--;
      return image;
    });
    const sha = "a".repeat(64);
    const results = await Promise.all(Array.from({ length: 5 }, () => prepared(sha, { rotation: 90, crop: null }, () => Buffer.from("image"))));
    assert.deepEqual([calls, most, results.every((bytes) => bytes.equals(Buffer.from("image")))], [1, 1, true]);
  });
});

describe("reprise d'une soumission", () => {
  test("un document se retrouve par le jeton de la tentative qui l'a créé, et par lui seul", async () => {
    const old = await submit("autre", [1, 2]);
    const token = "tentative-0123456789abcdef";
    const none = await call(`${url}/submissions/${token}`);
    assert.deepEqual([none.status, none.body.error.code], [404, "not_found"]);

    const created = await submit("personnes", [1, 2, 3], { attemptToken: token });
    assert.notEqual(created.documentId, old.documentId);
    const found = await call(`${url}/submissions/${token}`);
    assert.equal(found.status, 200);
    assert.deepEqual({ documentId: found.body.documentId, profileId: found.body.profileId, provider: found.body.provider, jobs: found.body.pages.map((item: any) => item.jobId) },
      { documentId: created.documentId, profileId: "personnes", provider: "ollama", jobs: created.jobIds });
    assert.ok(found.body.pages.every((item: any) => /^[0-9a-f]{64}$/.test(item.sha256)));
  });

  test("le même jeton ne crée pas deux documents ; un jeton mal formé est refusé", async () => {
    const token = "tentative-fedcba9876543210";
    const first = await submit("personnes", [1], { attemptToken: token });
    const again = await post("/documents", { profile: "personnes", pages: [page(1)], attemptToken: token });
    assert.deepEqual([again.status, again.body.error.code, again.body.error.details], [409, "submission_exists", { documentId: first.documentId }]);
    assert.equal(store.listDocuments().total, 1);
    assert.equal((await post("/documents", { profile: "personnes", pages: [page(1)], attemptToken: "court" })).status, 400);
    assert.equal((await call(`${url}/submissions/${"x".repeat(200)}`)).status, 404);
  });
});

describe("transformations : où part le texte", () => {
  test("GET /documents/:id/blocks donne la cible résolue de chaque transformation", async () => {
    const { documentId } = await submit("ordres", [1], { model: "modele-du-document" });
    const { body } = await call(`${url}/documents/${documentId}/blocks`);
    assert.deepEqual(body.transformTargets, {
      capitales: { provider: "ollama", model: "modele-du-document", local: true },
      resume: { provider: "distant", model: "modele-distant", local: false },
      muette: null,
    });
    const plain = await submit("ordres", [1]);
    const view = await call(`${url}/documents/${plain.documentId}/blocks`);
    assert.deepEqual(view.body.transformTargets.capitales, { provider: "ollama", model: "ollama-defaut", local: true });
  });
});

describe("relecture rouverte", () => {
  test("le travail donne l'appariement des fiches relues aux fiches proposées, par identité", async () => {
    const { jobIds } = await submit("personnes", [2]);
    const before = await call(`${url}/jobs/${jobIds[0]}`);
    assert.equal(before.body.reviewMatch, undefined, "sans relecture, pas d'appariement");
    // La relecture retire la première fiche et corrige d'une lettre le nom de la seconde.
    const saved = await post(`/jobs/${jobIds[0]}/reviews`, { data: [{ name: "MARTIN Alyx", age: "41" }] });
    assert.equal(saved.status, 201, saved.text);
    assert.deepEqual(saved.body.reviewMatch, { pairs: [[0, 1]] }, "la fiche gardée est appariée à la sienne, pas à la première");
    const job = await call(`${url}/jobs/${jobIds[0]}`);
    assert.deepEqual(job.body.reviewMatch, { pairs: [[0, 1]] });
    const attempt = await call(`${url}/jobs/${jobIds[0]}/attempts/${job.body.retainedAttemptId}`);
    assert.deepEqual(attempt.body.reviewMatch, { pairs: [[0, 1]] });
    // Fiches intactes d'abord, puis le nom, puis le reste par rang ; une fiche en trop n'a pas de paire.
    const more = await post(`/jobs/${jobIds[0]}/reviews`, {
      data: [{ name: "PETIT Sacha", age: "12" }, { name: "GRAND Lou", age: "9" }, { name: "MARTIN Alix", age: "41" }],
    });
    assert.deepEqual(more.body.reviewMatch, { pairs: [[0, 0], [2, 1]] });
  });
});

describe("droits du dossier de données", () => {
  const modules = () => ({
    loadProfiles: () => profiles, getProvider, listProviders: () => providers, DEFAULT_PROVIDER: "ollama",
    openStore: (dir: string, deps: { profiles: Map<string, Profile> }) => openStore(dir, deps),
    createRunner: (opened: LocalStore, deps: any) => createRunner(opened, { ...deps, log: () => {}, logError: () => {} }),
    runEval: async () => 0,
  });

  test("dossier ouvert au groupe et aux autres : avertissement avec la commande, droits laissés tels quels",
    { skip: process.platform === "win32" }, async (t) => {
      const dataDir = join(root, "donnees ouvertes");
      mkdirSync(dataDir);
      chmodSync(dataDir, 0o755);
      const warnings: string[] = [];
      t.mock.method(console, "warn", (message: string) => warnings.push(message));
      const service = await startService(loadConfig({ VISION_DATA: dataDir, VISION_PORT: "0" }), modules() as never);
      await service.stop();
      const about = warnings.filter((message) => /chmod/.test(message));
      assert.equal(about.length, 1, warnings.join("\n"));
      assert.ok(about[0]!.includes(`chmod -R go-rwx '${dataDir}'`), about[0]);
      assert.match(about[0]!, /755/);
      assert.equal(statSync(dataDir).mode & 0o777, 0o755, "le service ne change pas les droits d'un dossier existant");

      chmodSync(dataDir, 0o700);
      warnings.length = 0;
      await (await startService(loadConfig({ VISION_DATA: dataDir, VISION_PORT: "0" }), modules() as never)).stop();
      assert.deepEqual(warnings.filter((message) => /chmod/.test(message)), []);
    });

  test("serve et submit restreignent l'umask du processus ; status et l'aide n'y touchent pas",
    { skip: process.platform === "win32" }, async () => {
      const previous = process.umask(0o022);
      try {
        const io = { env: { VISION_DATA: join(root, "umask") }, out: () => {}, err: () => {}, loadModules: async () => modules() as never };
        await main(["help"], io);
        assert.equal(process.umask(), 0o022);
        assert.equal(await main(["submit", join(root, "dossier-absent"), "--profile", "ordres"], io), 1);
        assert.equal(process.umask(), 0o077);
      } finally {
        process.umask(previous);
      }
    });
});

describe(".gitignore", () => {
  test("un dossier de données placé ailleurs dans le dépôt ne peut pas être commité", () => {
    const lines = readFileSync(new URL("../.gitignore", import.meta.url), "utf8").split("\n").map((line) => line.trim());
    for (const pattern of ["secret.key", "serve.lock", "store/", "prepared/", "*.sqlite*", "data/"]) {
      assert.ok(lines.includes(pattern), `${pattern} manque dans .gitignore`);
    }
  });
});
