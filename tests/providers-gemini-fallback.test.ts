import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { createGeminiProvider } from "../src/providers/gemini.ts";
import { ARRAY_SCHEMA, fakeServer, json, request } from "./providers-helpers.ts";

beforeEach(() => { process.env.GEMINI_API_KEY = "cle-gemini-fictive"; });

const PEOPLE = [{ nom: "DURAND Camille", sexe: "F" }];
const answer = { candidates: [{ finishReason: "STOP", content: { parts: [{ text: JSON.stringify(PEOPLE) }] } }] };

test("schéma refusé (400) : un seul nouvel appel sans schéma", async () => {
  const server = await fakeServer((call, res) => {
    if (call.body.generationConfig.responseJsonSchema) {
      json(res, 400, { error: { message: "Invalid JSON payload: responseJsonSchema is not supported" } });
    } else json(res, 200, answer);
  });
  try {
    const result = await createGeminiProvider().extract(request(server.url, { schema: ARRAY_SCHEMA }));
    assert.deepEqual(result.data, PEOPLE);
    assert.equal(server.calls.length, 2);
    assert.equal(server.calls[1].body.generationConfig.responseMimeType, "application/json");
  } finally { await server.close(); }
});

test("autre erreur 400 : pas de repli", async () => {
  const server = await fakeServer((_call, res) => json(res, 400, { error: { message: "image illisible" } }));
  try {
    await assert.rejects(createGeminiProvider().extract(request(server.url, { schema: ARRAY_SCHEMA })), { code: "provider" });
    assert.equal(server.calls.length, 1);
  } finally { await server.close(); }
});
