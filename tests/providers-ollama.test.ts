import { test } from "node:test";
import assert from "node:assert/strict";
import { getProvider } from "../src/providers/index.ts";
import { ollamaBaseUrl } from "../src/providers/ollama.ts";
import { findRepetition } from "../src/providers/loop.ts";
import {
  ARRAY_SCHEMA, SHOW_VISION, fakeServer, isOllamaShow, json, ndjson, request,
} from "./providers-helpers.ts";
import type { Handler } from "./providers-helpers.ts";

const ollama = getProvider("ollama");

// /api/show réussit ; /api/chat est laissé au test.
const chat = (handler: Handler, show: unknown = SHOW_VISION): Handler => (call, res) =>
  isOllamaShow(call) ? json(res, 200, show) : handler(call, res);

const answer = (content: string, extra: object = {}): Handler => (_call, res) =>
  ndjson(res, [{ message: { content } }, { message: { content: "" }, done: true, done_reason: "stop", ...extra }]);

async function withServer(handler: Handler, run: (url: string, calls: any[]) => Promise<void>) {
  const server = await fakeServer(handler);
  try {
    await run(server.url, server.calls);
  } finally {
    await server.close();
  }
}

test("adresse : locale par défaut, autre machine configurable", () => {
  assert.equal(ollamaBaseUrl(undefined), "http://localhost:11434");
  assert.equal(ollamaBaseUrl("  "), "http://localhost:11434");
  assert.equal(ollamaBaseUrl("http://192.168.1.20:11434//"), "http://192.168.1.20:11434");
  assert.equal(ollamaBaseUrl("mac-studio.local:11434"), "http://mac-studio.local:11434");
});

test("/api/show puis /api/chat en flux, contexte et plafond fixés, schéma à racine tableau", async () => {
  await withServer(chat(answer('[{"nom":"A","sexe":null}]')), async (url, calls) => {
    const result = await ollama.extract(request(url, { schema: ARRAY_SCHEMA }));
    assert.deepEqual(result.data, [{ nom: "A", sexe: null }]);
    assert.deepEqual(calls.map((call) => call.path), ["/api/show", "/api/chat"]);
    assert.equal(calls[0].body.model, "qwen3-vl:8b-instruct");
    const body = calls[1].body;
    assert.equal(body.stream, true);
    assert.deepEqual(body.options, { num_predict: 3072, num_ctx: 32768 });
    assert.deepEqual(body.format, ARRAY_SCHEMA);
    assert.equal("think" in body, false);
    assert.equal(body.messages[0].content, "consigne fictive");
    assert.equal(body.messages[0].images.length, 1);
  });
});

test("thinking désactivé pour un modèle qui sait raisonner", async () => {
  const show = { capabilities: ["completion", "vision", "thinking"] };
  await withServer(chat(answer('{"nom":null}'), show), async (url, calls) => {
    await ollama.extract(request(url));
    assert.equal(calls[1].body.think, false);
  });
});

test("modèle non installé : nomme le modèle et la commande d'installation", async () => {
  const handler: Handler = (_call, res) => json(res, 404, { error: "model 'gemma4:e4b' not found" });
  await withServer(handler, async (url, calls) => {
    await assert.rejects(ollama.extract(request(url, { model: "gemma4:e4b" })), {
      code: "model_missing",
      message: /ollama pull gemma4:e4b/,
    });
    assert.equal(calls.length, 1);
  });
});

test("modèle sans vision : refusé avant l'appel coûteux", async () => {
  await withServer(chat(answer("{}"), { capabilities: ["completion"] }), async (url, calls) => {
    await assert.rejects(ollama.extract(request(url)), { code: "provider", message: /vision/ });
    assert.equal(calls.length, 1);
  });
});

test("flux découpé au milieu d'un caractère : aucun caractère abîmé", async () => {
  const lines = [{ message: { content: '{"nom":"Zoé ' } }, { message: { content: 'Né"}' }, done: true }];
  const bytes = Buffer.from(lines.map((line) => JSON.stringify(line)).join("\n"));
  const cut = bytes.indexOf(0xc3) + 1; // entre les deux octets du premier « é »
  const handler: Handler = async (_call, res) => {
    res.writeHead(200);
    res.write(bytes.subarray(0, cut));
    await new Promise((resolve) => setTimeout(resolve, 20));
    res.end(bytes.subarray(cut));
  };
  await withServer(chat(handler), async (url) => {
    assert.deepEqual((await ollama.extract(request(url))).data, { nom: "Zoé Né" });
  });
});

test("n'utilise pas le fetch de Node, dont le délai d'en-têtes est de 300 s", async (t) => {
  t.mock.method(globalThis, "fetch", () => {
    throw new Error("fetch interdit");
  });
  const late: Handler = (call, res) => void setTimeout(() => answer('{"nom":null}')(call, res), 100);
  await withServer(chat(late), async (url) => {
    assert.deepEqual((await ollama.extract(request(url))).data, { nom: null });
  });
});

for (const [name, chunk] of [
  ["mot répété", "de "],
  ["blancs sans fin", "\n  "],
  ["objets identiques", '{"nom":null,"sexe":null,"profession":"Ingénieur","adresse":null},'],
] as const) {
  test(`boucle de génération (${name}) : interrompue avant la fin, sortie dégénérée`, async () => {
    let sent = 0;
    let closed = false;
    const handler: Handler = (_call, res) => {
      res.writeHead(200);
      res.write(`${JSON.stringify({ message: { content: '[{"nom":"Acte ' } })}\n`);
      const timer = setInterval(() => {
        sent += 1;
        res.write(`${JSON.stringify({ message: { content: chunk.repeat(10) } })}\n`);
      }, 1);
      res.on("close", () => {
        closed = true;
        clearInterval(timer);
      });
    };
    await withServer(chat(handler), async (url) => {
      await assert.rejects(ollama.extract(request(url)), (error: any) => {
        assert.equal(error.code, "degenerate", error.message);
        assert.match(error.message, /boucle/);
        assert.ok(error.raw.startsWith('[{"nom":"Acte '));
        return true;
      });
      await new Promise((resolve) => setTimeout(resolve, 50));
      assert.equal(closed, true, "génération interrompue côté serveur");
      assert.ok(sent < 200, `arrêt rapide (${sent} envois)`);
    });
  });
}

test("une liste légitime de fiches semblables n'est pas prise pour une boucle", async () => {
  const people = Array.from({ length: 30 }, (_, index) => ({
    nom: `DURAND ${"ABCDEFGHIJKLMNOPQRSTUVWXYZabcd"[index]}`,
    sexe: null, pere: null, mere: null, adresse: null, profession: null,
  }));
  const content = JSON.stringify(people, null, 2);
  assert.equal(findRepetition(content), null);
  await withServer(chat(answer(content)), async (url) => {
    assert.deepEqual((await ollama.extract(request(url))).data, people);
  });
});

test("plafond de sortie atteint : sortie dégénérée avec la réponse brute", async () => {
  await withServer(chat(answer('[{"nom":"A"', { done_reason: "length" })), async (url) => {
    await assert.rejects(ollama.extract(request(url)), {
      code: "degenerate",
      raw: '[{"nom":"A"',
      message: /3072/,
    });
  });
});

test("modèle qui raisonne malgré think:false", async () => {
  const handler: Handler = (_call, res) =>
    ndjson(res, [{ message: { content: "", thinking: "hmm" } }, { done: true, done_reason: "length" }]);
  await withServer(chat(handler), async (url) => {
    await assert.rejects(ollama.extract(request(url)), { code: "degenerate", message: /raisonn/ });
  });
});

test("erreur dans le flux", async () => {
  const handler: Handler = (_call, res) => ndjson(res, [{ error: "model requires more system memory" }]);
  await withServer(chat(handler), async (url) => {
    await assert.rejects(ollama.extract(request(url)), { code: "provider", message: /system memory/ });
  });
});

test("flux terminé sans marque de fin : jamais présenté comme valide", async () => {
  const handler: Handler = (_call, res) => ndjson(res, [{ message: { content: '{"nom":null}' } }]);
  await withServer(chat(handler), async (url) => {
    await assert.rejects(ollama.extract(request(url)), { code: "provider" });
  });
});

test("connexion coupée pendant le flux : serveur injoignable", async () => {
  const handler: Handler = (_call, res) => {
    res.writeHead(200);
    res.write(`${JSON.stringify({ message: { content: "{" } })}\n`, () => res.socket?.destroy());
  };
  await withServer(chat(handler), async (url) => {
    await assert.rejects(ollama.extract(request(url)), { code: "unreachable" });
  });
});

test("délai et annulation pendant le flux", async () => {
  const controller = new AbortController();
  let closed = 0;
  const stalls: Handler = (_call, res) => {
    res.writeHead(200);
    res.write(`${JSON.stringify({ message: { content: "{" } })}\n`);
    res.on("close", () => (closed += 1));
  };
  await withServer(chat(stalls), async (url) => {
    await assert.rejects(ollama.extract(request(url, { timeoutMs: 100 })), { code: "timeout" });
    setTimeout(() => controller.abort(), 80);
    await assert.rejects(ollama.extract(request(url, { signal: controller.signal })), { code: "aborted" });
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal(closed, 2, "génération interrompue côté serveur");
  });
});

test("serveur saturé ou accès refusé", async () => {
  for (const [status, code] of [[503, "overloaded"], [403, "auth"], [500, "provider"]] as const) {
    await withServer(chat((_call, res) => json(res, status, { error: "non" })), async (url) => {
      await assert.rejects(ollama.extract(request(url)), { code });
    });
  }
});

test("modèle « cloud » : refusé avant tout envoi, les images quitteraient la machine", async () => {
  for (const model of ["qwen3-vl:235b-cloud", "glm-4.6:cloud"]) {
    await withServer(chat(answer("{}")), async (url, calls) => {
      await assert.rejects(ollama.extract(request(url, { model })), { code: "provider", message: /cloud.*ollama\.com/ });
      assert.equal(calls.length, 0);
    });
  }
});

test("réponse JSON « null » : erreur explicite du fournisseur", async () => {
  await withServer(chat(answer("{}"), null), async (url) => {
    await assert.rejects(ollama.extract(request(url)), { code: "provider", message: /Ollama/ });
  });
  await withServer(chat((_call, res) => ndjson(res, [null])), async (url) => {
    await assert.rejects(ollama.extract(request(url)), { code: "provider", message: /illisible/ });
  });
});

test("modèle relayé copié sous un autre nom : refusé d'après /api/show, aucune image envoyée", async () => {
  for (const relayed of [{ remote_host: "https://ollama.com:443" }, { remote_model: "qwen3-vl:235b" }]) {
    await withServer(chat(answer("{}"), { ...SHOW_VISION, ...relayed }), async (url, calls) => {
      await assert.rejects(ollama.extract(request(url, { model: "mon-modele" })), {
        code: "provider",
        message: /cloud.*ollama\.com/,
      });
      assert.deepEqual(calls.map((call) => call.path), ["/api/show"]);
      assert.deepEqual(calls[0].body, { model: "mon-modele" }, "aucune image dans la vérification");
    });
  }
});

test("vérification du modèle impossible : l'image n'est pas envoyée", async () => {
  const failures: Handler[] = [
    (_call, res) => json(res, 500, { error: "panne" }),
    (_call, res) => json(res, 200, "pas du JSON"),
    (_call, res) => json(res, 200, []),
    (_call, res) => void res.destroy(),
    () => {}, // aucune réponse avant le délai
  ];
  for (const failure of failures) {
    await withServer(failure, async (url, calls) => {
      await assert.rejects(ollama.extract(request(url, { timeoutMs: 200 })), { name: "ProviderError" });
      assert.deepEqual(calls.map((call) => call.path), ["/api/show"]);
    });
  }
});
