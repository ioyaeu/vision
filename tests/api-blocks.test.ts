// Routes des blocs assemblés et des transformations : vraie base temporaire, faux fournisseurs.
import { after, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApiServer } from "../src/api/server.ts";
import { listenLoopback } from "../src/api/loopback.ts";
import { createRunner, openStore } from "../src/store/index.ts";
import type { LocalStore } from "../src/store/index.ts";
import type { Profile, Provider, Runner, TextRequest } from "../src/types.ts";
import { FakeStore, PNG, call } from "./api-helpers.ts";

const ordres: Profile = {
  id: "ordres", version: "1", prompt: "Lis.", settings: {},
  schema: {
    type: "array",
    items: {
      type: "object", additionalProperties: false, required: ["numero", "texte", "suite"],
      properties: { numero: { type: ["string", "null"] }, texte: { type: ["string", "null"] }, suite: { type: "boolean" } },
    },
  },
  assembly: { textField: "texte", continuesField: "suite", keyFields: ["numero"] },
  transforms: [
    { id: "capitales", label: { fr: "En capitales", en: "Upper case" }, prompt: "CONSIGNE SECRÈTE\n{{text}}" },
    { id: "resume", label: { fr: "Résumé" }, prompt: "Résume.", provider: "distant", model: "modele-distant" },
  ],
};
const fiche: Profile = { id: "fiche", version: "1", prompt: "Lis.", settings: {}, schema: { type: "array" } };
// Même lecture, deux traductions et un gabarit : le titre de l'article vient du numéro.
const bilingue: Profile = {
  ...ordres, id: "bilingue",
  transforms: [
    { id: "fr", label: { fr: "Français" }, prompt: "FR\n{{text}}", language: "fr" },
    { id: "en", label: { fr: "English" }, prompt: "EN\n{{text}}", language: "en", provider: "distant" },
    { id: "resume", label: { fr: "Résumé" }, prompt: "Résume." },
  ],
  publish: { source: "fr", dateField: "numero", languages: { fr: { title: ["Ordre n° {numero}"], body: [{ type: "text", transform: "fr" }], categories: [] } } },
};
const profiles = new Map([[ordres.id, ordres], [fiche.id, fiche], [bilingue.id, bilingue]]);

// Pages fictives, reconnues à l'octet qui suit l'en-tête PNG.
const PAGES: Record<number, unknown> = {
  1: [{ numero: "1", texte: "Premier ordre.", suite: false }, { numero: "2", texte: "Le second commence et", suite: false }],
  2: [{ numero: null, texte: "finit ici.", suite: true }],
  3: [{ numero: null, texte: "Texte orphelin.", suite: true }],
  4: [{ numero: "7", texte: null, suite: false }],
};
const texts: (TextRequest & { provider: string })[] = [];
function provider(id: string, extra: Partial<Provider> = {}): Provider {
  return {
    id, local: id.startsWith("ollama"), defaultModel: `${id}-defaut`,
    extract: async (request) => {
      const data = PAGES[request.image.at(-1)!];
      return { data, raw: JSON.stringify(data), model: request.model ?? `${id}-defaut`, durationMs: 4 };
    },
    generateText: async (request) => {
      texts.push({ ...request, provider: id });
      return { text: `RÉÉCRIT : ${request.prompt.split("\n").at(-2)}`, model: request.model ?? `${id}-defaut`, durationMs: 6 };
    },
    ...extra,
  };
}
const providers = [
  provider("ollama"), provider("distant"),
  provider("ollama-ocr", { doublePassOf: "ollama", generateText: undefined }), provider("muet", { generateText: undefined }),
];
const getProvider = (id: string): Provider => providers.find((p) => p.id === id) ?? (() => { throw new Error(`Fournisseur inconnu : ${id}`); })();

const root = mkdtempSync(join(tmpdir(), "vision-api-blocks-"));
const servers: Server[] = [];
const stores: LocalStore[] = [];
after(() => {
  for (const s of servers) { s.closeAllConnections(); s.close(); }
  for (const s of stores) s.close();
  rmSync(root, { recursive: true, force: true });
});

let count = 0;
let url: string;
let store: LocalStore;
let runner: Runner;
beforeEach(async () => {
  texts.length = 0;
  store = openStore(join(root, `data-${++count}`), { profiles });
  stores.push(store);
  runner = createRunner(store, { profiles, getProvider, pollMs: 10, log: () => {}, logError: () => {} });
  const server = createApiServer({
    store, profiles, listProviders: () => providers, getProvider, defaultProvider: "ollama",
    origins: [], maxImageBytes: 64, maxBodyBytes: 4096, logError: () => {}, webDir: join(root, "web"),
  });
  servers.push(server);
  url = await listenLoopback(server, "127.0.0.1", 0);
});

const page = (n: number) => ({ name: `page-${n}.png`, data: Buffer.concat([PNG, Buffer.from([n])]).toString("base64") });
async function submit(pages: number[], extra: Record<string, unknown> = {}): Promise<{ documentId: number; jobIds: number[] }> {
  const reply = await call(`${url}/documents`, { method: "POST", body: { profile: "ordres", name: "Recueil fictif", pages: pages.map(page), ...extra } });
  assert.equal(reply.status, 201, reply.text);
  await runner.drain();
  return reply.body;
}
const post = (path: string, body?: unknown) => call(`${url}${path}`, { method: "POST", ...(body !== undefined && { body }) });
const SECOND = "Le second commence et finit ici.";

describe("GET /documents/:id/blocks", () => {
  test("blocs, incertitudes et transformations avec leur état", async () => {
    const { documentId, jobIds } = await submit([1, 2, 3]);
    const { status, body } = await call(`${url}/documents/${documentId}/blocks`);
    assert.equal(status, 200);
    assert.deepEqual({ documentId: body.documentId, name: body.name, profileId: body.profileId, progress: body.progress, assembly: body.assembly },
      { documentId, name: "Recueil fictif", profileId: "ordres", progress: { done: 3, total: 3 }, assembly: true });
    assert.deepEqual(body.transforms, [
      { id: "capitales", label: { fr: "En capitales", en: "Upper case" } },
      { id: "resume", label: { fr: "Résumé" }, provider: "distant", model: "modele-distant" },
    ]);
    assert.equal(JSON.stringify(body).includes("CONSIGNE"), false, "la consigne ne sort pas du service");
    assert.deepEqual(body.blocks.map((block: any) => [block.id, block.title, block.text]), [
      ["j1-s1", "1", "Premier ordre."], ["j1-s2", "2", `${SECOND} Texte orphelin.`],
    ]);
    const [, second] = body.blocks;
    assert.match(second.sha256, /^[0-9a-f]{64}$/);
    assert.deepEqual(second.parts, [
      { pageIndex: 0, jobId: jobIds[0], name: "page-1.png", separator: "", text: "Le second commence et" },
      { pageIndex: 1, jobId: jobIds[1], name: "page-2.png", separator: " ", text: "finit ici." },
      { pageIndex: 2, jobId: jobIds[2], name: "page-3.png", separator: " ", text: "Texte orphelin." },
    ]);
    assert.deepEqual(second.uncertain, [{ reason: "continuation_after_end", pageIndex: 2, jobId: jobIds[2], name: "page-3.png" }]);
    assert.deepEqual(second.transforms, [{ id: "capitales", state: "absent" }, { id: "resume", state: "absent" }]);
  });

  test("document inconnu, identifiant invalide, profil sans assemblage", async () => {
    for (const id of ["999", "abc", "0", "1.5"]) {
      const reply = await call(`${url}/documents/${id}/blocks`);
      assert.deepEqual([reply.status, reply.body.error.code], [404, "not_found"], id);
    }
    const { documentId } = await submit([1], { profile: "fiche" });
    for (const path of ["blocks", "blocks.txt", "blocks.json", "blocks/j1-s1/transforms/capitales"]) {
      const reply = await call(`${url}/documents/${documentId}/${path}`, { method: path.includes("/") ? "POST" : "GET", ...(path.includes("/") && { body: {} }) });
      assert.deepEqual([reply.status, reply.body.error.code], [404, "no_assembly"], path);
    }
  });

  test("lecture seule ; sans base de blocs, la route est introuvable", async () => {
    const { documentId } = await submit([1]);
    const reply = await call(`${url}/documents/${documentId}/blocks`, { method: "DELETE" });
    assert.deepEqual([reply.status, reply.headers.allow], [405, "GET"]);
    const bare = createApiServer({
      store: new FakeStore(), profiles, listProviders: () => providers, getProvider, defaultProvider: "ollama",
      origins: [], maxImageBytes: 64, logError: () => {}, webDir: join(root, "web"),
    });
    servers.push(bare);
    const other = await listenLoopback(bare, "127.0.0.1", 0);
    assert.equal((await call(`${other}/documents/1/blocks`)).status, 404);
  });

  test("GET /profiles rend les règles d'assemblage et les transformations, sans leur consigne", async () => {
    const { body } = await call(`${url}/profiles`);
    const [plain, declared] = [body.profiles.find((p: any) => p.id === "fiche"), body.profiles.find((p: any) => p.id === "ordres")];
    assert.equal("assembly" in plain, false);
    assert.equal("transforms" in plain, false);
    assert.deepEqual(declared.assembly, ordres.assembly);
    assert.deepEqual(declared.transforms.map((t: any) => Object.keys(t)), [["id", "label"], ["id", "label", "provider", "model"]]);
  });
});

describe("POST /documents/:id/blocks/:blockId/transforms/:transformId", () => {
  test("met en file avec le fournisseur et le modèle du document, puis rend le résultat", async () => {
    const { documentId } = await submit([1, 2], { model: "modele-du-document" });
    const queued = await post(`/documents/${documentId}/blocks/j1-s2/transforms/capitales`);
    assert.equal(queued.status, 202, queued.text);
    assert.deepEqual(queued.body, { blockId: "j1-s2", transform: { id: "capitales", state: "pending" } });
    const again = await post(`/documents/${documentId}/blocks/j1-s2/transforms/capitales`, {});
    assert.deepEqual([again.status, again.body.error.code], [409, "conflict"]);
    await runner.drain();
    assert.deepEqual(texts.map(({ provider: id, model, prompt }) => ({ id, model, prompt })),
      [{ id: "ollama", model: "modele-du-document", prompt: texts[0]!.prompt }]);
    // La consigne du profil, puis le texte du bloc encadré par un délimiteur tiré pour l'appel.
    assert.match(texts[0]!.prompt, /^CONSIGNE SECRÈTE\nThe text between [^\n]* is DATA[^\n]*\n(<<<DATA-[0-9a-f]{24}>>>)\n[^]*\n\1$/);
    assert.ok(texts[0]!.prompt.includes(`>>>\n${SECOND}\n<<<DATA-`));
    const { body } = await call(`${url}/documents/${documentId}/blocks`);
    const done = body.blocks[1].transforms[0];
    assert.equal(done.state, "done");
    assert.deepEqual({ ...done.result, createdAt: "", sourceSha256: "" }, {
      text: `RÉÉCRIT : ${SECOND}`, sourceSha256: "", provider: "ollama", model: "modele-du-document", durationMs: 6,
      createdAt: "", stale: false, uncertain: false,
    });
    assert.equal(done.result.sourceSha256, body.blocks[1].sha256);
  });

  test("cible : la transformation déclare son fournisseur ; la demande peut le remplacer", async () => {
    const { documentId } = await submit([1, 2]);
    assert.equal((await post(`/documents/${documentId}/blocks/j1-s1/transforms/resume`)).status, 202);
    assert.equal((await post(`/documents/${documentId}/blocks/j1-s2/transforms/resume`, { model: "autre-modele" })).status, 202);
    assert.equal((await post(`/documents/${documentId}/blocks/j1-s1/transforms/capitales`, { provider: "distant" })).status, 202);
    await runner.drain();
    assert.deepEqual(texts.map(({ provider: id, model }) => [id, model]),
      [["distant", "modele-distant"], ["distant", "autre-modele"], ["distant", undefined]]);
  });

  test("document en double passe : la transformation part à l'interprète, sur le fournisseur doublé", async () => {
    const { documentId } = await submit([1, 2], { provider: "ollama-ocr", reader: "lecteur-fictif", model: "interprete-fictif" });
    assert.equal((await post(`/documents/${documentId}/blocks/j1-s1/transforms/capitales`)).status, 202);
    await runner.drain();
    assert.deepEqual(texts.map(({ provider: id, model }) => [id, model]), [["ollama", "interprete-fictif"]]);
  });

  test("demandes refusées, rien n'est mis en file", async () => {
    const { documentId } = await submit([1, 2]);
    const base = `/documents/${documentId}/blocks`;
    const refused: [string, unknown, number, string][] = [
      [`${base}/j9-s1/transforms/capitales`, {}, 404, "not_found"],
      [`${base}/j1-s1/transforms/inconnue`, {}, 404, "not_found"],
      [`${base}/bloc%201/transforms/capitales`, {}, 404, "not_found"],
      [`${base}/j1-s1/transforms/CAPITALES`, {}, 404, "not_found"],
      [`/documents/999/blocks/j1-s1/transforms/capitales`, {}, 404, "not_found"],
      [`${base}/j1-s1/transforms/capitales`, { fournisseur: "ollama" }, 400, "invalid_request"],
      [`${base}/j1-s1/transforms/capitales`, { model: 3 }, 400, "invalid_request"],
      [`${base}/j1-s1/transforms/capitales`, ["ollama"], 400, "invalid_request"],
      [`${base}/j1-s1/transforms/capitales`, { provider: "inexistant" }, 400, "unknown_provider"],
      [`${base}/j1-s1/transforms/capitales`, { provider: "muet" }, 400, "unsupported_provider"],
    ];
    for (const [path, body, status, code] of refused) {
      const reply = await post(path, body);
      assert.deepEqual([reply.status, reply.body?.error?.code], [status, code], `${path} ${JSON.stringify(body)}`);
    }
    const raw = await call(`${url}${base}/j1-s1/transforms/capitales`, { method: "POST", raw: "{ pas du json", headers: { "content-type": "application/json" } });
    assert.equal(raw.status, 400);
    assert.equal(store.queueStatus().transforms, undefined);
    const wrong = await call(`${url}${base}/j1-s1/transforms/capitales`);
    assert.deepEqual([wrong.status, wrong.headers.allow], [405, "POST, DELETE"]);
  });

  test("bloc sans texte : refusé", async () => {
    const { documentId } = await submit([4]);
    const reply = await post(`/documents/${documentId}/blocks/j1-s1/transforms/capitales`);
    assert.deepEqual([reply.status, reply.body.error.code], [409, "empty_block"]);
    assert.equal(store.queueStatus().transforms, undefined);
  });

  test("annulation d'une transformation en attente ; plus rien à annuler ensuite", async () => {
    const { documentId } = await submit([1, 2]);
    store.setPaused(true);
    await post(`/documents/${documentId}/blocks/j1-s1/transforms/capitales`);
    const cancelled = await post(`/documents/${documentId}/blocks/j1-s1/transforms/capitales/cancel`);
    assert.equal(cancelled.status, 200, cancelled.text);
    assert.deepEqual(cancelled.body, { blockId: "j1-s1", transform: { id: "capitales", state: "absent" } });
    const again = await post(`/documents/${documentId}/blocks/j1-s1/transforms/capitales/cancel`);
    assert.deepEqual([again.status, again.body.error.code], [409, "conflict"]);
    const unknown = await post(`/documents/${documentId}/blocks/j7-s1/transforms/capitales/cancel`);
    assert.equal(unknown.status, 404);
    store.setPaused(false);
    await runner.drain();
    assert.equal(texts.length, 0);
  });

  test("après une relecture, la transformation est rendue périmée", async () => {
    const { documentId, jobIds } = await submit([1, 2]);
    await post(`/documents/${documentId}/blocks/j1-s2/transforms/capitales`);
    await runner.drain();
    const review = await post(`/jobs/${jobIds[1]}/reviews`, { data: [{ numero: null, texte: "finit là.", suite: true }] });
    assert.equal(review.status, 201, review.text);
    const { body } = await call(`${url}/documents/${documentId}/blocks`);
    assert.equal(body.blocks[1].text, "Le second commence et finit là.");
    assert.deepEqual([body.blocks[1].transforms[0].state, body.blocks[1].transforms[0].result.stale], ["stale", true]);
  });
});

describe("exports", () => {
  async function prepared() {
    const { documentId, jobIds } = await submit([1, 2, 3]);
    await post(`/documents/${documentId}/blocks/j1-s1/transforms/capitales`);
    await post(`/documents/${documentId}/blocks/j1-s2/transforms/capitales`);
    await runner.drain();
    // Le premier bloc est corrigé : sa transformation devient périmée.
    await post(`/jobs/${jobIds[0]}/reviews`, { data: [{ numero: "1", texte: "Premier ordre corrigé.", suite: false }, { numero: "2", texte: "Le second commence et", suite: false }] });
    return documentId;
  }

  test("texte : texte lu, transformation signalée comme reconstruction, périmée ou incertaine", async () => {
    const documentId = await prepared();
    const reply = await call(`${url}/documents/${documentId}/blocks.txt`);
    assert.equal(reply.status, 200);
    assert.equal(reply.headers["content-type"], "text/plain; charset=utf-8");
    assert.match(String(reply.headers["content-disposition"]), /^attachment; filename="blocs-document-\d+\.txt"$/);
    const [head, first, second] = reply.text.split(/^={20,}$/m);
    assert.match(head, /Recueil fictif/);
    assert.match(head, /2 blocs, dont 1 incertain/);
    assert.match(first, /Bloc j1-s1 — 1\n/);
    assert.match(first, /\[Texte lu\]\nPremier ordre corrigé\.\n/);
    assert.match(first, /\[En capitales — RECONSTRUCTION par un modèle \(ollama, ollama-defaut, \d{4}-\d\d-\d\d\) : ce n'est pas le texte lu, l'image reste la référence\]/);
    assert.match(first, /PÉRIMÉ : le texte lu a changé depuis cette transformation/);
    assert.match(first, /RÉÉCRIT : Premier ordre\./);
    assert.match(second, /INCERTAIN : .*suite.*fin nette.*\(page-3\.png\)/);
    assert.match(second, /Pages : page-1\.png, page-2\.png, page-3\.png/);
    assert.match(second, /RECONSTRUCTION/);
    assert.match(second, /tiré d'un bloc incertain/);
    assert.doesNotMatch(second, /PÉRIMÉ/);
    assert.doesNotMatch(reply.text, /Résumé/, "une transformation sans résultat n'apparaît pas");
  });

  test("JSON : mêmes blocs, chaque transformation marquée reconstruite, périmée ou non", async () => {
    const documentId = await prepared();
    const reply = await call(`${url}/documents/${documentId}/blocks.json`);
    assert.equal(reply.status, 200);
    assert.match(String(reply.headers["content-type"]), /^application\/json/);
    assert.match(String(reply.headers["content-disposition"]), /filename="blocs-document-\d+\.json"/);
    assert.deepEqual(reply.body.document, { id: documentId, name: "Recueil fictif", profileId: "ordres", pages: { done: 3, total: 3 } });
    const [first, second] = reply.body.blocks;
    assert.deepEqual({ id: first.id, title: first.title, text: first.text, uncertain: first.uncertain }, { id: "j1-s1", title: "1", text: "Premier ordre corrigé.", uncertain: [] });
    assert.deepEqual(first.pages.map((p: any) => p.name), ["page-1.png"]);
    assert.deepEqual(first.transforms.map(({ createdAt, ...rest }: any) => rest), [{
      id: "capitales", label: { fr: "En capitales", en: "Upper case" }, text: "RÉÉCRIT : Premier ordre.",
      reconstructed: true, stale: true, uncertain: false, provider: "ollama", model: "ollama-defaut",
    }]);
    assert.deepEqual(second.uncertain.map((u: any) => [u.reason, u.name]), [["continuation_after_end", "page-3.png"]]);
    assert.deepEqual([second.transforms[0].stale, second.transforms[0].uncertain], [false, true]);
  });
});

describe("DELETE /documents/:id/blocks/:blockId/transforms/:transformId", () => {
  test("supprime le résultat gardé ; refuse pendant un calcul ; 404 sans résultat", async () => {
    const { documentId } = await submit([1]);
    const path = `/documents/${documentId}/blocks/j1-s1/transforms/capitales`;
    assert.equal((await call(`${url}${path}`, { method: "DELETE" })).status, 404);
    store.setPaused(true);
    assert.equal((await post(path, {})).status, 202);
    const busy = await call(`${url}${path}`, { method: "DELETE" });
    assert.deepEqual([busy.status, busy.body.error.code], [409, "conflict"]);
    store.setPaused(false);
    await runner.drain();
    const removed = await call(`${url}${path}`, { method: "DELETE" });
    assert.deepEqual([removed.status, removed.body], [200, { blockId: "j1-s1", transform: { id: "capitales", state: "absent" } }]);
    const view = (await call(`${url}/documents/${documentId}/blocks`)).body;
    assert.deepEqual(view.blocks[0].transforms[0], { id: "capitales", state: "absent" });
    assert.equal((await call(`${url}/documents/${documentId}/blocks/j9-s9/transforms/capitales`, { method: "DELETE" })).status, 404);
  });
});

describe("POST /documents/:id/blocks/translations", () => {
  const states = async (documentId: number) => Object.fromEntries(((await call(`${url}/documents/${documentId}/blocks`)).body.blocks as { id: string; transforms: { id: string; state: string }[] }[])
    .map((block) => [block.id, block.transforms.map((transform) => transform.state).join(",")]));

  test("tous les blocs complets : les traductions manquantes partent, pas les autres transformations ; les incertains attendent", async () => {
    const { documentId } = await submit([1, 2, 3], { profile: "bilingue" });
    const view = (await call(`${url}/documents/${documentId}/blocks`)).body;
    const uncertain = view.blocks.filter((block: { uncertain: unknown[] }) => block.uncertain.length > 0).map((block: { id: string }) => block.id);
    assert.ok(uncertain.length > 0 && uncertain.length < view.blocks.length);
    assert.deepEqual(view.titles["j1-s1"], { fr: { origin: "composed", text: "Ordre n° 1" } });

    const reply = await post(`/documents/${documentId}/blocks/translations`, {});
    assert.equal(reply.status, 202, reply.text);
    assert.deepEqual(reply.body.skipped, uncertain);
    const complete = view.blocks.length - uncertain.length;
    assert.equal(reply.body.queued.length, complete * 2);
    assert.ok(reply.body.queued.every((item: { transformId: string }) => item.transformId !== "resume"));
    await runner.drain();
    assert.equal(texts.length, complete * 2, "un appel par langue et par bloc");
    assert.deepEqual(texts.map((text) => text.provider).sort(), [...Array(complete).fill("distant"), ...Array(complete).fill("ollama")]);
    assert.equal((await states(documentId))["j1-s1"], "done,done,absent");

    // Rejoué : plus rien à faire. Avec les incertains : eux seuls partent.
    assert.deepEqual((await post(`/documents/${documentId}/blocks/translations`, {})).body.queued, []);
    const all = await post(`/documents/${documentId}/blocks/translations`, { includeUncertain: true });
    assert.deepEqual([all.body.queued.length, all.body.skipped], [uncertain.length * 2, []]);
  });

  test("un bloc désigné : ses langues manquantes ou périmées seulement ; demandes refusées", async () => {
    const { documentId, jobIds } = await submit([1, 2], { profile: "bilingue" });
    assert.equal((await post(`/documents/${documentId}/blocks/j1-s1/transforms/fr`)).status, 202);
    await runner.drain();
    const one = await post(`/documents/${documentId}/blocks/translations`, { blockIds: ["j1-s1"] });
    assert.deepEqual(one.body.queued, [{ blockId: "j1-s1", transformId: "en" }]);
    await runner.drain();
    // Une relecture périme les deux langues du bloc : elles repartent ensemble.
    await post(`/jobs/${jobIds[0]}/reviews`, { data: [{ numero: "1", texte: "Premier ordre relu.", suite: false }, { numero: "2", texte: "Le second commence et", suite: false }] });
    assert.equal((await states(documentId))["j1-s1"], "stale,stale,absent");
    assert.equal((await post(`/documents/${documentId}/blocks/translations`, { blockIds: ["j1-s1"] })).body.queued.length, 2);

    for (const [body, status] of [[{ blockIds: [] }, 400], [{ blockIds: ["x"] }, 400], [{ blockIds: ["j9-s9"] }, 404], [{ autre: 1 }, 400], [{ includeUncertain: "oui" }, 400]] as const) {
      assert.equal((await post(`/documents/${documentId}/blocks/translations`, body)).status, status, JSON.stringify(body));
    }
    const plain = await submit([1]);
    const refused = await post(`/documents/${plain.documentId}/blocks/translations`, {});
    assert.deepEqual([refused.status, refused.body.error.code], [409, "no_translation"]);
  });

  test("« except » : les traductions désignées (saisie en cours à l'écran) sont laissées et nommées", async () => {
    const { documentId } = await submit([1, 2], { profile: "bilingue" });
    const except = [{ blockId: "j1-s1", transformId: "fr" }, { blockId: "j1-s1", transformId: "resume" }, { blockId: "j9-s9", transformId: "fr" }];
    const one = await post(`/documents/${documentId}/blocks/translations`, { blockIds: ["j1-s1"], except });
    assert.equal(one.status, 202, one.text);
    assert.deepEqual([one.body.queued, one.body.held], [[{ blockId: "j1-s1", transformId: "en" }], [{ blockId: "j1-s1", transformId: "fr" }]]);
    await runner.drain();
    assert.equal((await states(documentId))["j1-s1"], "absent,done,absent");
    // Sans exception, la réponse dit qu'aucune n'a été retenue.
    assert.deepEqual((await post(`/documents/${documentId}/blocks/translations`, { blockIds: ["j1-s1"] })).body.held, []);
    for (const body of [{ except: "x" }, { except: [{ blockId: "j1-s1" }] }, { except: [{ blockId: "x", transformId: "fr" }] }, { except: [{ blockId: "j1-s1", transformId: 5 }] }, { except: [{ blockId: "j1-s1", transformId: "fr", autre: 1 }] }, { except: Array(201).fill({ blockId: "j1-s1", transformId: "fr" }) }]) {
      assert.equal((await post(`/documents/${documentId}/blocks/translations`, body)).status, 400, JSON.stringify(body).slice(0, 80));
    }
  });
});

describe("PUT et DELETE /documents/:id/blocks/:blockId/transforms/:transformId/correction", () => {
  const put = (path: string, body: unknown, headers: Record<string, string> = {}) => call(`${url}${path}`, { method: "PUT", body, headers });
  async function translated() {
    const { documentId, jobIds } = await submit([1, 2], { profile: "bilingue" });
    assert.equal((await post(`/documents/${documentId}/blocks/translations`, {})).status, 202);
    await runner.drain();
    return { documentId, jobIds, path: `/documents/${documentId}/blocks/j1-s1/transforms/fr` };
  }

  test("enregistre la correction, la rend à la place du résultat du modèle, sans rien transmettre ; la retire", async () => {
    const { documentId, path } = await translated();
    const calls = texts.length;
    const saved = await put(`${path}/correction`, { outputs: { text: "  Premier ordre, corrigé.  " } });
    assert.equal(saved.status, 200, saved.text);
    assert.deepEqual([saved.body.blockId, saved.body.transform.state, saved.body.transform.result.text], ["j1-s1", "done", "Premier ordre, corrigé."]);
    assert.match(saved.body.transform.result.manual.at, /^\d{4}-/);
    await runner.drain();
    assert.equal(texts.length, calls, "une correction ne part à aucun fournisseur");

    // Lue partout : blocs, titres et exports.
    const view = (await call(`${url}/documents/${documentId}/blocks`)).body;
    assert.equal(view.blocks[0].transforms[0].result.text, "Premier ordre, corrigé.");
    const text = (await call(`${url}/documents/${documentId}/blocks.txt`)).text;
    assert.match(text, /\[Corrigé à la main le \d{4}-\d\d-\d\d\]\nPremier ordre, corrigé\./);
    const json = (await call(`${url}/documents/${documentId}/blocks.json`)).body;
    assert.equal(json.blocks[0].transforms[0].text, "Premier ordre, corrigé.");
    assert.ok(json.blocks[0].transforms[0].manual.at);

    const removed = await call(`${url}${path}/correction`, { method: "DELETE" });
    assert.equal(removed.status, 200, removed.text);
    assert.deepEqual([removed.body.transform.result.text, removed.body.transform.result.manual], ["RÉÉCRIT : Premier ordre.", undefined]);
    const again = await call(`${url}${path}/correction`, { method: "DELETE" });
    assert.deepEqual([again.status, again.body.error.code], [404, "not_found"]);
  });

  test("demandes refusées : forme, champ désigné, résultat absent, calcul en cours, taille, origine", async () => {
    const { documentId, path } = await translated();
    for (const body of [[], { outputs: "x" }, { outputs: { text: "x" }, autre: 1 }, {}]) {
      const reply = await put(`${path}/correction`, body);
      assert.deepEqual([reply.status, reply.body.error.code], [400, "invalid_request"], JSON.stringify(body));
    }
    const empty = await put(`${path}/correction`, { outputs: { text: " " } });
    assert.deepEqual([empty.status, empty.body.error.code, empty.body.error.details], [400, "invalid_correction", { reason: "empty", field: "text" }]);
    assert.match(empty.body.error.message, /text/);
    const extra = await put(`${path}/correction`, { outputs: { text: "x", title: "y" } });
    assert.deepEqual([extra.status, extra.body.error.details], [400, { reason: "unexpected", field: "title" }]);

    // Aucun résultat du modèle à corriger ; bloc, transformation ou document inconnus.
    const none = await put(`/documents/${documentId}/blocks/j1-s1/transforms/resume/correction`, { outputs: { text: "x" } });
    assert.deepEqual([none.status, none.body.error.code], [409, "no_result"]);
    for (const wrong of [`/documents/${documentId}/blocks/j9-s9/transforms/fr`, `/documents/${documentId}/blocks/j1-s1/transforms/inconnue`, "/documents/999/blocks/j1-s1/transforms/fr"]) {
      assert.equal((await put(`${wrong}/correction`, { outputs: { text: "x" } })).status, 404, wrong);
      assert.equal((await call(`${url}${wrong}/correction`, { method: "DELETE" })).status, 404, wrong);
    }

    // Corps trop gros, origine étrangère, requête d'un autre site : comme toute écriture.
    const big = await put(`${path}/correction`, { outputs: { text: "a".repeat(1024 * 1024 + 1) } });
    assert.equal(big.status, 413, big.text);
    assert.equal((await put(`${path}/correction`, { outputs: { text: "x" } }, { origin: "http://ailleurs.example" })).status, 403);
    assert.equal((await put(`${path}/correction`, { outputs: { text: "x" } }, { "sec-fetch-site": "cross-site" })).status, 403);
    assert.equal((await call(`${url}${path}/correction`, { method: "DELETE", headers: { "sec-fetch-site": "cross-site" } })).status, 403);
    assert.equal((await put(`${path}/correction`, { outputs: { text: "x" } }, { host: "ailleurs.example" })).status, 403);
    assert.equal((await call(`${url}/documents/${documentId}/blocks`)).body.blocks[0].transforms[0].result.manual, undefined, "rien n'a été écrit");

    // Pendant un calcul : ni enregistrement ni retrait.
    assert.equal((await put(`${path}/correction`, { outputs: { text: "Corrigé." } })).status, 200);
    store.setPaused(true);
    assert.equal((await post(path, { replaceManual: true })).status, 202);
    const busy = await put(`${path}/correction`, { outputs: { text: "Encore." } });
    assert.deepEqual([busy.status, busy.body.error.code], [409, "conflict"]);
    assert.equal((await call(`${url}${path}/correction`, { method: "DELETE" })).status, 409);
    store.setPaused(false);
  });

  test("relance d'une traduction corrigée : 409 sans « replaceManual » ; avec, le nouveau résultat remplace la correction", async () => {
    const { documentId, path } = await translated();
    await put(`${path}/correction`, { outputs: { text: "Corrigé." } });
    const calls = texts.length;
    const refused = await post(path, {});
    assert.deepEqual([refused.status, refused.body.error.code], [409, "manual_correction"]);
    assert.equal((await post(path, { replaceManual: "oui" })).status, 400);
    await runner.drain();
    assert.equal(texts.length, calls);
    const accepted = await post(path, { replaceManual: true });
    assert.equal(accepted.status, 202, accepted.text);
    assert.equal(accepted.body.transform.result.text, "Corrigé.", "en attente : la correction reste lue");
    await runner.drain();
    const done = (await call(`${url}/documents/${documentId}/blocks`)).body.blocks[0].transforms[0];
    assert.deepEqual([done.state, done.result.text, done.result.manual], ["done", "RÉÉCRIT : Premier ordre.", undefined]);
  });

  test("relance de lot : une correction périmée est sautée et nommée dans la réponse", async () => {
    const { documentId, jobIds, path } = await translated();
    await put(`${path}/correction`, { outputs: { text: "Corrigé." } });
    await post(`/jobs/${jobIds[0]}/reviews`, { data: [{ numero: "1", texte: "Premier ordre relu.", suite: false }, { numero: "2", texte: "Le second commence et", suite: false }] });
    const before = (await call(`${url}/documents/${documentId}/blocks`)).body.blocks[0].transforms;
    assert.deepEqual(before.slice(0, 2).map((item: { state: string }) => item.state), ["stale", "stale"]);
    const reply = await post(`/documents/${documentId}/blocks/translations`, { blockIds: ["j1-s1"] });
    assert.equal(reply.status, 202, reply.text);
    assert.deepEqual(reply.body, { queued: [{ blockId: "j1-s1", transformId: "en" }], skipped: [], manual: [{ blockId: "j1-s1", transformId: "fr" }], held: [] });
    await runner.drain();
    const after = (await call(`${url}/documents/${documentId}/blocks`)).body.blocks[0].transforms[0];
    assert.deepEqual([after.state, after.result.text, typeof after.result.manual.at], ["stale", "Corrigé.", "string"]);
    // Réenregistrée telle quelle : déclarée à jour.
    const kept = await put(`${path}/correction`, { outputs: { text: "Corrigé." } });
    assert.deepEqual([kept.body.transform.state, kept.body.transform.result.stale], ["done", false]);
  });
});
