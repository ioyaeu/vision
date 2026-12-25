// Fichiers de l'interface, origine propre et image d'une page (doublure de la base, dossier d'interface temporaire).
import { after, describe, test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApiServer } from "../src/api/server.ts";
import type { ApiDeps } from "../src/api/server.ts";
import { listenLoopback } from "../src/api/loopback.ts";
import { FakeStore, GIF, JPEG, PNG, call, callRawPath, getProvider, listProviders, profiles } from "./api-helpers.ts";

const root = mkdtempSync(join(tmpdir(), "vision-ui-"));
const webDir = join(root, "web");
mkdirSync(join(webDir, "assets", "js", "lib"), { recursive: true });
mkdirSync(join(webDir, "assets", "css"));
mkdirSync(join(webDir, "assets", "locales"));
mkdirSync(join(webDir, "assets", ".cache"));
mkdirSync(join(root, "ailleurs"));
writeFileSync(join(webDir, "index.html"), "<!doctype html><title>Essai</title>");
writeFileSync(join(webDir, "prive.js"), "hors de assets");
writeFileSync(join(webDir, "assets", "js", "app.js"), "export const a = 1;");
writeFileSync(join(webDir, "assets", "js", "lib", "outil.js"), "export const b = 2;");
writeFileSync(join(webDir, "assets", "css", "style.css"), "body { margin: 0 }");
writeFileSync(join(webDir, "assets", "locales", "fr.json"), '{"titre":"Essai"}');
writeFileSync(join(webDir, "assets", "logo.svg"), "<svg xmlns='http://www.w3.org/2000/svg'/>");
writeFileSync(join(webDir, "assets", "icone.png"), PNG);
writeFileSync(join(webDir, "assets", "police.woff2"), "wOF2");
writeFileSync(join(webDir, "assets", "page.html"), "<p>non servi</p>");
writeFileSync(join(webDir, "assets", "notes.txt"), "non servi");
writeFileSync(join(webDir, "assets", ".secret.js"), "caché");
writeFileSync(join(webDir, "assets", ".cache", "x.js"), "caché");
writeFileSync(join(root, "secret.js"), "hors du dossier");
writeFileSync(join(root, "ailleurs", "x.js"), "hors du dossier");
symlinkSync(join(root, "secret.js"), join(webDir, "assets", "js", "lien.js"));
symlinkSync(join(root, "ailleurs"), join(webDir, "assets", "dehors"));
symlinkSync(join(webDir, "assets", "js", "app.js"), join(webDir, "assets", "js", "alias.js"));

const servers: Server[] = [];
async function start(overrides: Partial<ApiDeps> = {}): Promise<{ url: string; store: FakeStore }> {
  const store = new FakeStore();
  const server = createApiServer({
    store, profiles, listProviders, getProvider, defaultProvider: "ollama",
    origins: ["http://autorisee.test"], maxImageBytes: 64, logError: () => {}, webDir, ...overrides,
  });
  servers.push(server);
  return { url: await listenLoopback(server, "127.0.0.1", 0), store };
}
after(() => {
  for (const s of servers) { s.closeAllConnections(); s.close(); }
  rmSync(root, { recursive: true, force: true });
});

const CSP = "default-src 'self'; img-src 'self' blob:; style-src 'self'; script-src 'self'; " +
  "object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'";

describe("fichiers de l'interface", () => {
  test("la racine sert la page avec la politique de sécurité", async () => {
    const { url } = await start();
    for (const path of ["/", "/?lang=en"]) {
      const res = await call(`${url}${path}`);
      assert.equal(res.status, 200, path);
      assert.equal(res.text, "<!doctype html><title>Essai</title>");
      assert.equal(res.headers["content-type"], "text/html; charset=utf-8");
      assert.equal(res.headers["content-security-policy"], CSP);
      assert.equal(res.headers["x-content-type-options"], "nosniff");
      assert.equal(res.headers["cache-control"], "no-cache");
    }
  });

  test("les fichiers sous /assets/ sont servis avec leur type et les mêmes en-têtes", async () => {
    const { url } = await start();
    const cases: [string, string, string | Buffer][] = [
      ["/assets/js/app.js", "text/javascript; charset=utf-8", "export const a = 1;"],
      ["/assets/js/lib/outil.js?v=2", "text/javascript; charset=utf-8", "export const b = 2;"],
      ["/assets/js/alias.js", "text/javascript; charset=utf-8", "export const a = 1;"],
      ["/assets/css/style.css", "text/css; charset=utf-8", "body { margin: 0 }"],
      ["/assets/locales/fr.json", "application/json; charset=utf-8", '{"titre":"Essai"}'],
      ["/assets/logo.svg", "image/svg+xml", "<svg xmlns='http://www.w3.org/2000/svg'/>"],
      ["/assets/icone.png", "image/png", PNG],
      ["/assets/police.woff2", "font/woff2", "wOF2"],
      ["/assets/%6As/app.js", "text/javascript; charset=utf-8", "export const a = 1;"],
    ];
    for (const [path, type, content] of cases) {
      const res = await call(`${url}${path}`);
      assert.equal(res.status, 200, path);
      assert.equal(res.headers["content-type"], type, path);
      assert.deepEqual(res.bytes, Buffer.from(content), path);
      assert.equal(res.headers["content-length"], String(Buffer.from(content).length));
      assert.equal(res.headers["content-security-policy"], CSP, path);
      assert.equal(res.headers["x-content-type-options"], "nosniff", path);
      assert.equal(res.headers["cache-control"], "no-cache", path);
    }
  });

  test("sortie du dossier, lien vers l'extérieur, fichier caché ou d'un autre type : introuvable", async () => {
    const { url } = await start();
    const paths = [
      "/assets/../prive.js", "/assets/%2e%2e/prive.js", "/assets/%2E%2E/prive.js", "/assets/.%2e/prive.js",
      "/assets/js/../../prive.js", "/assets/js/%2e%2e/%2e%2e/prive.js", "/assets/js/..%2f..%2fprive.js",
      "/assets/js/..%5c..%5cprive.js", "/assets/%2e%2e%2f%2e%2e%2fsecret.js", "/assets/..%2f..%2fsecret.js",
      "/assets/%252e%252e/prive.js", "/assets/js/%00app.js", "/assets/js/app.js%00.png", "/assets/%ff/app.js",
      "/assets//js/app.js", "/assets/js//app.js", "/assets/./js/app.js", "/assets/js/app.js/",
      "/assets/js/lien.js", "/assets/dehors/x.js",
      "/assets/.secret.js", "/assets/.cache/x.js", "/assets/page.html", "/assets/notes.txt",
      "/assets/js", "/assets/js/", "/assets/", "/assets", "/assets/js/absent.js",
      "/prive.js", "/index.html", "/web/index.html", "/assets/../index.html", "//", "/%2e%2e/secret.js",
    ];
    // Le chemin part tel quel : un client HTTP ordinaire résoudrait lui-même les « .. ».
    assert.equal((await callRawPath(url, "/assets/js/app.js")).status, 200);
    for (const path of paths) {
      const res = await callRawPath(url, path);
      assert.equal(res.status, 404, path);
      assert.equal(res.body.error.code, "not_found", path);
      assert.doesNotMatch(res.text, /hors d|caché|non servi/, path);
    }
  });

  test("lecture seule : toute autre méthode est refusée", async () => {
    const { url } = await start();
    for (const path of ["/", "/assets/js/app.js"]) {
      const res = await call(`${url}${path}`, { method: "POST", body: {} });
      assert.equal(res.status, 405, path);
      assert.equal(res.headers.allow, "GET");
    }
  });

  test("page d'accueil absente ou liée hors du dossier : introuvable ; l'API répond toujours", async () => {
    const vide = join(root, "vide");
    const { url } = await start({ webDir: vide });
    assert.equal((await call(`${url}/`)).status, 404);
    assert.equal((await call(`${url}/assets/js/app.js`)).status, 404);
    assert.equal((await call(`${url}/jobs`)).status, 200);

    const piege = join(root, "piege");
    mkdirSync(piege);
    symlinkSync(join(root, "secret.js"), join(piege, "index.html"));
    const lien = await start({ webDir: piege });
    assert.equal((await call(`${lien.url}/`)).status, 404);
  });

  test("les réponses JSON gardent nosniff et ne sont pas mises en cache", async () => {
    const { url } = await start();
    const res = await call(`${url}/jobs`);
    assert.equal(res.headers["x-content-type-options"], "nosniff");
    assert.equal(res.headers["cache-control"], "no-store");
    assert.equal(res.headers["content-security-policy"], "default-src 'none'");
  });
});

describe("origine propre", () => {
  const page = { name: "a", data: PNG.toString("base64") };

  test("une écriture venant de l'adresse du service est acceptée sans configuration", async () => {
    const { url, store } = await start({ origins: [] });
    const port = new URL(url).port;
    const res = await call(`${url}/documents`, { method: "POST", body: { profile: "fiche", pages: [page] }, headers: { origin: url } });
    assert.equal(res.status, 201);
    assert.equal(store.submissions.length, 1);
    // Même origine sous un autre nom local, ou derrière un tunnel : l'en-tête Host accepté fait foi.
    for (const host of [`localhost:${port}`, "localhost:9000", `[::1]:${port}`, "LOCALHOST:9000"]) {
      const same = await call(`${url}/jobs`, { headers: { host, origin: `http://${host.toLowerCase()}` } });
      assert.equal(same.status, 200, host);
    }
  });

  test("une autre origine reste refusée, même locale ou ressemblante", async () => {
    const { url, store } = await start({ origins: [] });
    const { port, host } = new URL(url);
    const others = [
      "http://pirate.test", `http://pirate.test:${port}`, `http://localhost:${Number(port) + 1}`, "http://127.0.0.1",
      `https://${host}`, `http://${host}.pirate.test`, `http://${host}/`, `http://${host}@pirate.test`, "null", "",
      `http://localhost:${port}`,
    ];
    for (const origin of others) {
      const res = await call(`${url}/documents`, { method: "POST", body: { profile: "fiche", pages: [page] }, headers: { origin } });
      assert.equal(res.status, 403, origin);
      assert.equal(res.body.error.code, "forbidden_origin", origin);
    }
    assert.equal(store.submissions.length, 0);
  });

  test("un Host étranger reste refusé même si l'origine lui est égale", async () => {
    const { url } = await start({ origins: [] });
    const res = await call(`${url}/jobs`, { headers: { host: "pirate.test", origin: "http://pirate.test" } });
    assert.equal(res.status, 403);
    assert.equal(res.body.error.code, "forbidden_host");
  });
});

describe("image d'une page", () => {
  test("octets d'origine, type réel reconnu par le contenu, cache privé", async () => {
    const { url, store } = await start();
    store.submit({
      profileId: "fiche", profileVersion: "2", provider: "ollama", author: "local",
      pages: [{ name: "a.png", bytes: PNG, mime: "image/png" }],
    });
    for (const [bytes, type] of [[PNG, "image/png"], [JPEG, "image/jpeg"], [GIF, "application/octet-stream"]] as const) {
      store.readPageImage = (id) => (id === 1 ? bytes : null);
      const res = await call(`${url}/jobs/1/image`);
      assert.equal(res.status, 200);
      assert.deepEqual(res.bytes, bytes);
      assert.equal(res.headers["content-type"], type);
      assert.equal(res.headers["content-length"], String(bytes.length));
      assert.equal(res.headers["cache-control"], "no-store");
      assert.equal(res.headers["x-content-type-options"], "nosniff");
    }
  });

  test("travail inconnu ou image manquante : introuvable", async () => {
    const { url, store } = await start();
    store.submit({
      profileId: "fiche", profileVersion: "2", provider: "ollama", author: "local",
      pages: [{ name: "a.png", bytes: PNG, mime: "image/png" }],
    });
    store.readPageImage = () => null;
    for (const path of ["/jobs/99/image", "/jobs/abc/image", "/jobs/1/image"]) {
      const res = await call(`${url}${path}`);
      assert.equal(res.status, 404, path);
      assert.equal(res.body.error.code, "not_found");
      assert.equal(res.headers["cache-control"], "no-store");
    }
    for (const path of ["/jobs/..%2f1/image", "/jobs/../jobs/1/image", "/jobs/1/../1/image", "/jobs/%31/image"]) {
      assert.equal((await callRawPath(url, path)).status, 404, path);
    }
    assert.equal((await call(`${url}/jobs/1/image`, { method: "POST" })).status, 405);
  });
});
