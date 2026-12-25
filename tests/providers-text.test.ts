// Génération de texte sans image (transformation d'un bloc) : faux serveurs locaux, textes fictifs.
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { setTimeout as sleep } from "node:timers/promises";
import { getProvider } from "../src/providers/index.ts";
import { textCeiling } from "../src/providers/text.ts";
import { fakeServer, isOllamaShow, json, ndjson, reply } from "./providers-helpers.ts";
import type { Handler } from "./providers-helpers.ts";
import type { TextRequest } from "../src/types.ts";

const SHOW_TEXT = { capabilities: ["completion"], details: { family: "fictif" } };
const PROMPT = "Réécris ce texte fictif.";

const demand = (baseUrl: string, extra: Partial<TextRequest> = {}): TextRequest =>
  ({ prompt: PROMPT, maxOutputTokens: 300, baseUrl, timeoutMs: 5000, maxAttempts: 1, ...extra });

async function withServer(handler: Handler, run: (url: string, calls: any[]) => Promise<void>) {
  const server = await fakeServer(handler);
  try {
    await run(server.url, server.calls);
  } finally {
    await server.close();
  }
}
const says = (text: string, show: unknown = SHOW_TEXT): Handler => (call, res) =>
  isOllamaShow(call) ? json(res, 200, show) : reply(call, res, text);
const rejects = (promise: Promise<unknown>, code: string, message?: RegExp) =>
  assert.rejects(promise, (error: any) => {
    assert.equal(error.code, code, error.message);
    if (message) assert.match(error.message, message);
    return true;
  });

test("plafond de sortie proportionné à la longueur du texte source", () => {
  assert.ok(textCeiling("a".repeat(100)) < textCeiling("a".repeat(1000)));
  assert.ok(textCeiling("a".repeat(1000)) >= 2000, "un caractère rare peut coûter deux jetons");
  assert.ok(textCeiling("a".repeat(1000)) <= 3000);
  assert.ok(textCeiling("") > 0);
});

describe("Ollama", () => {
  const ollama = getProvider("ollama");

  test("/api/show puis /api/chat : texte seul, ni image ni schéma, plafond demandé", async () => {
    await withServer(says("  Texte réécrit.\n"), async (url, calls) => {
      const result = await ollama.generateText!(demand(url, { model: "modele-texte" }));
      assert.equal(result.text, "Texte réécrit.");
      assert.equal(result.model, "modele-texte");
      assert.deepEqual(calls.map((call) => call.path), ["/api/show", "/api/chat"]);
      const body = calls[1].body;
      assert.deepEqual(body.messages, [{ role: "user", content: PROMPT }]);
      assert.equal("format" in body, false);
      assert.equal(body.stream, true);
      assert.deepEqual(body.options, { num_predict: 300, num_ctx: 32768 });
      assert.equal("think" in body, false);
    });
  });

  test("un modèle sans vision convient ; le raisonnement est coupé quand il existe", async () => {
    await withServer(says("Bien.", { capabilities: ["completion", "thinking"] }), async (url, calls) => {
      assert.equal((await ollama.generateText!(demand(url))).text, "Bien.");
      assert.equal(calls[1].body.think, false);
    });
  });

  test("modèle « cloud » refusé avant tout appel ; modèle relayé refusé avant l'envoi du texte", async () => {
    await withServer(says("jamais"), async (url, calls) => {
      await rejects(ollama.generateText!(demand(url, { model: "grand-modele:cloud" })), "provider", /cloud.*texte/);
      assert.equal(calls.length, 0);
    });
    await withServer(says("jamais", { ...SHOW_TEXT, remote_host: "https://ollama.com" }), async (url, calls) => {
      await rejects(ollama.generateText!(demand(url)), "provider", /cloud/);
      assert.deepEqual(calls.map((call) => call.path), ["/api/show"]);
    });
  });

  test("plafond atteint : sortie dégénérée, avec le plafond en cause", async () => {
    const cut: Handler = (call, res) => isOllamaShow(call) ? json(res, 200, SHOW_TEXT)
      : ndjson(res, [{ message: { content: "Début de" } }, { message: { content: "" }, done: true, done_reason: "length" }]);
    await withServer(cut, async (url) => {
      await rejects(ollama.generateText!(demand(url)), "degenerate", /plafond de 300 jetons/);
    });
  });

  test("boucle de répétition : génération interrompue", async () => {
    await withServer(says("да ".repeat(400)), async (url) => {
      await rejects(ollama.generateText!(demand(url, { maxOutputTokens: 5000 })), "degenerate", /boucle/);
    });
  });

  test("texte trop long pour le contexte du modèle : refusé avant l'envoi", async () => {
    await withServer(says("jamais"), async (url, calls) => {
      await rejects(ollama.generateText!(demand(url, { prompt: "a".repeat(20000), maxOutputTokens: 20000 })), "provider", /trop long/);
      assert.equal(calls.some((call) => call.path === "/api/chat"), false);
    });
  });

  test("réponse vide : sortie invalide ; modèle absent : commande d'installation", async () => {
    await withServer(says("   "), async (url) => {
      await rejects(ollama.generateText!(demand(url)), "invalid_output");
    });
    await withServer((_call, res) => json(res, 404, { error: "model 'absent' not found" }), async (url) => {
      await rejects(ollama.generateText!(demand(url, { model: "absent" })), "model_missing", /ollama pull absent/);
    });
  });

  test("délai dépassé et annulation", async () => {
    const slow: Handler = async (call, res) => {
      if (isOllamaShow(call)) return json(res, 200, SHOW_TEXT);
      await sleep(400);
      reply(call, res, "trop tard");
    };
    await withServer(slow, async (url) => {
      await rejects(ollama.generateText!(demand(url, { timeoutMs: 40 })), "timeout");
      const controller = new AbortController();
      setTimeout(() => controller.abort(), 40);
      await rejects(ollama.generateText!(demand(url, { signal: controller.signal })), "aborted");
    });
  });

  test("la double passe ne transforme pas de texte", () => {
    assert.equal(getProvider("ollama-ocr").generateText, undefined);
  });
});

describe("fournisseurs distants", () => {
  const KEY = "cle-fictive-123456";

  test("Gemini : texte seul, clé en en-tête, plafond avec marge de raisonnement", async () => {
    await withServer(says("Texte réécrit.\n"), async (url, calls) => {
      const result = await getProvider("gemini").generateText!(demand(url, { apiKey: KEY, model: "gemini-fictif" }));
      assert.deepEqual({ text: result.text, model: result.model }, { text: "Texte réécrit.", model: "gemini-fictif" });
      assert.equal(calls[0].path, "/v1beta/models/gemini-fictif:generateContent");
      assert.equal(calls[0].headers["x-goog-api-key"], KEY);
      assert.deepEqual(calls[0].body.contents, [{ parts: [{ text: PROMPT }] }]);
      assert.deepEqual(Object.keys(calls[0].body.generationConfig), ["maxOutputTokens"]);
      assert.ok(calls[0].body.generationConfig.maxOutputTokens > 300);
    });
  });

  test("OpenAI : /v1/responses sans format de sortie", async () => {
    await withServer(says("Texte réécrit."), async (url, calls) => {
      const result = await getProvider("openai").generateText!(demand(url, { apiKey: KEY }));
      assert.equal(result.text, "Texte réécrit.");
      assert.equal(calls[0].path, "/v1/responses");
      assert.equal(calls[0].headers.authorization, `Bearer ${KEY}`);
      assert.deepEqual(calls[0].body.input, [{ role: "user", content: [{ type: "input_text", text: PROMPT }] }]);
      assert.equal("text" in calls[0].body, false);
      assert.ok(calls[0].body.max_output_tokens > 300);
    });
  });

  test("Mistral : complétion de conversation ; un modèle d'OCR est refusé avant tout appel", async () => {
    await withServer(says("Texte réécrit."), async (url, calls) => {
      const mistral = getProvider("mistral");
      const result = await mistral.generateText!(demand(url, { apiKey: KEY, model: "mistral-fictif" }));
      assert.equal(result.text, "Texte réécrit.");
      assert.equal(calls[0].path, "/v1/chat/completions");
      assert.deepEqual(calls[0].body, { model: "mistral-fictif", max_tokens: 300, messages: [{ role: "user", content: PROMPT }] });
      await rejects(mistral.generateText!(demand(url, { apiKey: KEY })), "provider", /OCR/);
      assert.equal(calls.length, 1);
    });
  });

  test("clé absente : aucun appel ; clé refusée : jamais reprise dans l'erreur", async () => {
    await withServer(says("jamais"), async (url, calls) => {
      await rejects(getProvider("gemini").generateText!(demand(url)), "missing_key", /Réglages/);
      assert.equal(calls.length, 0);
    });
    await withServer((_call, res) => json(res, 401, { error: { message: `clé ${KEY} refusée` } }), async (url) => {
      await assert.rejects(getProvider("openai").generateText!(demand(url, { apiKey: KEY })), (error: any) => {
        assert.equal(error.code, "auth");
        assert.equal(error.message.includes(KEY), false);
        return true;
      });
    });
  });

  test("réponse inachevée, boucle de répétition, réponse vide", async () => {
    const gemini = getProvider("gemini");
    const cut: Handler = (_call, res) => json(res, 200, { candidates: [{ content: { parts: [{ text: "Début" }] }, finishReason: "MAX_TOKENS" }] });
    await withServer(cut, async (url) => {
      await rejects(gemini.generateText!(demand(url, { apiKey: KEY })), "invalid_output", /inachevée \(MAX_TOKENS\)/);
    });
    await withServer(says("ну ".repeat(400)), async (url) => {
      await rejects(gemini.generateText!(demand(url, { apiKey: KEY })), "degenerate", /boucle/);
    });
    await withServer(says(" "), async (url) => {
      await rejects(gemini.generateText!(demand(url, { apiKey: KEY })), "invalid_output");
    });
  });

  test("surcharge passagère : nouvelle tentative ; annulation : arrêt", async () => {
    let seen = 0;
    const flaky: Handler = (call, res) => (++seen === 1 ? json(res, 503, { error: { message: "surchargé" } }) : reply(call, res, "Enfin."));
    const { createGeminiProvider } = await import("../src/providers/gemini.ts");
    const gemini = createGeminiProvider({ sleep: async () => {} });
    await withServer(flaky, async (url, calls) => {
      assert.equal((await gemini.generateText!(demand(url, { apiKey: KEY, maxAttempts: 2 }))).text, "Enfin.");
      assert.equal(calls.length, 2);
    });
    const controller = new AbortController();
    controller.abort();
    await withServer(says("jamais"), async (url, calls) => {
      await rejects(gemini.generateText!(demand(url, { apiKey: KEY, signal: controller.signal })), "aborted");
      assert.equal(calls.length, 0);
    });
  });
});
