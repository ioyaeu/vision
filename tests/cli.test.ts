import { after, describe, test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { readImages } from "../src/api/folder.ts";
import { acquireServeLock } from "../src/api/lock.ts";
import { main } from "../src/cli.ts";
import { loadConfig } from "../src/api/config.ts";
import type { Modules } from "../src/api/modules.ts";
import { startService } from "../src/api/service.ts";
import { ollamaBaseUrl } from "../src/providers/ollama.ts";
import type { Runner } from "../src/types.ts";
import { FakeStore, GIF, JPEG, PNG, WEBP, call, getProvider, listProviders, profiles } from "./api-helpers.ts";

const root = mkdtempSync(join(tmpdir(), "vision-cli-"));
after(() => rmSync(root, { recursive: true, force: true }));

let count = 0;
function folder(files: Record<string, Buffer>): string {
  const dir = join(root, `dossier-${++count}`);
  mkdirSync(dir);
  for (const [name, bytes] of Object.entries(files)) writeFileSync(join(dir, name), bytes);
  return dir;
}

function fakes() {
  const store = new FakeStore();
  const events: string[] = [];
  const runner: Runner = {
    start: () => { events.push("runner.start"); },
    stop: async () => { events.push("runner.stop"); },
    drain: async () => {},
  };
  const modules: Modules = {
    loadProfiles: () => profiles,
    getProvider, listProviders, DEFAULT_PROVIDER: "ollama",
    openStore: (dataDir) => { events.push(`openStore ${dataDir}`); return store; },
    createRunner: (_store, deps) => { events.push(`createRunner ${deps.ollamaUrl}`); return runner; },
    runEval: async () => 0,
  };
  return { store, events, modules };
}

async function run(argv: string[], env: Record<string, string> = {}) {
  const f = fakes();
  const out: string[] = [];
  const err: string[] = [];
  const code = await main(argv, {
    env: { VISION_DATA: join(root, "data"), ...env },
    out: (line) => out.push(line),
    err: (line) => err.push(line),
    loadModules: async () => f.modules,
  });
  return { ...f, code, out: out.join("\n"), err: err.join("\n") };
}

describe("configuration", () => {
  test("valeurs par défaut", () => {
    const config = loadConfig({});
    assert.equal(config.dataDir, fileURLToPath(new URL("../data", import.meta.url)));
    assert.equal(config.host, "127.0.0.1");
    assert.equal(config.port, 8377);
    assert.deepEqual(config.origins, []);
    assert.equal(config.ollamaUrl, undefined);
    assert.equal(config.maxImageBytes, 30 * 1024 * 1024);
  });

  test("l'adresse générique OLLAMA_URL est ignorée : sans VISION_OLLAMA_URL, l'adresse locale par défaut", () => {
    assert.equal(loadConfig({ OLLAMA_URL: "http://adresse-fictive.invalid:11434" }).ollamaUrl, undefined);
    assert.equal(loadConfig({ OLLAMA_URL: "http://adresse-fictive.invalid:11434", VISION_OLLAMA_URL: "http://mac:11434" }).ollamaUrl, "http://mac:11434");
    // Sans adresse donnée, les fournisseurs locaux visent le poste.
    assert.equal(ollamaBaseUrl(undefined), "http://localhost:11434");
  });

  test("variables d'environnement", () => {
    const config = loadConfig({
      VISION_DATA: "/tmp/x", VISION_PORT: "9000", VISION_HOST: "::1",
      VISION_ORIGINS: "chrome-extension://abc, http://localhost:3000 ,", VISION_OLLAMA_URL: "http://mac:11434",
      VISION_MAX_IMAGE_BYTES: "1000",
    });
    assert.equal(config.dataDir, "/tmp/x");
    assert.equal(config.port, 9000);
    assert.equal(config.host, "::1");
    assert.deepEqual(config.origins, ["chrome-extension://abc", "http://localhost:3000"]);
    assert.equal(config.ollamaUrl, "http://mac:11434");
    assert.equal(config.maxImageBytes, 1000);
  });

  test("valeur numérique invalide refusée avec le nom de la variable", () => {
    assert.throws(() => loadConfig({ VISION_PORT: "abc" }), /VISION_PORT/);
    assert.throws(() => loadConfig({ VISION_PORT: "70000" }), /VISION_PORT/);
    assert.throws(() => loadConfig({ VISION_MAX_IMAGE_BYTES: "-1" }), /VISION_MAX_IMAGE_BYTES/);
    assert.throws(() => loadConfig({ VISION_MAX_IMAGE_BYTES: "30Mo" }), /VISION_MAX_IMAGE_BYTES/);
  });
});

describe("submit", () => {
  test("un document, une page par image, dans l'ordre des noms", async () => {
    const dir = folder({
      "page10.png": PNG, "page2.jpg": JPEG, "page1.webp": WEBP,
      "notes.txt": Buffer.from("x"), ".DS_Store": Buffer.from("x"), "anime.gif": GIF,
    });
    mkdirSync(join(dir, "sous-dossier"));
    const r = await run(["submit", dir, "--profile", "fiche"]);
    assert.equal(r.code, 0, r.err);
    assert.equal(r.store.submissions.length, 1);
    const [doc] = r.store.submissions;
    assert.deepEqual(doc.pages.map((p) => [p.name, p.mime]), [
      ["page1.webp", "image/webp"], ["page2.jpg", "image/jpeg"], ["page10.png", "image/png"],
    ]);
    assert.equal(doc.author, "local");
    assert.equal(doc.profileVersion, "2");
    assert.equal(doc.provider, "ollama");
    assert.match(doc.name!, /^dossier-\d+$/, "le document porte le nom du dossier");
    assert.match(r.out, /Document 1 : 3 pages/);
    assert.match(r.err, /notes\.txt/);
    assert.match(r.err, /anime\.gif/);
    assert.doesNotMatch(r.err, /DS_Store/);
    assert.equal(r.store.closed, true);
  });

  test("fournisseur et modèle en options", async () => {
    const dir = folder({ "a.png": PNG });
    const r = await run(["submit", dir, "--profile", "fiche", "--provider", "gemini", "--model", "x"]);
    assert.equal(r.code, 0, r.err);
    assert.equal(r.store.submissions[0].provider, "gemini");
    assert.equal(r.store.submissions[0].model, "x");
  });

  test("image trop grosse : rien n'est soumis", async () => {
    const dir = folder({ "a.png": PNG, "b.png": Buffer.concat([PNG, Buffer.alloc(64)]) });
    const r = await run(["submit", dir, "--profile", "fiche"], { VISION_MAX_IMAGE_BYTES: "64" });
    assert.equal(r.code, 1);
    assert.match(r.err, /b\.png/);
    assert.equal(r.store.submissions.length, 0);
    assert.deepEqual(r.events, []);
  });

  test("le contenu des images n'est lu qu'à la demande, pas tout d'avance", () => {
    const dir = folder({ "a.png": PNG });
    const [page] = readImages(dir, 1000, () => {});
    writeFileSync(join(dir, "a.png"), JPEG);
    assert.deepEqual(page!.bytes, JPEG);
  });

  test("erreurs de saisie", async () => {
    const dir = folder({ "a.png": PNG });
    const vide = folder({ "a.txt": Buffer.from("x") });
    const cases: [string[], RegExp][] = [
      [["submit", dir], /--profile/],
      [["submit", "--profile", "fiche"], /dossier/i],
      [["submit", dir, "--profile", "nul"], /fiche, distant/],
      [["submit", dir, "--profile", "fiche", "--provider", "nul"], /nul/],
      [["submit", join(root, "absent"), "--profile", "fiche"], /absent/],
      [["submit", vide, "--profile", "fiche"], /aucune image/i],
      [["submit", dir, "--profil", "fiche"], /profil/],
      [["inconnue"], /inconnue/],
    ];
    for (const [argv, expected] of cases) {
      const r = await run(argv);
      assert.equal(r.code, 1, argv.join(" "));
      assert.match(r.err, expected, argv.join(" "));
      assert.equal(r.store.submissions.length, 0);
    }
  });
});

test("status : comptes par état et travaux à suivre", async () => {
  const f = fakes();
  f.store.submit({
    profileId: "fiche", profileVersion: "2", provider: "ollama", author: "local",
    pages: ["a", "b", "c"].map((name) => ({ name, bytes: PNG, mime: "image/png" })),
  });
  f.store.finish(1);
  const failed = f.store.jobs.get(2)!;
  failed.state = "error";
  failed.errors = [{ code: "unreachable", message: "Ollama injoignable", at: "2026-01-01T00:00:00.000Z" }];
  const out: string[] = [];
  const code = await main(["status"], {
    env: { VISION_DATA: join(root, "data") },
    out: (line) => out.push(line),
    err: () => {},
    loadModules: async () => f.modules,
  });
  const text = out.join("\n");
  assert.equal(code, 0);
  assert.match(text, /en attente : 1/);
  assert.match(text, /terminé : 1/);
  assert.match(text, /en erreur : 1/);
  assert.match(text, /#2 .*unreachable.*Ollama injoignable/);
  assert.match(text, /#3 /);
  assert.doesNotMatch(text, /#1 /);
  assert.equal(f.store.closed, true);
});

test("status n'envoie aucun caractère de contrôle au terminal", async () => {
  const f = fakes();
  f.store.submit({
    profileId: "fiche", profileVersion: "2", provider: "ollama", author: "local",
    pages: [{ name: "a\u001b[2J\n#99 faux", bytes: PNG, mime: "image/png" }],
  });
  const failed = f.store.jobs.get(1)!;
  failed.state = "error";
  failed.errors = [{ code: "provider", message: "panne\u001b]0;titre\u0007\r#98 faux", at: "2026-01-01T00:00:00.000Z" }];
  const out: string[] = [];
  await main(["status"], {
    env: { VISION_DATA: join(root, "data") },
    out: (line) => out.push(line),
    err: () => {},
    loadModules: async () => f.modules,
  });
  for (const line of out) assert.doesNotMatch(line, /\p{Cc}/u);
  assert.match(out.join("\n"), /#1 .*#99 faux.*panne.*#98 faux/);
});

test("status signale une file en pause", async () => {
  const f = fakes();
  f.store.setPaused(true);
  f.store.submit({
    profileId: "fiche", profileVersion: "2", provider: "ollama", author: "local",
    pages: [{ name: "a.png", bytes: PNG, mime: "image/png" }],
  });
  const out: string[] = [];
  await main(["status"], { env: { VISION_DATA: join(root, "data") }, out: (l) => out.push(l), err: () => {}, loadModules: async () => f.modules });
  assert.match(out.join("\n"), /en pause/);
  assert.doesNotMatch((await run(["status"])).out, /en pause/);
});

test("status sur une file vide", async () => {
  const r = await run(["status"]);
  assert.equal(r.code, 0);
  assert.match(r.out, /vide/);
});

test("eval transmet ses arguments et son code de sortie", async () => {
  const f = fakes();
  const seen: string[][] = [];
  f.modules.runEval = async (argv) => { seen.push(argv); return 3; };
  const code = await main(["eval", "jeu.jsonl", "--sample", "5"], {
    env: {}, out: () => {}, err: () => {}, loadModules: async () => f.modules,
  });
  assert.equal(code, 3);
  assert.deepEqual(seen, [["jeu.jsonl", "--sample", "5"]]);
});

test("aide", async () => {
  const r = await run(["--help"]);
  assert.equal(r.code, 0);
  for (const command of ["serve", "submit", "status", "eval"]) assert.match(r.out, new RegExp(command));
  assert.equal((await run([])).code, 1);
});

describe("serve", () => {
  const config = (dataDir: string, extra: Record<string, string> = {}) =>
    loadConfig({ VISION_DATA: dataDir, VISION_PORT: "0", ...extra });

  test("démarre l'API puis le traitement, et s'arrête proprement", async () => {
    const f = fakes();
    const dataDir = join(root, "service-1");
    const service = await startService(config(dataDir, { VISION_OLLAMA_URL: "http://mac:11434" }), f.modules);
    assert.equal(statSync(dataDir).mode & 0o777, 0o700);
    assert.match(service.url, /^http:\/\/127\.0\.0\.1:\d+$/);
    assert.equal((await call(`${service.url}/jobs`)).status, 200);
    assert.deepEqual(f.events, [`openStore ${dataDir}`, "createRunner http://mac:11434", "runner.start"]);
    await service.stop();
    assert.deepEqual(f.events.slice(3), ["runner.stop"]);
    assert.equal(f.store.closed, true);
    await assert.rejects(call(`${service.url}/jobs`));
  });

  test("un seul service par dossier de données", async () => {
    const dataDir = join(root, "service-2");
    const first = await startService(config(dataDir), fakes().modules);
    const second = fakes();
    await assert.rejects(startService(config(dataDir), second.modules), /déjà/);
    assert.deepEqual(second.events, [], "la base n'est pas ouverte");
    await first.stop();
    const third = await startService(config(dataDir), fakes().modules);
    await third.stop();
  });

  test("le verrou vaut entre processus et tombe avec un arrêt brutal", async () => {
    const dataDir = join(root, "service-7");
    const lock = new URL("../src/api/lock.ts", import.meta.url).href;
    const holder = spawn(process.execPath, ["--input-type=module", "-e", `
      import { acquireServeLock } from ${JSON.stringify(lock)};
      // La référence est gardée : sans elle, le ramasse-miettes peut fermer la connexion, donc lâcher le verrou.
      globalThis.held = acquireServeLock(${JSON.stringify(dataDir)});
      console.log("pris");
      setInterval(() => {}, 1000);
    `], { stdio: ["ignore", "pipe", "ignore"] });
    const exited = once(holder, "exit");
    try {
      await Promise.race([once(holder.stdout, "data"), exited.then(() => assert.fail("verrou non pris"))]);
      assert.throws(() => acquireServeLock(dataDir), /déjà/);
    } finally {
      holder.kill("SIGKILL");
      await exited;
    }
    acquireServeLock(dataDir)();
  });

  test("port occupé : tout est refermé", async () => {
    const first = await startService(config(join(root, "service-3")), fakes().modules);
    const port = new URL(first.url).port;
    const f = fakes();
    const dataDir = join(root, "service-4");
    await assert.rejects(startService(config(dataDir, { VISION_PORT: port }), f.modules), /EADDRINUSE|utilisé/);
    assert.equal(f.store.closed, true);
    assert.ok(!f.events.includes("runner.start"));
    await (await startService(config(dataDir), fakes().modules)).stop();
    await first.stop();
  });

  test("adresse hors boucle locale : rien n'est ouvert", async () => {
    const f = fakes();
    const dataDir = join(root, "service-5");
    await assert.rejects(startService(config(dataDir, { VISION_HOST: "0.0.0.0" }), f.modules), /authentification/);
    assert.deepEqual(f.events, []);
    assert.equal(existsSync(dataDir), false);
  });

  test("en ligne de commande : refus de démarrer hors boucle locale", () => {
    const dataDir = join(root, "service-6");
    const cli = fileURLToPath(new URL("../src/cli.ts", import.meta.url));
    const result = spawnSync(process.execPath, [cli, "serve"], {
      env: { ...process.env, VISION_HOST: "0.0.0.0", VISION_DATA: dataDir },
      encoding: "utf8", timeout: 20_000,
    });
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, /authentification/);
    assert.equal(existsSync(dataDir) && readdirSync(dataDir).length > 0, false);
  });
});
