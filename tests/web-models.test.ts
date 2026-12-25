// Sélecteur de modèles : logique sans affichage (choix par défaut, double passe, montages, état d'une clé).
import assert from "node:assert/strict";
import { keyVariableOf } from "../src/providers/models.ts";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { formatBytes } from "../web/assets/js/lib/format.js";
import {
  crossesToRemote, interpreterChoices, joinModel, keyState, keyVariable, medianFor, pickModel, providerChoices, splitModel,
  toSelection, toTarget,
} from "../web/assets/js/lib/models.js";
import type { ModelLike, ProviderLike } from "../web/assets/js/lib/models.js";
import * as server from "../src/shared/passes.ts";

const providers: ProviderLike[] = [
  { id: "ollama", local: true, defaultModel: "qwen3-vl:4b-instruct", default: true },
  { id: "ollama-ocr", local: true, defaultModel: "qwen3-vl:4b-instruct+bonsai-2:9b", doublePassOf: "ollama" },
  { id: "gemini", local: false, defaultModel: "gemini-2.5-flash" },
];
const model = (id: string, vision = true): ModelLike => ({ id, local: true, vision, thinking: false });

describe("nom composé", () => {
  test("mêmes règles que le service", () => {
    for (const name of ["a+b", "a+b+image", "seul", "a+", "+b", "a+b+autre", "", undefined]) {
      assert.deepEqual(splitModel(name), server.splitModel(name), String(name));
    }
    assert.equal(joinModel({ reader: "a", interpreter: "b", withImage: true }), server.joinModel({ reader: "a", interpreter: "b", withImage: true }));
    assert.equal(joinModel({ reader: "a", interpreter: "b", withImage: false }), "a+b");
  });
});

describe("fournisseurs proposés", () => {
  test("la double passe est un mode de son fournisseur, pas un fournisseur de plus", () => {
    const choices = providerChoices(providers);
    assert.deepEqual(choices.map((choice) => choice.id), ["ollama", "gemini"]);
    assert.deepEqual(choices[0]!.doublePass, { id: "ollama-ocr", defaultModel: "qwen3-vl:4b-instruct+bonsai-2:9b" });
    assert.equal(choices[1]!.doublePass, null);
    assert.equal(choices[0]!.default, true);
  });

  test("une double passe sans son fournisseur reste proposée telle quelle", () => {
    const choices = providerChoices([{ id: "ollama-ocr", local: true, defaultModel: "a+b", doublePassOf: "ollama" }]);
    assert.deepEqual(choices.map((choice) => [choice.id, choice.doublePass?.id]), [["ollama-ocr", "ollama-ocr"]]);
  });
});

describe("modèle proposé", () => {
  const installed = [model("bonsai-2:9b", false), model("gemma3:4b"), model("qwen3-vl:8b")];

  test("le modèle par défaut s'il est disponible", () => {
    assert.deepEqual(pickModel(installed, "qwen3-vl:8b"), { id: "qwen3-vl:8b", substituted: false });
  });

  test("sinon un modèle de la même famille que le défaut, et c'est dit", () => {
    assert.deepEqual(pickModel(installed, "qwen3-vl:4b-instruct"), { id: "qwen3-vl:8b", substituted: true, missing: "qwen3-vl:4b-instruct" });
  });

  test("même famille : le plus petit, une taille inconnue passant après", () => {
    const sized = (id: string, sizeBytes?: number): ModelLike => ({ ...model(id), ...(sizeBytes !== undefined && { sizeBytes }) });
    const family = [sized("gemma3:270m", 1), sized("qwen3-vl:32b", 30), sized("qwen3-vl:inconnu"), sized("qwen3-vl:8b", 6), sized("qwen3-vl:2b", 2)];
    assert.equal(pickModel(family, "qwen3-vl:4b-instruct").id, "qwen3-vl:2b");
    // « qwen3 » n'est pas la famille « qwen3-vl » : le préfixe entier avant « : » compte.
    assert.equal(pickModel([sized("qwen3:1b", 1), sized("qwen3-vl:8b", 6)], "qwen3-vl:4b").id, "qwen3-vl:8b");
    // Sans taille connue : l'ordre de la liste.
    assert.equal(pickModel([model("qwen3-vl:8b"), model("qwen3-vl:2b")], "qwen3-vl:4b").id, "qwen3-vl:8b");
  });

  test("sinon un modèle de lecture de documents (vl, vision, ocr dans le nom ou la famille), le plus petit", () => {
    const sized = (id: string, sizeBytes: number, family?: string): ModelLike => ({ ...model(id), sizeBytes, ...(family && { family }) });
    const list = [sized("gemma3:270m", 1), sized("llama3.2-vision:11b", 8), sized("deepseek-ocr:3b", 6), sized("lecteur:7b", 5, "qwen25vl")];
    assert.deepEqual(pickModel(list, "absent:1b"), { id: "lecteur:7b", substituted: true, missing: "absent:1b" });
    assert.equal(pickModel(list.slice(0, 3), "absent:1b").id, "deepseek-ocr:3b");
    assert.equal(pickModel(list.slice(0, 2), "absent:1b").id, "llama3.2-vision:11b");
    // Un modèle sans vision ne compte pas, quel que soit son nom.
    assert.equal(pickModel([sized("gemma3:270m", 1), { ...sized("texte-ocr:1b", 1), vision: false }], "absent:1b").id, "gemma3:270m");
  });

  test("sinon le premier modèle de vision de la liste", () => {
    assert.deepEqual(pickModel([model("texte", false), model("gemma3:4b"), model("gemma3:270m")], "absent:1b"), { id: "gemma3:4b", substituted: true, missing: "absent:1b" });
  });

  test("un interprète sans image peut être un modèle sans vision", () => {
    assert.deepEqual(pickModel(installed, "absent", { vision: false }), { id: "bonsai-2:9b", substituted: true, missing: "absent" });
    assert.deepEqual(pickModel(installed, "bonsai-2:9b", { vision: false }), { id: "bonsai-2:9b", substituted: false });
    // Avec l'image, un modèle sans vision ne convient pas, même demandé.
    assert.deepEqual(pickModel(installed, "bonsai-2:9b"), { id: "qwen3-vl:8b", substituted: true, missing: "bonsai-2:9b" });
    // Sans l'image, le nom n'a pas à évoquer la lecture de documents : le premier de la liste.
    assert.equal(pickModel([model("llama3.2-vision:11b"), model("gemma3:4b", false)], "absent", { vision: false }).id, "llama3.2-vision:11b");
    assert.equal(pickModel([model("gemma3:4b", false), model("llama3.2-vision:11b")], "absent", { vision: false }).id, "gemma3:4b");
  });

  test("un lecteur de remplacement est un modèle, le lecteur du système seulement à défaut", () => {
    const readers = [model("apple-vision"), model("gemma3:4b")];
    assert.deepEqual(pickModel(readers, "absent", { avoid: "apple-vision" }), { id: "gemma3:4b", substituted: true, missing: "absent" });
    assert.deepEqual(pickModel(readers, "apple-vision", { avoid: "apple-vision" }), { id: "apple-vision", substituted: false });
    assert.deepEqual(pickModel([model("apple-vision")], "absent", { avoid: "apple-vision" }), { id: "apple-vision", substituted: true, missing: "absent" });
    // Plusieurs lecteurs du système : aucun n'est proposé d'office tant qu'un modèle convient.
    const system = ["apple-vision", "screen-ai"];
    assert.equal(pickModel([model("apple-vision"), model("screen-ai"), model("gemma3:4b")], "absent", { avoid: system }).id, "gemma3:4b");
    assert.equal(pickModel([model("apple-vision"), model("screen-ai")], "absent", { avoid: system }).id, "apple-vision");
    assert.equal(pickModel([model("screen-ai"), model("gemma3:4b")], "screen-ai", { avoid: system }).id, "screen-ai");
  });

  test("sans modèle voulu : le premier, sans rien signaler", () => {
    assert.deepEqual(pickModel(installed, ""), { id: "gemma3:4b", substituted: false });
    assert.deepEqual(pickModel(installed, undefined), { id: "gemma3:4b", substituted: false });
  });

  test("liste indisponible ou vide : le modèle voulu est gardé pour le champ libre", () => {
    assert.deepEqual(pickModel(null, "qwen3-vl:4b"), { id: "qwen3-vl:4b", substituted: false });
    assert.deepEqual(pickModel([], "qwen3-vl:4b"), { id: "qwen3-vl:4b", substituted: false });
    assert.deepEqual(pickModel([model("texte", false)], "qwen3-vl:4b"), { id: "qwen3-vl:4b", substituted: false });
    assert.deepEqual(pickModel(undefined, undefined), { id: "", substituted: false });
  });

  test("interprètes proposés selon l'option « avec l'image »", () => {
    assert.deepEqual(interpreterChoices(installed, false).map((item) => item.id), ["bonsai-2:9b", "gemma3:4b", "qwen3-vl:8b"]);
    assert.deepEqual(interpreterChoices(installed, true).map((item) => item.id), ["gemma3:4b", "qwen3-vl:8b"]);
    assert.deepEqual(interpreterChoices(null, true), []);
  });
});

describe("sélection et champs de l'API", () => {
  test("lecture directe", () => {
    assert.deepEqual(toTarget({ provider: "gemini", mode: "direct", model: " gemini-2.5-pro " }, providers), { provider: "gemini", model: "gemini-2.5-pro" });
    assert.deepEqual(toTarget({ provider: "gemini", mode: "direct", model: "" }, providers), { provider: "gemini" });
  });

  test("double passe : le fournisseur devient sa variante, avec lecteur, interprète et option", () => {
    assert.deepEqual(
      toTarget({ provider: "ollama", mode: "double", reader: "qwen3-vl:4b", interpreter: "bonsai-2:9b", withImage: true }, providers),
      { provider: "ollama-ocr", model: "bonsai-2:9b", reader: "qwen3-vl:4b", withImage: true });
    assert.deepEqual(
      toTarget({ provider: "ollama", mode: "double", reader: "a", interpreter: "b" }, providers),
      { provider: "ollama-ocr", model: "b", reader: "a", withImage: false });
    // Lecteur ou interprète manquant : le service choisira ses modèles par défaut.
    assert.deepEqual(toTarget({ provider: "ollama", mode: "double", reader: "", interpreter: "b" }, providers), { provider: "ollama-ocr" });
    // Un fournisseur sans double passe reste en lecture directe.
    assert.deepEqual(toTarget({ provider: "gemini", mode: "double", model: "m", reader: "a", interpreter: "b" }, providers), { provider: "gemini", model: "m" });
  });

  test("d'un montage ou d'un profil vers la sélection, nom composé compris", () => {
    assert.deepEqual(toSelection({ provider: "ollama-ocr", model: "bonsai-2:9b", reader: "qwen3-vl:4b", withImage: true }, providers),
      { provider: "ollama", mode: "double", model: "", reader: "qwen3-vl:4b", interpreter: "bonsai-2:9b", withImage: true });
    assert.deepEqual(toSelection({ provider: "ollama-ocr", model: "a+b+image" }, providers),
      { provider: "ollama", mode: "double", model: "", reader: "a", interpreter: "b", withImage: true });
    // Double passe sans modèle : ceux par défaut de la variante.
    assert.deepEqual(toSelection({ provider: "ollama-ocr" }, providers),
      { provider: "ollama", mode: "double", model: "", reader: "qwen3-vl:4b-instruct", interpreter: "bonsai-2:9b", withImage: false });
    assert.deepEqual(toSelection({ provider: "gemini", model: "gemini-2.5-pro" }, providers),
      { provider: "gemini", mode: "direct", model: "gemini-2.5-pro", reader: "", interpreter: "", withImage: false });
    assert.deepEqual(toSelection({ provider: "ollama" }, providers),
      { provider: "ollama", mode: "direct", model: "qwen3-vl:4b-instruct", reader: "", interpreter: "", withImage: false });
    assert.equal(toSelection({ provider: "inconnu" }, providers), null);
  });

  test("aller et retour", () => {
    for (const target of [
      { provider: "ollama-ocr", model: "b", reader: "a", withImage: true }, { provider: "ollama-ocr", model: "b", reader: "a", withImage: false },
      { provider: "gemini", model: "gemini-2.5-pro" },
    ]) {
      assert.deepEqual(toTarget(toSelection(target, providers)!, providers), target);
    }
  });
});

describe("avertissement de transmission", () => {
  test("seulement au passage d'un fournisseur local à un fournisseur distant", () => {
    assert.equal(crossesToRemote(true, false), true);
    assert.equal(crossesToRemote(false, false), false);
    assert.equal(crossesToRemote(true, true), false);
    assert.equal(crossesToRemote(false, true), false);
    assert.equal(crossesToRemote(null, false), false, "premier affichage : pas de bascule");
  });
});

describe("durée médiane et taille", () => {
  test("durée du modèle, ou de la double passe par son nom composé", () => {
    const medians = { "qwen3-vl:4b": 42_000, "a+b+image": 90_000 };
    assert.equal(medianFor(medians, "qwen3-vl:4b"), 42_000);
    assert.equal(medianFor(medians, joinModel({ reader: "a", interpreter: "b", withImage: true })), 90_000);
    assert.equal(medianFor(medians, "inconnu"), null);
    assert.equal(medianFor(null, "qwen3-vl:4b"), null);
    assert.equal(medianFor({ toString: 3 } as any, "constructor"), null);
  });

  test("les tailles de modèles se lisent en gigaoctets", () => {
    assert.match(formatBytes(3.3e9, "fr"), /^3,3\s?Go$/);
    assert.match(formatBytes(3.3e9, "en"), /^3\.3\s?GB$/);
    assert.match(formatBytes(2_500_000, "fr"), /^2,5\s?Mo$/);
  });
});

describe("état d'une clé", () => {
  test("absente, de l'environnement, enregistrée, illisible", () => {
    assert.equal(keyState({ source: null }), "none");
    assert.equal(keyState({ source: "env", lastFour: "abcd" }), "env");
    assert.equal(keyState({ source: "stored", lastFour: "abcd", updatedAt: "2026-01-01T00:00:00.000Z" }), "stored");
    assert.equal(keyState({ source: "stored", unreadable: true }), "unreadable");
    assert.equal(keyState(undefined), "none");
    // Une clé enregistrée qui masque une variable dédiée reste « enregistrée ».
    assert.equal(keyState({ source: "stored", lastFour: "abcd", envAlso: true }), "stored");
    assert.equal(keyState({ source: "stored", unreadable: true, envAlso: true }), "unreadable");
    // Le nom affiché est celui que le service lit.
    for (const id of ["gemini", "openai", "mistral"]) assert.equal(keyVariable(id), keyVariableOf(id));
  });
});

describe("écran des réglages et sélecteur", () => {
  const WEB = join(import.meta.dirname, "..", "web");
  const read = (path: string) => readFileSync(join(WEB, path), "utf8");

  test("l'écran existe, il est relié à la barre et à la route #/reglages", () => {
    assert.ok(existsSync(join(WEB, "assets/js/screens/settings.js")));
    assert.match(read("index.html"), /href="#\/reglages" data-route="reglages" data-i18n="nav.settings"/);
    assert.match(read("assets/js/main.js"), /"reglages"/);
    assert.match(read("index.html"), /assets\/css\/settings\.css/);
  });

  test("le champ de clé est un mot de passe sans saisie automatique, et sa valeur n'est jamais gardée", () => {
    const screen = read("assets/js/screens/settings.js");
    assert.match(screen, /type: "password"[^}]*autocomplete: "off"/);
    assert.doesNotMatch(screen, /storage\.|localStorage|sessionStorage/);
    assert.doesNotMatch(screen, /console\./);
  });

  test("la soumission passe par le sélecteur commun", () => {
    assert.match(read("assets/js/screens/submit.js"), /createModelPicker/);
    assert.match(read("assets/js/screens/settings.js"), /createModelPicker/);
  });

  test("relecture : l'aide d'un champ n'est plus en surimpression", () => {
    const css = read("assets/css/review.css");
    const help = [...css.matchAll(/([^{}]*\.field__help[^{}]*)\{([^}]*)\}/g)].map((match) => match[2]).join("\n");
    assert.doesNotMatch(help, /position:\s*absolute/);
    assert.match(css, /\.helpbar\s*\{/);
    assert.match(read("assets/js/screens/review.js"), /helpbar/);
  });
});
