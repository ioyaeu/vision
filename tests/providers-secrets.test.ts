// Aucune clé dans les erreurs, les réponses brutes, les statuts ni les journaux.
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { inspect } from "node:util";
import { createGeminiProvider } from "../src/providers/gemini.ts";
import { createMistralProvider } from "../src/providers/mistral.ts";
import { createOpenAIProvider } from "../src/providers/openai.ts";
import { ProviderError, getProvider } from "../src/providers/index.ts";
import { closedUrl, fakeServer, json, reply, request, withKey } from "./providers-helpers.ts";
import type { Handler } from "./providers-helpers.ts";

const SECRETS: Record<string, string> = {
  VISION_GEMINI_API_KEY: "SECRET-gemini-7Qx2LmN8pR4t",
  VISION_OPENAI_API_KEY: "SECRET-openai-9Zk3VbT6yW1c",
  VISION_MISTRAL_API_KEY: "SECRET-mistral-5Hd8JsQ2nF7a",
};
const leaks = (text: string) => Object.values(SECRETS).some((secret) => text.includes(secret));

const CASES = [
  ["gemini", createGeminiProvider, "VISION_GEMINI_API_KEY"],
  ["openai", createOpenAIProvider, "VISION_OPENAI_API_KEY"],
  ["mistral", createMistralProvider, "VISION_MISTRAL_API_KEY"],
] as const;

for (const [id, create, variable] of CASES) {
  describe(`secrets ${id}`, () => {
    const secret = SECRETS[variable]!;
    const bare = create({ sleep: async () => {} });
    const provider = withKey(bare, secret);

    async function failure(handler: Handler, statuses: string[]): Promise<ProviderError> {
      const server = await fakeServer(handler);
      try {
        await provider.extract(request(server.url, { maxAttempts: 2, onStatus: (message) => statuses.push(message) }));
        throw new Error("une erreur était attendue");
      } catch (error) {
        assert.ok(error instanceof ProviderError, String(error));
        return error;
      } finally {
        await server.close();
      }
    }

    // Un serveur bavard qui renvoie la clé partout où il peut.
    const echo = (status: number): Handler => (_call, res) =>
      json(res, status, { error: { message: `clé reçue ${secret}`, code: secret }, message: `clé reçue ${secret}` });

    test("ni dans les erreurs ni dans les statuts, quel que soit le code HTTP", async (t) => {
      const logs: unknown[] = [];
      for (const method of ["log", "info", "warn", "error", "debug"] as const) {
        t.mock.method(console, method, (...args: unknown[]) => logs.push(args));
      }
      const statuses: string[] = [];
      for (const status of [400, 401, 403, 404, 429, 500, 503]) {
        const error = await failure(echo(status), statuses);
        assert.equal(leaks(inspect(error, { depth: 6 })), false, `HTTP ${status} : ${error.message}`);
        assert.equal(leaks(JSON.stringify(error)), false);
      }
      assert.ok(statuses.length > 0);
      assert.equal(leaks(statuses.join()), false);
      assert.deepEqual(logs, []);
    });

    test("le message d'une clé refusée ne reprend rien de la réponse, même masquée", async () => {
      const handler: Handler = (_call, res) =>
        json(res, 401, { error: { message: `Incorrect API key provided: ****${secret.slice(-4)}` } });
      const error = await failure(handler, []);
      assert.equal(error.message.includes(secret.slice(-4)), false);
      assert.match(error.message, new RegExp(variable));
    });

    test("ni dans la réponse brute, valide ou non", async () => {
      const server = await fakeServer((call, res) => reply(call, res, `{"nom":"${secret}"}`));
      try {
        const result = await provider.extract(request(server.url));
        assert.equal(leaks(JSON.stringify(result)), false);
      } finally {
        await server.close();
      }
      const error = await failure((call, res) => reply(call, res, `pas du JSON ${secret}`), []);
      assert.equal(leaks(inspect(error)), false);
      assert.match(error.raw!, /^pas du JSON /);
    });

    test("ni quand le serveur est injoignable", async () => {
      await assert.rejects(provider.extract(request(await closedUrl())), (error: unknown) => !leaks(inspect(error)));
    });

    test("une clé avec un saut de ligne final est acceptée, une clé mal formée n'est pas citée", async () => {
      const server = await fakeServer((call, res) => reply(call, res, '{"nom":null}'));
      try {
        await bare.extract(request(server.url, { apiKey: `${secret}\n` }));
        assert.equal(server.calls.length, 1);
        await assert.rejects(bare.extract(request(server.url, { apiKey: `${secret}\nautre` })), (error: unknown) => !leaks(inspect(error)));
        assert.equal(server.calls.length, 1);
      } finally {
        await server.close();
      }
    });
  });
}

test("Ollama n'envoie aucune clé distante", async () => {
  const server = await fakeServer((call, res) => reply(call, res, '{"nom":null}'));
  try {
    await getProvider("ollama").extract(request(server.url));
    assert.equal(leaks(JSON.stringify(server.calls)), false);
  } finally {
    await server.close();
  }
});
