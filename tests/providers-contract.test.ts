// Contrat commun : le même comportement attendu des quatre fournisseurs.
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_PROVIDER, ProviderError, getProvider, listProviders } from "../src/providers/index.ts";
import { IMAGE, SHOW_VISION, closedUrl, fakeServer, isOllamaShow, json, reply, request, withKey } from "./providers-helpers.ts";

const KEYS: Record<string, string> = {
  gemini: "VISION_GEMINI_API_KEY",
  openai: "VISION_OPENAI_API_KEY",
  mistral: "VISION_MISTRAL_API_KEY",
};
// Le contrat commun porte sur un modèle unique ; « ollama-ocr » (deux modèles) a ses propres tests.
const IDS = ["ollama", "gemini", "openai", "mistral"];
const ALL = ["ollama", "ollama-ocr", "gemini", "openai", "mistral"];

const GENERIC = (variable: string) => variable.replace(/^VISION_/, "");

const failsWith = (code: string, check: (error: ProviderError) => void = () => {}) => (error: unknown) => {
  assert.ok(error instanceof ProviderError, `ProviderError attendue, reçu : ${String(error)}`);
  assert.equal(error.code, code, error.message);
  check(error);
  return true;
};

test("Ollama est le fournisseur par défaut, les seuls locaux passent par lui", () => {
  assert.equal(DEFAULT_PROVIDER, "ollama");
  assert.deepEqual(listProviders().map((provider) => provider.id), ALL);
  assert.deepEqual(listProviders().filter((provider) => provider.local).map((provider) => provider.id), ["ollama", "ollama-ocr"]);
  for (const provider of listProviders()) assert.ok(provider.defaultModel);
});

test("un fournisseur inconnu est refusé", () => {
  assert.throws(() => getProvider("inconnu"), /inconnu/);
});

for (const id of IDS) {
  describe(`contrat ${id}`, () => {
    const bare = () => getProvider(id);
    const provider = () => (KEYS[id] ? withKey(bare(), "cle-fictive-de-test") : bare());

    test("réponse conforme : données, brut, modèle et durée", async () => {
      const server = await fakeServer((call, res) => reply(call, res, '{"nom":"DURAND Camille"}'));
      try {
        const result = await provider().extract(request(server.url));
        assert.deepEqual(result.data, { nom: "DURAND Camille" });
        assert.equal(result.raw, '{"nom":"DURAND Camille"}');
        assert.equal(result.model, provider().defaultModel);
        assert.ok(result.durationMs >= 0);
        const sent = JSON.stringify(server.calls.at(-1)!.body);
        assert.ok(sent.includes(IMAGE.toString("base64")), "image envoyée en base64");
        assert.ok(sent.includes("consigne fictive"), "consigne envoyée");
      } finally {
        await server.close();
      }
    });

    test("le modèle demandé est utilisé et rendu", async () => {
      const server = await fakeServer((call, res) => reply(call, res, '{"nom":null}'));
      try {
        const result = await provider().extract(request(server.url, { model: "modele-x" }));
        assert.equal(result.model, "modele-x");
        const last = server.calls.at(-1)!;
        assert.ok(last.body.model === "modele-x" || last.path.includes("modele-x"));
      } finally {
        await server.close();
      }
    });

    test("une sortie entourée de balises markdown est lue", async () => {
      const server = await fakeServer((call, res) => reply(call, res, '```json\n{"nom":"X"}\n```'));
      try {
        assert.deepEqual((await provider().extract(request(server.url))).data, { nom: "X" });
      } finally {
        await server.close();
      }
    });

    test("réponse non conforme : erreur avec la réponse brute", async () => {
      const server = await fakeServer((call, res) => reply(call, res, "désolé, je ne peux pas"));
      try {
        await assert.rejects(
          provider().extract(request(server.url)),
          failsWith("invalid_output", (error) => assert.equal(error.raw, "désolé, je ne peux pas")),
        );
      } finally {
        await server.close();
      }
    });

    test("délai dépassé : l'appel est interrompu", async () => {
      let closed = false;
      const server = await fakeServer((call, res) => {
        if (isOllamaShow(call)) return json(res, 200, SHOW_VISION);
        res.on("close", () => (closed = true));
      });
      try {
        await assert.rejects(
          provider().extract(request(server.url, { timeoutMs: 150 })),
          failsWith("timeout", (error) => assert.match(error.message, /délai dépassé/i)),
        );
        await new Promise((resolve) => setTimeout(resolve, 50));
        assert.equal(closed, true, "connexion fermée");
      } finally {
        await server.close();
      }
    });

    test("annulation en cours d'appel", async () => {
      const controller = new AbortController();
      const server = await fakeServer((call, res) => {
        if (isOllamaShow(call)) return json(res, 200, SHOW_VISION);
        controller.abort();
      });
      try {
        await assert.rejects(
          provider().extract(request(server.url, { signal: controller.signal })),
          failsWith("aborted"),
        );
      } finally {
        await server.close();
      }
    });

    test("signal déjà annulé : aucun appel réseau", async () => {
      const server = await fakeServer((call, res) => reply(call, res, "{}"));
      try {
        await assert.rejects(
          provider().extract(request(server.url, { signal: AbortSignal.abort() })),
          failsWith("aborted"),
        );
        assert.equal(server.calls.length, 0);
      } finally {
        await server.close();
      }
    });

    test("serveur injoignable", async () => {
      const url = await closedUrl();
      await assert.rejects(provider().extract(request(url)), failsWith("unreachable"));
    });

    test("modèle absent", async () => {
      const server = await fakeServer((_call, res) => json(res, 404, { error: "model 'absent' not found" }));
      try {
        await assert.rejects(
          provider().extract(request(server.url, { model: "absent" })),
          failsWith("model_missing", (error) => assert.match(error.message, /absent/)),
        );
      } finally {
        await server.close();
      }
    });

    const variable = KEYS[id];
    if (variable) {
      for (const value of [undefined, "   "]) {
        test(`clé ${value === undefined ? "absente" : "vide"} : erreur nommant ${variable}, sans appel réseau`, async () => {
          const server = await fakeServer((call, res) => reply(call, res, "{}"));
          try {
            await assert.rejects(
              bare().extract(request(server.url, { apiKey: value })),
              failsWith("missing_key", (error) => {
                assert.match(error.message, new RegExp(`\\b${variable}\\b`));
                assert.match(error.message, /Réglages/);
              }),
            );
            assert.equal(server.calls.length, 0);
          } finally {
            await server.close();
          }
        });
      }

      // Une clé qui traîne dans l'environnement du poste n'est jamais ramassée, quel que soit son nom.
      test("le fournisseur appelé directement ne lit aucune variable d'environnement", async () => {
        const stray = "CLE-QUI-TRAINE-4Rt7YuP2";
        const names = [GENERIC(variable), variable];
        const before = names.map((name) => process.env[name]);
        for (const name of names) process.env[name] = stray;
        const server = await fakeServer((call, res) => reply(call, res, "{}"));
        try {
          await assert.rejects(bare().extract(request(server.url)), failsWith("missing_key", (error) => {
            assert.equal(error.message.includes(stray), false);
            assert.equal(new RegExp(`(?<!VISION_)${GENERIC(variable)}`).test(error.message), false, "le nom générique n'est pas cité");
          }));
          assert.equal(server.calls.length, 0);
        } finally {
          await server.close();
          names.forEach((name, index) => {
            if (before[index] === undefined) delete process.env[name];
            else process.env[name] = before[index];
          });
        }
      });
    }
  });
}
