// Lecteur Apple Vision de la double passe, avec un faux programme de lecture : ces tests tournent partout.
import { afterEach, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getProvider } from "../src/providers/index.ts";
import { fakeServer, isOllamaShow, json, ndjson, request } from "./providers-helpers.ts";
import type { Call, Handler } from "./providers-helpers.ts";

const provider = () => getProvider("ollama-ocr");
const MODEL = "apple-vision+bonsai-2:9b";

let dir: string;
beforeEach(() => (dir = mkdtempSync(join(tmpdir(), "vision-apple-"))));
afterEach(() => {
  delete process.env.VISION_APPLE_OCR;
  rmSync(dir, { recursive: true, force: true });
});

// Programme de lecture factice : `body` voit l'image reçue dans `image`.
function reader(body: string): void {
  const path = join(dir, "lecteur");
  writeFileSync(path, `#!${process.execPath}
const chunks = [];
process.stdin.on("data", (c) => chunks.push(c)).on("end", () => { const image = Buffer.concat(chunks).toString(); ${body} });
`);
  chmodSync(path, 0o755);
  process.env.VISION_APPLE_OCR = path;
}

const interpreter: Handler = (call, res) => {
  if (isOllamaShow(call)) return json(res, 200, { capabilities: ["completion"] });
  ndjson(res, [{ message: { content: '{"nom":null}' } }, { message: { content: "" }, done: true, done_reason: "stop" }]);
};

async function withServer(run: (url: string, calls: Call[]) => Promise<void>) {
  const server = await fakeServer(interpreter);
  try {
    await run(server.url, server.calls);
  } finally {
    await server.close();
  }
}

test("Apple Vision lit l'image, Ollama n'est appelé que pour l'interprète", async () => {
  reader('console.log("FICHE lue depuis " + image);');
  await withServer(async (url, calls) => {
    const result = await provider().extract(request(url, { model: MODEL }));
    assert.equal(result.model, MODEL);
    assert.equal(JSON.parse(result.raw).transcription, "FICHE lue depuis image-fictive");
    assert.deepEqual(calls.map((call) => [call.path, call.body.model]), [["/api/show", "bonsai-2:9b"], ["/api/chat", "bonsai-2:9b"]]);
    assert.ok(calls[1]!.body.messages[0].content.includes("FICHE lue depuis"));
  });
});

test("programme absent : la commande pour le compiler est donnée, rien n'est généré", async () => {
  process.env.VISION_APPLE_OCR = join(dir, "absent");
  await withServer(async (url, calls) => {
    await assert.rejects(provider().extract(request(url, { model: MODEL })), { code: "provider", message: /npm run build:apple-vision/ });
    assert.equal(calls.filter((call) => call.path === "/api/chat").length, 0);
  });
});

test("lecture en échec : le motif est repris", async () => {
  reader('console.error("image illisible"); process.exit(1);');
  await withServer(async (url) => {
    await assert.rejects(provider().extract(request(url, { model: MODEL })), { code: "provider", message: /image illisible/ });
  });
});

test("le délai du travail interrompt aussi la lecture", async () => {
  reader("setTimeout(() => {}, 60000);");
  await withServer(async (url) => {
    await assert.rejects(provider().extract(request(url, { model: MODEL, timeoutMs: 300 })), { code: "timeout" });
  });
});

test("hors de macOS, sans programme désigné : refus explicite", async () => {
  const platform = process.platform;
  Object.defineProperty(process, "platform", { value: "linux" });
  try {
    await withServer(async (url) => {
      await assert.rejects(provider().extract(request(url, { model: MODEL })), { code: "provider", message: /macOS/ });
    });
  } finally {
    Object.defineProperty(process, "platform", { value: platform });
  }
});
