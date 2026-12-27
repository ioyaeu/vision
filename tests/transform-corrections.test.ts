// Correction manuelle d'une traduction : enregistrée à côté du résultat du modèle, lue partout à sa place,
// périmée comme lui, jamais écrasée en silence. Base réelle, fournisseur fictif, textes inventés.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, test } from "node:test";

import { exportJson, exportText } from "../src/assembly/export.ts";
import { checkCorrection } from "../src/profiles/outputs.ts";
import { renderArticle } from "../src/publishing/template.ts";
import { createRunner, openStore } from "../src/store/index.ts";
import type { NewDocument, Profile, Provider, TextRequest } from "../src/types.ts";

const SCHEMA = {
  type: "array",
  items: {
    type: "object",
    additionalProperties: false,
    required: ["numero", "titre", "date", "texte", "suite"],
    properties: {
      numero: { type: ["string", "null"] }, titre: { type: ["string", "null"] }, date: { type: ["string", "null"] },
      texte: { type: "string" }, suite: { type: "boolean" },
    },
  },
};
const profile: Profile = {
  id: "notes", version: "1", schema: SCHEMA, prompt: "Lis la page.", settings: { textField: "texte" },
  assembly: { textField: "texte", continuesField: "suite", keyFields: ["numero"], extraKeyFields: ["titre", "date"], markup: "markdown" },
  transforms: [
    { id: "fr", label: { fr: "Français" }, prompt: "Traduis.\n{{#title}}TITRE :\n{{title}}\n{{/title}}{{glossary}}\n{{output}}\nTEXTE :\n{{text}}\n", glossary: true, language: "fr", outputs: { title: { source: "titre" }, text: {} } },
    { id: "resume", label: { fr: "Résumé" }, prompt: "Résume.\n{{text}}" },
  ],
  glossary: [{ source: "sala", targets: { fr: "salle" } }],
  publish: {
    source: "fr", dateField: "date",
    languages: { fr: { title: ["{transform:fr.title}", "Note n° {numero}"], body: [{ type: "text", transform: "fr.text" }], categories: [] } },
  },
};
const profiles = new Map([[profile.id, profile]]);

const page = (...segments: [numero: string | null, titre: string | null, texte: string][]) =>
  JSON.stringify(segments.map(([numero, titre, texte]) => ({ numero, titre, date: "01/03/1924", texte, suite: false })));
// Une note sans titre propre, une note titrée.
const PAGES = [page(["1", null, "La sala abre a las nueve."], ["2", "Del horario", "Segunda nota."])];

let root: string;
let dataDir: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "vision-corrections-"));
  dataDir = join(root, "data");
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

function fake(write: (request: TextRequest) => string = (request) =>
  (request.prompt.startsWith("Résume") ? "Résumé du modèle." : JSON.stringify({ ...(request.prompt.includes("TITRE :") && { title: "Titre du modèle" }), text: "# Texte du modèle\nSuite." }))) {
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
  profileId: "notes", profileVersion: "1", provider: "ollama", author: "local",
  pages: pages.map((content, index) => ({ name: `page-${index + 1}.png`, bytes: Buffer.from(content), mime: "image/png" })),
});
const open = (all = profiles) => openStore(dataDir, { profiles: all });
type OpenStore = ReturnType<typeof open>;
const runnerFor = (store: OpenStore, provider: Provider) =>
  createRunner(store, { profiles, pollMs: 10, log: () => {}, logError: () => {}, getProvider: () => provider });
const blockOf = (store: OpenStore, documentId: number, blockId: string) => store.blocks.list(documentId)!.blocks.find((block) => block.id === blockId)!;
const transformOf = (store: OpenStore, documentId: number, blockId: string, id = "fr") => blockOf(store, documentId, blockId).transforms.find((item) => item.id === id)!;

/** Document lu, « fr » traduit pour les deux notes, « resume » pour la seconde. */
async function translated(write?: (request: TextRequest) => string) {
  const store = open();
  const model = fake(write);
  const { documentId, jobIds } = store.submit(doc(PAGES));
  const runner = runnerFor(store, model.provider);
  await runner.drain();
  for (const blockId of ["j1-s1", "j1-s2"]) store.blocks.request(documentId, blockId, "fr", { provider: "ollama" });
  store.blocks.request(documentId, "j1-s2", "resume", { provider: "ollama" });
  await runner.drain();
  return { store, model, runner, documentId, jobIds };
}
const CORRECTED = { title: "Titre corrigé", text: "## Texte corrigé\nSuite." };

test("règles d'une correction : celles d'une sortie du modèle, et une ligne bornée pour un titre", () => {
  const declared = { outputs: { title: { source: "titre" }, text: {} } };
  assert.deepEqual(checkCorrection({ title: " Titre ", text: "Texte.\nSuite." }, ["title", "text"], declared, 300), { outputs: { title: "Titre", text: "Texte.\nSuite." } });
  // Sans sorties nommées : un texte seul, sous le nom « text ».
  assert.deepEqual(checkCorrection({ text: "Ligne.\nAutre." }, ["text"], {}, 300), { outputs: { text: "Ligne.\nAutre." } });
  const refused = (value: unknown, requested = ["title", "text"]) => {
    const result = checkCorrection(value, requested, declared, 300);
    assert.ok("refusal" in result, `accepté : ${JSON.stringify(value)}`);
    return result.refusal;
  };
  assert.equal(refused("texte").field, undefined);
  assert.deepEqual([refused({ text: "T" }).field, refused({ title: "T", text: " " }).field], ["title", "text"]);
  assert.equal(refused({ title: "T", text: "x", note: "y" }).field, "note");
  assert.equal(refused({ title: "Inventé", text: "x" }, ["text"]).field, "title");
  assert.deepEqual(refused({ title: "Deux\nlignes", text: "x" }), { reason: "multiline", field: "title", message: "« title » doit tenir sur une ligne." });
  assert.match(refused({ title: "a".repeat(301), text: "x" }).message, /title.*300/);
  assert.deepEqual([refused("texte").reason, refused({ text: "T" }).reason, refused({ title: "T", text: "x", note: "y" }).reason, refused({ title: "a".repeat(301), text: "x" }).reason],
    ["shape", "empty", "unexpected", "too_long"]);
  // Le texte principal, lui, porte autant de lignes qu'il faut.
  assert.ok("outputs" in checkCorrection({ title: "T", text: `${"a".repeat(400)}\n\nb` }, ["title", "text"], declared, 300));
});

test("correction enregistrée : affichée à la place du résultat du modèle, qui n'est pas écrasé", async () => {
  const { store, documentId } = await translated();
  assert.deepEqual(store.blocks.saveCorrection(documentId, "j1-s2", "fr", CORRECTED), { outcome: "saved" });
  const shown = transformOf(store, documentId, "j1-s2");
  assert.equal(shown.state, "done");
  assert.deepEqual(shown.result!.outputs, CORRECTED);
  assert.equal(shown.result!.text, CORRECTED.text);
  assert.match(shown.result!.manual!.at, /^\d{4}-\d\d-\d\dT/);
  assert.deepEqual([shown.result!.provider, shown.result!.model, shown.result!.stale], ["ollama", "defaut", false]);
  // L'autre note et l'autre transformation ne sont pas touchées.
  assert.equal(transformOf(store, documentId, "j1-s1").result!.manual, undefined);
  assert.equal(transformOf(store, documentId, "j1-s2", "resume").result!.manual, undefined);

  // En base : le résultat du modèle est toujours là, à côté.
  const db = new DatabaseSync(join(dataDir, "vision.sqlite"));
  const row = db.prepare("SELECT result, result_outputs, manual, manual_outputs FROM block_transforms WHERE transform_id = 'fr' AND block_id = 'j1-s2'").get() as Record<string, string>;
  db.close();
  assert.equal(row.result, "# Texte du modèle\nSuite.");
  assert.deepEqual(JSON.parse(row.result_outputs!), { title: "Titre du modèle", text: "# Texte du modèle\nSuite." });
  assert.deepEqual([row.manual, JSON.parse(row.manual_outputs!)], [CORRECTED.text, CORRECTED]);

  // Rouverte, la base rend la correction ; retirée, le résultat du modèle revient.
  store.close();
  const reopened = open();
  assert.deepEqual(transformOf(reopened, documentId, "j1-s2").result!.outputs, CORRECTED);
  assert.equal(reopened.blocks.removeCorrection(documentId, "j1-s2", "fr"), "removed");
  const back = transformOf(reopened, documentId, "j1-s2");
  assert.deepEqual(back.result!.outputs, { title: "Titre du modèle", text: "# Texte du modèle\nSuite." });
  assert.equal(back.result!.manual, undefined);
  assert.equal(reopened.blocks.removeCorrection(documentId, "j1-s2", "fr"), "missing");
  reopened.close();
});

test("transformation à texte seul : la correction est un texte, sous « text »", async () => {
  const { store, documentId } = await translated();
  assert.deepEqual(store.blocks.saveCorrection(documentId, "j1-s2", "resume", { text: "Résumé corrigé." }), { outcome: "saved" });
  const shown = transformOf(store, documentId, "j1-s2", "resume");
  assert.equal(shown.result!.text, "Résumé corrigé.");
  assert.equal(shown.result!.outputs, undefined);
  assert.ok(shown.result!.manual);
  store.close();
});

test("enregistrement refusé : clés, texte vide, titre sur plusieurs lignes ; rien n'est écrit", async () => {
  const { store, documentId } = await translated();
  const save = (blockId: string, outputs: unknown, id = "fr") => store.blocks.saveCorrection(documentId, blockId, id, outputs);
  assert.deepEqual(save("j1-s2", { title: "T", text: "" }), { outcome: "invalid", reason: "empty", field: "text", message: "« text » doit être un texte non vide." });
  assert.equal((save("j1-s2", { text: "Sans titre." }) as { field?: string }).field, "title");
  assert.equal((save("j1-s2", { title: "Deux\nlignes", text: "x" }) as { field?: string }).field, "title");
  // La note sans titre propre n'a pas de titre à corriger.
  assert.equal((save("j1-s1", { title: "Inventé", text: "x" }) as { field?: string }).field, "title");
  assert.equal(save("j1-s2", ["x"]).outcome, "invalid");
  assert.equal(transformOf(store, documentId, "j1-s2").result!.manual, undefined);
  // Bloc, transformation ou résultat absents.
  assert.equal(save("j9-s1", CORRECTED).outcome, "missing");
  assert.equal(save("j1-s2", CORRECTED, "inconnue").outcome, "missing");
  assert.equal(save("j1-s1", { text: "x" }, "resume").outcome, "no_result");
  // Pendant un calcul : refusé.
  assert.equal(store.blocks.request(documentId, "j1-s2", "fr", { provider: "ollama" }), "queued");
  assert.equal(save("j1-s2", CORRECTED).outcome, "busy");
  store.close();
});

test("lectures : exports et article publié prennent la correction ; l'empreinte de l'article change", async () => {
  const { store, documentId } = await translated();
  const article = () => {
    const rendered = renderArticle(profile.publish!, profile.assembly!, "fr", blockOf(store, documentId, "j1-s2"));
    assert.ok(rendered.ok, JSON.stringify(rendered));
    return rendered.article;
  };
  const before = article();
  assert.equal(before.title, "Titre du modèle");
  store.blocks.saveCorrection(documentId, "j1-s2", "fr", CORRECTED);
  const after = article();
  assert.equal(after.title, "Titre corrigé");
  assert.match(after.html, /<h4>Texte corrigé<\/h4>/);
  assert.notEqual(after.sha256, before.sha256, "une correction après publication rend l'article à republier");

  const view = store.blocks.list(documentId)!;
  const text = exportText(view);
  assert.match(text, /title : Titre corrigé\n## Texte corrigé\nSuite\./);
  assert.match(text, /\[Corrigé à la main le \d{4}-\d\d-\d\d\]/);
  assert.doesNotMatch(text, /Titre du modèle/);
  const exported = (exportJson(view) as { blocks: { id: string; transforms: { id: string; text: string; outputs?: unknown; manual?: { at: string } }[] }[] })
    .blocks.find((block) => block.id === "j1-s2")!.transforms;
  const fr = exported.find((item) => item.id === "fr")!;
  assert.deepEqual([fr.text, fr.outputs], [CORRECTED.text, CORRECTED]);
  assert.ok(fr.manual!.at);
  assert.equal(exported.find((item) => item.id === "resume")!.manual, undefined);
  store.close();
});

test("péremption : la source change, la correction reste, périmée ; réenregistrée, elle est à jour", async () => {
  const { store, documentId, jobIds } = await translated();
  store.blocks.saveCorrection(documentId, "j1-s2", "fr", CORRECTED);
  // Le texte lu de la seconde note change.
  store.addReview(jobIds[0]!, JSON.parse(page(["1", null, "La sala abre a las nueve."], ["2", "Del horario", "Segunda nota, revisada."])), "local");
  const stale = transformOf(store, documentId, "j1-s2");
  assert.equal(stale.state, "stale");
  assert.equal(stale.result!.stale, true);
  assert.deepEqual(stale.result!.outputs, CORRECTED);
  assert.ok(stale.result!.manual);
  const blocked = renderArticle(profile.publish!, profile.assembly!, "fr", blockOf(store, documentId, "j1-s2"));
  assert.deepEqual(blocked, { ok: false, blockers: [{ code: "translation_stale", detail: "fr" }] });

  // Déclarée à jour : réenregistrée, elle est rattachée à l'empreinte courante.
  assert.equal(store.blocks.saveCorrection(documentId, "j1-s2", "fr", CORRECTED).outcome, "saved");
  assert.deepEqual([transformOf(store, documentId, "j1-s2").state, transformOf(store, documentId, "j1-s2").result!.stale], ["done", false]);
  store.close();

  // Une entrée appliquée du glossaire change : périmée aussi (note 1, qui contient le terme).
  const first = open();
  first.blocks.saveCorrection(documentId, "j1-s1", "fr", { text: "La salle ouvre à neuf heures." });
  assert.equal(transformOf(first, documentId, "j1-s1").state, "done");
  first.close();
  const changed = open(new Map([[profile.id, { ...profile, glossary: [{ source: "sala", targets: { fr: "pièce" } }] }]]));
  const kept = transformOf(changed, documentId, "j1-s1");
  assert.deepEqual([kept.state, kept.result!.text], ["stale", "La salle ouvre à neuf heures."]);
  changed.close();
});

test("un titre source apparaît après la correction : périmée, et le titre devient un champ à remplir", async () => {
  const { store, documentId, jobIds } = await translated();
  store.blocks.saveCorrection(documentId, "j1-s1", "fr", { text: "Texte corrigé." });
  store.addReview(jobIds[0]!, JSON.parse(page(["1", "De la sala", "La sala abre a las nueve."], ["2", "Del horario", "Segunda nota."])), "local");
  assert.equal(transformOf(store, documentId, "j1-s1").state, "stale");
  assert.equal((store.blocks.saveCorrection(documentId, "j1-s1", "fr", { text: "Texte corrigé." }) as { field?: string }).field, "title");
  assert.equal(store.blocks.saveCorrection(documentId, "j1-s1", "fr", { title: "De la salle", text: "Texte corrigé." }).outcome, "saved");
  assert.equal(transformOf(store, documentId, "j1-s1").state, "done");
  store.close();
});

test("relance du modèle : refusée sans demande explicite ; acceptée, le nouveau résultat remplace la correction", async () => {
  let reply = "Second résultat.";
  const { store, documentId, runner, model } = await translated((request) =>
    JSON.stringify({ ...(request.prompt.includes("TITRE :") && { title: "Titre du modèle" }), text: reply === "" ? "# Texte du modèle\nSuite." : reply }));
  reply = "";
  store.blocks.saveCorrection(documentId, "j1-s2", "fr", CORRECTED);
  const calls = model.texts.length;
  assert.equal(store.blocks.request(documentId, "j1-s2", "fr", { provider: "ollama" }), "manual");
  await runner.drain();
  assert.equal(model.texts.length, calls, "rien n'est parti au modèle");
  assert.deepEqual(transformOf(store, documentId, "j1-s2").result!.outputs, CORRECTED);

  // Demande explicite, mais le modèle échoue : la correction reste.
  reply = "x";
  const failing = fake(() => "pas du JSON");
  assert.equal(store.blocks.request(documentId, "j1-s2", "fr", { provider: "ollama" }, { replaceManual: true }), "queued");
  assert.deepEqual(transformOf(store, documentId, "j1-s2").result!.outputs, CORRECTED, "en attente : la correction reste lue");
  await runnerFor(store, failing.provider).drain();
  const failed = transformOf(store, documentId, "j1-s2");
  assert.equal(failed.state, "error");
  assert.deepEqual(failed.result!.outputs, CORRECTED);
  assert.equal(store.blocks.request(documentId, "j1-s2", "fr", { provider: "ollama" }), "manual", "toujours protégée après l'échec");

  // Demande explicite aboutie : le nouveau résultat remplace la correction.
  reply = "Second résultat.";
  assert.equal(store.blocks.request(documentId, "j1-s2", "fr", { provider: "ollama" }, { replaceManual: true }), "queued");
  await runner.drain();
  const redone = transformOf(store, documentId, "j1-s2");
  assert.deepEqual([redone.state, redone.result!.text, redone.result!.manual], ["done", "Second résultat.", undefined]);
  assert.equal(store.blocks.removeCorrection(documentId, "j1-s2", "fr"), "missing");
  store.close();
});

test("enregistrer une correction après un échec du modèle : l'erreur s'efface, la correction parle", async () => {
  const { store, documentId } = await translated();
  const failing = fake(() => "pas du JSON");
  store.blocks.request(documentId, "j1-s2", "fr", { provider: "ollama" });
  await runnerFor(store, failing.provider).drain();
  assert.equal(transformOf(store, documentId, "j1-s2").state, "error");
  assert.equal(store.blocks.saveCorrection(documentId, "j1-s2", "fr", CORRECTED).outcome, "saved");
  const shown = transformOf(store, documentId, "j1-s2");
  assert.deepEqual([shown.state, shown.error, shown.result!.text], ["done", undefined, CORRECTED.text]);
  store.close();
});

test("relance de lot : une correction périmée est sautée et nommée, jamais mise en file", async () => {
  const { store, documentId, jobIds, runner, model } = await translated();
  store.blocks.saveCorrection(documentId, "j1-s2", "fr", CORRECTED);
  // Les deux notes changent : les deux traductions sont périmées, une seule est corrigée à la main.
  store.addReview(jobIds[0]!, JSON.parse(page(["1", null, "La sala abre a las diez."], ["2", "Del horario", "Segunda nota, revisada."])), "local");
  assert.deepEqual(["j1-s1", "j1-s2"].map((id) => transformOf(store, documentId, id).state), ["stale", "stale"]);
  const calls = model.texts.length;
  const result = store.blocks.requestMany(documentId, { transformIds: ["fr"], target: () => ({ provider: "ollama" }) });
  assert.deepEqual(result, { queued: [{ blockId: "j1-s1", transformId: "fr" }], manual: [{ blockId: "j1-s2", transformId: "fr" }] });
  await runner.drain();
  assert.equal(model.texts.length, calls + 1);
  const kept = transformOf(store, documentId, "j1-s2");
  assert.deepEqual([kept.state, kept.result!.outputs], ["stale", CORRECTED]);
  store.close();
});

test("un bloc dont l'identité change n'hérite pas de la correction", async () => {
  const { store, documentId, jobIds } = await translated();
  store.blocks.saveCorrection(documentId, "j1-s2", "fr", CORRECTED);
  // Le numéro de la seconde note change : c'est un autre bloc.
  store.addReview(jobIds[0]!, JSON.parse(page(["1", null, "La sala abre a las nueve."], ["5", "Del horario", "Segunda nota."])), "local");
  assert.deepEqual(transformOf(store, documentId, "j1-s2"), { id: "fr", state: "absent" });
  assert.equal(store.blocks.saveCorrection(documentId, "j1-s2", "fr", CORRECTED).outcome, "no_result");
  store.close();
});

test("migration vers la version 12 : colonnes ajoutées à une base de version 11, résultats gardés, réouverture sans effet", async () => {
  const { store, documentId } = await translated();
  store.close();
  // Base ramenée à la version 11 : sans les colonnes de la correction.
  const db = new DatabaseSync(join(dataDir, "vision.sqlite"));
  for (const column of ["manual", "manual_outputs", "manual_sha256", "manual_at"]) db.exec(`ALTER TABLE block_transforms DROP COLUMN ${column}`);
  db.exec("PRAGMA user_version = 11");
  db.close();
  for (let pass = 0; pass < 3; pass++) {
    const reopened = open();
    const shown = transformOf(reopened, documentId, "j1-s2");
    assert.deepEqual(shown.result!.outputs, pass === 0 ? { title: "Titre du modèle", text: "# Texte du modèle\nSuite." } : CORRECTED);
    assert.equal(reopened.blocks.saveCorrection(documentId, "j1-s2", "fr", CORRECTED).outcome, "saved");
    reopened.close();
    const check = new DatabaseSync(join(dataDir, "vision.sqlite"));
    assert.equal((check.prepare("PRAGMA user_version").get() as { user_version: number }).user_version, 15);
    const columns = (check.prepare("PRAGMA table_info(block_transforms)").all() as { name: string }[]).map((row) => row.name);
    assert.equal(columns.filter((name) => name.startsWith("manual")).length, 4);
    // Numéro de version perdu sur une base déjà à jour : la réouverture ne casse rien et ne perd pas la correction.
    if (pass === 1) check.exec("PRAGMA user_version = 11");
    check.close();
  }
});
