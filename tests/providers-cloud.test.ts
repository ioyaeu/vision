import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { getProvider } from "../src/providers/index.ts";
import { createGeminiProvider } from "../src/providers/gemini.ts";
import { createMistralProvider } from "../src/providers/mistral.ts";
import { createOpenAIProvider } from "../src/providers/openai.ts";
import { ARRAY_SCHEMA, closedUrl, fakeServer, json, reply, request, withKey } from "./providers-helpers.ts";
import type { Handler } from "./providers-helpers.ts";
import type { Provider } from "../src/types.ts";

const KEYS: Record<string, string> = { gemini: "cle-gemini-fictive", openai: "cle-openai-fictive", mistral: "cle-mistral-fictive" };
const keyed = (id: string) => withKey(getProvider(id), KEYS[id]!);

async function withServer(handler: Handler, run: (url: string, calls: any[]) => Promise<void>) {
  const server = await fakeServer(handler);
  try {
    await run(server.url, server.calls);
  } finally {
    await server.close();
  }
}

const PEOPLE = [{ nom: "DURAND Camille", sexe: "F" }];
const says = (text: string): Handler => (call, res) => reply(call, res, text);

describe("OpenAI", () => {
  const openai = keyed("openai");

  test("mode strict, racine tableau emballée puis déballée", async () => {
    await withServer(says(JSON.stringify({ items: PEOPLE })), async (url, calls) => {
      const result = await openai.extract(request(url, { schema: ARRAY_SCHEMA }));
      assert.deepEqual(result.data, PEOPLE);
      assert.equal(result.raw, JSON.stringify({ items: PEOPLE }));
      assert.equal(calls[0].path, "/v1/responses");
      assert.equal(calls[0].headers.authorization, "Bearer cle-openai-fictive");
      const { format } = calls[0].body.text;
      assert.equal(format.type, "json_schema");
      assert.equal(format.strict, true);
      assert.equal(format.schema.type, "object");
      assert.equal(format.schema.additionalProperties, false);
      assert.deepEqual(format.schema.required, ["items"]);
      assert.equal(format.schema.properties.items.type, "array");
      assert.equal(JSON.stringify(format.schema).includes("$schema"), false);
      const [text, image] = calls[0].body.input[0].content;
      assert.match(text.text, /^consigne fictive[\s\S]*"items"/);
      assert.match(image.image_url, /^data:image\/png;base64,/);
    });
  });

  test("champs facultatifs : exigés et annulables à l'envoi, null retiré au retour", async () => {
    const schema = {
      type: "object",
      properties: {
        nom: { type: "string" },
        sexe: { type: "string", enum: ["H", "F"] },
        note: { type: ["string", "null"] },
        lieux: { type: "array", items: { type: "object", properties: { ville: { type: "string" } } } },
      },
      required: ["nom"],
    };
    const answer = { nom: "A", sexe: null, note: null, lieux: [{ ville: null }] };
    await withServer(says(JSON.stringify(answer)), async (url, calls) => {
      const result = await openai.extract(request(url, { schema }));
      assert.deepEqual(result.data, { nom: "A", note: null, lieux: [{}] });
      const sent = calls[0].body.text.format.schema;
      assert.deepEqual(sent.required, ["nom", "sexe", "note", "lieux"]);
      assert.equal(sent.properties.nom.type, "string");
      assert.deepEqual(sent.properties.sexe, { type: ["string", "null"], enum: ["H", "F", null] });
      assert.equal(sent.properties.lieux.items.additionalProperties, false);
      assert.deepEqual(sent.properties.lieux.items.required, ["ville"]);
      assert.doesNotMatch(calls[0].body.input[0].content[0].text, /"items"/);
    });
    assert.deepEqual(schema.required, ["nom"], "le schéma du profil n'est pas modifié");
  });

  test("enveloppe absente : sortie invalide", async () => {
    await withServer(says('{"autre":1}'), async (url) => {
      await assert.rejects(openai.extract(request(url, { schema: ARRAY_SCHEMA })), {
        code: "invalid_output",
        raw: '{"autre":1}',
      });
    });
  });

  test("refus et réponse tronquée", async () => {
    const refusal: Handler = (_call, res) =>
      json(res, 200, { output: [{ type: "message", content: [{ type: "refusal", refusal: "non" }] }] });
    await withServer(refusal, async (url) => {
      await assert.rejects(openai.extract(request(url)), { code: "provider", message: /refus/ });
    });
    const truncated: Handler = (_call, res) =>
      json(res, 200, {
        status: "incomplete",
        incomplete_details: { reason: "max_output_tokens" },
        output: [{ type: "message", content: [{ type: "output_text", text: '{"nom":"' }] }],
      });
    await withServer(truncated, async (url) => {
      await assert.rejects(openai.extract(request(url)), {
        code: "invalid_output",
        raw: '{"nom":"',
        message: /max_output_tokens/,
      });
    });
  });

  test("réponse tronquée en boucle : sortie dégénérée", async () => {
    const text = `{"nom":"${"de ".repeat(200)}`;
    const handler: Handler = (_call, res) =>
      json(res, 200, {
        status: "incomplete",
        incomplete_details: { reason: "max_output_tokens" },
        output: [{ type: "message", content: [{ type: "output_text", text }] }],
      });
    await withServer(handler, async (url) => {
      await assert.rejects(openai.extract(request(url)), { code: "degenerate", raw: text, message: /boucle/ });
    });
  });

  test("réponse en échec (HTTP 200) : le message de l'API est rapporté", async () => {
    const failed: Handler = (_call, res) =>
      json(res, 200, { status: "failed", error: { code: "server_error", message: "panne fictive" }, output: [] });
    await withServer(failed, async (url) => {
      await assert.rejects(openai.extract(request(url)), { code: "provider", message: /panne fictive/ });
    });
  });

  test("élément de sortie nul : erreur explicite du fournisseur", async () => {
    await withServer((_call, res) => json(res, 200, { output: [null] }), async (url) => {
      await assert.rejects(openai.extract(request(url)), { code: "invalid_output" });
    });
  });

  test("union de plusieurs objets : schéma refusé avant tout envoi", async () => {
    const branch = (name: string) => ({ type: "object", properties: { [name]: { type: "string" } } });
    const schema = { type: "object", properties: { x: { anyOf: [branch("a"), branch("b")] } }, required: ["x"] };
    await withServer(says("{}"), async (url, calls) => {
      await assert.rejects(openai.extract(request(url, { schema })), { code: "provider", message: /union/ });
      assert.equal(calls.length, 0);
    });
  });

  test("quota épuisé : pas de nouvelle tentative", async () => {
    const handler: Handler = (_call, res) =>
      json(res, 429, { error: { code: "insufficient_quota", message: "You exceeded your current quota" } });
    await withServer(handler, async (url, calls) => {
      await assert.rejects(openai.extract(request(url, { maxAttempts: 4 })), { code: "quota" });
      assert.equal(calls.length, 1);
    });
  });
});

describe("Gemini", () => {
  const gemini = keyed("gemini");

  test("clé en en-tête, schéma JSON à racine tableau", async () => {
    await withServer(says(JSON.stringify(PEOPLE)), async (url, calls) => {
      const result = await gemini.extract(request(url, { schema: ARRAY_SCHEMA }));
      assert.deepEqual(result.data, PEOPLE);
      assert.equal(calls[0].path, "/v1beta/models/gemini-2.5-flash:generateContent");
      assert.equal(calls[0].headers["x-goog-api-key"], "cle-gemini-fictive");
      const { generationConfig, contents } = calls[0].body;
      assert.equal(generationConfig.responseMimeType, "application/json");
      const schema = generationConfig.responseJsonSchema;
      assert.equal(schema.type, "array");
      assert.equal("$schema" in schema, false);
      assert.deepEqual(schema.items.properties.sexe, {
        anyOf: [{ type: "string", enum: ["H", "F"] }, { type: "null" }],
      });
      assert.equal(contents[0].parts[1].inline_data.mime_type, "image/png");
    });
  });

  test("parties de réflexion ignorées, texte réparti recollé", async () => {
    const handler: Handler = (_call, res) =>
      json(res, 200, {
        candidates: [{ content: { parts: [{ text: "je réfléchis", thought: true }, { text: '{"nom":' }, { text: "null}" }] } }],
      });
    await withServer(handler, async (url) => {
      assert.deepEqual((await gemini.extract(request(url))).data, { nom: null });
    });
  });

  test("blocage, plafond de sortie et clé refusée", async () => {
    await withServer((_call, res) => json(res, 200, { promptFeedback: { blockReason: "SAFETY" } }), async (url) => {
      await assert.rejects(gemini.extract(request(url)), { code: "provider", message: /SAFETY/ });
    });
    const truncated: Handler = (_call, res) =>
      json(res, 200, { candidates: [{ content: { parts: [{ text: "[{" }] }, finishReason: "MAX_TOKENS" }] });
    await withServer(truncated, async (url) => {
      await assert.rejects(gemini.extract(request(url)), { code: "invalid_output", raw: "[{" });
    });
    const invalidKey: Handler = (_call, res) =>
      json(res, 400, { error: { message: "API key not valid.", details: [{ reason: "API_KEY_INVALID" }] } });
    await withServer(invalidKey, async (url) => {
      await assert.rejects(gemini.extract(request(url)), { code: "auth", message: /VISION_GEMINI_API_KEY/ });
    });
  });
});

describe("Mistral", () => {
  const mistral = keyed("mistral");

  test("modèle OCR par défaut : annotation de document, racine emballée", async () => {
    await withServer(says(JSON.stringify({ items: PEOPLE })), async (url, calls) => {
      const result = await mistral.extract(request(url, { schema: ARRAY_SCHEMA }));
      assert.deepEqual(result.data, PEOPLE);
      assert.equal(calls[0].path, "/v1/ocr");
      assert.equal(calls[0].body.model, "mistral-ocr-latest");
      assert.equal(calls[0].body.document_annotation_format.json_schema.schema.type, "object");
      assert.match(calls[0].body.document_annotation_prompt, /consigne fictive[\s\S]*"items"/);
      assert.match(calls[0].body.document.image_url, /^data:image\/png;base64,/);
    });
  });

  test("autre modèle : complétion multimodale", async () => {
    await withServer(says('{"nom":null}'), async (url, calls) => {
      await mistral.extract(request(url, { model: "mistral-large-latest" }));
      assert.equal(calls[0].path, "/v1/chat/completions");
      assert.equal(calls[0].body.response_format.type, "json_schema");
      assert.equal(calls[0].body.response_format.json_schema.schema.type, "object");
    });
  });

  test("réponse tronquée et réponse vide", async () => {
    const truncated: Handler = (_call, res) =>
      json(res, 200, { choices: [{ message: { content: "{" }, finish_reason: "length" }] });
    await withServer(truncated, async (url) => {
      await assert.rejects(mistral.extract(request(url, { model: "pixtral" })), { code: "invalid_output", raw: "{" });
    });
    await withServer((_call, res) => json(res, 200, {}), async (url) => {
      await assert.rejects(mistral.extract(request(url)), { code: "invalid_output" });
    });
  });

  test("tout motif de fin autre que stop : réponse inachevée", async () => {
    for (const finish_reason of ["error", "model_length"]) {
      const handler: Handler = (_call, res) =>
        json(res, 200, { choices: [{ message: { content: '{"nom":null}' }, finish_reason }] });
      await withServer(handler, async (url) => {
        await assert.rejects(mistral.extract(request(url, { model: "pixtral" })), {
          code: "invalid_output",
          message: new RegExp(finish_reason),
        });
      });
    }
  });

  test("modèle invalide signalé par un 400", async () => {
    await withServer((_call, res) => json(res, 400, { message: "Invalid model: nope" }), async (url) => {
      await assert.rejects(mistral.extract(request(url, { model: "nope" })), { code: "model_missing" });
    });
  });
});

describe("références du schéma sous une racine emballée", () => {
  const items = (b: object) => ({
    type: "array",
    items: { type: "object", properties: { a: { type: "string" }, b }, required: ["a", "b"] },
  });

  test("hors de $defs : refusées avant tout envoi", async () => {
    const schema = items({ $ref: "#/items/properties/a" });
    for (const id of ["openai", "mistral"]) {
      await withServer(says("{}"), async (url, calls) => {
        await assert.rejects(keyed(id).extract(request(url, { schema })), { code: "provider", message: /\$defs/ });
        assert.equal(calls.length, 0);
      });
    }
  });

  test("vers $defs : acceptées", async () => {
    const schema = { ...items({ $ref: "#/$defs/texte" }), $defs: { texte: { type: "string" } } };
    const answer = [{ a: "x", b: "y" }];
    for (const id of ["openai", "mistral"]) {
      await withServer(says(JSON.stringify({ items: answer })), async (url) => {
        assert.deepEqual((await keyed(id).extract(request(url, { schema }))).data, answer);
      });
    }
  });
});

const FACTORIES = [
  ["gemini", createGeminiProvider, '{"nom":null}'],
  ["openai", createOpenAIProvider, '{"nom":null}'],
  ["mistral", createMistralProvider, '{"nom":null}'],
] as const;

for (const [id, create, text] of FACTORIES) {
  describe(`nouvelles tentatives ${id}`, () => {
    // Attente simulée : on note les délais sans les subir.
    function instant(): { provider: Provider; delays: number[] } {
      const delays: number[] = [];
      return { delays, provider: withKey(create({ sleep: async (ms) => void delays.push(ms) }), KEYS[id]!) };
    }
    // `failures` réponses en erreur, puis succès.
    const flaky = (status: number, failures: number): Handler => {
      let count = 0;
      return (call, res) => (count++ < failures ? json(res, status, { error: { message: "surcharge" } }) : reply(call, res, text));
    };

    test("surcharge passagère : délai croissant puis succès", async () => {
      const { provider, delays } = instant();
      const statuses: string[] = [];
      await withServer(flaky(503, 2), async (url, calls) => {
        const result = await provider.extract(request(url, { maxAttempts: 4, onStatus: (message) => statuses.push(message) }));
        assert.deepEqual(result.data, { nom: null });
        assert.equal(calls.length, 3);
      });
      assert.deepEqual(delays, [4000, 8000]);
      assert.equal(statuses.length, 2);
      assert.match(statuses[0]!, /503/);
    });

    test("tentatives épuisées : surcharge, ou quota pour un 429", async () => {
      for (const [status, code] of [[503, "overloaded"], [529, "overloaded"], [429, "quota"]] as const) {
        const { provider } = instant();
        await withServer(flaky(status, 99), async (url, calls) => {
          await assert.rejects(provider.extract(request(url, { maxAttempts: 3 })), { code });
          assert.equal(calls.length, 3);
        });
      }
    });

    test("cinq tentatives par défaut", async () => {
      const { provider, delays } = instant();
      await withServer(flaky(503, 99), async (url, calls) => {
        await assert.rejects(provider.extract(request(url, { maxAttempts: undefined })), { code: "overloaded" });
        assert.equal(calls.length, 5);
      });
      assert.deepEqual(delays, [4000, 8000, 16000, 32000]);
    });

    test("clé refusée : pas de nouvelle tentative", async () => {
      for (const status of [401, 403]) {
        const { provider } = instant();
        await withServer(flaky(status, 99), async (url, calls) => {
          await assert.rejects(provider.extract(request(url, { maxAttempts: 4 })), { code: "auth" });
          assert.equal(calls.length, 1);
        });
      }
    });

    test("serveur injoignable : retenté puis signalé", async () => {
      const { provider, delays } = instant();
      await assert.rejects(provider.extract(request(await closedUrl(), { maxAttempts: 3 })), { code: "unreachable" });
      assert.equal(delays.length, 2);
    });

    test("annulation et délai dépassé interrompent l'attente entre deux tentatives", async () => {
      const provider = withKey(create(), KEYS[id]!);
      await withServer(flaky(503, 99), async (url) => {
        const controller = new AbortController();
        setTimeout(() => controller.abort(), 80);
        const started = performance.now();
        await assert.rejects(
          provider.extract(request(url, { maxAttempts: 3, signal: controller.signal })),
          { code: "aborted" },
        );
        await assert.rejects(provider.extract(request(url, { maxAttempts: 3, timeoutMs: 80 })), { code: "timeout" });
        assert.ok(performance.now() - started < 3000);
      });
    });
  });
}
