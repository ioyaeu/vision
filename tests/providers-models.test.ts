// Modèles disponibles et test de connexion, sur faux serveurs locaux. Clés fictives.
import { afterEach, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { inspect } from "node:util";
import { ProviderError } from "../src/providers/index.ts";
import { listModels, listOcrModels, testConnection } from "../src/providers/models.ts";
import { closedUrl, fakeServer, json } from "./providers-helpers.ts";
import type { Call, Handler } from "./providers-helpers.ts";

// Clés données en option par l'appelant : la liste des modèles ne lit aucune variable d'environnement.
const KEYS: Record<string, string> = {
  gemini: "SECRET-env-gemini-7Qx2LmN8",
  openai: "SECRET-env-openai-9Zk3VbT6",
  mistral: "SECRET-env-mistral-5Hd8JsQ2",
};
const OPTION_KEY = "SECRET-option-3Fg6KpW1zR8v";
const leaks = (value: unknown) =>
  [...Object.values(KEYS), OPTION_KEY].some((secret) => (inspect(value, { depth: 8 }) + JSON.stringify(value)).includes(secret));

beforeEach(() => {
  delete process.env.VISION_APPLE_OCR;
});
afterEach(() => {
  delete process.env.VISION_APPLE_OCR;
});

async function withServer<T>(handler: Handler, run: (url: string, calls: Call[]) => Promise<T>): Promise<T> {
  const server = await fakeServer(handler);
  try {
    return await run(server.url, server.calls);
  } finally {
    await server.close();
  }
}

// --- Ollama ---

const GB = 1024 ** 3;
const TAGS = {
  models: [
    { name: "qwen3-vl:8b-instruct", model: "qwen3-vl:8b-instruct", size: 6 * GB, details: { family: "qwen3vl" } },
    { name: "gemma4:latest", model: "gemma4:latest", size: 9 * GB, details: { family: "gemma4" } },
    { name: "bonsai-2:9b", model: "bonsai-2:9b", size: 5 * GB, details: { family: "bonsai" } },
    { name: "deepseek-ocr:3b", model: "deepseek-ocr:3b", size: 3 * GB, details: { family: "deepseek-ocr" } },
    { name: "nomic-embed-text:latest", model: "nomic-embed-text:latest", size: 1 * GB, details: { family: "nomic-bert" } },
    { name: "gpt-oss:120b-cloud", model: "gpt-oss:120b-cloud", size: 384 },
    { name: "relais-discret", model: "relais-discret", size: 400, remote_model: "gpt-oss:120b", remote_host: "https://ollama.com:443" },
    { name: "copie-relayee", model: "copie-relayee", size: 500, details: { family: "gptoss" } },
    { name: "ancien-modele", model: "ancien-modele", size: 2 * GB },
    { name: "modele-casse", model: "modele-casse", size: 2 * GB },
  ],
};
const SHOWS: Record<string, unknown> = {
  "qwen3-vl:8b-instruct": { capabilities: ["completion", "vision"], details: { family: "qwen3vl" } },
  "gemma4:latest": { capabilities: ["completion", "vision", "thinking"], details: { family: "gemma4" } },
  "bonsai-2:9b": { capabilities: ["completion", "tools"], details: { family: "bonsai" } },
  // Modèle d'OCR qui ne déclare pas la vision : traité comme à l'extraction.
  "deepseek-ocr:3b": { capabilities: ["completion"], details: { family: "deepseek-ocr" } },
  "nomic-embed-text:latest": { capabilities: ["embedding"], details: { family: "nomic-bert" } },
  // Relayé sans que /api/tags le dise ni que son nom le trahisse.
  "copie-relayee": { capabilities: ["completion", "vision"], remote_host: "https://ollama.com:443", remote_model: "gpt-oss:120b" },
  // Ollama ancien : pas de capacités déclarées.
  "ancien-modele": { details: { family: "llava" } },
};

const ollama: Handler = (call, res) => {
  if (call.method === "GET" && call.path === "/api/tags") return json(res, 200, TAGS);
  if (call.method === "GET" && call.path === "/api/version") return json(res, 200, { version: "0.12.6" });
  if (call.method === "POST" && call.path === "/api/show") {
    const show = SHOWS[call.body.model];
    return show ? json(res, 200, show) : json(res, 500, { error: "manifeste illisible" });
  }
  json(res, 418, { error: `chemin inattendu ${call.method} ${call.path}` });
};

describe("Ollama", () => {
  test("modèles installés, capacités de /api/show, taille et famille", async () => {
    await withServer(ollama, async (url, calls) => {
      const models = await listModels("ollama", { baseUrl: url });
      assert.deepEqual(models, [
        { id: "qwen3-vl:8b-instruct", local: true, vision: true, thinking: false, sizeBytes: 6 * GB, family: "qwen3vl" },
        { id: "gemma4:latest", local: true, vision: true, thinking: true, sizeBytes: 9 * GB, family: "gemma4" },
        { id: "deepseek-ocr:3b", local: true, vision: true, thinking: false, sizeBytes: 3 * GB, family: "deepseek-ocr" },
        { id: "ancien-modele", local: true, vision: true, thinking: false, sizeBytes: 2 * GB, family: "llava" },
      ]);
      assert.equal(calls[0]!.method, "GET");
      assert.equal(calls[0]!.path, "/api/tags");
    });
  });

  test("les modèles relayés ne sont jamais proposés, ni interrogés quand leur nom ou /api/tags suffit", async () => {
    await withServer(ollama, async (url, calls) => {
      const ids = (await listModels("ollama", { baseUrl: url })).map((model) => model.id);
      for (const relayed of ["gpt-oss:120b-cloud", "relais-discret", "copie-relayee"]) assert.equal(ids.includes(relayed), false, relayed);
      const shown = calls.filter((call) => call.path === "/api/show").map((call) => call.body.model);
      assert.equal(shown.includes("gpt-oss:120b-cloud"), false);
      assert.equal(shown.includes("relais-discret"), false);
      assert.ok(shown.includes("copie-relayee"));
    });
  });

  test("un modèle installé depuis apparaît au rafraîchissement", async () => {
    const tags = { models: [TAGS.models[0]!] };
    const handler: Handler = (call, res) => (call.path === "/api/tags" ? json(res, 200, tags) : ollama(call, res));
    await withServer(handler, async (url) => {
      assert.deepEqual((await listModels("ollama", { baseUrl: url })).map((model) => model.id), ["qwen3-vl:8b-instruct"]);
      tags.models.push(TAGS.models[1]!);
      assert.deepEqual((await listModels("ollama", { baseUrl: url })).map((model) => model.id), ["qwen3-vl:8b-instruct", "gemma4:latest"]);
    });
  });

  test("double passe : lecteurs à vision, interprètes avec ou sans vision", async () => {
    await withServer(ollama, async (url) => {
      const { readers, interpreters } = await listOcrModels({ baseUrl: url });
      // Les lecteurs du système (Apple Vision, Screen AI) s'ajoutent en tête là où ils sont disponibles.
      const local = readers.filter((model) => model.id !== "apple-vision" && model.id !== "screen-ai");
      assert.deepEqual(local.map((model) => model.id), ["qwen3-vl:8b-instruct", "gemma4:latest", "deepseek-ocr:3b", "ancien-modele"]);
      assert.ok(local.every((model) => model.vision && model.local));
      assert.deepEqual(
        interpreters.map((model) => [model.id, model.vision]),
        [["qwen3-vl:8b-instruct", true], ["gemma4:latest", true], ["bonsai-2:9b", false], ["deepseek-ocr:3b", true], ["ancien-modele", true]],
      );
      assert.equal(interpreters.some((model) => model.id === "apple-vision"), false);
      // listModels rend les lecteurs : ce sont eux qui reçoivent l'image.
      assert.deepEqual(await listModels("ollama-ocr", { baseUrl: url }), readers);
    });
  });

  test("apple-vision : proposé comme lecteur si VISION_APPLE_OCR est défini, sinon seulement sur macOS compilé", async () => {
    const binary = fileURLToPath(new URL("../tools/bin/apple-vision-ocr", import.meta.url));
    const compiled = process.platform === "darwin" && existsSync(binary);
    await withServer(ollama, async (url) => {
      const without = (await listOcrModels({ baseUrl: url })).readers;
      assert.equal(without.some((model) => model.id === "apple-vision"), compiled);
      process.env.VISION_APPLE_OCR = "/chemin/fictif/lecteur";
      const { readers } = await listOcrModels({ baseUrl: url });
      assert.deepEqual(readers[0], { id: "apple-vision", local: true, vision: true, thinking: false });
    });
  });

  test("serveur injoignable, réponse étrangère, accès refusé", async () => {
    await assert.rejects(listModels("ollama", { baseUrl: await closedUrl() }), { code: "unreachable" });
    await withServer((_call, res) => json(res, 200, "<html>autre chose</html>"), async (url) => {
      await assert.rejects(listModels("ollama", { baseUrl: url }), { code: "provider", message: /Ollama/ });
    });
    await withServer((_call, res) => json(res, 200, { models: "non" }), async (url) => {
      await assert.rejects(listModels("ollama", { baseUrl: url }), { code: "provider" });
    });
    await withServer((_call, res) => json(res, 401, { error: "unauthorized" }), async (url) => {
      await assert.rejects(listModels("ollama", { baseUrl: url }), { code: "auth" });
    });
  });

  test("test de connexion par /api/version, sans image ni modèle", async () => {
    await withServer(ollama, async (url, calls) => {
      for (const id of ["ollama", "ollama-ocr"]) assert.deepEqual(await testConnection(id, { baseUrl: url }), { ok: true });
      assert.deepEqual(calls.map((call) => [call.method, call.path, call.body]), [["GET", "/api/version", null], ["GET", "/api/version", null]]);
    });
  });

  test("test de connexion : injoignable, étranger, refusé", async () => {
    const down = await testConnection("ollama", { baseUrl: await closedUrl() });
    assert.equal(down.ok, false);
    assert.equal(!down.ok && down.code, "unreachable");
    assert.match(!down.ok ? down.message : "", /Impossible de joindre Ollama/);
    await withServer((_call, res) => json(res, 200, { bonjour: 1 }), async (url) => {
      const result = await testConnection("ollama", { baseUrl: url });
      assert.equal(!result.ok && result.code, "provider");
    });
    await withServer((_call, res) => json(res, 403, {}), async (url) => {
      const result = await testConnection("ollama", { baseUrl: url });
      assert.equal(!result.ok && result.code, "auth");
    });
  });
});

// --- Fournisseurs distants ---

const GEMINI_PAGES: Record<string, unknown> = {
  "": {
    models: [
      { name: "models/gemini-2.5-flash", supportedGenerationMethods: ["generateContent", "countTokens"], thinking: true },
      { name: "models/gemini-2.0-flash-lite", supportedGenerationMethods: ["generateContent"] },
      { name: "models/gemma-3-27b-it", supportedGenerationMethods: ["generateContent"] },
      { name: "models/gemini-2.5-flash-preview-tts", supportedGenerationMethods: ["generateContent"] },
      { name: "models/gemini-embedding-001", supportedGenerationMethods: ["embedContent"] },
    ],
    nextPageToken: "page-2",
  },
  "page-2": {
    models: [
      { name: "models/gemini-2.5-pro", supportedGenerationMethods: ["generateContent"], thinking: true },
      { name: "models/aqa", supportedGenerationMethods: ["generateAnswer"] },
      { name: "models/sans-methodes" },
    ],
  },
};
const gemini: Handler = (call, res) => {
  const url = new URL(call.path, "http://x");
  if (call.method !== "GET" || url.pathname !== "/v1beta/models") return json(res, 418, {});
  json(res, 200, GEMINI_PAGES[url.searchParams.get("pageToken") ?? ""]);
};

const openai: Handler = (call, res) => {
  if (call.method !== "GET" || call.path !== "/v1/models") return json(res, 418, {});
  json(res, 200, {
    object: "list",
    data: [
      { id: "gpt-5.4", object: "model", created: 1, owned_by: "openai" },
      { id: "gpt-5.4-mini", object: "model", created: 2, owned_by: "openai" },
      { id: "text-embedding-3-small", object: "model", created: 3, owned_by: "openai" },
      { id: "o4-mini", object: "model", created: 4, owned_by: "openai" },
      { id: "gpt-4o-audio-preview", object: "model", created: 5, owned_by: "openai" },
      { id: "whisper-1", object: "model", created: 6, owned_by: "openai" },
      { id: "dall-e-3", object: "model", created: 7, owned_by: "openai" },
    ],
  });
};

const MISTRAL_CARDS = [
  { id: "mistral-ocr-latest", capabilities: { completion_chat: false, vision: false, ocr: true } },
  { id: "pixtral-large-latest", capabilities: { completion_chat: true, vision: true, reasoning: false } },
  { id: "magistral-medium-latest", capabilities: { completion_chat: true, vision: true, reasoning: true } },
  { id: "mistral-small-latest", capabilities: { completion_chat: true, vision: false } },
  { id: "mistral-embed", capabilities: { completion_chat: false, embedding: true, vision: false } },
  { id: "pixtral-large-latest", capabilities: { completion_chat: true, vision: true } },
  { id: "ft:pixtral:archive", capabilities: { completion_chat: true, vision: true }, archived: true },
  { id: "carte-sans-capacites" },
  { id: "mistral-ocr-2505", capabilities: { completion_chat: false, vision: false } },
];
const mistral: Handler = (call, res) => {
  if (call.method !== "GET" || call.path !== "/v1/models") return json(res, 418, {});
  json(res, 200, { object: "list", data: MISTRAL_CARDS });
};

const remote = (id: string, vision = true, thinking = false) => ({ id, local: false, vision, thinking });

describe("Gemini", () => {
  test("catalogue paginé, réduit aux modèles de génération ; clé en en-tête, jamais dans l'adresse", async () => {
    await withServer(gemini, async (url, calls) => {
      assert.deepEqual(await listModels("gemini", { baseUrl: url, apiKey: KEYS.gemini }), [
        remote("gemini-2.5-flash", true, true),
        remote("gemini-2.0-flash-lite"),
        remote("gemini-2.5-pro", true, true),
        remote("sans-methodes"),
      ]);
      assert.equal(calls.length, 2);
      for (const call of calls) {
        assert.equal(call.headers["x-goog-api-key"], KEYS.gemini);
        assert.equal(call.path.includes(KEYS.gemini!), false);
      }
      assert.match(calls[1]!.path, /pageToken=page-2/);
    });
  });

  test("une pagination sans fin est interrompue", async () => {
    const loop: Handler = (_call, res) => json(res, 200, { models: [], nextPageToken: "encore" });
    await withServer(loop, async (url, calls) => {
      await assert.rejects(listModels("gemini", { baseUrl: url, apiKey: KEYS.gemini }), { code: "provider" });
      assert.ok(calls.length <= 50);
    });
  });
});

describe("OpenAI", () => {
  test("modèles de conversation seulement, filtrés par nom comme dans l'extension", async () => {
    await withServer(openai, async (url, calls) => {
      assert.deepEqual(await listModels("openai", { baseUrl: url, apiKey: KEYS.openai }), [
        remote("gpt-5.4"), remote("gpt-5.4-mini"), remote("o4-mini"),
      ]);
      assert.equal(calls[0]!.headers.authorization, `Bearer ${KEYS.openai}`);
    });
  });
});

describe("Mistral", () => {
  test("modèles qui lisent des images (vision ou OCR), sans doublon ni archive", async () => {
    await withServer(mistral, async (url, calls) => {
      assert.deepEqual(await listModels("mistral", { baseUrl: url, apiKey: KEYS.mistral }), [
        remote("mistral-ocr-latest"),
        remote("pixtral-large-latest"),
        remote("magistral-medium-latest", true, true),
        remote("carte-sans-capacites"),
        remote("mistral-ocr-2505"),
      ]);
      assert.equal(calls[0]!.headers.authorization, `Bearer ${KEYS.mistral}`);
    });
  });

  test("réponse en tableau nu acceptée", async () => {
    await withServer((_call, res) => json(res, 200, MISTRAL_CARDS.slice(0, 2)), async (url) => {
      assert.equal((await listModels("mistral", { baseUrl: url, apiKey: KEYS.mistral })).length, 2);
    });
  });
});

const REMOTES = [
  ["gemini", gemini, "VISION_GEMINI_API_KEY", "x-goog-api-key", ""],
  ["openai", openai, "VISION_OPENAI_API_KEY", "authorization", "Bearer "],
  ["mistral", mistral, "VISION_MISTRAL_API_KEY", "authorization", "Bearer "],
] as const;

for (const [id, catalog, variable, header, prefix] of REMOTES) {
  describe(`clé et connexion ${id}`, () => {
    // Un serveur bavard qui renvoie la clé reçue partout où il peut.
    const echo = (status: number): Handler => (call, res) => {
      const received = String(call.headers[header]).replace(/^Bearer /, "");
      json(res, status, { error: { message: `clé reçue ${received}, ****${received.slice(-4)}`, code: received, status: "RESOURCE_EXHAUSTED" } });
    };

    test("la clé passée en option est celle qui part", async () => {
      await withServer(catalog, async (url, calls) => {
        await listModels(id, { baseUrl: url, apiKey: `${OPTION_KEY}\n` });
        assert.equal(calls[0]!.headers[header], prefix + OPTION_KEY);
      });
    });

    test("sans clé : aucun appel, la clé manquante est dite, même si des variables traînent dans l'environnement", async (t) => {
      const stray = "CLE-QUI-TRAINE-8Hn3VcX5";
      const names = [variable, variable.replace(/^VISION_/, "")];
      const before = names.map((name) => process.env[name]);
      for (const name of names) process.env[name] = stray;
      t.after(() => names.forEach((name, index) => {
        if (before[index] === undefined) delete process.env[name];
        else process.env[name] = before[index];
      }));
      await withServer(catalog, async (url, calls) => {
        await assert.rejects(listModels(id, { baseUrl: url }), (error: unknown) => {
          assert.ok(error instanceof ProviderError);
          assert.equal(error.code, "missing_key");
          assert.match(error.message, new RegExp(`\\b${variable}\\b`));
          assert.equal(error.message.includes(stray), false);
          return true;
        });
        const result = await testConnection(id, { baseUrl: url, apiKey: "  " });
        assert.equal(!result.ok && result.code, "auth");
        assert.equal(calls.length, 0);
      });
    });

    test("clé mal formée : refusée sans appel et sans être citée", async () => {
      await withServer(catalog, async (url, calls) => {
        const result = await testConnection(id, { baseUrl: url, apiKey: `${OPTION_KEY}\nsuite` });
        assert.equal(!result.ok && result.code, "auth");
        assert.equal(leaks(result), false);
        assert.equal(calls.length, 0);
      });
    });

    test("connexion réussie : un seul appel au catalogue, sans image", async () => {
      await withServer(catalog, async (url, calls) => {
        assert.deepEqual(await testConnection(id, { baseUrl: url, apiKey: OPTION_KEY }), { ok: true });
        assert.equal(calls.length, 1);
        assert.equal(calls[0]!.method, "GET");
        assert.equal(calls[0]!.body, null);
      });
    });

    test("clé refusée, quota, panne, injoignable : chaque cas est distingué, la clé jamais reprise", async (t) => {
      const logs: unknown[] = [];
      for (const method of ["log", "info", "warn", "error", "debug"] as const) {
        t.mock.method(console, method, (...args: unknown[]) => logs.push(args));
      }
      const expected: [number, string][] = [[401, "auth"], [403, "auth"], [429, "quota"], [402, "quota"], [500, "provider"], [503, "provider"], [404, "provider"], [400, "provider"]];
      for (const [status, code] of expected) {
        for (const apiKey of [OPTION_KEY, KEYS[id]!]) {
          await withServer(echo(status), async (url) => {
            const result = await testConnection(id, { baseUrl: url, apiKey });
            assert.equal(result.ok, false);
            assert.equal(!result.ok && result.code, code, `HTTP ${status}`);
            assert.equal(leaks(result), false, `HTTP ${status}`);
            const error = await listModels(id, { baseUrl: url, apiKey }).catch((caught) => caught);
            assert.ok(error instanceof ProviderError);
            assert.equal(leaks(error), false);
          });
        }
      }
      const down = await testConnection(id, { baseUrl: await closedUrl(), apiKey: OPTION_KEY });
      assert.equal(!down.ok && down.code, "unreachable");
      assert.equal(leaks(down), false);
      assert.deepEqual(logs, []);
    });

    test("clé refusée : le message nomme le fournisseur et ne reprend rien de la réponse", async () => {
      await withServer(echo(401), async (url) => {
        const result = await testConnection(id, { baseUrl: url, apiKey: OPTION_KEY });
        assert.ok(!result.ok);
        assert.match(result.message, /a refusé la clé \(HTTP 401\)/);
        assert.doesNotMatch(result.message, /clé reçue/);
        assert.equal(result.message.includes(OPTION_KEY.slice(-4)), false, "pas même la fin masquée");
      });
    });

    test("réponse illisible ou étrangère : erreur de fournisseur", async () => {
      await withServer((_call, res) => json(res, 200, "<html>portail captif</html>"), async (url) => {
        await assert.rejects(listModels(id, { baseUrl: url, apiKey: OPTION_KEY }), { code: "provider" });
        const result = await testConnection(id, { baseUrl: url, apiKey: OPTION_KEY });
        assert.equal(!result.ok && result.code, "provider");
      });
      await withServer((_call, res) => json(res, 200, { autre: true }), async (url) => {
        await assert.rejects(listModels(id, { baseUrl: url, apiKey: OPTION_KEY }), { code: "provider" });
      });
    });
  });
}

// --- Délai, annulation, fournisseur inconnu ---

describe("délai et annulation", () => {
  const silentServer: Handler = () => new Promise(() => {}); // ne répond jamais

  test("délai dépassé : erreur de délai pour la liste, injoignable pour le test", async () => {
    await withServer(silentServer, async (url) => {
      await assert.rejects(listModels("ollama", { baseUrl: url, timeoutMs: 50 }), { code: "timeout" });
      await assert.rejects(listModels("openai", { baseUrl: url, apiKey: OPTION_KEY, timeoutMs: 50 }), { code: "timeout" });
      const result = await testConnection("mistral", { baseUrl: url, apiKey: OPTION_KEY, timeoutMs: 50 });
      assert.equal(!result.ok && result.code, "unreachable");
      assert.match(!result.ok ? result.message : "", /Délai dépassé/);
    });
  });

  test("annulation par le signal, avant ou pendant l'appel", async () => {
    await withServer(silentServer, async (url, calls) => {
      await assert.rejects(listModels("gemini", { baseUrl: url, signal: AbortSignal.abort() }), { code: "aborted" });
      assert.equal(calls.length, 0);
      for (const run of [
        (signal: AbortSignal) => listModels("ollama", { baseUrl: url, signal }),
        (signal: AbortSignal) => testConnection("ollama", { baseUrl: url, signal }),
        (signal: AbortSignal) => testConnection("openai", { baseUrl: url, apiKey: OPTION_KEY, signal }),
      ]) {
        const controller = new AbortController();
        const pending = run(controller.signal);
        setTimeout(() => controller.abort(), 30);
        await assert.rejects(pending, { code: "aborted" });
      }
    });
  });

  test("annulation pendant les /api/show", async () => {
    const controller = new AbortController();
    const handler: Handler = (call, res) => {
      if (call.path === "/api/tags") return json(res, 200, TAGS);
      controller.abort();
      return new Promise(() => {});
    };
    await withServer(handler, async (url) => {
      await assert.rejects(listModels("ollama", { baseUrl: url, signal: controller.signal }), { code: "aborted" });
    });
  });
});

test("fournisseur inconnu : erreur nette", async () => {
  await assert.rejects(listModels("inconnu", {}), /Fournisseur inconnu/);
  await assert.rejects(testConnection("inconnu", {}), /Fournisseur inconnu/);
});

test("adresse invalide : jamais citée, elle peut porter des identifiants", async () => {
  const result = await testConnection("ollama", { baseUrl: "ftp://utilisateur:motdepasse@exemple.test" });
  assert.equal(!result.ok && result.code, "unreachable");
  assert.equal(JSON.stringify(result).includes("motdepasse"), false);
});
