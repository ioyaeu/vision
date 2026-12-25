// Transport commun : coupure pendant l'envoi, taille des réponses, lecture du JSON.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { parseModelJson } from "../src/providers/common.ts";
import { getProvider } from "../src/providers/index.ts";
import { createOpenAIProvider } from "../src/providers/openai.ts";
import { SHOW_VISION, fakeServer, isOllamaShow, json, request } from "./providers-helpers.ts";
import type { Handler } from "./providers-helpers.ts";

beforeEach(() => { process.env.OPENAI_API_KEY = "cle-openai-fictive"; });

// La course entre la réponse et la coupure ne se produit pas à chaque fois : on répète.
for (const [status, code] of [[401, "auth"], [413, "provider"]] as const) {
  test(`refus HTTP ${status} pendant l'envoi de l'image : le statut est rapporté, pas une panne réseau`, async () => {
    const server = createServer((_req, res) => {
      res.writeHead(status, { "content-type": "application/json", connection: "close" });
      res.end('{"error":{"message":"refus fictif"}}'); // sans avoir lu le corps
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const image = Buffer.alloc(12 * 1024 * 1024);
    const codes: string[] = [];
    try {
      for (let index = 0; index < 20; index += 1) {
        await createOpenAIProvider().extract(request(url, { image })).catch((error) => codes.push(error.code));
      }
    } finally {
      server.closeAllConnections();
      server.close();
    }
    assert.deepEqual(codes, Array(20).fill(code));
  });
}

// 11 Mo sans saut de ligne : au-delà du plafond de 10 Mo.
const flood: Handler = (_call, res) => {
  res.writeHead(200);
  res.end(Buffer.alloc(11 * 1024 * 1024, "a"));
};

for (const [name, id, handler] of [
  ["/api/show", "ollama", flood],
  ["/api/chat", "ollama", (call, res) => (isOllamaShow(call) ? json(res, 200, SHOW_VISION) : flood(call, res))],
  ["fournisseur distant", "openai", flood],
] as [string, string, Handler][]) {
  test(`réponse démesurée (${name}) : lecture abandonnée, sans nouvelle tentative`, async () => {
    const server = await fakeServer(handler);
    try {
      await assert.rejects(
        getProvider(id).extract(request(server.url, { timeoutMs: 20_000, maxAttempts: 3 })),
        { code: "provider", message: /volumineuse/ },
      );
      assert.equal(server.calls.filter((call) => call.path === server.calls.at(-1)!.path).length, 1);
    } finally {
      await server.close();
    }
  });
}

test("beaucoup de blancs dans la sortie : lecture en temps linéaire", () => {
  const started = performance.now();
  assert.deepEqual(parseModelJson(`{"a":${"\n".repeat(48_000)}1}`), { a: 1 });
  assert.ok(performance.now() - started < 1000);
  assert.deepEqual(parseModelJson('```json\n{"a":1}  \n```'), { a: 1 });
});
