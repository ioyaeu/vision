// Lecteur Screen AI de la double passe, avec un faux programme de lecture : ces tests tournent partout
// et ne chargent jamais la bibliothèque de Chrome.
import { afterEach, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getProvider } from "../src/providers/index.ts";
import { listOcrModels } from "../src/providers/models.ts";
import { readWithScreenAi, screenAiAvailable, screenAiComponentDir } from "../src/providers/screen-ai.ts";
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
      assert.match(error.message, /npm run screen-ai:copy/);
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
  assert.equal(screenAiComponentDir({ env: {}, home: dir, vendor: join(dir, "aucune-copie") }), null, "Chrome ne l'a pas téléchargé");
  version("153.8");
  version("152.99");
  version("153.10");
  version("154.0", false); // téléchargement incomplet : pas de bibliothèque
  writeFileSync(join(base, "notes.txt"), "pas un dossier");
  // 153.10 est plus haute que 153.8 : comparaison par nombres, pas par texte.
  assert.equal(screenAiComponentDir({ env: {}, home: dir, vendor: join(dir, "aucune-copie") }), join(base, "153.10"));
  // Un dossier désigné prime ; sans bibliothèque dedans, il n'y a pas de composant.
  assert.equal(screenAiComponentDir({ env: { VISION_SCREEN_AI_DIR: join(base, "152.99") }, home: dir, vendor: join(dir, "aucune-copie") }), join(base, "152.99"));
  assert.equal(screenAiComponentDir({ env: { VISION_SCREEN_AI_DIR: join(base, "154.0") }, home: dir, vendor: join(dir, "aucune-copie") }), null);
  assert.equal(screenAiComponentDir({ env: { VISION_SCREEN_AI_DIR: join(dir, "absent") }, home: dir, vendor: join(dir, "aucune-copie") }), null);
});

test("ordre de recherche : dossier désigné, puis copie locale (vendor/screen-ai), puis profil de Chrome", () => {
  const chrome = join(dir, "Library", "Application Support", "Google", "Chrome", "screen_ai");
  const vendor = join(dir, "vendor", "screen-ai");
  const version = (base: string, name: string, withLibrary = true) => {
    mkdirSync(join(base, name), { recursive: true });
    if (withLibrary) writeFileSync(join(base, name, "libchromescreenai.so"), "factice");
  };
  const places = (env: Record<string, string> = {}) => ({ env, home: dir, vendor });
  assert.equal(screenAiComponentDir(places()), null);
  // Seule la copie locale existe (Chrome a retiré son composant) : elle suffit.
  version(vendor, "140.9");
  version(vendor, "140.12");
  version(vendor, "141.0", false); // copie interrompue : pas de bibliothèque
  mkdirSync(join(vendor, ".142.0.partial"), { recursive: true });
  writeFileSync(join(vendor, ".142.0.partial", "libchromescreenai.so"), "copie en cours");
  assert.equal(screenAiComponentDir(places()), join(vendor, "140.12"));
  // La copie locale prime sur le profil de Chrome, même quand Chrome a une version plus haute :
  // une version copiée reste stable.
  version(chrome, "153.10");
  assert.equal(screenAiComponentDir(places()), join(vendor, "140.12"));
  // Le dossier désigné prime sur tout ; sans bibliothèque dedans, pas de repli.
  assert.equal(screenAiComponentDir(places({ VISION_SCREEN_AI_DIR: join(chrome, "153.10") })), join(chrome, "153.10"));
  assert.equal(screenAiComponentDir(places({ VISION_SCREEN_AI_DIR: join(dir, "absent") })), null);
  // Sans copie locale, le profil de Chrome.
  assert.equal(screenAiComponentDir({ env: {}, home: dir, vendor: join(dir, "aucune-copie") }), join(chrome, "153.10"));
});

test("disponible quand seule la copie locale existe ; le programme reçoit le dossier résolu", async () => {
  const vendor = join(dir, "vendor", "screen-ai");
  mkdirSync(join(vendor, "140.12"), { recursive: true });
  writeFileSync(join(vendor, "140.12", "libchromescreenai.so"), "factice");
  const binary = join(dir, "programme");
  writeFileSync(binary, `#!${process.execPath}\nprocess.stdin.resume().on("end", () => console.log("DOSSIER " + process.env.VISION_SCREEN_AI_DIR));\n`);
  chmodSync(binary, 0o755);
  const places = { env: {}, home: dir, vendor, binary, platform: "darwin" };
  assert.equal(screenAiAvailable(places), true);
  assert.equal(screenAiAvailable({ ...places, vendor: join(dir, "aucune-copie") }), false);
  assert.equal(screenAiAvailable({ ...places, platform: "linux" }), false);
  assert.equal(screenAiAvailable({ ...places, binary: join(dir, "absent") }), false);
  // Le TypeScript résout le dossier et le donne au programme, qui n'a pas à connaître le dépôt.
  assert.equal((await readWithScreenAi(Buffer.from("image"), new AbortController().signal, places)).trim(), `DOSSIER ${join(vendor, "140.12")}`);
  // Aucun composant nulle part : les deux moyens d'en obtenir un sont cités.
  assert.throws(() => readWithScreenAi(Buffer.from("image"), new AbortController().signal, { ...places, vendor: join(dir, "aucune-copie") }), (error: any) => {
    assert.equal(error.code, "provider");
    assert.match(error.message, /chrome:\/\/components/);
    assert.match(error.message, /npm run screen-ai:copy/);
    return true;
  });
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
