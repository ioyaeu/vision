// Outillage des tests de fournisseurs : faux serveur HTTP local. Ce fichier ne contient aucun test.
import { createServer } from "node:http";
import type { IncomingHttpHeaders, ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import type { ExtractRequest, JsonSchema, Provider } from "../src/types.ts";

export interface Call {
  method: string;
  path: string;
  headers: IncomingHttpHeaders;
  body: any;
}
export type Handler = (call: Call, res: ServerResponse) => void | Promise<void>;

export interface FakeServer {
  url: string;
  calls: Call[];
  close(): Promise<void>;
}

export async function fakeServer(handler: Handler): Promise<FakeServer> {
  const calls: Call[] = [];
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const call = {
      method: req.method ?? "",
      path: req.url ?? "",
      headers: req.headers,
      body: JSON.parse(Buffer.concat(chunks).toString("utf8") || "null"),
    };
    calls.push(call);
    await handler(call, res);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    calls,
    close: () => {
      server.closeAllConnections();
      return new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

// Adresse d'un port fermé : le serveur est injoignable.
export async function closedUrl(): Promise<string> {
  const server = await fakeServer(() => {});
  await server.close();
  return server.url;
}

export function json(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(typeof body === "string" ? body : JSON.stringify(body));
}

export function ndjson(res: ServerResponse, lines: unknown[]): void {
  res.writeHead(200, { "content-type": "application/x-ndjson" });
  res.end(lines.map((line) => `${JSON.stringify(line)}\n`).join(""));
}

export const SHOW_VISION = { capabilities: ["completion", "vision"], details: { family: "qwen3vl" } };

export function isOllamaShow(call: Call): boolean {
  return call.path === "/api/show";
}

// Répond avec succès, au format du fournisseur visé par l'appel, avec `text` comme sortie du modèle.
export function reply(call: Call, res: ServerResponse, text: string): void {
  if (call.path === "/api/show") return json(res, 200, SHOW_VISION);
  if (call.path === "/api/chat") {
    return ndjson(res, [
      { message: { content: text.slice(0, 3) }, done: false },
      { message: { content: text.slice(3) }, done: false },
      { message: { content: "" }, done: true, done_reason: "stop" },
    ]);
  }
  if (call.path === "/v1/responses") {
    return json(res, 200, {
      status: "completed",
      output: [
        { type: "reasoning", summary: [] },
        { type: "message", content: [{ type: "output_text", text }] },
      ],
    });
  }
  if (call.path.includes(":generateContent")) {
    return json(res, 200, { candidates: [{ content: { parts: [{ text }] }, finishReason: "STOP" }] });
  }
  if (call.path === "/v1/ocr") return json(res, 200, { document_annotation: text });
  if (call.path === "/v1/chat/completions") {
    return json(res, 200, { choices: [{ message: { content: text }, finish_reason: "stop" }] });
  }
  json(res, 418, { error: `chemin inattendu ${call.path}` });
}

export const OBJECT_SCHEMA: JsonSchema = {
  $schema: "https://json-schema.org/draft/2020-12/schema",
  type: "object",
  properties: { nom: { type: ["string", "null"] } },
  required: ["nom"],
  additionalProperties: false,
};

export const ARRAY_SCHEMA: JsonSchema = {
  $schema: "https://json-schema.org/draft/2020-12/schema",
  type: "array",
  items: {
    type: "object",
    properties: {
      nom: { type: ["string", "null"] },
      sexe: { type: ["string", "null"], enum: ["H", "F", null] },
    },
    required: ["nom", "sexe"],
    additionalProperties: false,
  },
};

export const IMAGE = Buffer.from("image-fictive");

// Un fournisseur distant ne lit aucune variable d'environnement : la clé accompagne chaque demande.
export function withKey(provider: Provider, apiKey: string): Provider {
  return { ...provider, extract: (demand) => provider.extract({ apiKey, ...demand }) };
}

export function request(baseUrl: string, extra: Partial<ExtractRequest> = {}): ExtractRequest {
  return {
    image: IMAGE,
    mime: "image/png",
    prompt: "consigne fictive",
    schema: OBJECT_SCHEMA,
    baseUrl,
    timeoutMs: 5000,
    maxAttempts: 1,
    ...extra,
  };
}
