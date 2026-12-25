// Où partent les pages et le texte : cible distante, geste explicite, relance groupée, adresse de la file.
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { describe, test } from "node:test";

import { targetView } from "../web/assets/js/lib/blocks.js";
import { queriesFor, queueHash } from "../web/assets/js/lib/jobs.js";
import { commonTarget, needsConsent, remoteProviderOf } from "../web/assets/js/lib/models.js";

const providers = [{ id: "ollama", local: true }, { id: "ollama-ocr", local: true, doublePassOf: "ollama" }, { id: "gemini", local: false }];

describe("cible distante", () => {
  test("le fournisseur distant d'une cible est nommé ; un fournisseur local ne l'est pas, un inconnu n'est pas présumé local", () => {
    assert.equal(remoteProviderOf({ provider: "gemini", model: "g" }, providers), "gemini");
    assert.equal(remoteProviderOf({ provider: "ollama" }, providers), null);
    assert.equal(remoteProviderOf({ provider: "ollama-ocr", reader: "a", model: "b" }, providers), null);
    assert.equal(remoteProviderOf({ provider: "retire" }, providers), "retire");
    assert.equal(remoteProviderOf(null, providers), null);
  });

  test("le geste explicite est demandé une fois par fournisseur et par écran", () => {
    const consents = new Set<string>();
    assert.equal(needsConsent("gemini", consents), true);
    consents.add("gemini");
    assert.equal(needsConsent("gemini", consents), false);
    assert.equal(needsConsent("openai", consents), true);
    assert.equal(needsConsent(null, consents), false);
  });

  test("relance groupée : une cible n'est proposée que si tous les éléments ont la même", () => {
    const local = { provider: "ollama", model: "m" };
    assert.deepEqual(commonTarget([local, { provider: "ollama", model: "m" }]), local);
    assert.equal(commonTarget([{ provider: "gemini", model: "g" }, local]), null, "pas celle du premier élément");
    assert.equal(commonTarget([local, { provider: "ollama" }]), null);
    assert.equal(commonTarget([{ provider: "ollama-ocr", model: "b", reader: "a", withImage: true }, { provider: "ollama-ocr", model: "b", reader: "a", withImage: false }]), null);
    assert.equal(commonTarget([]), null);
  });
});

describe("transformation d'un bloc", () => {
  const view = { transformTargets: { capitales: { provider: "ollama", model: "m", local: true }, resume: { provider: "gemini", model: "g", local: false }, muette: null } };

  test("la cible résolue par le service est montrée ; le premier lancement vers un distant demande le geste", () => {
    assert.deepEqual(targetView(view, "capitales", new Set()), { known: true, provider: "ollama", model: "m", remote: false, needsConsent: false });
    assert.deepEqual(targetView(view, "resume", new Set()), { known: true, provider: "gemini", model: "g", remote: true, needsConsent: true });
    assert.deepEqual(targetView(view, "resume", new Set(["gemini"])), { known: true, provider: "gemini", model: "g", remote: true, needsConsent: false });
    assert.deepEqual(targetView(view, "muette", new Set()), { known: false, provider: "", model: "", remote: false, needsConsent: false });
    assert.equal(targetView({}, "capitales", new Set()).known, false);
  });
});

describe("adresse de la file", () => {
  test("le filtre d'un document passe par son identifiant ; le texte recherché n'entre jamais dans l'adresse", () => {
    assert.equal(queueHash("all", null), "#/travaux");
    assert.equal(queueHash("review", null), "#/travaux?filtre=review");
    assert.equal(queueHash("all", 12), "#/travaux?document=12");
    assert.equal(queueHash("error", 12), "#/travaux?filtre=error&document=12");
    assert.equal(queueHash.length, 2, "aucun paramètre pour la recherche");
    for (const query of queriesFor("all", "Martin", 12)) assert.deepEqual([query.q, query.document], ["Martin", 12]);
    for (const query of queriesFor("all", "", null)) assert.equal("document" in query || "q" in query, false);
  });

  test("aucun écran n'écrit un nom ou une recherche dans le fragment d'adresse ni dans le titre de l'onglet", () => {
    const dir = new URL("../web/assets/js/screens/", import.meta.url);
    for (const name of readdirSync(dir)) {
      const source = readFileSync(new URL(name, dir), "utf8");
      assert.doesNotMatch(source, /travaux\?q=|query\.set\("q"/, name);
      assert.doesNotMatch(source, /setTitle\([^)]*(\.name|pageName|documentName)/, name);
    }
  });
});

describe("liste des modèles côté interface", () => {
  test("lecture d'abord (mémoire du service), écriture seulement s'il n'y a pas de liste ou sur demande", async () => {
    const calls: string[] = [];
    let cached: unknown = { fetchedAt: null };
    (globalThis as any).document = { baseURI: "http://127.0.0.1:1/" };
    (globalThis as any).fetch = async (url: URL, init: { method: string }) => {
      calls.push(`${init.method} ${url.pathname}${url.search}`);
      const body = init.method === "GET" ? cached : { models: [], fetchedAt: "2026-01-01T00:00:00.000Z" };
      return { ok: true, status: 200, json: async () => body };
    };
    // @ts-expect-error module de l'interface sans déclaration de types
    const { api } = await import("../web/assets/js/api.js");
    await api.models("gemini");
    assert.deepEqual(calls, ["GET /providers/gemini/models", "POST /providers/gemini/models"]);
    calls.length = 0;
    cached = { models: [], fetchedAt: "2026-01-01T00:00:00.000Z" };
    await api.models("gemini");
    assert.deepEqual(calls, ["GET /providers/gemini/models"], "la liste gardée suffit");
    calls.length = 0;
    await api.models("gemini", true);
    assert.deepEqual(calls, ["POST /providers/gemini/models"], "le rafraîchissement est une écriture");
  });
});
