// Banc d'essai de la publication (aucun test ici) : vraie base temporaire, faux fournisseur, faux site
// WordPress local (aucun appel vers un vrai site). Données et identifiants fictifs.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after } from "node:test";
import { listenLoopback } from "../src/api/loopback.ts";
import { createApiServer } from "../src/api/server.ts";
import { createPublishing } from "../src/publishing/service.ts";
import type { Publishing } from "../src/publishing/service.ts";
import { createRunner, openStore } from "../src/store/index.ts";
import type { LocalStore } from "../src/store/index.ts";
import type { Profile, Provider, PublishTemplate, Runner } from "../src/types.ts";
import { PNG, call } from "./api-helpers.ts";
import type { Reply } from "./api-helpers.ts";
import { fakeWordPress } from "./wordpress-fake.ts";
import type { FakeWordPress } from "./wordpress-fake.ts";

export const TOKEN = "JETON fictif 4Tq9 ZmW2 xK7b";
export const MASTER = Buffer.alloc(32, 7);

const body = (transform: string | null) => [
  { type: "text" as const, field: "ancien" }, { type: "separator" as const },
  ...(transform === null ? [{ type: "heading" as const, templates: ["Приказ {numero}", "{titre}"] }, { type: "text" as const, field: "texte" }]
    : [{ type: "heading" as const, sameAsTitle: true as const }, { type: "text" as const, transform }]),
];
export const TEMPLATE: PublishTemplate = {
  source: "ru", dateField: "date", numberField: "numero",
  languages: {
    ru: { title: ["Приказъ {numero}.", "{titre}"], body: body(null), categories: [{ name: "Приказы" }] },
    fr: { title: ["Prikaz n° {numero|number}"], body: body("fr"), categories: [{ name: "Prikazy" }] },
    en: { title: ["Prikaz No. {numero|number}"], body: body("en"), categories: [{ name: "Prikazy" }] },
  },
};
export const ordres: Profile = {
  id: "ordres", version: "1", prompt: "Lis.", settings: {},
  schema: {
    type: "array",
    items: {
      type: "object", additionalProperties: false, required: ["numero", "titre", "date", "texte", "ancien", "suite"],
      properties: {
        numero: { type: ["string", "null"] }, titre: { type: ["string", "null"] }, date: { type: ["string", "null"] },
        texte: { type: "string" }, ancien: { type: ["string", "null"] }, suite: { type: "boolean" },
      },
    },
  },
  assembly: { textField: "texte", continuesField: "suite", keyFields: ["numero", "date"], headingFields: ["numero"], extraKeyFields: ["titre"], extraTextFields: ["ancien"], blockLabel: { fr: { one: "ordre", other: "ordres" } } },
  transforms: [
    { id: "fr", label: { fr: "Français" }, prompt: "Traduis en français.\n{{text}}" },
    { id: "en", label: { fr: "Anglais" }, prompt: "Traduis en anglais.\n{{text}}" },
  ],
  publish: TEMPLATE,
};
export const SITES = { ru: { path: "/ru", blogId: 2 }, fr: { path: "", blogId: 1 }, en: { path: "/en", blogId: 3 } };
export const fiche: Profile = { id: "fiche", version: "1", prompt: "Lis.", settings: {}, schema: { type: "array" } };
export const profiles = new Map([[ordres.id, ordres], [fiche.id, fiche]]);

const segment = (numero: string | null, texte: string, extra: Record<string, unknown> = {}) =>
  ({ numero, titre: null, date: null, texte, ancien: `${texte} (ъ)`, suite: false, ...extra });
// Pages fictives, reconnues à l'octet qui suit l'en-tête PNG.
export const PAGES: Record<number, unknown> = {
  1: [segment("№ 1", "Первый приказ.", { date: "04/10/1928" }), segment("№ 2", "Второй приказ начат и")],
  2: [segment(null, "окончен здесь.", { suite: true, date: "05/10/1928" })],
  3: [segment("№ 3", "Третий [fusion_code]x[/fusion_code] <b>приказ</b> & конец.", { date: "06/10/1928" })],
  4: [segment("№ 4", "Без даты.")],
  5: [segment(null, "Сирота.", { suite: true })],
  6: [segment("№ 7а", "Седьмой-а приказ.", { date: "07/10/1928" })],
  7: [segment(null, "Письмо о слете.", { titre: "О 2-мъ слетѣ", date: "08/10/1928" })],
  8: [segment(null, "Texte de l'avis.", { titre: "L'ordre & l'[avis] <b>", date: "09/10/1928" })],
  9: [segment("№ 9", "https://exemple.test/video\n  http://exemple.test/seule  \nVoir https://exemple.test/fin", { date: "10/10/1928" })],
};
export const provider: Provider = {
  id: "faux", local: true, defaultModel: "faux-modele",
  extract: async (request) => {
    const data = PAGES[request.image.at(-1)!];
    return { data, raw: JSON.stringify(data), model: "faux-modele", durationMs: 1 };
  },
  generateText: async (request) => {
    const language = request.prompt.includes("français") ? "fr" : "en";
    const source = request.prompt.split("\n").at(-2) ?? "";
    return { text: `[${language}] ${source}`, model: "faux-modele", durationMs: 1 };
  },
};
export const getProvider = (id: string): Provider => {
  if (id !== provider.id) throw new Error(`Fournisseur inconnu : ${id}`);
  return provider;
};

export const root = mkdtempSync(join(tmpdir(), "vision-api-publication-"));
export const cleanups: (() => Promise<unknown> | unknown)[] = [];
after(async () => {
  for (const cleanup of cleanups.reverse()) await cleanup();
  rmSync(root, { recursive: true, force: true });
});

export interface Started {
  url: string; dataDir: string; store: LocalStore; runner: Runner; wp: FakeWordPress; publishing: Publishing; logs: string[]; replies: Reply[]; destinationId: number;
  req(method: string, path: string, body?: unknown): Promise<Reply>;
  submit(pages: number[], profile?: string): Promise<{ documentId: number; jobIds: number[] }>;
  translate(documentId: number, blockId: string, languages?: string[]): Promise<void>;
  publish(documentId: number, blockId: string, extra?: Record<string, unknown>): Promise<any[]>;
  overview(documentId: number): Promise<any>;
}
let count = 0;
/** Dossier de données neuf, sous le dossier temporaire de ce fichier de tests. */
export const freshDataDir = (): string => join(root, `data-${++count}`);
export async function start(options: { wp?: Parameters<typeof fakeWordPress>[0]; destination?: boolean; categories?: boolean; sites?: Record<string, { path: string; blogId: number }>; discoveryTimeoutMs?: number } = {}): Promise<Started> {
  const wp = await fakeWordPress({ token: TOKEN, ...options.wp });
  const dataDir = freshDataDir();
  const store = openStore(dataDir, { profiles });
  const logs: string[] = [];
  const replies: Reply[] = [];
  const publishing = createPublishing({
    store, profiles, masterKey: MASTER, allowLoopbackHttp: true, timeoutMs: 2000,
    ...(options.discoveryTimeoutMs !== undefined && { discoveryTimeoutMs: options.discoveryTimeoutMs }),
  });
  const runner = createRunner(store, {
    profiles, getProvider, pollMs: 10, log: (message) => logs.push(message), logError: (message) => logs.push(message), publish: publishing.run,
  });
  const server: Server = createApiServer({
    store, profiles, listProviders: () => [provider], getProvider, defaultProvider: "faux", origins: [], maxImageBytes: 64, maxBodyBytes: 65536,
    logError: (message) => logs.push(message), webDir: join(root, "web"), publishing,
  });
  const url = await listenLoopback(server, "127.0.0.1", 0);
  cleanups.push(async () => {
    await runner.stop();
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    try { store.close(); } catch { /* déjà fermée par le test */ }
    await wp.close();
  });
  const req = async (method: string, path: string, payload?: unknown) => {
    const reply = await call(`${url}${path}`, { method, ...(payload !== undefined && { body: payload }) });
    replies.push(reply);
    return reply;
  };
  let destinationId = 0;
  if (options.destination !== false) {
    const created = await req("POST", "/destinations", {
      name: "Site fictif", baseUrl: wp.url, account: "scribe", sites: options.sites ?? SITES,
    });
    assert.equal(created.status, 201, created.text);
    destinationId = created.body.id;
    assert.equal((await req("PUT", `/destinations/${destinationId}/token`, { token: TOKEN })).status, 200);
  }
  if (options.categories !== false) {
    wp.category("ru", "Приказы");
    wp.category("fr", "Prikazy");
    wp.category("en", "Prikazy");
  }
  const page = (n: number) => ({ name: `page-${n}.png`, data: Buffer.concat([PNG, Buffer.from([n])]).toString("base64") });
  const started: Started = {
    url, dataDir, store, runner, wp, publishing, logs, replies, destinationId, req,
    async submit(pages, profile = "ordres") {
      const reply = await req("POST", "/documents", { profile, name: "Recueil fictif", pages: pages.map(page) });
      assert.equal(reply.status, 201, reply.text);
      await runner.drain();
      return reply.body;
    },
    async translate(documentId, blockId, languages = ["fr", "en"]) {
      for (const language of languages) assert.equal((await req("POST", `/documents/${documentId}/blocks/${blockId}/transforms/${language}`, {})).status, 202);
      await runner.drain();
    },
    async publish(documentId, blockId, extra = {}) {
      const reply = await req("POST", `/documents/${documentId}/blocks/${blockId}/publish`, { destinationId, ...extra });
      assert.equal(reply.status, 202, reply.text);
      await runner.drain();
      const block = (await started.overview(documentId)).blocks.find((candidate: any) => candidate.id === blockId);
      assert.equal(block.job.state, "done", JSON.stringify(block.job));
      return block.job.outcomes;
    },
    async overview(documentId) {
      const reply = await req("GET", `/documents/${documentId}/publication`);
      assert.equal(reply.status, 200, reply.text);
      return reply.body;
    },
  };
  return started;
}
export const results = (outcomes: any[]) => outcomes.map((outcome) => [outcome.language, outcome.result, ...(outcome.reason ? [outcome.reason] : [])]);
export const confirmAll = { uncertain: true, unreviewed: true };
export const writes = (wp: FakeWordPress) => wp.calls.filter((made) => made.method === "POST");

