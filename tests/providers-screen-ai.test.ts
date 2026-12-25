// Lecteur Screen AI de la double passe, avec un faux programme de lecture : ces tests tournent partout
// et ne chargent jamais la bibliothèque de Chrome.
import { afterEach, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getProvider } from "../src/providers/index.ts";
import { listOcrModels } from "../src/providers/models.ts";
import { screenAiAvailable, screenAiComponentDir } from "../src/providers/screen-ai.ts";
import { fakeServer, isOllamaShow, json, ndjson, request } from "./providers-helpers.ts";
import type { Call, Handler } from "./providers-helpers.ts";

const provider = () => getProvider("ollama-ocr");
const MODEL = "screen-ai+bonsai-2:9b";

let dir: string;
beforeEach(() => (dir = mkdtempSync(join(tmpdir(), "vision-screen-ai-"))));
afterEach(() => {
  delete process.env.VISION_SCREEN_AI_OCR;
  delete process.env.VISION_SCREEN_AI_DIR;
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
  process.env.VISION_SCREEN_AI_OCR = path;
}

const interpreter: Handler = (call, res) => {
  if (isOllamaShow(call)) return json(res, 200, { capabilities: ["completion", "vision"] });
  if (call.path === "/api/tags") return json(res, 200, { models: [{ name: "bonsai-2:9b", size: 1 }] });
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

test("Screen AI lit l'image, Ollama n'est appelé que pour l'interprète", async () => {
  reader('console.log("FICHE lue depuis " + image);');
  await withServer(async (url, calls) => {
    const result = await provider().extract(request(url, { model: MODEL }));
    assert.equal(result.model, MODEL);
    assert.equal(JSON.parse(result.raw).transcription, "FICHE lue depuis image-fictive");
    assert.deepEqual(calls.map((call) => [call.path, call.body.model]), [["/api/show", "bonsai-2:9b"], ["/api/chat", "bonsai-2:9b"]]);
    assert.ok(calls[1]!.body.messages[0].content.includes("FICHE lue depuis"));
    assert.equal("images" in calls[1]!.body.messages[0], false);
  });
});

test("« +image » : l'interprète reçoit aussi la page", async () => {
  reader('console.log("FICHE lue par le lecteur");');
  await withServer(async (url, calls) => {
    const result = await provider().extract(request(url, { model: `${MODEL}+image` }));
    assert.equal(result.model, `${MODEL}+image`);
    assert.equal(calls.at(-1)!.body.messages[0].images.length, 1);
  });
});

test("le dossier du composant désigné est transmis au programme", async () => {
  process.env.VISION_SCREEN_AI_DIR = join(dir, "composant");
  reader('console.log("DOSSIER du composant : " + process.env.VISION_SCREEN_AI_DIR);');
  await withServer(async (url) => {
    const result = await provider().extract(request(url, { model: MODEL }));
    assert.equal(JSON.parse(result.raw).transcription, `DOSSIER du composant : ${join(dir, "composant")}`);
  });
});

test("programme absent : la commande pour le compiler est donnée, rien n'est généré", async () => {
  process.env.VISION_SCREEN_AI_OCR = join(dir, "absent");
  await withServer(async (url, calls) => {
    await assert.rejects(provider().extract(request(url, { model: MODEL })), { code: "provider", message: /npm run build:screen-ai/ });
    assert.equal(calls.filter((call) => call.path === "/api/chat").length, 0);
  });
});

test("composant absent (code de sortie 3) : la marche à suivre dans Chrome est donnée", async () => {
  reader('console.error("composant introuvable"); process.exit(3);');
  await withServer(async (url, calls) => {
    await assert.rejects(provider().extract(request(url, { model: MODEL })), (error: any) => {
      assert.equal(error.code, "provider");
      assert.match(error.message, /chrome:\/\/components/);
      assert.match(error.message, /Screen AI/);
      assert.match(error.message, /Rechercher des mises à jour/);
      return true;
    });
    assert.equal(calls.filter((call) => call.path === "/api/chat").length, 0);
  });
});

test("lecture en échec : le motif est repris, abrégé", async () => {
  reader('console.error("image illisible " + "x".repeat(2000)); process.exit(1);');
  await withServer(async (url) => {
    await assert.rejects(provider().extract(request(url, { model: MODEL })), (error: any) => {
      assert.equal(error.code, "provider");
      assert.match(error.message, /^Screen AI : image illisible/);
      assert.ok(error.message.length < 400);
      return true;
    });
  });
});

test("sortie plafonnée : un programme trop bavard est arrêté", async () => {
  reader('const line = "mot ".repeat(1000) + "\\n"; for (let i = 0; i < 400; i++) process.stdout.write(line); setTimeout(() => {}, 60000);');
  await withServer(async (url) => {
    await assert.rejects(provider().extract(request(url, { model: MODEL })), { code: "provider", message: /Screen AI : sortie trop longue/ });
  });
});

test("le délai du travail interrompt aussi la lecture", async () => {
  reader("setTimeout(() => {}, 60000);");
  await withServer(async (url) => {
    await assert.rejects(provider().extract(request(url, { model: MODEL, timeoutMs: 300 })), { code: "timeout" });
  });
});

test("l'annulation interrompt la lecture", async () => {
  reader("setTimeout(() => {}, 60000);");
  await withServer(async (url) => {
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 200);
    await assert.rejects(provider().extract(request(url, { model: MODEL, signal: controller.signal })), { code: "aborted" });
  });
});

test("hors de macOS, sans programme désigné : refus explicite", async () => {
  const platform = process.platform;
  Object.defineProperty(process, "platform", { value: "linux" });
  try {
    assert.equal(screenAiAvailable(), false);
    await withServer(async (url) => {
      await assert.rejects(provider().extract(request(url, { model: MODEL })), { code: "provider", message: /macOS/ });
    });
  } finally {
    Object.defineProperty(process, "platform", { value: platform });
  }
});

test("dossier du composant : celui désigné, sinon la version la plus haute du profil de Chrome", () => {
  const base = join(dir, "Library", "Application Support", "Google", "Chrome", "screen_ai");
  const version = (name: string, withLibrary = true) => {
    mkdirSync(join(base, name), { recursive: true });
    if (withLibrary) writeFileSync(join(base, name, "libchromescreenai.so"), "factice");
  };
  assert.equal(screenAiComponentDir({}, dir), null, "Chrome ne l'a pas téléchargé");
  version("153.8");
  version("152.99");
  version("153.10");
  version("154.0", false); // téléchargement incomplet : pas de bibliothèque
  writeFileSync(join(base, "notes.txt"), "pas un dossier");
  // 153.10 est plus haute que 153.8 : comparaison par nombres, pas par texte.
  assert.equal(screenAiComponentDir({}, dir), join(base, "153.10"));
  // Un dossier désigné prime ; sans bibliothèque dedans, il n'y a pas de composant.
  assert.equal(screenAiComponentDir({ VISION_SCREEN_AI_DIR: join(base, "152.99") }, dir), join(base, "152.99"));
  assert.equal(screenAiComponentDir({ VISION_SCREEN_AI_DIR: join(base, "154.0") }, dir), null);
  assert.equal(screenAiComponentDir({ VISION_SCREEN_AI_DIR: join(dir, "absent") }, dir), null);
});

test("proposé parmi les lecteurs quand un programme est désigné, jamais parmi les interprètes", async () => {
  await withServer(async (url) => {
    process.env.VISION_SCREEN_AI_OCR = join(dir, "lecteur");
    assert.equal(screenAiAvailable(), true);
    const { readers, interpreters } = await listOcrModels({ baseUrl: url });
    assert.deepEqual(readers.find((model) => model.id === "screen-ai"), { id: "screen-ai", local: true, vision: true, thinking: false });
    // Les lecteurs du système précèdent les modèles.
    assert.ok(readers.findIndex((model) => model.id === "screen-ai") < readers.findIndex((model) => model.id === "bonsai-2:9b"));
    assert.equal(interpreters.some((model) => model.id === "screen-ai"), false);
  });
});
