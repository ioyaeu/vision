// Routes du glossaire d'un profil : lecture du glossaire effectif, écriture et suppression d'une entrée
// locale, conséquence annoncée, essai de reconnaissance, export. Vraie base temporaire, données fictives.
import { after, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApiServer } from "../src/api/server.ts";
import { listenLoopback } from "../src/api/loopback.ts";
import { glossaryErrors } from "../src/profiles/glossary.ts";
import { openStore } from "../src/store/index.ts";
import type { LocalStore } from "../src/store/index.ts";
import type { GlossaryEntry, Profile } from "../src/types.ts";
import { FakeStore, call, getProvider, listProviders } from "./api-helpers.ts";

const GLOSSARY: GlossaryEntry[] = [
  { source: "инструктор", variants: ["инструктар"], targets: { fr: "instructeur", en: "instructor" } },
  { source: "палатка", targets: { fr: "tente", en: "tent" }, note: "au camp" },
];
const ordres: Profile = {
  id: "ordres", version: "1", prompt: "Lis.", settings: {},
  schema: { type: "array", items: { type: "object", properties: { n: { type: ["string", "null"] }, t: { type: "string" }, s: { type: "boolean" } } } },
  assembly: { textField: "t", continuesField: "s", keyFields: ["n"] },
  transforms: [
    { id: "fr", label: { fr: "Français" }, prompt: "CONSIGNE SECRÈTE\n{{text}}", glossary: true, language: "fr" },
    { id: "en", label: { fr: "Anglais" }, prompt: "Translate.\n{{text}}", glossary: true, language: "en" },
  ],
  glossary: GLOSSARY,
};
const fiche: Profile = { id: "fiche", version: "1", prompt: "Lis.", settings: {}, schema: { type: "object" } };
const profiles = new Map([[ordres.id, ordres], [fiche.id, fiche]]);

const root = mkdtempSync(join(tmpdir(), "vision-api-glossaire-"));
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
async function serve(served: LocalStore | FakeStore) {
  const server = createApiServer({
    store: served, profiles, listProviders, getProvider, defaultProvider: "ollama",
    origins: ["http://localhost:5173"], maxImageBytes: 64, maxBodyBytes: 4096, logError: () => {}, webDir: join(root, "web"),
  });
  servers.push(server);
  return listenLoopback(server, "127.0.0.1", 0);
}
beforeEach(async () => {
  store = openStore(join(root, `data-${++count}`), { profiles });
  stores.push(store);
  url = await serve(store);
});

const BASE = "/profiles/ordres/glossary";
const send = (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) => call(`${url}${path}`, { method, headers, ...(body !== undefined && { body }) });
const save = (entry: unknown, extra: Record<string, unknown> = {}) => send("PUT", `${BASE}/entries`, { action: "save", entry, ...extra });

/** Un document dont l'unique bloc porte ce texte, traduit en français et en anglais. */
function translated(text: string): number {
  const { documentId } = store.submit({ profileId: "ordres", profileVersion: "1", provider: "faux", author: "essai", pages: [{ name: "a.png", bytes: Buffer.from(text), mime: "image/png" }] });
  const page = store.queue.claim()!;
  store.queue.complete(page.attemptId, { data: [{ n: "1", t: text, s: false }], raw: "[]", provider: "faux", model: "m", profileId: "ordres", profileVersion: "1", durationMs: 1 });
  for (const id of ["fr", "en"]) {
    store.blocks.request(documentId, store.blocks.list(documentId)!.blocks[0]!.id, id, { provider: "faux" });
    const task = store.queue.claimTransform()!;
    store.queue.completeTransform(task.id, { text: `résultat ${id}`, provider: "faux", model: "m", durationMs: 1, sourceSha256: task.sourceSha256, uncertain: false });
  }
  return documentId;
}

describe("GET /profiles/:id/glossary", () => {
  test("glossaire effectif : entrées, origine, langues ; la consigne ne sort pas ; profil inconnu : 404", async () => {
    const { status, body, text } = await call(`${url}${BASE}`);
    assert.equal(status, 200);
    assert.deepEqual(body, {
      profileId: "ordres", languages: ["fr", "en"], conflicts: [],
      entries: GLOSSARY.map((entry) => ({ ...entry, origin: "profile", overridden: false, profile: entry })),
    });
    assert.equal(text.includes("CONSIGNE"), false);
    assert.deepEqual((await call(`${url}/profiles/fiche/glossary`)).body, { profileId: "fiche", languages: [], entries: [], conflicts: [] });
    for (const id of ["inconnu", "__proto__", "..%2Fordres"]) assert.equal((await call(`${url}/profiles/${id}/glossary`)).status, 404, id);
    assert.equal((await send("POST", BASE, {})).status, 405);
  });

  test("sans base locale (autre magasin) : la route répond 404", async () => {
    const other = await serve(new FakeStore());
    assert.equal((await call(`${other}${BASE}`)).status, 404);
  });
});

describe("écriture d'une entrée locale", () => {
  test("ajouter, modifier, désactiver, réactiver, supprimer : chaque réponse rend le glossaire à jour", async () => {
    const added = await save({ source: "поход", variants: ["походъ"], targets: { fr: "sortie" }, note: "marche" });
    assert.equal(added.status, 200, added.text);
    assert.deepEqual(added.body.entries.at(-1), { source: "поход", variants: ["походъ"], targets: { fr: "sortie" }, note: "marche", origin: "local", overridden: true });

    const modified = await save({ source: "палатка", targets: { fr: "abri", en: "tent" } }, { replaces: "палатка" });
    assert.deepEqual(modified.body.entries[1], { source: "палатка", targets: { fr: "abri", en: "tent" }, origin: "modified", overridden: true, profile: GLOSSARY[1] });

    const disabled = await send("PUT", `${BASE}/entries`, { action: "disable", source: "инструктор" });
    assert.deepEqual(disabled.body.entries.map((entry: any) => entry.origin), ["disabled", "modified", "local"]);
    assert.deepEqual(store.glossary.effective("ordres").map((entry) => entry.source), ["палатка", "поход"]);
    const enabled = await send("PUT", `${BASE}/entries`, { action: "enable", source: "инструктор" });
    assert.deepEqual(enabled.body.entries.map((entry: any) => entry.origin), ["profile", "modified", "local"]);

    const renamed = await save({ source: "вылазка", targets: { fr: "sortie" } }, { replaces: "поход" });
    assert.deepEqual(renamed.body.entries.map((entry: any) => entry.source), ["инструктор", "палатка", "вылазка"]);

    // Supprimer l'entrée locale : la valeur du profil revient ; le terme voyage dans l'adresse, encodé.
    const back = await send("DELETE", `${BASE}/entries?source=${encodeURIComponent("палатка")}`);
    assert.equal(back.status, 200, back.text);
    assert.deepEqual(back.body.entries[1], { ...GLOSSARY[1], origin: "profile", overridden: false, profile: GLOSSARY[1] });
    assert.equal((await send("DELETE", `${BASE}/entries?source=${encodeURIComponent("вылазка")}`)).status, 200);
    assert.deepEqual(store.glossary.effective("ordres"), GLOSSARY);
  });

  test("refus : 422 avec le champ désigné ; 404 pour une entrée ou un profil inconnus ; rien n'est écrit", async () => {
    const refused = await save({ source: "поход", variants: ["ok", "{{glossary}}"], targets: { fr: "a\nb", en: "hike" }, note: "x".repeat(201) });
    assert.equal(refused.status, 422);
    assert.equal(refused.body.error.code, "invalid_glossary_entry");
    assert.deepEqual(refused.body.error.details.map((issue: any) => issue.field), ["variants/1", "targets/fr", "note"]);
    for (const issue of refused.body.error.details) assert.equal(typeof issue.message, "string");

    const taken = await save({ source: "Инструктар", targets: { fr: "guide" } });
    assert.deepEqual([taken.status, taken.body.error.details[0].field], [422, "source"]);
    assert.match(taken.body.error.details[0].message, /« инструктор »/);

    const bodies: unknown[] = [
      [], "texte", {}, { action: "autre" }, { action: "save" }, { action: "save", entry: "x" }, { action: "save", entry: { source: "а", targets: {} }, replaces: 5 },
      { action: "save", entry: { source: "а", targets: {} }, replaces: "б".repeat(201) }, { action: "disable" }, { action: "disable", source: 5 }, { action: "disable", source: "" },
      { action: "remove", source: "палатка" }, { action: "save", entry: { source: "а", targets: {} }, autre: 1 },
    ];
    for (const body of bodies) assert.equal((await send("PUT", `${BASE}/entries`, body)).status, 400, JSON.stringify(body));
    assert.equal((await send("PUT", `${BASE}/entries`, { action: "disable", source: "inconnu" })).status, 404);
    assert.equal((await send("PUT", `${BASE}/entries`, { action: "enable", source: "палатка" })).status, 404);
    assert.equal((await send("DELETE", `${BASE}/entries?source=${encodeURIComponent("палатка")}`)).status, 404, "aucune entrée locale à supprimer");
    assert.equal((await send("DELETE", `${BASE}/entries`)).status, 400);
    assert.equal((await send("PUT", "/profiles/inconnu/glossary/entries", { action: "save", entry: { source: "а", targets: {} } })).status, 404);
    assert.deepEqual(store.glossary.effective("ordres"), GLOSSARY);
  });

  test("« Ajouter » un terme qui existe déjà : 422, champ « source » ; la modification explicite passe ; « disabled » est un booléen", async () => {
    const twice = await save({ source: "ПАЛАТКА", targets: { fr: "abri" } });
    assert.deepEqual([twice.status, twice.body.error.code, twice.body.error.details], [422, "invalid_glossary_entry", [{ field: "source", message: "ce terme existe déjà : modifiez l'entrée existante" }]]);
    const announced = await send("POST", `${BASE}/impact`, { action: "save", entry: { source: "палатка", targets: { fr: "abri" } } });
    assert.deepEqual([announced.status, announced.body.error.details[0].field], [422, "source"]);
    assert.deepEqual(store.glossary.effective("ordres"), GLOSSARY);
    const explicit = await save({ source: "палатка", targets: { fr: "abri" } }, { replaces: "палатка", disabled: true });
    assert.deepEqual([explicit.status, explicit.body.entries[1].origin], [200, "disabled"]);
    assert.equal((await save({ source: "палатка", targets: { fr: "abri" } }, { replaces: "палатка", disabled: "oui" })).status, 400);
    assert.equal((await send("PUT", `${BASE}/entries`, { action: "disable", source: "слёт", disabled: true })).status, 400);
    assert.equal((await send("DELETE", `${BASE}/entries?source=${encodeURIComponent("палатка")}`)).status, 200);
    assert.deepEqual(store.glossary.effective("ordres"), GLOSSARY);
  });

  test("mêmes contrôles que les autres écritures : autre site, origine, type et taille du corps", async () => {
    const body = { action: "save", entry: { source: "поход", targets: { fr: "sortie" } } };
    const cross = await send("PUT", `${BASE}/entries`, body, { "sec-fetch-site": "cross-site" });
    assert.deepEqual([cross.status, cross.body.error.code], [403, "forbidden_fetch_site"]);
    const origin = await send("PUT", `${BASE}/entries`, body, { origin: "http://exemple.test" });
    assert.deepEqual([origin.status, origin.body.error.code], [403, "forbidden_origin"]);
    const host = await send("PUT", `${BASE}/entries`, body, { host: "exemple.test" });
    assert.deepEqual([host.status, host.body.error.code], [403, "forbidden_host"]);
    const form = await call(`${url}${BASE}/entries`, { method: "PUT", raw: JSON.stringify(body), headers: { "content-type": "text/plain" } });
    assert.equal(form.status, 415);
    const huge = await save({ source: "поход", targets: { fr: "sortie" }, note: "x".repeat(40_000) });
    assert.deepEqual([huge.status, huge.body.error.code], [413, "body_too_large"]);
    for (const path of [`${BASE}/impact`, `${BASE}/match`]) {
      assert.equal((await send("POST", path, { text: "x", ...body }, { "sec-fetch-site": "cross-site" })).status, 403, path);
    }
    assert.equal((await send("DELETE", `${BASE}/entries?source=x`, undefined, { "sec-fetch-site": "cross-site" })).status, 403);
    assert.equal((await call(`${url}${BASE}`, { headers: { "sec-fetch-site": "cross-site" } })).status, 403);
    assert.equal((await call(`${url}${BASE}.json`, { headers: { "sec-fetch-site": "cross-site" } })).status, 403);
    assert.deepEqual(store.glossary.effective("ordres"), GLOSSARY);
    assert.equal((await send("PUT", `${BASE}/entries`, body, { origin: "http://localhost:5173" })).status, 200, "origine autorisée");
  });
});

describe("POST /profiles/:id/glossary/impact", () => {
  test("dit combien de traductions à jour périmeraient, sans rien écrire ni relancer", async () => {
    const documentId = translated("Инструктарам поставить палатки.");
    translated("Сбор в полдень.");
    const change = { action: "save", entry: { source: "палатка", targets: { fr: "abri", en: "tent" }, note: "au camp" } , replaces: "палатка" };
    const reply = await send("POST", `${BASE}/impact`, change);
    assert.deepEqual([reply.status, reply.body], [200, { stale: 1, corrected: 0, documents: 1 }]);
    assert.deepEqual((await send("POST", `${BASE}/impact`, { action: "disable", source: "инструктор" })).body, { stale: 2, corrected: 0, documents: 1 });
    assert.deepEqual((await send("POST", `${BASE}/impact`, { action: "save", entry: { source: "знамя", targets: { fr: "drapeau" } } })).body, { stale: 0, corrected: 0, documents: 0 });
    assert.equal((await send("POST", `${BASE}/impact`, { action: "save", entry: { source: "x}", targets: {} } })).status, 422);
    assert.equal((await send("POST", `${BASE}/impact`, { action: "remove", source: "палатка" })).status, 404);
    assert.equal((await send("POST", `${BASE}/impact`, { action: "x" })).status, 400);
    assert.deepEqual(store.glossary.effective("ordres"), GLOSSARY);
    assert.deepEqual(store.blocks.list(documentId)!.blocks[0]!.transforms.map((transform) => transform.state), ["done", "done"]);

    // Après l'écriture : la traduction est périmée, rien n'est en file.
    assert.equal((await send("PUT", `${BASE}/entries`, change)).status, 200);
    assert.deepEqual(store.blocks.list(documentId)!.blocks[0]!.transforms.map((transform) => transform.state), ["stale", "done"]);
    assert.equal(store.queue.hasPending(), false);
    assert.deepEqual((await send("POST", `${BASE}/impact`, { action: "remove", source: "палатка" })).body, { stale: 0, corrected: 0, documents: 0 }, "revenir au profil ne périme pas ce qui l'est déjà");
  });
});

describe("POST /profiles/:id/glossary/match", () => {
  test("entrées reconnues dans une phrase et graphie trouvée ; calcul local", async () => {
    await save({ source: "поход", targets: { en: "hike" } });
    await send("PUT", `${BASE}/entries`, { action: "disable", source: "палатка" });
    const reply = await send("POST", `${BASE}/match`, { text: "ИНСТРУКТАРЫ въ походѣ, у палатки. <b>" });
    assert.equal(reply.status, 200, reply.text);
    assert.deepEqual(reply.body, { matches: [
      { source: "инструктор", found: "инструктар", text: "инструктары", origin: "profile", targets: { fr: "instructeur", en: "instructor" } },
      { source: "палатка", found: "палатка", text: "палатки", origin: "disabled", targets: { fr: "tente", en: "tent" } },
      { source: "поход", found: "поход", text: "походѣ", origin: "local", targets: { en: "hike" } },
    ] });
    assert.deepEqual((await send("POST", `${BASE}/match`, { text: "Ничего." })).body, { matches: [] });
    for (const body of [{}, { text: 5 }, { text: "" }, { text: "я".repeat(20_001) }, []]) assert.equal((await send("POST", `${BASE}/match`, body)).status, 400, JSON.stringify(body).slice(0, 40));
    assert.equal((await send("POST", "/profiles/inconnu/glossary/match", { text: "x" })).status, 404);
  });
});

describe("GET /profiles/:id/glossary.json", () => {
  test("glossaire effectif au format du fichier du profil, à télécharger : il se recharge tel quel", async () => {
    const untouched = await call(`${url}${BASE}.json`);
    assert.equal(untouched.status, 200);
    assert.equal(untouched.headers["content-type"], "application/json; charset=utf-8");
    assert.equal(untouched.headers["content-disposition"], 'attachment; filename="glossary-ordres.json"');
    assert.deepEqual(JSON.parse(untouched.text), GLOSSARY, "sans entrée locale : le fichier du profil");
    assert.equal(untouched.text.split("\n").length, GLOSSARY.length + 3, "une entrée par ligne");

    await save({ source: "поход", variants: ["походъ"], targets: { fr: "sortie" }, note: "marche" });
    await save({ source: "палатка", targets: { fr: "abri", en: "tent" } }, { replaces: "палатка" });
    await send("PUT", `${BASE}/entries`, { action: "disable", source: "инструктор" });
    const exported = JSON.parse((await call(`${url}${BASE}.json`)).text);
    assert.deepEqual(exported, [{ source: "палатка", targets: { fr: "abri", en: "tent" } }, { source: "поход", variants: ["походъ"], targets: { fr: "sortie" }, note: "marche" }]);
    assert.deepEqual(glossaryErrors(exported), []);
    assert.equal((await call(`${url}/profiles/inconnu/glossary.json`)).status, 404);
  });
});
