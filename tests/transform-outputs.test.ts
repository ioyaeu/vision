// Transformation à plusieurs sorties nommées (titre et texte d'une traduction) : un seul appel au modèle,
// réponse en JSON validée, péremption, anciens résultats. Base réelle, fournisseur fictif, textes fictifs.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, test } from "node:test";

import { loadProfiles, renderTransformPrompt } from "../src/profiles/index.ts";
import { parseOutputs } from "../src/profiles/outputs.ts";
import { createFence } from "../src/shared/fence.ts";
import { createRunner, openStore } from "../src/store/index.ts";
import type { NewDocument, Profile, Provider, TextRequest } from "../src/types.ts";

const SCHEMA = {
  type: "array",
  items: {
    type: "object",
    additionalProperties: false,
    required: ["numero", "titre", "texte", "suite"],
    properties: { numero: { type: ["string", "null"] }, titre: { type: ["string", "null"] }, texte: { type: "string" }, suite: { type: "boolean" } },
  },
};
const PROMPT = "Traduis.\n{{#title}}Traduis aussi le titre.\n{{/title}}{{glossary}}\n{{output}}\n{{#title}}TITRE :\n{{title}}\n{{/title}}TEXTE :\n{{text}}\n";
const profile: Profile = {
  id: "ordres", version: "2", schema: SCHEMA, prompt: "Lis la page.", settings: { textField: "texte" },
  assembly: { textField: "texte", continuesField: "suite", keyFields: ["numero"], extraKeyFields: ["titre"] },
  transforms: [
    { id: "fr", label: { fr: "Français" }, prompt: PROMPT, glossary: true, language: "fr", outputs: { title: { source: "titre" }, text: {} } },
  ],
  glossary: [{ source: "отряд", targets: { fr: "troupe" } }, { source: "слёт", targets: { fr: "rassemblement" } }],
};
const profiles = new Map([[profile.id, profile]]);

const page = (...segments: [numero: string | null, titre: string | null, texte: string][]) =>
  JSON.stringify(segments.map(([numero, titre, texte]) => ({ numero, titre, texte, suite: false })));
// Un ordre numéroté sans titre, un ordre numéroté avec titre, un texte sans numéro.
const PAGES = [page(["7", null, "Первый отряд собирается."], ["8", "О слёте", "Второй приказ."]), page([null, "Предисловие", "Вступительное слово."])];

let root: string;
let dataDir: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "vision-outputs-"));
  dataDir = join(root, "data");
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

type Write = (request: TextRequest) => string;
/** Faux modèle : rend le JSON demandé, avec un titre seulement si la consigne en porte un. */
const answer: Write = (request) => JSON.stringify({ ...(request.prompt.includes("TITRE :") && { title: "Titre traduit" }), text: "Texte traduit.\nSecond paragraphe." });
function fake(write: Write = answer) {
  const texts: TextRequest[] = [];
  const provider: Provider = {
    id: "ollama", local: true, defaultModel: "defaut",
    async extract(request) {
      const data = JSON.parse(request.image.toString());
      return { data, raw: JSON.stringify(data), model: "defaut", durationMs: 1 };
    },
    async generateText(request) {
      texts.push(request);
      return { text: write(request), model: "defaut", durationMs: 5 };
    },
  };
  return { provider, texts };
}
const doc = (pages: string[]): NewDocument => ({
  profileId: "ordres", profileVersion: "2", provider: "ollama", author: "local",
  pages: pages.map((content, index) => ({ name: `page-${index + 1}.png`, bytes: Buffer.from(content), mime: "image/png" })),
});
const open = (all = profiles) => openStore(dataDir, { profiles: all });
type OpenStore = ReturnType<typeof open>;
const runnerFor = (store: OpenStore, provider: Provider, all = profiles) =>
  createRunner(store, { profiles: all, pollMs: 10, log: () => {}, logError: () => {}, getProvider: () => provider });
const transformOf = (store: OpenStore, documentId: number, blockId: string, id = "fr") =>
  store.blocks.list(documentId)!.blocks.find((block) => block.id === blockId)!.transforms.find((item) => item.id === id)!;

test("consigne à plusieurs sorties : le titre n'est demandé que s'il y en a un ; chaque source est encadrée", () => {
  const [transform] = profile.transforms!;
  const fence = createFence(() => "<<<D>>>");
  const withTitle = renderTransformPrompt(transform!, { title: "О слёте", text: "Второй приказ." }, { fence });
  assert.match(withTitle, /Traduis aussi le titre\./);
  assert.match(withTitle, /TITRE :\nThe text between[^\n]*\n<<<D>>>\nО слёте\n<<<D>>>\nTEXTE :\nThe text between[^\n]*\n<<<D>>>\nВторой приказ\.\n<<<D>>>/);
  assert.match(withTitle, /"title", "text"/);
  const without = renderTransformPrompt(transform!, { text: "Первый отряд." }, { fence, glossary: [{ source: "отряд", target: "troupe" }] });
  assert.doesNotMatch(without, /titre|TITRE|"title"/);
  assert.match(without, /"text"/);
  assert.match(without, /отряд → troupe/);
  // Une balise écrite dans un texte reste du texte.
  assert.match(renderTransformPrompt(transform!, { text: "{{title}} {{output}}" }, { fence }), /\n\{\{title\}\} \{\{output\}\}\n/);
});

test("réponse du modèle : JSON aux clés demandées, sinon refus avec la réponse brute", () => {
  assert.deepEqual(parseOutputs('{"title":" Titre ","text":"Texte."}', ["title", "text"], ["title", "text"]), { title: "Titre", text: "Texte." });
  assert.deepEqual(parseOutputs('```json\n{"text":"Texte."}\n```', ["text"], ["title", "text"]), { text: "Texte." });
  // Une sortie déclarée mais non demandée, rendue vide, est ignorée.
  assert.deepEqual(parseOutputs('{"title":"","text":"Texte."}', ["text"], ["title", "text"]), { text: "Texte." });
  const refused = (raw: string, requested = ["title", "text"]) => {
    try {
      parseOutputs(raw, requested, ["title", "text"]);
    } catch (error) {
      assert.equal((error as { code: string }).code, "invalid_output");
      assert.equal((error as { raw: string }).raw, raw);
      return (error as Error).message;
    }
    return assert.fail(`accepté : ${raw}`);
  };
  assert.match(refused("Voici la traduction : Texte."), /JSON/);
  assert.match(refused('{"text":"Texte."}'), /title/);
  assert.match(refused('{"title":"T","text":""}'), /text/);
  assert.match(refused('{"title":"T","text":["a"]}'), /text/);
  assert.match(refused('{"title":"T","text":"x","note":"y"}'), /note/);
  assert.match(refused('{"title":"Inventé","text":"x"}', ["text"]), /title/);
  assert.match(refused('["x"]'), /objet/);
});

test("un seul appel par bloc : titre et texte ensemble ; sans titre propre, le titre n'est pas demandé", async () => {
  const store = open();
  const model = fake();
  const { documentId } = store.submit(doc(PAGES));
  const runner = runnerFor(store, model.provider);
  await runner.drain();
  for (const blockId of ["j1-s1", "j1-s2", "j2-s1"]) assert.equal(store.blocks.request(documentId, blockId, "fr", { provider: "ollama" }), "queued");
  await runner.drain();
  assert.equal(model.texts.length, 3, "un appel par bloc");
  const [numbered, titled, free] = model.texts;
  assert.doesNotMatch(numbered!.prompt, /TITRE/);
  assert.match(numbered!.prompt, /отряд → troupe/);
  assert.match(titled!.prompt, /TITRE :[^]*О слёте[^]*TEXTE :[^]*Второй приказ\./);
  // Le glossaire vaut pour le titre comme pour le texte.
  assert.match(titled!.prompt, /слёт → rassemblement/);
  assert.match(free!.prompt, /Предисловие/);

  const first = transformOf(store, documentId, "j1-s1");
  assert.equal(first.state, "done");
  assert.deepEqual(first.result!.outputs, { text: "Texte traduit.\nSecond paragraphe." });
  assert.equal(first.result!.text, "Texte traduit.\nSecond paragraphe.");
  assert.deepEqual(transformOf(store, documentId, "j1-s2").result!.outputs, { title: "Titre traduit", text: "Texte traduit.\nSecond paragraphe." });
  assert.deepEqual(transformOf(store, documentId, "j1-s2").glossary, [{ source: "слёт", target: "rassemblement" }]);
  store.close();
});

test("réponse non conforme : en erreur, la réponse brute est gardée ; l'ancien résultat reste", async () => {
  const store = open();
  let write: Write = answer;
  const model = fake((request) => write(request));
  const { documentId } = store.submit(doc(PAGES));
  const runner = runnerFor(store, model.provider);
  await runner.drain();
  store.blocks.request(documentId, "j1-s2", "fr", { provider: "ollama" });
  await runner.drain();
  write = () => "Bien sûr ! Voici : {titre}";
  store.blocks.request(documentId, "j1-s2", "fr", { provider: "ollama" });
  await runner.drain();
  const failed = transformOf(store, documentId, "j1-s2");
  assert.equal(failed.state, "error");
  assert.equal(failed.error!.code, "invalid_output");
  assert.equal(failed.error!.raw, "Bien sûr ! Voici : {titre}");
  assert.equal(failed.result!.outputs!.title, "Titre traduit");
  store.close();
});

test("péremption : le texte, le titre source ou une entrée appliquée du glossaire", async () => {
  const store = open();
  const model = fake();
  const { documentId, jobIds } = store.submit(doc(PAGES));
  const runner = runnerFor(store, model.provider);
  await runner.drain();
  for (const blockId of ["j1-s1", "j1-s2"]) store.blocks.request(documentId, blockId, "fr", { provider: "ollama" });
  await runner.drain();
  assert.deepEqual(["j1-s1", "j1-s2"].map((id) => transformOf(store, documentId, id).state), ["done", "done"]);

  // Le titre source change : seule la traduction de ce bloc est périmée.
  store.addReview(jobIds[0]!, JSON.parse(page(["7", null, "Первый отряд собирается."], ["8", "О втором слёте", "Второй приказ."])), "local");
  assert.deepEqual(["j1-s1", "j1-s2"].map((id) => transformOf(store, documentId, id).state), ["done", "stale"]);
  // Le texte change.
  store.addReview(jobIds[0]!, JSON.parse(page(["7", null, "Первый отряд собрался."], ["8", "О слёте", "Второй приказ."])), "local");
  assert.deepEqual(["j1-s1", "j1-s2"].map((id) => transformOf(store, documentId, id).state), ["stale", "done"]);
  store.close();

  // Une entrée du glossaire appliquée au titre change : la traduction du bloc titré est périmée.
  const changed = new Map([[profile.id, { ...profile, glossary: [{ source: "отряд", targets: { fr: "troupe" } }, { source: "слёт", targets: { fr: "jamboree" } }] }]]);
  const reopened = open(changed);
  assert.equal(transformOf(reopened, documentId, "j1-s2").state, "stale");
  reopened.close();
});

test("ancien résultat texte seul : il vaut { text }, à jour sans titre propre ; un titre à traduire le périme", async () => {
  // Le profil d'avant : « fr » rend un texte seul, « title-fr » traduit le titre à part.
  const before: Profile = {
    ...profile, version: "1", transforms: [
      { id: "fr", label: { fr: "Traduction française" }, prompt: "Traduis.\n{{text}}", glossary: true, language: "fr" },
      { id: "title-fr", label: { fr: "Titre en français" }, prompt: "Traduis le titre.\n{{text}}", source: "titre", glossary: true, language: "fr" },
    ],
  };
  const old = new Map([[before.id, before]]);
  let store = open(old);
  const model = fake(() => "Ancienne traduction.");
  const { documentId } = store.submit(doc(PAGES));
  const runner = runnerFor(store, model.provider, old);
  await runner.drain();
  for (const blockId of ["j1-s1", "j1-s2"]) store.blocks.request(documentId, blockId, "fr", { provider: "ollama" });
  store.blocks.request(documentId, "j1-s2", "title-fr", { provider: "ollama" });
  await runner.drain();
  store.close();

  store = open();
  const view = store.blocks.list(documentId)!;
  const numbered = transformOf(store, documentId, "j1-s1");
  assert.equal(numbered.state, "done", "sans titre propre, l'ancien résultat n'est pas périmé");
  assert.deepEqual(numbered.result!.outputs, { text: "Ancienne traduction." });
  assert.equal(numbered.result!.stale, false);
  // Le bloc titré : son titre n'a jamais été traduit par « fr ».
  const titled = transformOf(store, documentId, "j1-s2");
  assert.equal(titled.state, "stale");
  assert.deepEqual(titled.result!.outputs, { text: "Ancienne traduction." });
  // « title-fr » n'est plus déclarée : son résultat reste lisible, marqué d'une ancienne version.
  assert.deepEqual(view.transforms.map((transform) => [transform.id, transform.retired ?? false]), [["fr", false], ["title-fr", true]]);
  assert.equal(transformOf(store, documentId, "j1-s2", "title-fr").result!.text, "Ancienne traduction.");
  store.close();
});

test("migration vers la version 11 : colonnes ajoutées, résultats gardés, réouverture sans effet", async () => {
  let store = open();
  const model = fake();
  const { documentId } = store.submit(doc(PAGES));
  const runner = runnerFor(store, model.provider);
  await runner.drain();
  store.blocks.request(documentId, "j1-s2", "fr", { provider: "ollama" });
  await runner.drain();
  store.close();

  // Base ramenée à la version 10 : sans les colonnes de la version 11, résultat au format texte seul.
  const db = new DatabaseSync(join(dataDir, "vision.sqlite"));
  db.exec("ALTER TABLE block_transforms DROP COLUMN result_outputs; ALTER TABLE block_transforms DROP COLUMN error_raw; PRAGMA user_version = 10");
  db.close();
  for (let pass = 0; pass < 2; pass++) {
    store = open();
    assert.equal(transformOf(store, documentId, "j1-s2").result!.text, "Texte traduit.\nSecond paragraphe.");
    store.close();
    const check = new DatabaseSync(join(dataDir, "vision.sqlite"));
    assert.equal((check.prepare("PRAGMA user_version").get() as { user_version: number }).user_version, 13);
    const columns = (check.prepare("PRAGMA table_info(block_transforms)").all() as { name: string }[]).map((row) => row.name);
    assert.ok(columns.includes("result_outputs") && columns.includes("error_raw"));
    check.close();
  }
});

test("profil : sorties déclarées, consigne et gabarit vérifiés au chargement", () => {
  const dir = join(root, "profiles");
  const write = (transform: Record<string, unknown>, prompt: string, title = "{transform:fr.title}", body = "fr.text") => {
    mkdirSync(join(dir, "essai"), { recursive: true });
    writeFileSync(join(dir, "essai", "schema.json"), JSON.stringify(SCHEMA));
    writeFileSync(join(dir, "essai", "prompt.md"), "Lis.");
    writeFileSync(join(dir, "essai", "fr.md"), prompt);
    writeFileSync(join(dir, "essai", "profile.json"), JSON.stringify({
      version: "1",
      assembly: { textField: "texte", continuesField: "suite", keyFields: ["numero"], extraKeyFields: ["titre", "date"] },
      transforms: [{ id: "fr", label: { fr: "Français" }, prompt: "fr.md", language: "fr", ...transform }],
      publish: { source: "fr", dateField: "date", languages: { fr: { title: ["N° {numero}", title], body: [{ type: "text", transform: body }], categories: [] } } },
    }));
    return () => loadProfiles(dir);
  };
  const outputs = { title: { source: "titre" }, text: {} };
  const good = "{{#title}}{{title}}{{/title}}{{output}}{{text}}";
  const schema = { ...SCHEMA, items: { ...SCHEMA.items, properties: { ...SCHEMA.items.properties, date: { type: ["string", "null"] } } } };
  mkdirSync(join(dir, "essai"), { recursive: true });
  const load = (...args: Parameters<typeof write>) => {
    const run = write(...args);
    writeFileSync(join(dir, "essai", "schema.json"), JSON.stringify(schema));
    return run;
  };
  assert.deepEqual(load({ outputs }, good)().get("essai")!.transforms![0]!.outputs, outputs);
  assert.throws(load({ outputs }, good, "{transform:fr.resume}"), /sortie inconnue « resume »/);
  assert.throws(load({ outputs }, good, "{transform:fr}"), /nommer une sortie/);
  assert.throws(load({ outputs }, good, "{transform:fr.title}", "fr"), /nommer une sortie/);
  assert.throws(load({}, "{{text}}", "{transform:fr.title}", "fr"), /ne déclare pas de sorties/);
  assert.throws(load({ outputs: { title: { source: "inconnu" }, text: {} } }, good), /champ gardé avec le bloc/);
  assert.throws(load({ outputs, source: "titre" }, good), /« source » et « outputs »/);
  assert.throws(load({ outputs }, "{{title}}{{text}}"), /\{\{output\}\}/);
  assert.throws(load({ outputs }, "{{output}}{{text}}"), /\{\{title\}\}/);
  assert.throws(load({ outputs }, `${good}{{#resume}}x{{/resume}}`), /balise inconnue/);
});
