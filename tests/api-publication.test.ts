// Destinations et publication par l'API : vraie base temporaire, faux fournisseur, faux site WordPress
// local (aucun appel vers un vrai site). Données et identifiants fictifs. Banc d'essai : publication-helpers.ts.
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { request } from "node:http";
import type { Server } from "node:http";
import { join } from "node:path";
import { describe, test } from "node:test";
import { listenLoopback } from "../src/api/loopback.ts";
import { createApiServer } from "../src/api/server.ts";
import { createPublishing } from "../src/publishing/service.ts";
import { openStore } from "../src/store/index.ts";
import { call } from "./api-helpers.ts";
import { MASTER, PAGES, TOKEN, cleanups, confirmAll, freshDataDir, getProvider, profiles, provider, results, start, writes } from "./publication-helpers.ts";
import { fakeWordPress } from "./wordpress-fake.ts";

describe("destinations", () => {
  test("créer, lister, modifier, supprimer ; le jeton n'est jamais rendu", async () => {
    const s = await start({ destination: false });
    const sites = { ru: { path: "/ru/", blogId: 2, categories: [{ name: "Приказы" }, { name: "Старшего скаута", parent: "Приказы" }] }, fr: { path: "", blogId: 1 } };
    const created = await s.req("POST", "/destinations", { name: " Site fictif ", baseUrl: `${s.wp.url}/`, account: "scribe", sites });
    assert.equal(created.status, 201, created.text);
    assert.deepEqual({ ...created.body, updatedAt: "" }, {
      id: created.body.id, name: "Site fictif", baseUrl: s.wp.url, account: "scribe",
      sites: { ...sites, ru: { ...sites.ru, path: "/ru" } }, token: { present: false }, publications: 0, updatedAt: "",
    });
    const id = created.body.id;
    assert.deepEqual([(await s.req("POST", "/destinations", { name: "site FICTIF", baseUrl: s.wp.url, account: "x", sites: {} })).body.error.code], ["name_taken"]);
    const saved = await s.req("PUT", `/destinations/${id}/token`, { token: ` ${TOKEN} ` });
    assert.equal(saved.status, 200);
    assert.deepEqual([saved.body.token.present, typeof saved.body.token.updatedAt], [true, "string"]);
    const updated = await s.req("PUT", `/destinations/${id}`, { name: "Autre", baseUrl: s.wp.url, account: "scribe", sites: { ru: { path: "/ru", blogId: 2 } } });
    assert.deepEqual([updated.status, updated.body.name, updated.body.token.present], [200, "Autre", true]);
    assert.deepEqual((await s.req("GET", "/destinations")).body.destinations.map((item: any) => [item.id, item.name]), [[id, "Autre"]]);
    assert.equal((await s.req("DELETE", `/destinations/${id}/token`)).body.token.present, false);
    assert.equal((await s.req("DELETE", `/destinations/${id}/token`)).status, 404);
    assert.equal((await s.req("DELETE", `/destinations/${id}`)).status, 204);
    assert.equal((await s.req("DELETE", `/destinations/${id}`)).status, 404);
    for (const path of ["/destinations/abc", "/destinations/999"]) assert.equal((await s.req("PUT", path, { name: "x", baseUrl: s.wp.url, account: "x", sites: {} })).status, 404);
  });

  test("saisies refusées : HTTPS exigé, champs et sites vérifiés, jeton trop court, sans reprendre la valeur", async () => {
    const s = await start({ destination: false });
    const valid = { name: "Site", baseUrl: s.wp.url, account: "scribe", sites: { ru: { path: "/ru", blogId: 2 } } };
    const refused: Record<string, unknown>[] = [
      { ...valid, baseUrl: "http://exemple.test" }, { ...valid, baseUrl: "https://scribe:secret-fictif@exemple.test" }, { ...valid, baseUrl: 5 },
      { ...valid, name: "" }, { ...valid, name: "x".repeat(101) }, { ...valid, account: "a:b" }, { ...valid, account: "" },
      { ...valid, sites: [] }, { ...valid, sites: { "Français !": { path: "", blogId: 1 } } }, { ...valid, sites: { ru: { path: "ru", blogId: 2 } } },
      { ...valid, sites: { ru: { path: "/ru", blogId: 0 } } }, { ...valid, sites: { ru: { path: "/ru", blogId: 2, categories: [{ name: "" }] } } },
      { ...valid, inconnu: 1 },
    ];
    for (const payload of refused) {
      const reply = await s.req("POST", "/destinations", payload);
      assert.deepEqual([reply.status, reply.body.error.code], [400, "invalid_request"], JSON.stringify(payload));
      assert.equal(reply.text.includes("secret-fictif"), false);
    }
    assert.match((await s.req("POST", "/destinations", { ...valid, baseUrl: "http://exemple.test" })).body.error.message, /HTTPS/);
    const { id } = (await s.req("POST", "/destinations", valid)).body;
    for (const token of ["abc1", "x".repeat(600), `${TOKEN}\u0007`, `${TOKEN} é`, 12, null]) {
      const reply = await s.req("PUT", `/destinations/${id}/token`, { token });
      assert.deepEqual([reply.status, reply.body.error.code], [400, "invalid_request"]);
      if (typeof token === "string") assert.equal(reply.text.includes(token), false, "la valeur refusée n'est pas reprise");
    }
    assert.equal((await s.req("GET", "/destinations")).body.destinations[0].token.present, false);
  });

  test("sans comptes, le jeton ne s'écrit et ne se supprime que depuis le poste du service", async () => {
    const wp = await fakeWordPress({ token: TOKEN });
    const store = openStore(freshDataDir(), { profiles });
    const publishing = createPublishing({ store, profiles, masterKey: MASTER, allowLoopbackHttp: true });
    const server = createApiServer({
      store, profiles, listProviders: () => [provider], getProvider, defaultProvider: "faux", origins: [], maxImageBytes: 64, logError: () => {},
      publishing, remoteAddress: () => "192.0.2.7",
    });
    const url = await listenLoopback(server, "127.0.0.1", 0);
    cleanups.push(async () => {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
      store.close();
      await wp.close();
    });
    const created = await call(`${url}/destinations`, { method: "POST", body: { name: "Site", baseUrl: wp.url, account: "scribe", sites: {} } });
    assert.deepEqual([created.status, created.body.error.code], [403, "local_only"]);
    const made = publishing.createDestination({ name: "Site", baseUrl: wp.url, account: "scribe", sites: {} });
    for (const [method, path, payload] of [["PUT", `/destinations/${made.id}/token`, { token: TOKEN }], ["DELETE", `/destinations/${made.id}/token`, undefined], ["DELETE", `/destinations/${made.id}`, undefined]] as const) {
      const reply = await call(`${url}${path}`, { method, ...(payload && { body: payload }) });
      assert.deepEqual([reply.status, reply.body.error.code], [403, "local_only"], path);
    }
    assert.equal((await call(`${url}/destinations`)).status, 200);
  });

  test("test de connexion : compte et rôles par site, causes d'échec dites, rien d'écrit", async () => {
    const s = await start();
    const ok = await s.req("POST", `/destinations/${s.destinationId}/test`);
    assert.equal(ok.status, 200, ok.text);
    assert.deepEqual([ok.body.ok, ok.body.account], [true, "Scribe fictif"]);
    assert.deepEqual(ok.body.sites, ["ru", "fr", "en"].map((language) => ({ language, path: language === "fr" ? "" : `/${language}`, blog: "unverified", ok: true, roles: ["editor"] })));
    assert.equal(writes(s.wp).length, 0);
    s.wp.site("en").roles = [];
    const partial = await s.req("POST", `/destinations/${s.destinationId}/test`);
    assert.equal(partial.body.ok, true, "le compte est reconnu ; l'absence de rôle sur un site est montrée");
    assert.deepEqual(partial.body.sites.find((site: any) => site.language === "en").roles, []);
    await s.req("PUT", `/destinations/${s.destinationId}/token`, { token: "MAUVAIS jeton fictif" });
    s.wp.echoCredentials = true;
    const refused = await s.req("POST", `/destinations/${s.destinationId}/test`);
    assert.deepEqual([refused.status, refused.body.ok, refused.body.sites[0].code], [200, false, "auth"]);
    assert.equal(/MAUVAIS|Basic/.test(refused.text), false, refused.text);
    await s.req("DELETE", `/destinations/${s.destinationId}/token`);
    const none = await s.req("POST", `/destinations/${s.destinationId}/test`);
    assert.deepEqual([none.body.ok, none.body.code], [false, "no_token"]);
    assert.equal((await s.req("POST", "/destinations/999/test")).status, 404);
  });

  test("détecter les sites : chemin, identifiant, nom, langue et rubriques de chaque site, sans rien écrire ni enregistrer", async () => {
    const s = await start({ destination: false });
    s.wp.category("ru", "Приказы");
    const found = await s.req("POST", "/destinations/discover", { baseUrl: s.wp.url, account: "scribe", token: TOKEN });
    assert.equal(found.status, 200, found.text);
    assert.deepEqual(found.body.sites.map(({ categories: _categories, ...site }: any) => site), [
      { language: "fr", path: "", blogId: 1, name: "Site fictif (fr)" }, { language: "ru", path: "/ru", blogId: 2, name: "Site fictif (ru)" }, { language: "en", path: "/en", blogId: 3, name: "Site fictif (en)" },
    ]);
    assert.ok(found.body.sites[1].categories.some((category: any) => category.name === "Приказы"));
    assert.equal(writes(s.wp).filter((call) => call.path !== "/xmlrpc.php").length, 0, "rien n'est écrit sur le site");
    assert.deepEqual((await s.req("GET", "/destinations")).body.destinations, [], "rien n'est enregistré");
    assert.equal(found.text.includes(TOKEN), false);

    // Langue illisible : elle reste à choisir ; deux sites de même langue : la seconde reste à choisir aussi.
    s.wp.homeLang = { ru: null, en: "fr-CA" };
    const partial = await s.req("POST", "/destinations/discover", { baseUrl: s.wp.url, account: "scribe", token: TOKEN });
    assert.deepEqual(partial.body.sites.map((site: any) => site.language), ["fr", null, null]);

    // Refus : jeton faux, XML-RPC fermé, saisie incomplète ; le jeton n'est jamais repris.
    s.wp.echoCredentials = true;
    const wrong = await s.req("POST", "/destinations/discover", { baseUrl: s.wp.url, account: "scribe", token: "MAUVAIS jeton fictif" });
    assert.deepEqual([wrong.status, wrong.body.error.code], [502, "site_auth"]);
    assert.equal(/MAUVAIS/.test(wrong.text), false);
    s.wp.xmlrpc = "disabled";
    const closed = await s.req("POST", "/destinations/discover", { baseUrl: s.wp.url, account: "scribe", token: TOKEN });
    assert.deepEqual([closed.status, closed.body.error.code], [502, "site_no_listing"]);
    assert.match(closed.body.error.message, /ne permet pas de lister ses sites/);
    for (const body of [{ baseUrl: s.wp.url, account: "scribe" }, { baseUrl: "http://exemple.test", account: "scribe", token: TOKEN }, { baseUrl: s.wp.url, account: "scribe", token: TOKEN, autre: 1 }]) {
      assert.equal((await s.req("POST", "/destinations/discover", body)).status, 400, JSON.stringify(body));
    }
  });

  test("détection sur un site lent : une seule à la fois, bornée par un délai global", async () => {
    const s = await start({ destination: false, discoveryTimeoutMs: 1500 });
    const body = { baseUrl: s.wp.url, account: "scribe", token: TOKEN };
    s.wp.delayMs = 30;
    const [first, second] = await Promise.all([s.req("POST", "/destinations/discover", body), s.req("POST", "/destinations/discover", body)]);
    assert.deepEqual([first.status, second.status].sort(), [200, 409], `${first.text}\n${second.text}`);
    const refused = first.status === 409 ? first : second;
    assert.equal(refused.body.error.code, "conflict");
    assert.match(refused.body.error.message, /détection.*déjà en cours/);
    // La première finie, la suivante passe.
    assert.equal((await s.req("POST", "/destinations/discover", body)).status, 200);

    // Chaque lecture tient dans son propre délai (2 s ici), mais leur somme dépasse le délai global de la détection.
    s.wp.delayMs = 500;
    const before = s.wp.calls.length;
    const late = await s.req("POST", "/destinations/discover", body);
    assert.deepEqual([late.status, late.body.error.code], [502, "site_timeout"], late.text);
    assert.match(late.body.error.message, /détection des sites n'a pas abouti/);
    const made = s.wp.calls.length - before;
    assert.ok(made >= 1 && made <= 4, `la détection s'arrête au délai global : ${made} lectures`);
    await new Promise((resolve) => setTimeout(resolve, 700));
    assert.equal(s.wp.calls.length - before, made, "plus aucune lecture après le délai");
    s.wp.delayMs = 0;
    assert.equal((await s.req("POST", "/destinations/discover", body)).status, 200, "le délai dépassé libère la détection");
  });

  test("détection : le client parti, les lectures du site s'arrêtent et la détection suivante passe", async () => {
    const s = await start({ destination: false });
    const body = JSON.stringify({ baseUrl: s.wp.url, account: "scribe", token: TOKEN });
    s.wp.delayMs = 150;
    const gone = request(`${s.url}/destinations/discover`, { method: "POST", headers: { "content-type": "application/json" }, agent: false });
    gone.on("error", () => { /* connexion coupée exprès */ });
    gone.end(body);
    while (s.wp.calls.length === 0) await new Promise((resolve) => setTimeout(resolve, 10));
    gone.destroy();
    // Sans arrêt, la détection ferait huit lectures (deux pour la liste, deux par site) en plus d'une seconde.
    await new Promise((resolve) => setTimeout(resolve, 700));
    assert.equal(s.wp.calls.length, 1, "aucune lecture après le départ du client");
    assert.deepEqual(s.logs, [], "un client parti n'est pas une erreur interne");
    s.wp.delayMs = 0;
    const next = await s.req("POST", "/destinations/discover", JSON.parse(body));
    assert.equal(next.status, 200, next.text);
  });

  test("détecter les sites d'une destination enregistrée : avec son jeton ; les identifiants détectés sont gardés et dits au test", async () => {
    const s = await start();
    const found = await s.req("POST", `/destinations/${s.destinationId}/discover`);
    assert.deepEqual(found.body.sites.map((site: any) => [site.language, site.path, site.blogId]), [["fr", "", 1], ["ru", "/ru", 2], ["en", "/en", 3]]);
    const { name, baseUrl, account } = (await s.req("GET", "/destinations")).body.destinations[0];
    const sites = Object.fromEntries(found.body.sites.map((site: any) => [site.language, { path: site.path, blogId: site.blogId, detected: true }]));
    const saved = await s.req("PUT", `/destinations/${s.destinationId}`, { name, baseUrl, account, sites });
    assert.equal(saved.status, 200, saved.text);
    assert.deepEqual(saved.body.sites.ru, { path: "/ru", blogId: 2, detected: true });
    const tested = await s.req("POST", `/destinations/${s.destinationId}/test`);
    assert.deepEqual(tested.body.sites.map((site: any) => site.detected), [true, true, true]);
    assert.equal((await s.req("PUT", `/destinations/${s.destinationId}`, { name, baseUrl, account, sites: { ru: { path: "/ru", blogId: 2, detected: "oui" } } })).status, 400);
    await s.req("DELETE", `/destinations/${s.destinationId}/token`);
    const none = await s.req("POST", `/destinations/${s.destinationId}/discover`);
    assert.deepEqual([none.status, none.body.error.code], [409, "no_token"]);
  });

  test("test de connexion : un chemin qui n'est pas un site WordPress est signalé avec sa langue et son chemin", async () => {
    const s = await start();
    const { name, baseUrl, account, sites } = (await s.req("GET", "/destinations")).body.destinations[0];
    await s.req("PUT", `/destinations/${s.destinationId}`, { name, baseUrl, account, sites: { ...sites, fr: { path: "/fr", blogId: 1 } } });
    const tested = await s.req("POST", `/destinations/${s.destinationId}/test`);
    const fr = tested.body.sites.find((site: any) => site.language === "fr");
    assert.deepEqual([tested.body.ok, fr.ok, fr.path, fr.code], [false, false, "/fr", "not_found"]);
    assert.match(fr.message, /Introuvable/);
  });

  test("site refusé : le message dit la langue et le champ en cause ; « / » et le vide désignent le site principal", async () => {
    const s = await start();
    const { name, baseUrl, account, sites } = (await s.req("GET", "/destinations")).body.destinations[0];
    for (const path of ["/", "", "//"]) {
      const saved = await s.req("PUT", `/destinations/${s.destinationId}`, { name, baseUrl, account, sites: { ...sites, fr: { path, blogId: 1 } } });
      assert.deepEqual([saved.status, saved.body.sites.fr.path], [200, ""], JSON.stringify(path));
    }
    const bad = await s.req("PUT", `/destinations/${s.destinationId}`, { name, baseUrl, account, sites: { ...sites, fr: { path: "fr/../x", blogId: 1 } } });
    assert.deepEqual([bad.status, bad.body.error.details], [400, { language: "fr", field: "path" }]);
    assert.match(bad.body.error.message, /Site « fr » : Chemin de site refusé/);
    const id = await s.req("PUT", `/destinations/${s.destinationId}`, { name, baseUrl, account, sites: { ...sites, fr: { path: "", blogId: 0 } } });
    assert.deepEqual(id.body.error.details, { language: "fr", field: "blogId" });
    assert.deepEqual((await s.req("PUT", `/destinations/${s.destinationId}`, { name: "", baseUrl, account, sites })).body.error.details, { field: "name" });
    assert.deepEqual((await s.req("PUT", `/destinations/${s.destinationId}`, { name, baseUrl: "http://exemple.test", account, sites })).body.error.details, { field: "baseUrl" });
  });

  test("le jeton n'est jamais rendu, journalisé ni lisible dans la base", async (t) => {
    const printed: unknown[] = [];
    for (const method of ["log", "info", "warn", "error", "debug"] as const) t.mock.method(console, method, (...args: unknown[]) => printed.push(args));
    const s = await start();
    s.wp.echoCredentials = true;
    const { documentId } = await s.submit([1, 2]);
    await s.req("GET", "/destinations");
    await s.req("POST", `/destinations/${s.destinationId}/test`);
    // Le site répète l'en-tête d'authentification dans toutes ses erreurs.
    for (const status of [401, 403, 500, 429]) {
      s.wp.failNext(() => true, status, { code: "rest_x", message: `refus pour ${TOKEN}` });
      await s.req("POST", `/destinations/${s.destinationId}/test`);
    }
    s.wp.failNext((made) => made.method === "POST", 500, { code: "rest_x", message: `panne ${TOKEN}` });
    const failed = await s.req("POST", `/documents/${documentId}/blocks/j1-s1/publish`, { destinationId: s.destinationId, languages: ["ru"], confirm: confirmAll });
    assert.equal(failed.status, 202, failed.text);
    await s.runner.drain();
    await s.overview(documentId);
    await s.publish(documentId, "j1-s1", { languages: ["ru"], confirm: confirmAll });
    await s.overview(documentId);
    await s.req("POST", `/documents/${documentId}/publication/refresh`, { destinationId: s.destinationId });
    // Erreurs provoquées autour du jeton : corps illisible, mauvais type.
    await call(`${s.url}/destinations/${s.destinationId}/token`, { method: "PUT", raw: `{"token":"${TOKEN}"`, headers: { "content-type": "application/json" } }).then((r) => s.replies.push(r));
    await call(`${s.url}/destinations/${s.destinationId}/token`, { method: "PUT", raw: `token=${TOKEN}`, headers: { "content-type": "text/plain" } }).then((r) => s.replies.push(r));
    await s.req("PUT", `/destinations/${s.destinationId}/token`, { token: `${TOKEN}\u0007` });
    await s.req("PUT", `/destinations/${s.destinationId}`, { name: "Renommé", baseUrl: s.wp.url, account: "scribe", sites: { ru: { path: "/ru", blogId: 2 } } });

    const basic = Buffer.from(`scribe:${TOKEN}`).toString("base64");
    assert.ok(s.replies.length >= 15);
    for (const reply of s.replies) {
      assert.equal(reply.text.includes(TOKEN) || reply.text.includes(basic), false, reply.text);
      assert.equal(JSON.stringify(reply.headers).includes(TOKEN), false);
    }
    for (const text of [JSON.stringify(s.logs), JSON.stringify(printed)]) assert.equal(text.includes(TOKEN) || text.includes(basic), false);
    assert.ok(s.logs.some((line) => /publication \d+/.test(line)), "la publication est journalisée, sans titre ni texte");
    assert.equal(s.logs.some((line) => /приказ/i.test(line)), false);

    // Fichiers de la base, journal d'écriture compris, lus bruts : ni le jeton ni un encodage courant.
    await s.runner.stop();
    s.store.close();
    const files = readdirSync(s.dataDir).filter((name) => statSync(join(s.dataDir, name)).isFile());
    assert.ok(files.includes("vision.sqlite"));
    for (const name of files) {
      const bytes = readFileSync(join(s.dataDir, name));
      for (const form of [TOKEN, basic, Buffer.from(TOKEN).toString("base64"), Buffer.from(TOKEN).toString("hex")]) {
        assert.equal(bytes.includes(form), false, `${name} contient le jeton`);
      }
      assert.equal(bytes.includes(Buffer.from(TOKEN, "utf16le")), false, name);
    }
  });
});

describe("état de publication d'un document", () => {
  test("par bloc et par langue : traduction, article, raisons de blocage, aperçu du titre", async () => {
    const s = await start();
    const { documentId, jobIds } = await s.submit([1, 2, 4, 5]);
    await s.translate(documentId, "j1-s1", ["fr"]);
    const view = await s.overview(documentId);
    assert.deepEqual([view.documentId, view.languages, view.source, view.destinationId], [documentId, ["ru", "fr", "en"], "ru", s.destinationId]);
    assert.deepEqual(view.blockLabel, { fr: { one: "ordre", other: "ordres" } });
    assert.deepEqual(view.destinations, [{ id: s.destinationId, name: "Site fictif", ready: true, languages: ["ru", "fr", "en"] }]);
    assert.deepEqual(view.counts, { blocks: 3, published: 0 });
    const [first, second, third] = view.blocks;
    assert.deepEqual([first.id, first.uncertain, first.unreviewed.map((page: any) => page.jobId)], ["j1-s1", false, [jobIds[0]]]);
    assert.deepEqual(first.languages.ru, { state: "ready", title: "Приказъ № 1.", blockers: [], action: "create" });
    assert.deepEqual(first.languages.fr, { state: "ready", title: "Prikaz n° 1", blockers: [], action: "create", translation: "done", transforms: ["fr"] });
    assert.deepEqual(first.languages.en, { state: "to_translate", blockers: [{ code: "translation_absent", detail: "en" }], action: null, translation: "absent", transforms: ["en"] });
    assert.deepEqual(second.unreviewed.map((page: any) => page.jobId), [jobIds[0], jobIds[1]]);
    assert.equal(second.languages.ru.title, "Приказъ № 2.");
    // Sans date : bloqué dans toutes les langues, avec la raison ; la suite orpheline rend le bloc incertain.
    assert.deepEqual([third.id, third.uncertain], [`j${jobIds[2]}-s1`, true]);
    assert.deepEqual([third.languages.ru.state, third.languages.ru.blockers], ["blocked", [{ code: "no_date", detail: "date" }]]);
    assert.equal(s.wp.calls.length, 0, "lire l'état n'appelle jamais le site");
  });

  test("profil sans publication, document inconnu, service sans publication : rien n'est offert", async () => {
    const s = await start();
    const { documentId } = await s.submit([1], "fiche");
    for (const [method, path] of [["GET", "publication"], ["POST", "publish"], ["POST", "publication/refresh"], ["GET", "blocks/j1-s1/publication/ru/preview"], ["POST", "blocks/j1-s1/publish"], ["DELETE", "blocks/j1-s1/publication/ru"]] as const) {
      const reply = await s.req(method, `/documents/${documentId}/${path}`, method === "POST" ? { destinationId: s.destinationId } : undefined);
      assert.deepEqual([reply.status, reply.body.error.code], [404, "no_publish"], path);
    }
    assert.equal((await s.req("GET", "/documents/999/publication")).body.error.code, "not_found");
    const document = await s.req("GET", `/documents/${documentId}`);
    assert.equal("publication" in document.body, false);
    const bare = createApiServer({ store: s.store, profiles, listProviders: () => [provider], getProvider, defaultProvider: "faux", origins: [], maxImageBytes: 64, logError: () => {} });
    const url = await listenLoopback(bare, "127.0.0.1", 0);
    cleanups.push(() => { bare.closeAllConnections(); bare.close(); });
    for (const path of ["/destinations", `/documents/${documentId}/publication`]) assert.equal((await call(`${url}${path}`)).status, 404, path);
  });

  test("aperçu : le titre et le HTML qui seraient envoyés, et ses parties en texte", async () => {
    const s = await start();
    const { documentId } = await s.submit([3]);
    const preview = await s.req("GET", `/documents/${documentId}/blocks/j1-s1/publication/ru/preview`);
    assert.equal(preview.status, 200, preview.text);
    assert.equal(preview.body.title, "Приказъ № 3.");
    assert.equal(preview.body.date, "1928-10-06T12:00:00");
    assert.deepEqual(preview.body.categories, [{ name: "Приказы" }]);
    assert.match(preview.body.html, /&#91;fusion_code&#93;x&#91;\/fusion_code&#93; &lt;b&gt;приказ&lt;\/b&gt; &amp; конец\./);
    assert.deepEqual(preview.body.parts.map((part: any) => part.type), ["text", "separator", "heading", "text"]);
    assert.equal(preview.body.parts[3].paragraphs[0], "Третий [fusion_code]x[/fusion_code] <b>приказ</b> & конец.");
    const blocked = await s.req("GET", `/documents/${documentId}/blocks/j1-s1/publication/fr/preview`);
    assert.deepEqual([blocked.status, blocked.body.error.code, blocked.body.error.details.blockers], [409, "not_ready", [{ code: "translation_absent", detail: "fr" }]]);
    assert.equal((await s.req("GET", `/documents/${documentId}/blocks/j1-s1/publication/de/preview`)).status, 404);
    assert.equal((await s.req("GET", `/documents/${documentId}/blocks/j9-s9/publication/ru/preview`)).status, 404);
    assert.equal(s.wp.calls.length, 0);
  });
});

describe("publication d'un bloc", () => {
  test("première publication : trois brouillons reliés, titre, corps, date et rubriques du gabarit", async () => {
    const s = await start();
    const { documentId } = await s.submit([1, 2]);
    await s.translate(documentId, "j1-s1");
    const outcomes = await s.publish(documentId, "j1-s1", { confirm: confirmAll });
    assert.deepEqual(results(outcomes), [["ru", "created"], ["fr", "created"], ["en", "created"]]);
    const [ru] = s.wp.site("ru").posts;
    const [fr] = s.wp.site("fr").posts;
    const [en] = s.wp.site("en").posts;
    assert.deepEqual([s.wp.site("ru").posts.length, s.wp.site("fr").posts.length, s.wp.site("en").posts.length], [1, 1, 1]);
    for (const post of [ru!, fr!, en!]) {
      assert.deepEqual([post.status, post.comment_status, post.ping_status, post.date], ["draft", "closed", "closed", "1928-10-04T12:00:00"]);
    }
    assert.deepEqual([ru!.title, fr!.title, en!.title], ["Приказъ № 1.", "Prikaz n° 1", "Prikaz No. 1"]);
    assert.equal(ru!.content, "<p>Первый приказ. (ъ)</p>\n<hr />\n<h2>Приказ № 1</h2>\n<p>Первый приказ.</p>");
    assert.equal(fr!.content, "<p>Первый приказ. (ъ)</p>\n<hr />\n<h2>Prikaz n° 1</h2>\n<p>&#91;fr&#93; Первый приказ.</p>");
    assert.deepEqual(ru!.categories, [s.wp.category("ru", "Приказы")]);
    assert.deepEqual(fr!.categories, [s.wp.category("fr", "Prikazy")]);
    // Liens réciproques entre les trois articles.
    assert.deepEqual(ru!.translations, { 1: fr!.id, 3: en!.id });
    assert.deepEqual(en!.translations, { 2: ru!.id, 1: fr!.id });
    // Jamais de mise en ligne : aucun statut autre que « draft » n'est envoyé.
    assert.deepEqual([...new Set(writes(s.wp).map((made) => made.body?.status).filter(Boolean))], ["draft"]);

    const view = await s.overview(documentId);
    assert.deepEqual(view.counts, { blocks: 2, published: 1 });
    const cell = view.blocks[0].languages.fr;
    assert.deepEqual([cell.state, cell.action, cell.article.postId, cell.article.status, cell.article.link, cell.article.linked],
      ["draft", null, fr!.id, "draft", `${s.wp.url}/?p=${fr!.id}`, true]);
    assert.equal((await s.req("GET", `/documents/${documentId}`)).body.publication.published, 1);
  });

  test("bloc incertain ou page non relue : refus sans la confirmation correspondante, qui en donne la raison", async () => {
    const s = await start();
    const { documentId, jobIds } = await s.submit([1, 4, 5]);
    const path = `/documents/${documentId}/blocks/j1-s1/publish`;
    const unreviewed = await s.req("POST", path, { destinationId: s.destinationId, languages: ["ru"] });
    assert.deepEqual([unreviewed.status, unreviewed.body.error.code, unreviewed.body.error.details.confirm], [409, "confirmation_required", ["unreviewed"]]);
    assert.deepEqual(unreviewed.body.error.details.unreviewed.map((page: any) => page.jobId), [jobIds[0]]);
    // Bloc incertain (suite orpheline) : les deux confirmations sont distinctes.
    const orphan = `/documents/${documentId}/blocks/j${jobIds[1]}-s1/publish`;
    const both = await s.req("POST", orphan, { destinationId: s.destinationId, languages: ["ru"] });
    assert.deepEqual(both.body.error.details.confirm, ["uncertain", "unreviewed"]);
    assert.deepEqual((await s.req("POST", orphan, { destinationId: s.destinationId, languages: ["ru"], confirm: { unreviewed: true } })).body.error.details.confirm, ["uncertain"]);
    assert.equal(s.wp.calls.length, 0);
    // Page relue : plus de confirmation à donner.
    assert.equal((await s.req("POST", `/jobs/${jobIds[0]}/reviews`, { data: PAGES[1] })).status, 201);
    assert.deepEqual(results(await s.publish(documentId, "j1-s1", { languages: ["ru"] })), [["ru", "created"]]);
  });

  test("demandes refusées : destination, jeton, langue, champs inconnus, rien à publier", async () => {
    const s = await start();
    const { documentId } = await s.submit([1, 4]);
    const path = `/documents/${documentId}/blocks/j1-s1/publish`;
    const cases: [unknown, number, string][] = [
      [{}, 400, "invalid_request"], [{ destinationId: 999 }, 404, "not_found"], [{ destinationId: s.destinationId, languages: ["de"] }, 400, "invalid_request"],
      [{ destinationId: s.destinationId, languages: [] }, 400, "invalid_request"], [{ destinationId: s.destinationId, confirm: { publish: true } }, 400, "invalid_request"],
      [{ destinationId: s.destinationId, confirm: { overwrite: "oui" } }, 400, "invalid_request"], [{ destinationId: s.destinationId, status: "publish" }, 400, "invalid_request"],
      [{ destinationId: s.destinationId, languages: ["fr", "en"], confirm: confirmAll }, 409, "nothing_to_publish"],
    ];
    for (const [payload, status, code] of cases) {
      const reply = await s.req("POST", path, payload);
      assert.deepEqual([reply.status, reply.body.error.code], [status, code], JSON.stringify(payload));
    }
    const undated = await s.req("POST", `/documents/${documentId}/blocks/j2-s1/publish`, { destinationId: s.destinationId, confirm: confirmAll });
    assert.deepEqual([undated.status, undated.body.error.code, undated.body.error.details.languages.ru], [409, "nothing_to_publish", [{ code: "no_date", detail: "date" }]]);
    assert.equal((await s.req("POST", `/documents/${documentId}/blocks/j9-s9/publish`, { destinationId: s.destinationId })).status, 404);
    await s.req("DELETE", `/destinations/${s.destinationId}/token`);
    const noToken = await s.req("POST", path, { destinationId: s.destinationId, confirm: confirmAll });
    assert.deepEqual([noToken.status, noToken.body.error.code], [409, "no_token"]);
    assert.equal(s.wp.calls.length, 0);
  });

  test("une langue dont la traduction manque ou est périmée n'est pas publiée, et la raison est donnée", async () => {
    const s = await start();
    const { documentId, jobIds } = await s.submit([1, 2]);
    await s.translate(documentId, "j1-s1", ["fr"]);
    assert.deepEqual(results(await s.publish(documentId, "j1-s1", { confirm: confirmAll })),
      [["ru", "created"], ["fr", "created"], ["en", "blocked", "translation_absent"]]);
    assert.equal(s.wp.site("en").posts.length, 0);
    // Correction de la page : la traduction française est périmée, seul le russe est mis à jour.
    const corrected = structuredClone(PAGES[1]) as any[];
    corrected[0].texte = "Первый приказ, исправленный.";
    assert.equal((await s.req("POST", `/jobs/${jobIds[0]}/reviews`, { data: corrected })).status, 201);
    const view = await s.overview(documentId);
    assert.deepEqual([view.blocks[0].languages.fr.state, view.blocks[0].languages.fr.translation, view.blocks[0].languages.ru.action], ["translation_stale", "stale", "update"]);
    assert.deepEqual(results(await s.publish(documentId, "j1-s1")), [["ru", "updated"], ["fr", "blocked", "translation_stale"], ["en", "blocked", "translation_absent"]]);
    assert.match(s.wp.site("ru").posts[0]!.content, /исправленный/);
    assert.doesNotMatch(s.wp.site("fr").posts[0]!.content, /исправленный/);
  });

  test("republier met à jour : aucun doublon ; sans changement, rien n'est envoyé", async () => {
    const s = await start();
    const { documentId, jobIds } = await s.submit([1, 2]);
    await s.translate(documentId, "j1-s1");
    await s.publish(documentId, "j1-s1", { confirm: confirmAll });
    const before = writes(s.wp).length;
    assert.deepEqual(results(await s.publish(documentId, "j1-s1", { confirm: confirmAll })), [["ru", "unchanged"], ["fr", "unchanged"], ["en", "unchanged"]]);
    assert.equal(writes(s.wp).length, before, "aucune écriture");
    const corrected = structuredClone(PAGES[1]) as any[];
    corrected[0].texte = "Первый приказ, исправленный.";
    await s.req("POST", `/jobs/${jobIds[0]}/reviews`, { data: corrected });
    await s.translate(documentId, "j1-s1");
    assert.deepEqual(results(await s.publish(documentId, "j1-s1")), [["ru", "updated"], ["fr", "updated"], ["en", "updated"]]);
    assert.deepEqual([s.wp.site("ru").posts.length, s.wp.site("fr").posts.length, s.wp.site("en").posts.length], [1, 1, 1]);
    assert.match(s.wp.site("fr").posts[0]!.content, /исправленный/);
    assert.equal(s.wp.site("fr").posts[0]!.status, "draft");
  });

  test("article modifié sur le site depuis le dernier envoi : pas d'écrasement sans confirmation explicite", async () => {
    const s = await start();
    const { documentId, jobIds } = await s.submit([1, 2]);
    await s.publish(documentId, "j1-s1", { languages: ["ru"], confirm: confirmAll });
    const post = s.wp.site("ru").posts[0]!;
    s.wp.edit("ru", post.id, { content: "<p>Corrigé à la main sur le site.</p>", status: "publish" });
    const corrected = structuredClone(PAGES[1]) as any[];
    corrected[0].texte = "Первый приказ, исправленный.";
    await s.req("POST", `/jobs/${jobIds[0]}/reviews`, { data: corrected });
    const outcomes = await s.publish(documentId, "j1-s1", { languages: ["ru"] });
    assert.deepEqual(results(outcomes), [["ru", "blocked", "modified_remotely"]]);
    assert.equal(outcomes[0].detail, "overwrite");
    assert.equal(post.content, "<p>Corrigé à la main sur le site.</p>");
    const cell = (await s.overview(documentId)).blocks[0].languages.ru;
    assert.deepEqual([cell.state, cell.article.status], ["modified", "publish"]);
    // Écraser ne suffit pas : l'article est en ligne, et remplacer un contenu public se confirme à part.
    const online = await s.req("POST", `/documents/${documentId}/blocks/j1-s1/publish`, { destinationId: s.destinationId, languages: ["ru"], confirm: { overwrite: true } });
    assert.deepEqual([online.status, online.body.error.details.confirm], [409, ["online"]]);
    assert.equal(post.content, "<p>Corrigé à la main sur le site.</p>");
    // Confirmations explicites : mis à jour, et l'article en ligne le reste (le statut n'est pas touché).
    assert.deepEqual(results(await s.publish(documentId, "j1-s1", { languages: ["ru"], confirm: { overwrite: true, online: true } })), [["ru", "updated"]]);
    assert.match(post.content, /исправленный/);
    assert.equal(post.status, "publish");
    assert.equal((await s.overview(documentId)).blocks[0].languages.ru.state, "online");
  });

  test("actualiser depuis le site : statut et modification relevés, article disparu signalé, rien d'écrit", async () => {
    const s = await start();
    const { documentId } = await s.submit([1, 2]);
    await s.translate(documentId, "j1-s1", ["fr"]);
    await s.publish(documentId, "j1-s1", { languages: ["ru", "fr"], confirm: confirmAll });
    const before = writes(s.wp).length;
    // Mis en ligne et retouché sur le site (mis en ligne sans retouche, il serait reconnu conforme : voir api-publication-recognise).
    s.wp.edit("ru", s.wp.site("ru").posts[0]!.id, { status: "publish", content: "<p>Retouché sur le site.</p>" });
    s.wp.site("fr").posts.length = 0;
    const refreshed = await s.req("POST", `/documents/${documentId}/publication/refresh`, { destinationId: s.destinationId });
    assert.equal(refreshed.status, 200, refreshed.text);
    const { ru, fr } = refreshed.body.blocks[0].languages;
    assert.deepEqual([ru.state, ru.article.status], ["modified", "publish"]);
    assert.deepEqual([fr.state, fr.blockers], ["blocked", [{ code: "remote_missing", detail: "fr" }]]);
    assert.equal(writes(s.wp).length, before);
    // L'article disparu n'est pas recréé d'office : il faut d'abord oublier le lien.
    assert.deepEqual(results(await s.publish(documentId, "j1-s1", { languages: ["fr"], confirm: confirmAll })), [["fr", "blocked", "remote_missing"]]);
    assert.equal((await s.req("DELETE", `/documents/${documentId}/blocks/j1-s1/publication/fr`)).status, 200);
    assert.equal((await s.req("DELETE", `/documents/${documentId}/blocks/j1-s1/publication/fr`)).status, 404);
    assert.deepEqual(results(await s.publish(documentId, "j1-s1", { languages: ["fr"], confirm: confirmAll })), [["fr", "created"]]);
  });

  test("ordre déjà en ligne : rattachement proposé, rien créé sans confirmation ; rattaché, il n'est pas modifié sans confirmation distincte", async () => {
    const s = await start();
    const { documentId } = await s.submit([1, 2]);
    await s.translate(documentId, "j1-s1");
    const category = s.wp.category("ru", "Приказы");
    const existing = s.wp.seed("ru", { title: "Приказ № 1", content: "<p>Saisi à la main.</p>", status: "publish", date: "1928-10-04T00:00:00", categories: [category] });
    s.wp.seed("ru", { title: "Приказ № 1", status: "publish", date: "1929-10-04T12:00:00", categories: [category] }); // même numéro, autre jour
    s.wp.seed("ru", { title: "Приказ № 11", status: "publish", date: "1928-10-04T12:00:00", categories: [category] }); // même jour, autre numéro
    const found = await s.publish(documentId, "j1-s1", { languages: ["ru"], confirm: confirmAll });
    assert.deepEqual(results(found), [["ru", "blocked", "equivalent_found"]]);
    assert.deepEqual(found[0].candidates, [{ postId: existing, title: "Приказ № 1", status: "publish", link: `${s.wp.url}/ru/?p=${existing}` }]);
    assert.equal(writes(s.wp).length, 0, "rien n'est créé");
    assert.equal((await s.overview(documentId)).blocks[0].languages.ru.outcome.reason, "equivalent_found");
    // Tant que la langue source n'a pas son article, les autres attendent : elles seront créées à partir de lui, reliées.
    assert.deepEqual(results(await s.publish(documentId, "j1-s1", { confirm: confirmAll })),
      [["ru", "blocked", "equivalent_found"], ["fr", "blocked", "source_first"], ["en", "blocked", "source_first"]]);
    assert.equal(writes(s.wp).length, 0);

    // Rattachement confirmé : l'article existant est retenu, sans être modifié.
    assert.deepEqual(results(await s.publish(documentId, "j1-s1", { languages: ["ru"], confirm: { ...confirmAll, attach: true } })), [["ru", "attached"]]);
    assert.equal(writes(s.wp).length, 0);
    let cell = (await s.overview(documentId)).blocks[0].languages.ru;
    assert.deepEqual([cell.state, cell.article.postId, cell.article.attached, cell.action], ["attached", existing, true, "update"]);
    assert.equal(cell.outcome, undefined, "rattaché : la proposition de rattachement n'a plus lieu d'être");
    assert.equal((await s.overview(documentId)).blocks[0].languages.fr.outcome, undefined, "l'article source existe : les autres langues n'attendent plus");
    // Republier sans la confirmation distincte : l'article rattaché reste tel quel.
    const kept = await s.publish(documentId, "j1-s1", { languages: ["ru"], confirm: { ...confirmAll, attach: true, online: true } });
    assert.deepEqual([results(kept), kept[0].detail], [[["ru", "blocked", "attached_untouched"]], "overwrite"]);
    assert.equal(s.wp.post("ru", existing)!.content, "<p>Saisi à la main.</p>");
    // Les autres langues sont créées à partir de lui, et reliées.
    assert.deepEqual(results(await s.publish(documentId, "j1-s1", { languages: ["fr", "en"], confirm: confirmAll })), [["fr", "created"], ["en", "created"]]);
    assert.deepEqual(Object.keys(s.wp.post("ru", existing)!.translations), ["1", "3"]);
    // Confirmations distinctes (écraser un article rattaché, remplacer un contenu en ligne) : il est mis à jour, et reste en ligne.
    assert.deepEqual(results(await s.publish(documentId, "j1-s1", { languages: ["ru"], confirm: { ...confirmAll, overwrite: true, online: true } })), [["ru", "updated"]]);
    assert.deepEqual([s.wp.post("ru", existing)!.title, s.wp.post("ru", existing)!.status], ["Приказъ № 1.", "publish"]);
    cell = (await s.overview(documentId)).blocks[0].languages.ru;
    assert.deepEqual([cell.state, cell.article.attached], ["online", true]);
  });

  test("rattacher un article désigné ; oublier le lien ne supprime rien sur le site", async () => {
    const s = await start();
    const { documentId } = await s.submit([1, 2]);
    const existing = s.wp.seed("ru", { title: "Ordre saisi autrement", status: "publish", date: "1928-10-04T12:00:00" });
    const path = `/documents/${documentId}/blocks/j1-s1/publication/ru`;
    for (const payload of [{}, { destinationId: s.destinationId }, { destinationId: s.destinationId, postId: "x" }, { destinationId: s.destinationId, postId: existing, autre: 1 }]) {
      assert.equal((await s.req("POST", `${path}/attach`, payload)).status, 400, JSON.stringify(payload));
    }
    assert.deepEqual((await s.req("POST", `${path}/attach`, { destinationId: s.destinationId, postId: 99999 })).body.error.code, "remote_missing");
    const attached = await s.req("POST", `${path}/attach`, { destinationId: s.destinationId, postId: existing });
    assert.equal(attached.status, 200, attached.text);
    assert.deepEqual([attached.body.article.postId, attached.body.article.attached, attached.body.article.status], [existing, true, "publish"]);
    assert.deepEqual((await s.req("POST", `${path}/attach`, { destinationId: s.destinationId, postId: existing })).body.error.code, "already_published");
    assert.equal(writes(s.wp).length, 0);
    assert.equal((await s.req("DELETE", path)).status, 200);
    assert.equal(s.wp.post("ru", existing)!.title, "Ordre saisi autrement");
    assert.equal((await s.overview(documentId)).blocks[0].languages.ru.article, undefined);
  });

  test("rubriques absentes du site : créées seulement après confirmation explicite", async () => {
    const s = await start({ categories: false });
    await s.req("PUT", `/destinations/${s.destinationId}`, {
      name: "Site fictif", baseUrl: s.wp.url, account: "scribe",
      sites: { ru: { path: "/ru", blogId: 2, categories: [{ name: "Старшего скаута", parent: "Приказы" }] }, fr: { path: "", blogId: 1 }, en: { path: "/en", blogId: 3 } },
    });
    const { documentId } = await s.submit([1, 2]);
    const missing = await s.publish(documentId, "j1-s1", { languages: ["ru"], confirm: confirmAll });
    assert.deepEqual([results(missing), missing[0].categories, missing[0].detail], [[["ru", "blocked", "categories_missing"]], ["Приказы", "Старшего скаута"], "createCategories"]);
    assert.equal(writes(s.wp).length, 0);
    assert.deepEqual(results(await s.publish(documentId, "j1-s1", { languages: ["ru"], confirm: { ...confirmAll, createCategories: true } })), [["ru", "created"]]);
    const parent = s.wp.site("ru").categories.find((category) => category.name === "Приказы")!;
    const child = s.wp.site("ru").categories.find((category) => category.name === "Старшего скаута")!;
    assert.equal(child.parent, parent.id);
    assert.deepEqual(s.wp.site("ru").posts[0]!.categories, [parent.id, child.id]);
  });

  test("code entre crochets et balisage venus du document : neutralisés, le site n'exécute rien", async () => {
    const s = await start({ wp: { executeShortcodes: true } });
    const { documentId } = await s.submit([3]);
    await s.translate(documentId, "j1-s1");
    assert.deepEqual(results(await s.publish(documentId, "j1-s1", { confirm: confirmAll })), [["ru", "created"], ["fr", "created"], ["en", "created"]]);
    assert.deepEqual(s.wp.executed, []);
    for (const language of ["ru", "fr", "en"]) {
      const { content } = s.wp.site(language).posts[0]!;
      assert.equal(/[[\]]/.test(content), false, content);
      assert.deepEqual([...new Set(content.match(/<[^>]*>/g))].sort(), ["</h2>", "</p>", "<h2>", "<hr />", "<p>"]);
    }
  });

  test("échec entre la liaison et la mise à jour : le brouillon provisoire est repris, jamais recréé", async () => {
    const s = await start();
    const { documentId } = await s.submit([1, 2]);
    await s.translate(documentId, "j1-s1");
    s.wp.failNext((made) => made.method === "POST" && /^\/wp-json\/wp\/v2\/posts\/\d+$/.test(made.path), 500);
    const first = await s.publish(documentId, "j1-s1", { confirm: confirmAll });
    assert.deepEqual(results(first), [["ru", "created"], ["fr", "failed", "server"], ["en", "created"]]);
    assert.match(s.wp.site("fr").posts[0]!.title, /^From ru: /);
    const cell = (await s.overview(documentId)).blocks[0].languages.fr;
    assert.deepEqual([cell.state, cell.action, cell.article.provisional], ["ready", "create", true]);
    assert.deepEqual((await s.overview(documentId)).counts, { blocks: 2, published: 1 });
    // Reprise : le même brouillon est mis à jour.
    assert.deepEqual(results(await s.publish(documentId, "j1-s1", { confirm: confirmAll })), [["ru", "unchanged"], ["fr", "created"], ["en", "unchanged"]]);
    assert.equal(s.wp.site("fr").posts.length, 1);
    assert.deepEqual([s.wp.site("fr").posts[0]!.title, s.wp.site("fr").posts[0]!.date], ["Prikaz n° 1", "1928-10-04T12:00:00"]);
    assert.equal(s.wp.calls.filter((made) => made.path.endsWith("/create-translation")).length, 2, "une liaison par langue, pas une de plus");
  });

  test("arrêt du service pendant une publication : reprise sans doublon", async () => {
    const s = await start();
    const { documentId } = await s.submit([1, 2]);
    await s.translate(documentId, "j1-s1");
    assert.equal((await s.req("POST", `/documents/${documentId}/blocks/j1-s1/publish`, { destinationId: s.destinationId, confirm: confirmAll })).status, 202);
    // La demande est prise, le russe part, puis le service « s'arrête » avant la suite.
    const task = s.store.queue.claimPublication()!;
    const controller = new AbortController();
    s.wp.failNext((made) => made.path.endsWith("/create-translation"), 500);
    const ran = createPublishing({ store: s.store, profiles, masterKey: MASTER, allowLoopbackHttp: true });
    await ran.run(task, controller.signal);
    assert.equal(s.wp.site("ru").posts.length, 1);
    s.store.queue.recover();
    await s.runner.drain();
    const view = await s.overview(documentId);
    assert.deepEqual(results(view.blocks[0].job.outcomes), [["ru", "unchanged"], ["fr", "created"], ["en", "unchanged"]]);
    assert.deepEqual([s.wp.site("ru").posts.length, s.wp.site("fr").posts.length, s.wp.site("en").posts.length], [1, 1, 1]);
  });

  test("module de langues absent : les articles sont créés, la liaison est signalée comme à faire", async () => {
    const s = await start({ wp: { languageSwitcher: false } });
    const { documentId } = await s.submit([1, 2]);
    await s.translate(documentId, "j1-s1", ["fr"]);
    const outcomes = await s.publish(documentId, "j1-s1", { languages: ["ru", "fr"], confirm: confirmAll });
    assert.deepEqual(results(outcomes), [["ru", "created"], ["fr", "created"]]);
    assert.deepEqual([outcomes[0].unlinked, outcomes[1].unlinked], [undefined, true]);
    assert.deepEqual([s.wp.site("fr").posts[0]!.title, s.wp.site("fr").posts[0]!.status], ["Prikaz n° 1", "draft"]);
    assert.equal((await s.overview(documentId)).blocks[0].languages.fr.article.linked, false);
  });

  test("annuler une demande en attente ; une demande à la fois par bloc", async () => {
    const s = await start();
    const { documentId } = await s.submit([1, 2]);
    s.store.setPaused(true);
    const path = `/documents/${documentId}/blocks/j1-s1/publish`;
    assert.equal((await s.req("POST", path, { destinationId: s.destinationId, languages: ["ru"], confirm: confirmAll })).status, 202);
    assert.deepEqual((await s.req("POST", path, { destinationId: s.destinationId, languages: ["ru"], confirm: confirmAll })).body.error.code, "conflict");
    assert.equal((await s.overview(documentId)).blocks[0].job.state, "pending");
    assert.equal((await s.req("POST", `${path}/cancel`)).status, 200);
    assert.equal((await s.req("POST", `${path}/cancel`)).status, 409);
    s.store.setPaused(false);
    await s.runner.drain();
    assert.equal(s.wp.calls.length, 0);
  });

  test("site injoignable : la demande échoue avec une cause lisible, rien n'est enregistré", async () => {
    const s = await start();
    const { documentId } = await s.submit([1, 2]);
    await s.wp.close();
    assert.equal((await s.req("POST", `/documents/${documentId}/blocks/j1-s1/publish`, { destinationId: s.destinationId, languages: ["ru"], confirm: confirmAll })).status, 202);
    await s.runner.drain();
    const view = await s.overview(documentId);
    assert.deepEqual(results(view.blocks[0].job.outcomes), [["ru", "failed", "unreachable"]]);
    assert.equal(view.blocks[0].languages.ru.article, undefined);
  });

  test("supprimer une destination : refusé tant que des articles y sont rattachés, sauf oubli demandé", async () => {
    const s = await start();
    const { documentId } = await s.submit([1, 2]);
    await s.publish(documentId, "j1-s1", { languages: ["ru"], confirm: confirmAll });
    assert.equal((await s.req("GET", "/destinations")).body.destinations[0].publications, 1);
    const refused = await s.req("DELETE", `/destinations/${s.destinationId}`);
    assert.deepEqual([refused.status, refused.body.error.code, refused.body.error.details.publications], [409, "destination_in_use", 1]);
    assert.equal((await s.req("DELETE", `/destinations/${s.destinationId}?publications=forget`)).status, 204);
    assert.equal((await s.overview(documentId)).blocks[0].languages.ru.article, undefined);
    assert.equal(s.wp.site("ru").posts.length, 1, "rien n'est supprimé sur le site");
  });

  test("changer l'adresse d'une destination : refusé tant que des articles y sont rattachés, sauf oubli demandé", async () => {
    const s = await start();
    const { documentId } = await s.submit([1, 2]);
    await s.publish(documentId, "j1-s1", { languages: ["ru"], confirm: confirmAll });
    const { name, baseUrl, account, sites } = (await s.req("GET", "/destinations")).body.destinations[0];
    const elsewhere = `${baseUrl.replace(/\/+$/, "")}/autre`;
    const refused = await s.req("PUT", `/destinations/${s.destinationId}`, { name, baseUrl: elsewhere, account, sites });
    assert.deepEqual([refused.status, refused.body.error.code, refused.body.error.details.publications], [409, "destination_in_use", 1]);
    assert.match(refused.body.error.message, /1 article\(s\).*adresse ne peut pas changer.*publications=forget/s);
    assert.equal((await s.req("GET", "/destinations")).body.destinations[0].baseUrl, baseUrl, "rien n'a changé");
    // Les autres réglages se modifient toujours : l'adresse est la même.
    assert.equal((await s.req("PUT", `/destinations/${s.destinationId}`, { name: `${name} bis`, baseUrl, account, sites })).status, 200);
    assert.equal((await s.overview(documentId)).blocks[0].languages.ru.article.postId > 0, true);
    assert.equal((await s.req("PUT", `/destinations/${s.destinationId}?publications=oui`, { name, baseUrl: elsewhere, account, sites })).status, 400);
    // Avec l'oubli demandé : les liens partent, l'adresse change, rien n'est supprimé sur le site.
    const moved = await s.req("PUT", `/destinations/${s.destinationId}?publications=forget`, { name, baseUrl: elsewhere, account, sites });
    assert.deepEqual([moved.status, moved.body.baseUrl, moved.body.publications], [200, elsewhere, 0]);
    assert.equal((await s.overview(documentId)).blocks[0].languages.ru.article, undefined);
    assert.equal(s.wp.site("ru").posts.length, 1);
  });

  test("changer l'adresse avec oubli, nom déjà pris : refusé, et les liens sont toujours là", async () => {
    const s = await start();
    const { documentId } = await s.submit([1, 2]);
    await s.publish(documentId, "j1-s1", { languages: ["ru"], confirm: confirmAll });
    const { baseUrl, account, sites } = (await s.req("GET", "/destinations")).body.destinations[0];
    assert.equal((await s.req("POST", "/destinations", { name: "Autre site fictif", baseUrl, account, sites: {} })).status, 201);
    const elsewhere = `${baseUrl.replace(/\/+$/, "")}/autre`;
    const refused = await s.req("PUT", `/destinations/${s.destinationId}?publications=forget`, { name: "AUTRE site fictif", baseUrl: elsewhere, account, sites });
    assert.deepEqual([refused.status, refused.body.error.code], [409, "name_taken"]);
    const kept = (await s.req("GET", "/destinations")).body.destinations.find((destination: any) => destination.id === s.destinationId);
    assert.deepEqual([kept.baseUrl, kept.publications], [baseUrl, 1], "ni l'adresse ni les liens n'ont changé");
    assert.equal((await s.overview(documentId)).blocks[0].languages.ru.article.postId > 0, true);
  });
});

describe("publication d'un document", () => {
  test("tous les blocs prêts, tout ou rien par bloc, réponse détaillée", async () => {
    const s = await start();
    const { documentId, jobIds } = await s.submit([1, 2, 4, 5]);
    await s.translate(documentId, "j1-s1");
    await s.translate(documentId, "j1-s2", ["fr"]);
    const path = `/documents/${documentId}/publish`;
    const cautious = await s.req("POST", path, { destinationId: s.destinationId });
    assert.equal(cautious.status, 200, cautious.text);
    assert.deepEqual(cautious.body.queued, []);
    assert.deepEqual(cautious.body.skipped.map((item: any) => [item.blockId, [...new Set(item.reasons.map((reason: any) => reason.code))]]), [
      ["j1-s1", ["unreviewed"]], ["j1-s2", ["unreviewed", "translation_absent"]], [`j${jobIds[2]}-s1`, ["uncertain", "unreviewed", "no_date", "translation_absent"]],
    ]);
    const sent = await s.req("POST", path, { destinationId: s.destinationId, confirm: confirmAll });
    assert.equal(sent.status, 202, sent.text);
    assert.deepEqual(sent.body.queued, [{ blockId: "j1-s1", languages: ["ru", "fr", "en"] }]);
    assert.deepEqual(sent.body.skipped.map((item: any) => item.blockId), ["j1-s2", `j${jobIds[2]}-s1`]);
    await s.runner.drain();
    assert.deepEqual([s.wp.site("ru").posts.length, s.wp.site("fr").posts.length, s.wp.site("en").posts.length], [1, 1, 1]);
    // Rien de neuf à envoyer : rien n'est mis en file.
    const again = await s.req("POST", path, { destinationId: s.destinationId, confirm: confirmAll });
    assert.deepEqual([again.status, again.body.queued], [200, []]);
    assert.deepEqual(again.body.skipped.find((item: any) => item.blockId === "j1-s1").reasons, [{ code: "up_to_date" }]);
  });
});
