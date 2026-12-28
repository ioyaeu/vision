// Article mis à jour à la main sur le site : à l'actualisation, l'application constate qu'il porte ce
// qu'elle enverrait et l'enregistre comme envoyé, sans rien écrire. Un article retouché autrement reste
// « modifié sur le site ». Faux site local, données fictives.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { comparableHtml } from "../src/publishing/service.ts";
import { SITES, confirmAll, start, writes } from "./publication-helpers.ts";
import type { Started } from "./publication-helpers.ts";

const refresh = (s: Started, documentId: number) => s.req("POST", `/documents/${documentId}/publication/refresh`, { destinationId: s.destinationId });
const cell = async (s: Started, documentId: number, language: string) => (await s.overview(documentId)).blocks[0].languages[language];
const preview = async (s: Started, documentId: number, language: string) => {
  const reply = await s.req("GET", `/documents/${documentId}/blocks/j1-s1/publication/${language}/preview?destination=${s.destinationId}`);
  assert.equal(reply.status, 200, reply.text);
  return reply.body as { title: string; html: string; date: string };
};

/** Un ordre envoyé en russe et en français, puis sa traduction corrigée : l'article français est « à mettre à jour ». */
async function corrected() {
  const s = await start();
  const { documentId } = await s.submit([1, 2]);
  await s.translate(documentId, "j1-s1", ["fr"]);
  await s.publish(documentId, "j1-s1", { languages: ["ru", "fr"], confirm: confirmAll });
  const reply = await s.req("PUT", `/documents/${documentId}/blocks/j1-s1/transforms/fr/correction`, { outputs: { text: "L'ordre corrigé.\nSeconde ligne." } });
  assert.equal(reply.status, 200, reply.text);
  assert.equal((await cell(s, documentId, "fr")).action, "update");
  const [post] = s.wp.site("fr").posts;
  return { s, documentId, post: post! };
}

describe("comparaison des contenus", () => {
  test("seules les réécritures du site sont ignorées ; une très longue suite de zéros ne coûte rien", () => {
    assert.equal(comparableHtml("<p>l&#39;a<br />b</p>\r\n"), comparableHtml("<p>l&#039;a<br>b</p>"));
    assert.equal(comparableHtml("&#0;&#000;&#0038;"), "&#0;&#0;&#38;");
    assert.notEqual(comparableHtml("<p>a b</p>"), comparableHtml("<p>a  b</p>"));
    assert.notEqual(comparableHtml("<p>A</p>"), comparableHtml("<p>a</p>"));
    const started = Date.now();
    comparableHtml(`&#${"0".repeat(2_000_000)}`);
    assert.ok(Date.now() - started < 1000);
  });
});

describe("article conforme constaté à l'actualisation", () => {
  test("le site porte ce qui serait envoyé, à la mise en forme du site près : enregistré comme envoyé, rien n'est écrit", async () => {
    const { s, documentId, post } = await corrected();
    const { html } = await preview(s, documentId, "fr");
    assert.match(html, /&#039;/);
    // Le site réécrit les entités numériques et les retours à la ligne à sa façon.
    s.wp.edit("fr", post.id, { content: html.replaceAll("&#039;", "&#39;").replaceAll("<br>", "<br />").replaceAll("\n", "\r\n") });
    const before = writes(s.wp).length;
    const view = (await refresh(s, documentId)).body;
    assert.equal(writes(s.wp).length, before);
    assert.deepEqual([view.blocks[0].languages.fr.state, view.blocks[0].languages.fr.action], ["draft", null]);
    // Constaté une fois : l'état tient sans nouvel appel, et un envoi n'a plus rien à faire.
    assert.deepEqual([(await cell(s, documentId, "fr")).state, (await cell(s, documentId, "fr")).action], ["draft", null]);
  });

  test("article remis en ligne sans changement de contenu : il n'est pas dit modifié", async () => {
    const { s, documentId } = await corrected();
    const [post] = s.wp.site("ru").posts;
    s.wp.edit("ru", post!.id, { status: "publish" });
    const view = (await refresh(s, documentId)).body;
    assert.deepEqual([view.blocks[0].languages.ru.state, view.blocks[0].languages.ru.action], ["online", null]);
  });

  test("retouché autrement sur le site : il reste « modifié », et l'envoi reste à faire", async () => {
    const { s, documentId, post } = await corrected();
    const { html } = await preview(s, documentId, "fr");
    for (const content of [`${html}\n<p>Ajout fait sur le site.</p>`, html.replace("corrigé", "corrige"), `<h2>Titre</h2>\n${html}`]) {
      s.wp.edit("fr", post.id, { content });
      const view = (await refresh(s, documentId)).body;
      assert.deepEqual([view.blocks[0].languages.fr.state, view.blocks[0].languages.fr.action], ["modified", "update"], content.slice(0, 40));
    }
  });

  test("même contenu mais autre titre, ou autre jour : pas conforme", async () => {
    const { s, documentId, post } = await corrected();
    const { html, title } = await preview(s, documentId, "fr");
    s.wp.edit("fr", post.id, { content: html, title: `${title} (bis)` });
    assert.equal((await refresh(s, documentId)).body.blocks[0].languages.fr.state, "modified");
    s.wp.edit("fr", post.id, { title, date: "1930-01-01T12:00:00" });
    assert.equal((await refresh(s, documentId)).body.blocks[0].languages.fr.state, "modified");
    // Le même jour à une autre heure (fuseau du site) : conforme.
    s.wp.edit("fr", post.id, { date: "1928-10-04T10:00:00" });
    assert.deepEqual([(await refresh(s, documentId)).body.blocks[0].languages.fr.state, (await cell(s, documentId, "fr")).action], ["draft", null]);
  });

  test("rubrique ajoutée sur le site (un classement fait à la main) : conforme, et une mise à jour la garde", async () => {
    const { s, documentId, post } = await corrected();
    const { html } = await preview(s, documentId, "fr");
    const sent = [...post.categories];
    // Le brouillon français, créé vide par le module de langues avec la rubrique par défaut du site, ne l'a pas gardée.
    assert.deepEqual(sent.map((id) => s.wp.site("fr").categories.find((category) => category.id === id)!.name), ["Prikazy"]);
    const [chapter, section] = [s.wp.category("fr", "Chapitre"), s.wp.category("fr", "Section")];
    s.wp.edit("fr", post.id, { content: html, categories: [chapter, ...sent, section] });
    const view = (await refresh(s, documentId)).body;
    assert.deepEqual([view.blocks[0].languages.fr.state, view.blocks[0].languages.fr.action], ["draft", null]);
    // Nouvelle correction, nouvel envoi, sans confirmation d'écrasement : les rubriques du site restent, celles de l'application aussi.
    assert.equal((await s.req("PUT", `/documents/${documentId}/blocks/j1-s1/transforms/fr/correction`, { outputs: { text: "Encore corrigé." } })).status, 200);
    const outcomes = await s.publish(documentId, "j1-s1", { languages: ["fr"], confirm: confirmAll });
    assert.deepEqual(outcomes.map((outcome: any) => [outcome.language, outcome.result]), [["fr", "updated"]]);
    const after = s.wp.post("fr", post.id)!;
    assert.match(after.content, /Encore corrigé/);
    assert.deepEqual([...after.categories].sort(), [chapter, ...sent, section].sort());
  });

  test("brouillon de traduction retrouvé après un envoi interrompu, rangé à la main entre-temps : sa rubrique est gardée", async () => {
    const s = await start();
    const { documentId } = await s.submit([1, 2]);
    await s.translate(documentId, "j1-s1", ["fr"]);
    await s.publish(documentId, "j1-s1", { languages: ["ru"], confirm: confirmAll });
    // La réponse de la liaison se perd : le brouillon existe sur le site, l'application ne le sait pas.
    s.wp.loseNext((call) => call.path.endsWith("create-translation"));
    await s.publish(documentId, "j1-s1", { languages: ["fr"], confirm: confirmAll });
    const [draft] = s.wp.site("fr").posts;
    const chapter = s.wp.category("fr", "Chapitre");
    s.wp.edit("fr", draft!.id, { categories: [chapter] });
    const outcomes = await s.publish(documentId, "j1-s1", { languages: ["fr"], confirm: confirmAll });
    assert.deepEqual(outcomes.map((outcome: any) => outcome.result), ["created"]);
    const names = s.wp.post("fr", draft!.id)!.categories.map((id) => s.wp.site("fr").categories.find((category) => category.id === id)!.name);
    assert.deepEqual(names, ["Chapitre", "Prikazy"]);
    assert.equal(s.wp.site("fr").posts.length, 1);
  });

  test("rubrique de l'application retirée, commentaires ou rétroliens rouverts sur le site : pas conforme, un envoi y changerait quelque chose", async () => {
    const { s, documentId, post } = await corrected();
    const { html } = await preview(s, documentId, "fr");
    const sent = [...post.categories];
    const other = s.wp.category("fr", "Ajoutée sur le site");
    for (const changes of [{ categories: [other] }, { categories: sent, comment_status: "open" }, { comment_status: "closed", ping_status: "open" }]) {
      s.wp.edit("fr", post.id, { content: html, ...changes });
      const view = (await refresh(s, documentId)).body;
      assert.deepEqual([view.blocks[0].languages.fr.state, view.blocks[0].languages.fr.action], ["modified", "update"], JSON.stringify(changes));
    }
    // Tout remis comme l'application l'enverrait : conforme.
    const before = writes(s.wp).length;
    s.wp.edit("fr", post.id, { ping_status: "closed" });
    const view = (await refresh(s, documentId)).body;
    assert.deepEqual([view.blocks[0].languages.fr.state, view.blocks[0].languages.fr.action, writes(s.wp).length], ["draft", null, before]);
  });

  test("rubrique propre à la destination : elle compte comme celles du gabarit", async () => {
    const s = await start({ sites: { ...SITES, fr: { ...SITES.fr, categories: [{ name: "Extra" }] } } as never });
    const extra = s.wp.category("fr", "Extra");
    const { documentId } = await s.submit([1, 2]);
    await s.translate(documentId, "j1-s1", ["fr"]);
    await s.publish(documentId, "j1-s1", { languages: ["ru", "fr"], confirm: confirmAll });
    assert.equal((await s.req("PUT", `/documents/${documentId}/blocks/j1-s1/transforms/fr/correction`, { outputs: { text: "Texte corrigé." } })).status, 200);
    const [post] = s.wp.site("fr").posts;
    assert.ok(post!.categories.includes(extra));
    const { html } = await preview(s, documentId, "fr");
    const all = [...post!.categories];
    // Retirée à la main sur le site : un envoi la remettrait, l'article n'est pas conforme.
    s.wp.edit("fr", post!.id, { content: html, categories: all.filter((id) => id !== extra) });
    assert.deepEqual([(await refresh(s, documentId)).body.blocks[0].languages.fr.state, (await cell(s, documentId, "fr")).action], ["modified", "update"]);
    // Toutes ses rubriques, contenu mis à jour à la main : conforme.
    s.wp.edit("fr", post!.id, { categories: all });
    assert.deepEqual([(await refresh(s, documentId)).body.blocks[0].languages.fr.state, (await cell(s, documentId, "fr")).action], ["draft", null]);
  });

  test("un article que le site ne laisse pas relire en entier n'interrompt pas l'actualisation : il garde son état", async () => {
    const { s, documentId, post } = await corrected();
    const { html } = await preview(s, documentId, "fr");
    s.wp.edit("fr", post.id, { content: html });
    s.wp.failNext((call) => call.method === "GET" && call.path.endsWith(`/posts/${post.id}`) && (call.query.get("_fields") ?? "").includes("content"), 200, "pas du JSON");
    const reply = await refresh(s, documentId);
    assert.equal(reply.status, 200, reply.text);
    assert.equal(reply.body.blocks[0].languages.fr.state, "modified");
    // Au relevé suivant, relu normalement : conforme.
    assert.equal((await refresh(s, documentId)).body.blocks[0].languages.fr.state, "draft");
  });

  test("conforme : la date tenue pour envoyée est celle de l'article d'aujourd'hui", async () => {
    const { s, documentId, post } = await corrected();
    const { html, date } = await preview(s, documentId, "fr");
    s.wp.edit("fr", post.id, { content: html });
    await refresh(s, documentId);
    const record = s.store.publications.records(documentId).find((candidate) => candidate.language === "fr")!;
    assert.equal(record.sentDate, date);
    assert.equal(record.seenModified, record.remoteModified);
  });

  test("un article rattaché, jamais envoyé par l'application, n'est pas déclaré envoyé", async () => {
    const s = await start();
    const { documentId } = await s.submit([1, 2]);
    const { html, title, date } = await preview(s, documentId, "ru");
    const id = s.wp.seed("ru", { title, content: html, date, status: "publish" });
    const attach = await s.req("POST", `/documents/${documentId}/blocks/j1-s1/publication/ru/attach`, { destinationId: s.destinationId, postId: id });
    assert.equal(attach.status, 200, attach.text);
    assert.equal((await refresh(s, documentId)).body.blocks[0].languages.ru.state, "attached");
  });
});
