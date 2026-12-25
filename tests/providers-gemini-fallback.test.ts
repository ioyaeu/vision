import { test } from "node:test";
import assert from "node:assert/strict";
import { createGeminiProvider } from "../src/providers/gemini.ts";
import { ARRAY_SCHEMA, fakeServer, json, request, withKey } from "./providers-helpers.ts";

const gemini = () => withKey(createGeminiProvider(), "cle-gemini-fictive");

const PEOPLE = [{ nom: "DURAND Camille", sexe: "F" }];
const answer = { candidates: [{ finishReason: "STOP", content: { parts: [{ text: JSON.stringify(PEOPLE) }] } }] };

test("schéma refusé (400) : un seul nouvel appel sans schéma", async () => {
  const server = await fakeServer((call, res) => {
    if (call.body.generationConfig.responseJsonSchema) {
      json(res, 400, { error: { message: "Invalid JSON payload: responseJsonSchema is not supported" } });
    } else json(res, 200, answer);
  });
  try {
    const result = await gemini().extract(request(server.url, { schema: ARRAY_SCHEMA }));
    assert.deepEqual(result.data, PEOPLE);
    assert.equal(server.calls.length, 2);
    assert.equal(server.calls[1].body.generationConfig.responseMimeType, "application/json");
  } finally { await server.close(); }
});

test("autre erreur 400 : pas de repli", async () => {
  const server = await fakeServer((_call, res) => json(res, 400, { error: { message: "image illisible" } }));
  try {
    await assert.rejects(gemini().extract(request(server.url, { schema: ARRAY_SCHEMA })), { code: "provider" });
    assert.equal(server.calls.length, 1);
  } finally { await server.close(); }
});

test("schéma non imposé à la demande : un seul appel, sans schéma, réponse validée ensuite", async () => {
  const server = await fakeServer((_call, res) => json(res, 200, answer));
  try {
    const result = await gemini().extract(request(server.url, { schema: ARRAY_SCHEMA, enforceSchema: false }));
    assert.deepEqual(result.data, PEOPLE);
    assert.equal(server.calls.length, 1);
    assert.deepEqual(server.calls[0].body.generationConfig, { responseMimeType: "application/json" });
  } finally { await server.close(); }
});
