// Tables des clés chiffrées et des montages, nom composé de la double passe, clé passée au fournisseur.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, test } from "node:test";
import { createGeminiProvider } from "../src/providers/gemini.ts";
import { ProviderError } from "../src/providers/index.ts";
import { joinModel, splitModel } from "../src/shared/passes.ts";
import { createRunner, openStore } from "../src/store/index.ts";
import type { ExtractRequest, Profile, Provider } from "../src/types.ts";
import { fakeServer, reply, request } from "./providers-helpers.ts";

const profile: Profile = {
  id: "fiche", version: "1", prompt: "Lis.", settings: {},
  schema: { type: "object", additionalProperties: false, required: ["nom"], properties: { nom: { type: ["string", "null"] } } },
};
const profiles = new Map([[profile.id, profile]]);

let root: string;
let dataDir: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "vision-settings-store-"));
  dataDir = join(root, "data");
});
afterEach(() => rmSync(root, { recursive: true, force: true }));
const open = () => openStore(dataDir, { profiles });

describe("nom composé de la double passe", () => {
  test("lecteur+interprète[+image] dans les deux sens", () => {
    assert.deepEqual(splitModel("qwen3-vl:4b+bonsai-2:9b"), { reader: "qwen3-vl:4b", interpreter: "bonsai-2:9b", withImage: false });
    assert.deepEqual(splitModel("apple-vision+gemma3:4b+image"), { reader: "apple-vision", interpreter: "gemma3:4b", withImage: true });
    assert.equal(joinModel({ reader: "a", interpreter: "b", withImage: false }), "a+b");
    assert.equal(joinModel({ reader: "a", interpreter: "b", withImage: true }), "a+b+image");
    for (const name of ["a+b", "a+b+image"]) assert.equal(joinModel(splitModel(name)!), name);
  });

  test("un nom simple ou mal formé n'est pas une double passe", () => {
    for (const name of [undefined, "", "seul", "a+", "+b", "a+b+autre", "a+b+image+x"]) assert.equal(splitModel(name), null, String(name));
  });
});

describe("migration", () => {
  test("une base neuve porte les tables des clés et des montages", () => {
    const store = open();
    store.close();
    const db = new DatabaseSync(join(dataDir, "vision.sqlite"));
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((row) => row.name);
    assert.ok(tables.includes("provider_keys") && tables.includes("presets"), tables.join());
    assert.equal((db.prepare("PRAGMA user_version").get() as { user_version: number }).user_version, 11);
    db.close();
  });

  test("une base de la version précédente est complétée sans perte, et rouvrir ne change rien", () => {
    let store = open();
    const { jobIds } = store.submit({
      profileId: "fiche", profileVersion: "1", provider: "ollama-ocr", model: "lecteur+interprete+image", author: "local",
      pages: [{ name: "a.png", bytes: Buffer.from("a"), mime: "image/png" }],
    });
    store.close();
    const db = new DatabaseSync(join(dataDir, "vision.sqlite"));
    db.exec("DROP TABLE provider_keys; DROP TABLE presets; PRAGMA user_version = 1");
    db.close();

    store = open();
    store.secrets.set("gemini", "v1.chiffre");
    assert.equal(store.presets.create({ name: "Rapide", provider: "ollama" }).ok, true);
    // Le travail existant garde son nom composé.
    assert.equal(store.getJob(jobIds[0]!)!.model, "lecteur+interprete+image");
    store.close();

    store = open();
    assert.equal(store.secrets.get("gemini")!.sealed, "v1.chiffre");
    assert.equal(store.presets.list().length, 1);
    store.close();
  });
});

describe("clés chiffrées en base", () => {
  test("une par fournisseur : écrite, remplacée, supprimée", () => {
    const store = open();
    assert.equal(store.secrets.get("gemini"), null);
    store.secrets.set("gemini", "v1.un");
    const first = store.secrets.get("gemini")!;
    assert.equal(first.sealed, "v1.un");
    assert.match(first.updatedAt, /^\d{4}-\d\d-\d\dT/);
    store.secrets.set("gemini", "v1.deux");
    store.secrets.set("openai", "v1.trois");
    assert.equal(store.secrets.get("gemini")!.sealed, "v1.deux");
    assert.equal(store.secrets.delete("gemini"), true);
    assert.equal(store.secrets.delete("gemini"), false);
    assert.equal(store.secrets.get("gemini"), null);
    assert.equal(store.secrets.get("openai")!.sealed, "v1.trois");
    store.close();
  });
});

describe("montages", () => {
  test("créer, lister, modifier, supprimer", () => {
    const store = open();
    const created = store.presets.create({ name: "Double passe", provider: "ollama-ocr", model: "bonsai-2:9b", reader: "qwen3-vl:4b", withImage: true });
    assert.ok(created.ok);
    assert.deepEqual(created.preset, { id: created.preset.id, name: "Double passe", provider: "ollama-ocr", model: "bonsai-2:9b", reader: "qwen3-vl:4b", withImage: true });
    const simple = store.presets.create({ name: "Gemini", provider: "gemini" });
    assert.ok(simple.ok);
    assert.deepEqual(simple.preset, { id: simple.preset.id, name: "Gemini", provider: "gemini" });
    assert.deepEqual(store.presets.list().map((preset) => preset.name), ["Double passe", "Gemini"]);

    const updated = store.presets.update(simple.preset.id, { name: "Gemini rapide", provider: "gemini", model: "gemini-2.5-flash" });
    assert.ok(updated.ok);
    assert.deepEqual(updated.preset, { id: simple.preset.id, name: "Gemini rapide", provider: "gemini", model: "gemini-2.5-flash" });
    assert.deepEqual(store.presets.update(999, { name: "Absent", provider: "gemini" }), { ok: false, reason: "missing" });

    assert.equal(store.presets.delete(created.preset.id), true);
    assert.equal(store.presets.delete(created.preset.id), false);
    assert.deepEqual(store.presets.list().map((preset) => preset.name), ["Gemini rapide"]);
    store.close();
  });

  test("le nom est unique, sans tenir compte de la casse", () => {
    const store = open();
    const first = store.presets.create({ name: "Rapide", provider: "ollama" });
    assert.ok(first.ok);
    assert.deepEqual(store.presets.create({ name: "rapide", provider: "gemini" }), { ok: false, reason: "name_taken" });
    const other = store.presets.create({ name: "Lent", provider: "gemini" });
    assert.ok(other.ok);
    assert.deepEqual(store.presets.update(other.preset.id, { name: "RAPIDE", provider: "gemini" }), { ok: false, reason: "name_taken" });
    // Se renommer soi-même en changeant la casse reste permis.
    assert.equal(store.presets.update(first.preset.id, { name: "RAPIDE", provider: "ollama" }).ok, true);
    store.close();
  });
});

describe("clé passée au fournisseur", () => {
  function fake(id: string, local: boolean) {
    const calls: ExtractRequest[] = [];
    const provider: Provider = {
      id, local, defaultModel: "m",
      async extract(extractRequest) {
        calls.push(extractRequest);
        return { data: { nom: "x" }, raw: "{}", model: "m", durationMs: 1 };
      },
    };
    return { provider, calls };
  }
  const page = { name: "a.png", bytes: Buffer.from("a"), mime: "image/png" };

  test("la file donne la clé résolue à un fournisseur distant, jamais à un fournisseur local", async () => {
    const store = open();
    const remote = fake("gemini", false);
    const local = fake("ollama", true);
    const asked: string[] = [];
    store.submit({ profileId: "fiche", profileVersion: "1", provider: "gemini", author: "local", pages: [page] });
    store.submit({ profileId: "fiche", profileVersion: "1", provider: "ollama", author: "local", pages: [{ ...page, bytes: Buffer.from("b") }] });
    const runner = createRunner(store, {
      profiles, getProvider: (id) => (id === "gemini" ? remote.provider : local.provider), pollMs: 10, log: () => {},
      resolveKey: (id) => {
        asked.push(id);
        return "CLE-FICTIVE-de-la-base-0001";
      },
    });
    await runner.drain();
    assert.equal(remote.calls[0]!.apiKey, "CLE-FICTIVE-de-la-base-0001");
    assert.equal(local.calls[0]!.apiKey, undefined);
    assert.deepEqual(asked, ["gemini"]);
    store.close();
  });

  test("un fournisseur distant emploie la clé donnée, sans lire ni écrire l'environnement", async () => {
    // Variables fictives posées le temps du test : aucune ne doit être lue, ni la générique ni la dédiée.
    const names = ["GEMINI_API_KEY", "VISION_GEMINI_API_KEY"];
    const stray = "CLE-QUI-TRAINE-2Wq9ZtK6";
    const before = names.map((name) => process.env[name]);
    for (const name of names) process.env[name] = stray;
    const server = await fakeServer((call, res) => reply(call, res, '{"nom":null}'));
    try {
      const provider = createGeminiProvider({ sleep: async () => {} });
      await provider.extract(request(server.url, { apiKey: "CLE-FICTIVE-explicite-0002" }));
      assert.equal(server.calls[0]!.headers["x-goog-api-key"], "CLE-FICTIVE-explicite-0002");
      for (const name of names) assert.equal(process.env[name], stray);
      // Sans clé donnée : rien ne part, l'erreur dit où en mettre une sans rien dire de l'environnement réel.
      await assert.rejects(provider.extract(request(server.url)), (error: unknown) =>
        error instanceof ProviderError && error.code === "missing_key" && /\bVISION_GEMINI_API_KEY\b/.test(error.message)
        && /réglages/i.test(error.message) && !error.message.includes(stray) && !/(?<!VISION_)GEMINI_API_KEY/.test(error.message));
      assert.equal(server.calls.length, 1);
      // Une clé mal formée n'est pas citée.
      await assert.rejects(provider.extract(request(server.url, { apiKey: "CLE-FICTIVE mal formée" })), (error: unknown) =>
        error instanceof ProviderError && error.code === "auth" && !error.message.includes("CLE-FICTIVE"));
    } finally {
      await server.close();
      names.forEach((name, index) => {
        if (before[index] === undefined) delete process.env[name];
        else process.env[name] = before[index];
      });
    }
  });
});
