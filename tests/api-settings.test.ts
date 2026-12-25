// Réglages : clés d'API enregistrées, test de connexion, modèles disponibles, double passe et montages.
// Base réelle dans un dossier temporaire, faux serveurs pour Ollama et les fournisseurs distants, clés fictives.
import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { isLoopbackAddress, listenLoopback } from "../src/api/loopback.ts";
import type { Modules } from "../src/api/modules.ts";
import { createApiServer } from "../src/api/server.ts";
import type { ApiDeps } from "../src/api/server.ts";
import { startService } from "../src/api/service.ts";
import { createProviderSettings } from "../src/api/settings.ts";
import { loadConfig } from "../src/api/config.ts";
import { loadMasterKey } from "../src/secrets/vault.ts";
import { createRunner, openStore } from "../src/store/index.ts";
import type { ExtractRequest, Profile, Provider } from "../src/types.ts";
import { PNG, call } from "./api-helpers.ts";
import type { Reply } from "./api-helpers.ts";
import { closedUrl, fakeServer, json } from "./providers-helpers.ts";
import type { FakeServer, Handler } from "./providers-helpers.ts";

const KEY = "CLE-FICTIVE-gemini-4Tq9ZmW2xK7b";
const OTHER_KEY = "CLE-FICTIVE-gemini-8Hn3RpL5vD1c";
const ENV_KEY = "CLE-FICTIVE-env-gemini-6Jy2QsB9";
const MASTER = "11".repeat(32);
const OTHER_MASTER = "22".repeat(32);

const profile: Profile = {
  id: "fiche", version: "1", prompt: "Lis.", settings: {},
  schema: { type: "object", additionalProperties: false, required: ["nom"], properties: { nom: { type: ["string", "null"] } } },
};
const profiles = new Map([[profile.id, profile]]);

const extracted: Record<string, ExtractRequest[]> = {};
function provider(id: string, local: boolean, extra: Partial<Provider> = {}): Provider {
  return {
    id, local, defaultModel: `${id}-defaut`, ...extra,
    async extract(request) {
      (extracted[id] ??= []).push(request);
      return { data: { nom: "x" }, raw: "{}", model: request.model ?? `${id}-defaut`, durationMs: 1 };
    },
  };
}
const providers = [
  provider("ollama", true), provider("ollama-ocr", true, { doublePassOf: "ollama", defaultModel: "lecteur+interprete" }),
  provider("gemini", false), provider("openai", false), provider("mistral", false),
];
const listProviders = () => providers;
const getProvider = (id: string) => {
  const found = providers.find((candidate) => candidate.id === id);
  if (!found) throw new Error(`Fournisseur inconnu : ${id}`);
  return found;
};

const roots: string[] = [];
const cleanups: (() => Promise<unknown> | unknown)[] = [];
after(async () => {
  for (const cleanup of cleanups.reverse()) await cleanup();
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});
function tempDir(): string {
  const root = mkdtempSync(join(tmpdir(), "vision-api-settings-"));
  roots.push(root);
  return join(root, "data");
}
async function fake(handler: Handler): Promise<FakeServer> {
  const server = await fakeServer(handler);
  cleanups.push(() => server.close());
  return server;
}

interface Started {
  url: string; dataDir: string; logs: string[]; replies: Reply[]; settings: ReturnType<typeof createProviderSettings>;
  store: ReturnType<typeof openStore>;
  req(method: string, path: string, body?: unknown): Promise<Reply>;
}
interface StartOptions {
  env?: Record<string, string | undefined>; master?: string; dataDir?: string;
  baseUrls?: Record<string, string>; ollamaUrl?: string; deps?: Partial<ApiDeps>;
}
async function start(options: StartOptions = {}): Promise<Started> {
  const dataDir = options.dataDir ?? tempDir();
  const store = openStore(dataDir, { profiles });
  const logs: string[] = [];
  const replies: Reply[] = [];
  const settings = createProviderSettings({
    secrets: store.secrets, masterKey: loadMasterKey({ env: { VISION_SECRET_KEY: options.master ?? MASTER }, dataDir }),
    env: options.env ?? {}, listProviders, baseUrls: options.baseUrls, ollamaUrl: options.ollamaUrl,
  });
  const server = createApiServer({
    store, profiles, listProviders, getProvider, defaultProvider: "ollama", origins: [], maxImageBytes: 64,
    logError: (message) => logs.push(message), settings, presets: store.presets, ...options.deps,
  });
  const url = await listenLoopback(server, "127.0.0.1", 0);
  cleanups.push(() => new Promise((resolve) => {
    server.closeAllConnections();
    server.close(() => {
      try { store.close(); } catch { /* déjà fermée par le test */ }
      resolve(null);
    });
  }));
  const req = async (method: string, path: string, body?: unknown) => {
    const reply = await call(`${url}${path}`, { method, ...(body !== undefined && { body }) });
    replies.push(reply);
    return reply;
  };
  return { url, dataDir, logs, replies, store, req, settings };
}
const keyOf = (reply: Reply, id: string) => reply.body.providers.find((item: any) => item.id === id).key;

// Catalogue Gemini factice : accepte les clés listées, refuse les autres comme le vrai service.
const geminiCatalog = (accepted: string[]): Handler => (request, res) => {
  const key = String(request.headers["x-goog-api-key"]);
  if (!accepted.includes(key)) return json(res, 400, { error: { status: "INVALID_ARGUMENT", message: `API key not valid: ${key}` } });
  json(res, 200, { models: [
    { name: "models/gemini-2.5-flash", supportedGenerationMethods: ["generateContent"] },
    { name: "models/gemini-2.5-pro", supportedGenerationMethods: ["generateContent"], thinking: true },
    { name: "models/text-embedding-004", supportedGenerationMethods: ["embedContent"] },
  ] });
};

const GB = 1024 ** 3;
function ollamaServer(names: () => string[]): Handler {
  const shows: Record<string, unknown> = {
    "qwen3-vl:4b": { capabilities: ["completion", "vision"], details: { family: "qwen3vl" } },
    "bonsai-2:9b": { capabilities: ["completion"], details: { family: "bonsai" } },
    "gemma3:4b": { capabilities: ["completion", "vision"], details: { family: "gemma3" } },
    "relais": { capabilities: ["completion", "vision"], remote_host: "https://ollama.com:443", remote_model: "gros" },
  };
  return (request, res) => {
    if (request.path === "/api/version") return json(res, 200, { version: "0.12.6" });
    if (request.path === "/api/tags") return json(res, 200, { models: names().map((name) => ({ name, size: 3 * GB })) });
    if (request.path === "/api/show") return json(res, 200, shows[request.body.model] ?? {});
    json(res, 418, {});
  };
}

describe("clés enregistrées", () => {
  test("état par fournisseur : absente, enregistrée avec sa fin et sa date, puis supprimée", async () => {
    const s = await start();
    let list = await s.req("GET", "/settings/providers");
    assert.equal(list.status, 200);
    assert.deepEqual(list.body.providers.map((item: any) => item.id), ["ollama", "ollama-ocr", "gemini", "openai", "mistral"]);
    assert.deepEqual(list.body.providers[0], { id: "ollama", local: true, defaultModel: "ollama-defaut", key: { source: null } });
    assert.equal(list.body.providers[1].doublePassOf, "ollama");
    assert.deepEqual(list.body.providers[2], { id: "gemini", local: false, defaultModel: "gemini-defaut", key: { source: null } });

    const saved = await s.req("PUT", "/settings/providers/gemini/key", { key: `  ${KEY}\n` });
    assert.equal(saved.status, 200);
    assert.equal(saved.body.key.source, "stored");
    assert.equal(saved.body.key.lastFour, KEY.slice(-4));
    assert.match(saved.body.key.updatedAt, /^\d{4}-\d\d-\d\dT/);

    list = await s.req("GET", "/settings/providers");
    assert.deepEqual(keyOf(list, "gemini"), saved.body.key);
    assert.deepEqual(keyOf(list, "openai"), { source: null });

    // Remplacée : une seule clé par fournisseur.
    const replaced = await s.req("PUT", "/settings/providers/gemini/key", { key: OTHER_KEY });
    assert.equal(replaced.body.key.lastFour, OTHER_KEY.slice(-4));

    const removed = await s.req("DELETE", "/settings/providers/gemini/key");
    assert.equal(removed.status, 200);
    assert.deepEqual(removed.body.key, { source: null });
    assert.equal((await s.req("DELETE", "/settings/providers/gemini/key")).status, 404);
    assert.deepEqual(keyOf(await s.req("GET", "/settings/providers"), "gemini"), { source: null });
  });

  test("saisies refusées, sans jamais reprendre la valeur", async () => {
    const s = await start();
    const bad: unknown[] = [{}, { key: 12 }, { key: "" }, { key: "   " }, { key: "court" }, { key: `${KEY} avec espace` }, { key: `${KEY}é` }, { key: "x".repeat(600) }, [KEY]];
    for (const body of bad) {
      const res = await s.req("PUT", "/settings/providers/gemini/key", body);
      assert.equal(res.status, 400, JSON.stringify(body));
      assert.equal(res.body.error.code, "invalid_request");
    }
    assert.equal((await s.req("PUT", "/settings/providers/inconnu/key", { key: KEY })).status, 404);
    assert.equal((await s.req("DELETE", "/settings/providers/inconnu/key")).status, 404);
    // Un fournisseur local n'a pas de clé.
    const local = await s.req("PUT", "/settings/providers/ollama/key", { key: KEY });
    assert.equal(local.status, 400);
    assert.equal((await s.req("POST", "/settings/providers/gemini/key", { key: KEY })).status, 405);
    assert.deepEqual(keyOf(await s.req("GET", "/settings/providers"), "gemini"), { source: null });
    assert.equal(s.replies.some((reply) => reply.text.includes(KEY)), false);
  });

  test("la clé enregistrée prime ; celle de l'environnement (VISION_*) ne sert qu'à défaut et reste signalée", async () => {
    const s = await start({ env: { VISION_GEMINI_API_KEY: ` ${ENV_KEY} ` } });
    assert.deepEqual(keyOf(await s.req("GET", "/settings/providers"), "gemini"), { source: "env", lastFour: ENV_KEY.slice(-4) });
    await s.req("PUT", "/settings/providers/gemini/key", { key: KEY });
    const key = keyOf(await s.req("GET", "/settings/providers"), "gemini");
    assert.deepEqual({ ...key, updatedAt: null }, { source: "stored", lastFour: KEY.slice(-4), envAlso: true, updatedAt: null });
    // Supprimée, la clé de l'environnement reprend.
    const removed = await s.req("DELETE", "/settings/providers/gemini/key");
    assert.deepEqual(removed.body.key, { source: "env", lastFour: ENV_KEY.slice(-4) });
    // Sans clé d'environnement, une clé enregistrée ne porte pas « envAlso ».
    assert.equal("envAlso" in keyOf(await s.req("GET", "/settings/providers"), "openai"), false);
    assert.equal(s.replies.some((reply) => reply.text.includes(KEY) || reply.text.includes(ENV_KEY)), false);
  });

  test("on ne ramasse pas les clés qui traînent : un nom générique n'est jamais lu ni révélé", async () => {
    const STRAY = "CLE-QUI-TRAINE-9Kd2FgH7";
    const gemini = await fake(geminiCatalog([STRAY]));
    const s = await start({
      baseUrls: { gemini: gemini.url },
      env: { GEMINI_API_KEY: STRAY, OPENAI_API_KEY: STRAY, MISTRAL_API_KEY: STRAY, GOOGLE_API_KEY: STRAY },
    });
    const list = await s.req("GET", "/settings/providers");
    for (const id of ["gemini", "openai", "mistral"]) assert.deepEqual(keyOf(list, id), { source: null });
    const tested = await s.req("POST", "/settings/providers/gemini/test");
    assert.deepEqual([tested.status, tested.body.ok, tested.body.code], [200, false, "auth"]);
    assert.match(tested.body.message, /\bVISION_GEMINI_API_KEY\b/);
    assert.match(tested.body.message, /Réglages/);
    const models = await s.req("POST", "/providers/gemini/models");
    assert.deepEqual([models.status, models.body.error.code], [502, "provider_missing_key"]);
    assert.match(models.body.error.message, /\bVISION_GEMINI_API_KEY\b/);
    assert.equal(gemini.calls.length, 0, "aucune requête ne part");
    assert.equal(s.settings.resolveKey("gemini"), undefined);
    // Ni la valeur, ni ses derniers caractères, ni le nom de la variable générique.
    for (const reply of s.replies) {
      assert.equal(reply.text.includes(STRAY), false, reply.text);
      assert.equal(reply.text.includes(STRAY.slice(-4)), false, reply.text);
      assert.doesNotMatch(reply.text, /(?<!VISION_)(GEMINI|OPENAI|MISTRAL)_API_KEY/);
    }
    assert.equal(JSON.stringify(s.logs).includes(STRAY), false);
  });

  test("une clé n'est jamais rendue, journalisée ni lisible dans la base", async (t) => {
    const printed: unknown[] = [];
    for (const method of ["log", "info", "warn", "error", "debug"] as const) {
      t.mock.method(console, method, (...args: unknown[]) => printed.push(args));
    }
    // Un fournisseur bavard qui répète la clé reçue dans toutes ses réponses.
    const echo = await fake((request, res) => {
      const key = String(request.headers["x-goog-api-key"]);
      json(res, request.path.includes("pageToken") ? 500 : 429, { error: { message: `quota pour la clé ${key}`, code: key } });
    });
    const s = await start({ baseUrls: { gemini: echo.url } });
    await s.req("PUT", "/settings/providers/gemini/key", { key: KEY });
    await s.req("GET", "/settings/providers");
    const tested = await s.req("POST", "/settings/providers/gemini/test");
    assert.deepEqual([tested.status, tested.body.ok, tested.body.code], [200, false, "quota"]);
    const models = await s.req("POST", "/providers/gemini/models");
    assert.equal(models.status, 502);
    // Erreurs provoquées autour de la clé : corps illisible, trop gros, mauvais type.
    await call(`${s.url}/settings/providers/gemini/key`, { method: "PUT", raw: `{"key":"${KEY}"`, headers: { "content-type": "application/json" } }).then((r) => s.replies.push(r));
    await call(`${s.url}/settings/providers/gemini/key`, { method: "PUT", raw: `key=${KEY}`, headers: { "content-type": "text/plain" } }).then((r) => s.replies.push(r));
    await s.req("PUT", "/settings/providers/gemini/key", { key: KEY, autre: "x".repeat(40_000) });
    await s.req("PUT", "/settings/providers/gemini/key", { key: `${KEY}\u0007` });
    await s.req("DELETE", "/settings/providers/gemini/key");
    await s.req("PUT", "/settings/providers/gemini/key", { key: KEY });

    assert.ok(s.replies.length >= 9);
    for (const reply of s.replies) {
      assert.equal(reply.text.includes(KEY), false, reply.text);
      assert.equal(JSON.stringify(reply.headers).includes(KEY), false);
    }
    assert.equal(JSON.stringify(s.logs).includes(KEY), false);
    assert.equal(JSON.stringify(printed).includes(KEY), false);

    // Fichier de la base, journal d'écriture compris, lu brut : ni la clé ni un encodage courant.
    s.store.close();
    const files = readdirSync(s.dataDir).filter((name) => statSync(join(s.dataDir, name)).isFile());
    assert.ok(files.includes("vision.sqlite"));
    for (const name of files) {
      const bytes = readFileSync(join(s.dataDir, name));
      for (const form of [KEY, Buffer.from(KEY).toString("base64"), Buffer.from(KEY).toString("hex")]) {
        assert.equal(bytes.includes(form), false, `${name} contient la clé`);
      }
      assert.equal(bytes.includes(Buffer.from(KEY, "utf16le")), false, name);
    }
    // Sans variable, la clé maître est un fichier lisible du seul propriétaire.
    const dataDir = tempDir();
    loadMasterKey({ env: {}, dataDir });
    assert.equal(statSync(join(dataDir, "secret.key")).mode & 0o777, 0o600);
  });

  test("clé maître changée : la clé enregistrée est signalée illisible, le service répond toujours", async () => {
    const gemini = await fake(geminiCatalog([KEY]));
    const first = await start({ baseUrls: { gemini: gemini.url } });
    await first.req("PUT", "/settings/providers/gemini/key", { key: KEY });
    first.store.close();

    // Une clé d'environnement valide est présente : elle ne sert pas tant que la clé illisible est en place.
    const env = { VISION_GEMINI_API_KEY: KEY };
    const s = await start({ dataDir: first.dataDir, master: OTHER_MASTER, baseUrls: { gemini: gemini.url }, env });
    const key = keyOf(await s.req("GET", "/settings/providers"), "gemini");
    assert.equal(key.source, "stored");
    assert.equal(key.unreadable, true);
    assert.equal(key.envAlso, true);
    assert.equal("lastFour" in key, false);
    assert.equal(s.settings.resolveKey("gemini"), undefined);
    const models = await s.req("POST", "/providers/gemini/models");
    assert.deepEqual([models.status, models.body.error.code], [502, "provider_missing_key"]);
    assert.match(models.body.error.message, /illisible/);
    assert.match(key.updatedAt, /^\d{4}/);
    // Illisible : aucun appel au fournisseur, et le motif est dit.
    const tested = await s.req("POST", "/settings/providers/gemini/test");
    assert.deepEqual([tested.status, tested.body.ok, tested.body.code], [200, false, "auth"]);
    assert.match(tested.body.message, /illisible/);
    assert.equal(gemini.calls.length, 0);
    assert.equal((await s.req("GET", "/jobs")).status, 200);
    // La ressaisir la rend de nouveau utilisable.
    const saved = await s.req("PUT", "/settings/providers/gemini/key", { key: KEY });
    assert.deepEqual([saved.body.key.source, saved.body.key.unreadable, saved.body.key.lastFour], ["stored", undefined, KEY.slice(-4)]);
    assert.equal((await s.req("POST", "/settings/providers/gemini/test")).body.ok, true);
    // La supprimer rend la main à la clé de l'environnement.
    assert.deepEqual((await s.req("DELETE", "/settings/providers/gemini/key")).body.key, { source: "env", lastFour: KEY.slice(-4) });
    assert.equal(s.settings.resolveKey("gemini"), KEY);
    assert.deepEqual(s.logs, []);
  });
});

describe("boucle locale", () => {
  test("adresses de la boucle locale", () => {
    for (const address of ["127.0.0.1", "127.8.9.10", "::1", "::ffff:127.0.0.1"]) assert.equal(isLoopbackAddress(address), true, address);
    for (const address of ["192.168.1.20", "10.0.0.1", "::ffff:192.168.1.20", "fe80::1", "", undefined]) {
      assert.equal(isLoopbackAddress(address), false, String(address));
    }
  });

  test("sans comptes, écrire ou supprimer une clé depuis une autre machine est refusé", async () => {
    // Le service n'écoute aujourd'hui que sur la boucle locale : l'adresse du client est forcée pour figer la règle.
    let remote: string | undefined = "192.168.1.20";
    const s = await start({ deps: { remoteAddress: () => remote } });
    for (const [method, body] of [["PUT", { key: KEY }], ["DELETE", undefined]] as const) {
      const res = await s.req(method, "/settings/providers/gemini/key", body);
      assert.equal(res.status, 403, method);
      assert.equal(res.body.error.code, "local_only");
    }
    assert.deepEqual(keyOf(await s.req("GET", "/settings/providers"), "gemini"), { source: null });
    assert.equal(s.store.secrets.get("gemini"), null);
    remote = undefined; // adresse inconnue : refus aussi
    assert.equal((await s.req("PUT", "/settings/providers/gemini/key", { key: KEY })).status, 403);
    remote = "::ffff:127.0.0.1";
    assert.equal((await s.req("PUT", "/settings/providers/gemini/key", { key: KEY })).status, 200);
    remote = "10.1.2.3";
    assert.equal((await s.req("DELETE", "/settings/providers/gemini/key")).status, 403);
    assert.notEqual(s.store.secrets.get("gemini"), null);
    assert.equal(s.replies.some((reply) => reply.text.includes(KEY)), false);
  });

  test("par défaut, l'adresse est celle de la connexion", async () => {
    const s = await start();
    assert.equal((await s.req("PUT", "/settings/providers/gemini/key", { key: KEY })).status, 200);
  });
});

describe("test de connexion", () => {
  test("clé enregistrée acceptée ou refusée, clé absente, sans jamais afficher la clé", async () => {
    const gemini = await fake(geminiCatalog([KEY]));
    const s = await start({ baseUrls: { gemini: gemini.url } });
    const missing = await s.req("POST", "/settings/providers/gemini/test");
    assert.deepEqual([missing.status, missing.body.ok, missing.body.code], [200, false, "auth"]);
    assert.equal(gemini.calls.length, 0, "sans clé, rien n'est envoyé");

    await s.req("PUT", "/settings/providers/gemini/key", { key: KEY });
    assert.deepEqual((await s.req("POST", "/settings/providers/gemini/test")).body, { ok: true });
    assert.equal(gemini.calls.at(-1)!.headers["x-goog-api-key"], KEY);

    await s.req("PUT", "/settings/providers/gemini/key", { key: OTHER_KEY });
    const refused = await s.req("POST", "/settings/providers/gemini/test");
    assert.deepEqual([refused.body.ok, refused.body.code], [false, "auth"]);
    assert.match(refused.body.message, /refusé/);
    assert.equal(refused.text.includes(OTHER_KEY.slice(-4)), false, "rien de la réponse du fournisseur n'est repris");
    assert.equal(s.replies.some((reply) => reply.text.includes(KEY) || reply.text.includes(OTHER_KEY)), false);
  });

  test("la clé de l'environnement (VISION_*) sert à défaut ; la clé enregistrée prime dès qu'elle existe", async () => {
    const gemini = await fake(geminiCatalog([ENV_KEY, KEY]));
    const s = await start({ baseUrls: { gemini: gemini.url }, env: { VISION_GEMINI_API_KEY: ENV_KEY, GEMINI_API_KEY: "CLE-QUI-TRAINE-3Bv6MnQ1" } });
    assert.deepEqual((await s.req("POST", "/settings/providers/gemini/test")).body, { ok: true });
    assert.equal(gemini.calls.at(-1)!.headers["x-goog-api-key"], ENV_KEY);
    await s.req("PUT", "/settings/providers/gemini/key", { key: KEY });
    assert.deepEqual((await s.req("POST", "/settings/providers/gemini/test")).body, { ok: true });
    assert.equal(gemini.calls.at(-1)!.headers["x-goog-api-key"], KEY);
  });

  test("Ollama joignable ou non ; fournisseur inconnu", async () => {
    const ollama = await fake(ollamaServer(() => []));
    const s = await start({ ollamaUrl: ollama.url });
    assert.deepEqual((await s.req("POST", "/settings/providers/ollama/test")).body, { ok: true });
    assert.equal(ollama.calls[0]!.path, "/api/version");
    const down = await start({ ollamaUrl: await closedUrl() });
    const res = await down.req("POST", "/settings/providers/ollama-ocr/test");
    assert.deepEqual([res.status, res.body.ok, res.body.code], [200, false, "unreachable"]);
    assert.equal((await s.req("POST", "/settings/providers/inconnu/test")).status, 404);
    assert.equal((await s.req("GET", "/settings/providers/ollama/test")).status, 405);
  });
});

describe("modèles disponibles", () => {
  test("liste gardée en mémoire, rafraîchie à la demande : un modèle installé depuis apparaît", async () => {
    let installed = ["qwen3-vl:4b", "bonsai-2:9b", "relais"];
    const ollama = await fake(ollamaServer(() => installed));
    const s = await start({ ollamaUrl: ollama.url });
    // Une lecture ne déclenche jamais d'appel : tant que rien n'a été demandé, il n'y a pas de liste.
    const empty = await s.req("GET", "/providers/ollama/models");
    assert.deepEqual([empty.status, empty.body, ollama.calls.length], [200, { fetchedAt: null }, 0]);
    const first = await s.req("POST", "/providers/ollama/models");
    assert.equal(first.status, 200);
    // Lecture directe : modèles de vision seulement ; le modèle relayé n'est pas proposé.
    assert.deepEqual(first.body.models, [{ id: "qwen3-vl:4b", local: true, vision: true, thinking: false, sizeBytes: 3 * GB, family: "qwen3vl" }]);
    assert.match(first.body.fetchedAt, /^\d{4}-\d\d-\d\dT/);

    installed = [...installed, "gemma3:4b"];
    const calls = ollama.calls.length;
    const cached = await s.req("GET", "/providers/ollama/models");
    assert.deepEqual(cached.body, first.body);
    assert.equal(ollama.calls.length, calls, "aucun appel : la liste vient de la mémoire");

    await sleep(2);
    const fresh = await s.req("POST", "/providers/ollama/models");
    assert.deepEqual(fresh.body.models.map((model: any) => model.id), ["qwen3-vl:4b", "gemma3:4b"]);
    assert.notEqual(fresh.body.fetchedAt, first.body.fetchedAt);
  });

  test("double passe : lecteurs et interprètes, dont les modèles sans vision", async () => {
    const ollama = await fake(ollamaServer(() => ["qwen3-vl:4b", "bonsai-2:9b"]));
    const s = await start({ ollamaUrl: ollama.url });
    const res = await s.req("POST", "/providers/ollama-ocr/models");
    assert.equal(res.status, 200);
    // Les lecteurs du système (Apple Vision, Screen AI) s'ajoutent en tête sur un poste où ils sont disponibles.
    assert.deepEqual(res.body.readers.map((model: any) => model.id).filter((id: string) => id !== "apple-vision" && id !== "screen-ai"), ["qwen3-vl:4b"]);
    assert.deepEqual(res.body.interpreters.map((model: any) => [model.id, model.vision]), [["qwen3-vl:4b", true], ["bonsai-2:9b", false]]);
    assert.equal("models" in res.body, false);
    assert.match(res.body.fetchedAt, /^\d{4}/);
  });

  test("fournisseur distant avec la clé enregistrée", async () => {
    const gemini = await fake(geminiCatalog([KEY]));
    const s = await start({ baseUrls: { gemini: gemini.url } });
    await s.req("PUT", "/settings/providers/gemini/key", { key: KEY });
    const res = await s.req("POST", "/providers/gemini/models");
    assert.deepEqual(res.body.models, [
      { id: "gemini-2.5-flash", local: false, vision: true, thinking: false },
      { id: "gemini-2.5-pro", local: false, vision: true, thinking: true },
    ]);
    // Changer la clé vide la mémoire : la liste suivante est demandée avec la nouvelle clé.
    await s.req("PUT", "/settings/providers/gemini/key", { key: OTHER_KEY });
    assert.deepEqual((await s.req("GET", "/providers/gemini/models")).body, { fetchedAt: null }, "la mémoire est vidée");
    const refused = await s.req("POST", "/providers/gemini/models");
    assert.deepEqual([refused.status, refused.body.error.code], [502, "provider_auth"]);
    assert.equal(s.replies.some((reply) => reply.text.includes(KEY) || reply.text.includes(OTHER_KEY)), false);
  });

  test("erreurs : code stable et message, sans clé", async () => {
    const s = await start({ ollamaUrl: await closedUrl(), baseUrls: { gemini: await closedUrl() } });
    const down = await s.req("POST", "/providers/ollama/models");
    assert.deepEqual([down.status, down.body.error.code], [502, "provider_unreachable"]);
    assert.ok(down.body.error.message.length > 0);
    const noKey = await s.req("POST", "/providers/gemini/models");
    assert.deepEqual([noKey.status, noKey.body.error.code], [502, "provider_missing_key"]);
    await s.req("PUT", "/settings/providers/gemini/key", { key: KEY });
    const unreachable = await s.req("POST", "/providers/gemini/models");
    assert.deepEqual([unreachable.status, unreachable.body.error.code], [502, "provider_unreachable"]);
    assert.equal((await s.req("GET", "/providers/inconnu/models")).status, 404);
    assert.equal((await s.req("POST", "/providers/inconnu/models")).status, 404);
    // « refresh » n'existe plus sur la lecture : elle ne rafraîchit jamais.
    assert.deepEqual((await s.req("GET", "/providers/gemini/models?refresh=1")).body, { fetchedAt: null });
    assert.equal(s.replies.some((reply) => reply.text.includes(KEY)), false);
    assert.deepEqual(s.logs, [], "une panne de fournisseur n'est pas une erreur interne");
  });
});

describe("simple et double passe", () => {
  const page = (name = "p1.png", bytes = PNG) => ({ name, data: bytes.toString("base64") });

  test("« reader » et « withImage » sont convertis en nom composé, et rendus en champs", async () => {
    const s = await start();
    const res = await s.req("POST", "/documents", { profile: "fiche", provider: "ollama-ocr", model: "bonsai-2:9b", reader: "qwen3-vl:4b", withImage: true, pages: [page()] });
    assert.equal(res.status, 201);
    const job = (await s.req("GET", `/jobs/${res.body.jobIds[0]}`)).body;
    assert.deepEqual([job.provider, job.model, job.reader, job.interpreter, job.withImage], ["ollama-ocr", "qwen3-vl:4b+bonsai-2:9b+image", "qwen3-vl:4b", "bonsai-2:9b", true]);

    const plain = await s.req("POST", "/documents", { profile: "fiche", provider: "ollama-ocr", model: "b", reader: "a", pages: [page("p2.png")] });
    const listed = (await s.req("GET", "/jobs")).body.jobs;
    assert.deepEqual(listed.map((item: any) => [item.model, item.reader, item.interpreter, item.withImage]), [
      ["qwen3-vl:4b+bonsai-2:9b+image", "qwen3-vl:4b", "bonsai-2:9b", true], ["a+b", "a", "b", false],
    ]);
    assert.equal(plain.status, 201);
    const documents = (await s.req("GET", "/documents")).body.documents;
    assert.deepEqual(documents.map((item: any) => [item.model, item.reader, item.withImage]), [["a+b", "a", false], ["qwen3-vl:4b+bonsai-2:9b+image", "qwen3-vl:4b", true]]);
  });

  test("le nom composé reste accepté ; une lecture directe ne porte pas ces champs", async () => {
    const s = await start();
    const composed = await s.req("POST", "/documents", { profile: "fiche", provider: "ollama-ocr", model: "a+b+image", pages: [page()] });
    const direct = await s.req("POST", "/documents", { profile: "fiche", provider: "ollama", model: "qwen3-vl:4b", pages: [page("p2.png")] });
    const byDefault = await s.req("POST", "/documents", { profile: "fiche", provider: "ollama-ocr", pages: [page("p3.png")] });
    const jobs = (await s.req("GET", "/jobs")).body.jobs;
    assert.deepEqual([composed.status, direct.status, byDefault.status], [201, 201, 201]);
    assert.deepEqual([jobs[0].model, jobs[0].reader, jobs[0].interpreter, jobs[0].withImage], ["a+b+image", "a", "b", true]);
    assert.deepEqual([jobs[1].model, "reader" in jobs[1], "withImage" in jobs[1]], ["qwen3-vl:4b", false, false]);
    // Sans modèle demandé : le fournisseur choisira, rien n'est inventé.
    assert.deepEqual(["model" in jobs[2], "reader" in jobs[2]], [false, false]);
  });

  test("combinaisons refusées", async () => {
    const s = await start();
    const bad = [
      { provider: "ollama", model: "m", reader: "a" },             // pas un fournisseur à double passe
      { provider: "gemini", model: "m", withImage: true },
      { provider: "ollama-ocr", reader: "a" },                     // interprète requis
      { provider: "ollama-ocr", model: "a+b", reader: "c" },       // deux écritures à la fois
      { provider: "ollama-ocr", model: "b", reader: "a+c" },
      { provider: "ollama-ocr", model: "b", reader: "" },
      { provider: "ollama-ocr", model: "b", reader: 3 },
      { provider: "ollama-ocr", model: "b", reader: "a", withImage: "oui" },
      { provider: "ollama-ocr", model: "seul", withImage: true },  // « withImage » demande un lecteur
      { provider: "ollama-ocr", model: "a+b+autre" },
    ];
    for (const fields of bad) {
      const res = await s.req("POST", "/documents", { profile: "fiche", pages: [page()], ...fields });
      assert.equal(res.status, 400, JSON.stringify(fields));
      assert.equal(res.body.error.code, "invalid_request", JSON.stringify(fields));
    }
    assert.equal((await s.req("GET", "/jobs")).body.total, 0);
  });

  test("GET /providers dit quel fournisseur est la double passe d'un autre", async () => {
    const s = await start();
    const res = await s.req("GET", "/providers");
    assert.deepEqual(res.body.providers.slice(0, 2), [
      { id: "ollama", local: true, defaultModel: "ollama-defaut", default: true },
      { id: "ollama-ocr", local: true, defaultModel: "lecteur+interprete", default: false, doublePassOf: "ollama" },
    ]);
  });
});

describe("montages", () => {
  test("créer, lister, modifier, supprimer", async () => {
    const s = await start();
    assert.deepEqual((await s.req("GET", "/presets")).body, { presets: [] });
    const created = await s.req("POST", "/presets", { name: "  Double passe  ", provider: "ollama-ocr", model: "bonsai-2:9b", reader: "qwen3-vl:4b", withImage: true });
    assert.equal(created.status, 201);
    const id = created.body.id;
    assert.deepEqual(created.body, { id, name: "Double passe", provider: "ollama-ocr", model: "bonsai-2:9b", reader: "qwen3-vl:4b", withImage: true });
    // Le nom composé est accepté et converti.
    const composed = await s.req("POST", "/presets", { name: "Composé", provider: "ollama-ocr", model: "a+b" });
    assert.deepEqual(composed.body, { id: composed.body.id, name: "Composé", provider: "ollama-ocr", model: "b", reader: "a", withImage: false });
    const simple = await s.req("POST", "/presets", { name: "Gemini", provider: "gemini" });
    assert.deepEqual(simple.body, { id: simple.body.id, name: "Gemini", provider: "gemini" });
    assert.deepEqual((await s.req("GET", "/presets")).body.presets.map((preset: any) => preset.name), ["Composé", "Double passe", "Gemini"]);

    const renamed = await s.req("PUT", `/presets/${id}`, { name: "Lecture puis interprétation", provider: "ollama-ocr", model: "bonsai-2:9b", reader: "qwen3-vl:4b" });
    assert.equal(renamed.status, 200);
    assert.deepEqual(renamed.body, { id, name: "Lecture puis interprétation", provider: "ollama-ocr", model: "bonsai-2:9b", reader: "qwen3-vl:4b", withImage: false });

    assert.equal((await s.req("DELETE", `/presets/${id}`)).status, 204);
    assert.equal((await s.req("DELETE", `/presets/${id}`)).status, 404);
    assert.equal((await s.req("PUT", `/presets/${id}`, { name: "Absent", provider: "gemini" })).status, 404);
    assert.equal((await s.req("PUT", "/presets/abc", { name: "Absent", provider: "gemini" })).status, 404);
    assert.equal((await s.req("GET", "/presets")).body.presets.length, 2);
  });

  test("nom unique, cent caractères au plus, sans caractère de contrôle", async () => {
    const s = await start();
    assert.equal((await s.req("POST", "/presets", { name: "Rapide", provider: "ollama" })).status, 201);
    const taken = await s.req("POST", "/presets", { name: "rapide", provider: "gemini" });
    assert.deepEqual([taken.status, taken.body.error.code], [409, "name_taken"]);
    assert.equal((await s.req("POST", "/presets", { name: "x".repeat(100), provider: "ollama" })).status, 201);
    const bad = [
      { name: "x".repeat(101), provider: "ollama" }, { name: "", provider: "ollama" }, { name: "   ", provider: "ollama" },
      { name: "avec\u0007contrôle", provider: "ollama" }, { name: "sur\ndeux lignes", provider: "ollama" }, { name: 7, provider: "ollama" },
      { provider: "ollama" }, { name: "Sans fournisseur" }, { name: "Mode", provider: "ollama", reader: "a", model: "b" },
      { name: "Modèle", provider: "ollama", model: "" }, { name: "Image", provider: "ollama-ocr", model: "b", withImage: true },
    ];
    for (const body of bad) {
      const res = await s.req("POST", "/presets", body);
      assert.deepEqual([res.status, res.body.error.code], [400, "invalid_request"], JSON.stringify(body));
    }
    const unknown = await s.req("POST", "/presets", { name: "Ailleurs", provider: "inconnu" });
    assert.deepEqual([unknown.status, unknown.body.error.code], [400, "unknown_provider"]);
    assert.equal((await s.req("GET", "/presets")).body.presets.length, 2);
  });
});

describe("service entier", () => {
  function modules(): Modules {
    return {
      loadProfiles: () => profiles, getProvider, listProviders, DEFAULT_PROVIDER: "ollama",
      openStore, createRunner: (store, deps) => createRunner(store, { ...deps, pollMs: 10, log: () => {} }),
      runEval: async () => 0,
    };
  }
  const config = (dataDir: string) => loadConfig({ VISION_DATA: dataDir, VISION_PORT: "0" });
  const page = { name: "p.png", data: PNG.toString("base64") };

  async function extractedKey(url: string, count: number): Promise<string | undefined> {
    const res = await call(`${url}/documents`, { method: "POST", body: { profile: "fiche", provider: "gemini", pages: [page] } });
    assert.equal(res.status, 201);
    for (let i = 0; i < 400 && (extracted.gemini?.length ?? 0) < count; i++) await sleep(5);
    assert.equal(extracted.gemini?.length, count);
    return extracted.gemini!.at(-1)!.apiKey;
  }

  test("l'extraction emploie la clé enregistrée, qui prime sur l'environnement ; la clé maître vient du démarrage", async () => {
    const dataDir = tempDir();
    extracted.gemini = [];
    // Rien d'enregistré : la variable dédiée sert, la générique est ignorée.
    const STRAY = "CLE-QUI-TRAINE-7Yt4RwE2";
    let service = await startService(config(dataDir), modules(), { env: { VISION_SECRET_KEY: MASTER, GEMINI_API_KEY: STRAY } });
    try {
      assert.equal(await extractedKey(service.url, 1), undefined);
    } finally {
      await service.stop();
    }
    service = await startService(config(dataDir), modules(), { env: { VISION_SECRET_KEY: MASTER, GEMINI_API_KEY: STRAY, VISION_GEMINI_API_KEY: ENV_KEY } });
    try {
      assert.equal(await extractedKey(service.url, 2), ENV_KEY);
    } finally {
      await service.stop();
    }

    service = await startService(config(dataDir), modules(), { env: { VISION_SECRET_KEY: MASTER } });
    try {
      assert.equal(readdirSync(dataDir).includes("secret.key"), false, "variable définie : pas de fichier de clé");
      assert.equal((await call(`${service.url}/settings/providers/gemini/key`, { method: "PUT", body: { key: KEY } })).status, 200);
      assert.equal(await extractedKey(service.url, 3), KEY);
      assert.equal((await call(`${service.url}/presets`, { method: "POST", body: { name: "Rapide", provider: "gemini" } })).status, 201);
    } finally {
      await service.stop();
    }

    service = await startService(config(dataDir), modules(), { env: { VISION_SECRET_KEY: MASTER, VISION_GEMINI_API_KEY: ENV_KEY } });
    try {
      assert.equal(await extractedKey(service.url, 4), KEY);
      assert.equal((await call(`${service.url}/presets`)).body.presets.length, 1);
    } finally {
      await service.stop();
    }

    // Clé maître perdue : le service démarre, la clé est dite illisible, le travail échoue proprement faute de clé.
    service = await startService(config(dataDir), modules(), { env: { VISION_SECRET_KEY: OTHER_MASTER, VISION_GEMINI_API_KEY: ENV_KEY } });
    try {
      const list = await call(`${service.url}/settings/providers`);
      assert.deepEqual([keyOf(list, "gemini").source, keyOf(list, "gemini").unreadable], ["stored", true]);
      // Pas de repli silencieux sur l'environnement.
      assert.equal(await extractedKey(service.url, 5), undefined);
    } finally {
      await service.stop();
    }
  });

  test("sans variable, la clé maître est créée dans le dossier de données ; une variable invalide empêche de démarrer", async () => {
    const dataDir = tempDir();
    const service = await startService(config(dataDir), modules(), { env: {} });
    try {
      assert.equal(statSync(join(dataDir, "secret.key")).mode & 0o777, 0o600);
    } finally {
      await service.stop();
    }
    await assert.rejects(startService(config(tempDir()), modules(), { env: { VISION_SECRET_KEY: "trop-court" } }), /VISION_SECRET_KEY/);
    // Le verrou et la base sont relâchés : un démarrage correct suit.
    await (await startService(config(dataDir), modules(), { env: {} })).stop();
  });
});
