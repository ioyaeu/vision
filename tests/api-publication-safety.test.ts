// Garde-fous de la publication, sur un faux site qui se comporte comme un vrai réseau (identifiants
// propres à chaque site, article programmé mis en ligne par une date passée, adresse seule embarquée) :
// aucune écriture sur un identifiant non vérifié ni sur un statut supposé. Données fictives.
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { describe, test } from "node:test";
import { PAGES, SITES, TOKEN, cleanups, confirmAll, results, start, writes } from "./publication-helpers.ts";
import type { Started } from "./publication-helpers.ts";
import { fakeWordPress } from "./wordpress-fake.ts";

const postWrites = (s: Started, path: RegExp) => writes(s.wp).filter((made) => path.test(made.path));
const cellOf = async (s: Started, documentId: number, language: string, block = 0) => (await s.overview(documentId)).blocks[block].languages[language];
async function correct(s: Started, jobId: number, page: number, change: (segments: any[]) => void): Promise<void> {
  const corrected = structuredClone(PAGES[page]) as any[];
  change(corrected);
  assert.equal((await s.req("POST", `/jobs/${jobId}/reviews`, { data: corrected })).status, 201);
}

describe("1. identifiant rendu par la liaison : vérifié sur le site visé avant toute écriture", () => {
  test("blogId intervertis : l'identifiant désigne un autre article du site visé, en ligne → refus, rien n'est écrit", async () => {
    // « fr » et « en » intervertis : la liaison crée son brouillon sur le site anglais, et rend un identifiant
    // qui, sur le site français, est celui d'un article en ligne sans rapport.
    const s = await start({ sites: { ru: SITES.ru, fr: { path: "", blogId: 3 }, en: { path: "/en", blogId: 1 } } });
    const victim = s.wp.seed("fr", { title: "Article en ligne sans rapport", content: "<p>À conserver.</p>", status: "publish", date: "2020-01-01T00:00:00" });
    const before = structuredClone(s.wp.post("fr", victim)!);
    const { documentId } = await s.submit([1, 2]);
    await s.translate(documentId, "j1-s1", ["fr"]);
    const outcomes = await s.publish(documentId, "j1-s1", { languages: ["ru", "fr"], confirm: confirmAll });
    assert.equal(s.wp.site("en").posts[0]!.id, victim, "même identifiant sur deux sites : c'est le cas à couvrir");
    assert.deepEqual(results(outcomes), [["ru", "created"], ["fr", "failed", "site_mismatch"]]);
    assert.match(outcomes[1].message, /blogId/);
    assert.match(outcomes[1].message, /« fr »/);
    assert.deepEqual(s.wp.post("fr", victim), before, "l'article en ligne n'a pas bougé");
    assert.deepEqual(postWrites(s, /^\/wp-json\/wp\/v2\/posts(\/\d+)?$/), [], "aucune écriture sur le site français");
    assert.equal((await cellOf(s, documentId, "fr")).article, undefined, "aucun lien n'est gardé vers cet article");
    // Nouvel essai sans corriger le réglage : toujours rien d'écrit, et pas de second brouillon orphelin.
    const again = await s.publish(documentId, "j1-s1", { languages: ["fr"], confirm: confirmAll });
    assert.equal(again[0].result, "failed");
    assert.deepEqual(s.wp.post("fr", victim), before);
    assert.equal(s.wp.site("en").posts.length, 1);
    assert.equal(s.wp.site("fr").posts.length, 1);
  });

  test("site d'un autre fuseau : le brouillon de liaison porte une date de modification décalée de quelques heures → reconnu quand même", async () => {
    // Constaté sur un réseau dont un site n'a pas le fuseau des autres : la date GMT de modification du brouillon
    // tout juste créé y retarde de deux heures. Ce n'est pas un autre article : le titre provisoire et le lien le disent.
    const s = await start({ wp: { linkedModifiedSkewHours: { en: -2, fr: 3 } } });
    const { documentId } = await s.submit([1, 2]);
    await s.translate(documentId, "j1-s1", ["fr", "en"]);
    const outcomes = await s.publish(documentId, "j1-s1", { languages: ["ru", "fr", "en"], confirm: confirmAll });
    assert.deepEqual(results(outcomes), [["ru", "created"], ["fr", "created"], ["en", "created"]]);
    assert.equal(s.wp.site("en").posts.length, 1, "un seul brouillon anglais, celui de la liaison");
    assert.equal(s.wp.site("fr").posts.length, 1);
  });

  test("brouillon provisoire complété et mis en ligne à la main entre deux essais : pas d'écrasement sans confirmations", async () => {
    const s = await start();
    const { documentId } = await s.submit([1, 2]);
    await s.translate(documentId, "j1-s1", ["fr"]);
    s.wp.failNext((made) => made.method === "POST" && /^\/wp-json\/wp\/v2\/posts\/\d+$/.test(made.path), 500);
    assert.deepEqual(results(await s.publish(documentId, "j1-s1", { languages: ["ru", "fr"], confirm: confirmAll })), [["ru", "created"], ["fr", "failed", "server"]]);
    const draft = s.wp.site("fr").posts[0]!;
    assert.match(draft.title, /^From ru: /);
    s.wp.edit("fr", draft.id, { title: "Saisi à la main", content: "<p>Ma traduction.</p>", status: "publish", date: "2026-01-02T08:00:00" });
    const kept = await s.publish(documentId, "j1-s1", { languages: ["fr"], confirm: confirmAll });
    assert.deepEqual([results(kept), kept[0].detail], [[["fr", "blocked", "provisional_changed"]], "overwrite"]);
    assert.deepEqual([draft.title, draft.content, draft.status], ["Saisi à la main", "<p>Ma traduction.</p>", "publish"]);
    assert.equal(kept[0].status, "publish");
    // L'écrasement confirmé ne suffit pas : l'article est en ligne, et l'application le sait maintenant.
    const online = await s.req("POST", `/documents/${documentId}/blocks/j1-s1/publish`, { destinationId: s.destinationId, languages: ["fr"], confirm: { ...confirmAll, overwrite: true } });
    assert.deepEqual([online.status, online.body.error.details.confirm, online.body.error.details.online], [409, ["online"], [{ language: "fr", status: "publish" }]]);
    assert.equal(draft.content, "<p>Ma traduction.</p>");
    assert.deepEqual(results(await s.publish(documentId, "j1-s1", { languages: ["fr"], confirm: { ...confirmAll, overwrite: true, online: true } })), [["fr", "updated"]]);
    assert.deepEqual([draft.title, draft.status, draft.date], ["Prikaz n° 1", "publish", "2026-01-02T08:00:00"], "contenu remplacé ; statut et date intacts");
  });

  test("brouillon provisoire supprimé sur le site : signalé disparu, rien n'est recréé d'office", async () => {
    const s = await start();
    const { documentId } = await s.submit([1, 2]);
    await s.translate(documentId, "j1-s1", ["fr"]);
    s.wp.failNext((made) => made.method === "POST" && /^\/wp-json\/wp\/v2\/posts\/\d+$/.test(made.path), 500);
    await s.publish(documentId, "j1-s1", { languages: ["ru", "fr"], confirm: confirmAll });
    s.wp.site("fr").posts.length = 0;
    assert.deepEqual(results(await s.publish(documentId, "j1-s1", { languages: ["fr"], confirm: confirmAll })), [["fr", "blocked", "remote_missing"]]);
    assert.equal(s.wp.site("fr").posts.length, 0);
  });

  test("test de connexion : la correspondance chemin ↔ identifiant de site est dite vérifiée, non vérifiée ou contradictoire", async () => {
    const s = await start();
    const first = (await s.req("POST", `/destinations/${s.destinationId}/test`)).body;
    assert.deepEqual([first.ok, first.blogIds, first.sites.map((site: any) => site.blog)], [true, "unverified", ["unverified", "unverified", "unverified"]]);
    // Une liaison réussie prouve la correspondance des sites qu'elle a reliés.
    const { documentId } = await s.submit([1, 2]);
    await s.translate(documentId, "j1-s1", ["fr"]);
    await s.publish(documentId, "j1-s1", { languages: ["ru", "fr"], confirm: confirmAll });
    const second = (await s.req("POST", `/destinations/${s.destinationId}/test`)).body;
    assert.deepEqual([second.blogIds, Object.fromEntries(second.sites.map((site: any) => [site.language, site.blog]))], ["unverified", { ru: "verified", fr: "verified", en: "unverified" }]);
    // Deux langues sur le même identifiant de site avec deux chemins : contradiction, dite avant tout envoi.
    const twice = await start({ sites: { ru: SITES.ru, fr: SITES.fr, en: { path: "/en", blogId: 1 } } });
    const third = (await twice.req("POST", `/destinations/${twice.destinationId}/test`)).body;
    assert.deepEqual([third.ok, third.blogIds, Object.fromEntries(third.sites.map((site: any) => [site.language, site.blog]))], [false, "conflict", { ru: "unverified", fr: "conflict", en: "conflict" }]);
    assert.equal(writes(twice.wp).length, 0, "le test n'écrit rien");
  });
});

describe("2. article qui n'est pas un brouillon : jamais de date ni de statut, confirmation « online » à chaque envoi", () => {
  test("article programmé rattaché : il n'est pas mis en ligne par une date passée", async () => {
    const s = await start();
    const { documentId, jobIds } = await s.submit([1, 2]);
    const existing = s.wp.seed("ru", { title: "Annonce programmée", content: "<p>À paraître.</p>", status: "future", date: "2999-10-04T12:00:00" });
    const attached = await s.req("POST", `/documents/${documentId}/blocks/j1-s1/publication/ru/attach`, { destinationId: s.destinationId, postId: existing });
    assert.deepEqual([attached.status, attached.body.article.status], [200, "future"]);
    const path = `/documents/${documentId}/blocks/j1-s1/publish`;
    // Dès la demande : le statut connu exige la confirmation nommée.
    const refused = await s.req("POST", path, { destinationId: s.destinationId, languages: ["ru"], confirm: { ...confirmAll, overwrite: true } });
    assert.deepEqual([refused.status, refused.body.error.code, refused.body.error.details.confirm, refused.body.error.details.online], [409, "confirmation_required", ["online"], [{ language: "ru", status: "future" }]]);
    assert.equal(writes(s.wp).length, 0);
    assert.deepEqual(results(await s.publish(documentId, "j1-s1", { languages: ["ru"], confirm: { ...confirmAll, overwrite: true, online: true } })), [["ru", "updated"]]);
    const post = s.wp.post("ru", existing)!;
    assert.deepEqual([post.status, post.date, post.title], ["future", "2999-10-04T12:00:00", "Приказъ № 1."], "contenu remplacé, toujours programmé à la même date");
    const sent = postWrites(s, /^\/ru\/wp-json\/wp\/v2\/posts\/\d+$/).map((made) => Object.keys(made.body).sort());
    assert.deepEqual(sent, [["categories", "comment_status", "content", "ping_status", "title"]], "ni date ni statut ne sont envoyés");
    // À chaque envoi : une correction ultérieure redemande la confirmation.
    await correct(s, jobIds[0]!, 1, (segments) => { segments[0].texte = "Первый приказ, исправленный."; });
    const second = await s.req("POST", path, { destinationId: s.destinationId, languages: ["ru"], confirm: { overwrite: true } });
    assert.deepEqual([second.status, second.body.error.details.confirm], [409, ["online"]]);
    assert.doesNotMatch(post.content, /исправленный/);
    assert.deepEqual(results(await s.publish(documentId, "j1-s1", { languages: ["ru"], confirm: { online: true } })), [["ru", "updated"]]);
    assert.match(post.content, /исправленный/);
    assert.deepEqual([post.status, post.date], ["future", "2999-10-04T12:00:00"]);
  });

  test("brouillon mis en ligne ou programmé sur le site depuis l'envoi : le statut est relu, la confirmation exigée, la date jamais envoyée", async () => {
    const s = await start();
    const { documentId, jobIds } = await s.submit([1, 2]);
    await s.publish(documentId, "j1-s1", { languages: ["ru"], confirm: confirmAll });
    const post = s.wp.site("ru").posts[0]!;
    s.wp.edit("ru", post.id, { status: "future", date: "2999-01-01T09:00:00" });
    await correct(s, jobIds[0]!, 1, (segments) => { segments[0].texte = "Первый приказ, исправленный."; });
    // L'application le croit encore en brouillon : c'est la relecture du statut, à l'envoi, qui bloque.
    const blocked = await s.publish(documentId, "j1-s1", { languages: ["ru"], confirm: { overwrite: true } });
    assert.deepEqual([results(blocked), blocked[0].detail, blocked[0].status], [[["ru", "blocked", "online_article"]], "online", "future"]);
    assert.deepEqual([post.status, post.date], ["future", "2999-01-01T09:00:00"]);
    assert.doesNotMatch(post.content, /исправленный/);
    const cell = await cellOf(s, documentId, "ru");
    assert.deepEqual([cell.article.status, cell.outcome.reason], ["future", "online_article"]);
    assert.deepEqual(results(await s.publish(documentId, "j1-s1", { languages: ["ru"], confirm: { overwrite: true, online: true } })), [["ru", "updated"]]);
    assert.deepEqual([post.status, post.date], ["future", "2999-01-01T09:00:00"], "ni mis en ligne ni redaté");
    assert.match(post.content, /исправленный/);
    assert.equal(postWrites(s, /\/posts\/\d+$/).some((made) => "date" in made.body || "status" in made.body), false);
  });

  test("un brouillon garde sa mise à jour complète, date comprise, sans confirmation de plus", async () => {
    const s = await start();
    const { documentId, jobIds } = await s.submit([1, 2]);
    await s.publish(documentId, "j1-s1", { languages: ["ru"], confirm: confirmAll });
    await correct(s, jobIds[0]!, 1, (segments) => { segments[0].date = "05/10/1928"; });
    assert.deepEqual(results(await s.publish(documentId, "j1-s1", { languages: ["ru"] })), [["ru", "updated"]]);
    assert.deepEqual([s.wp.site("ru").posts[0]!.status, s.wp.site("ru").posts[0]!.date], ["draft", "1928-10-05T12:00:00"]);
  });
});

describe("3. jeton lié à l'origine et au compte", () => {
  test("changer l'adresse ou le compte efface le jeton, et le dit ; le nouvel hôte ne le reçoit jamais", async () => {
    const s = await start();
    const other = await fakeWordPress({ token: TOKEN });
    cleanups.push(() => other.close());
    const body = { name: "Site fictif", baseUrl: s.wp.url, account: "scribe", sites: SITES };
    // Nom ou sites modifiés : le jeton reste.
    const renamed = await s.req("PUT", `/destinations/${s.destinationId}`, { ...body, name: "Site renommé", sites: { ru: SITES.ru } });
    assert.deepEqual([renamed.status, renamed.body.token.present, renamed.body.tokenCleared], [200, true, undefined]);
    // Adresse modifiée (autre port : autre origine).
    const moved = await s.req("PUT", `/destinations/${s.destinationId}`, { ...body, baseUrl: other.url });
    assert.deepEqual([moved.status, moved.body.token.present, moved.body.tokenCleared], [200, false, true]);
    const tested = await s.req("POST", `/destinations/${s.destinationId}/test`);
    assert.deepEqual([tested.body.ok, tested.body.code], [false, "no_token"]);
    assert.equal(other.calls.length, 0, "rien n'est envoyé au nouvel hôte");
    // Compte modifié.
    assert.equal((await s.req("PUT", `/destinations/${s.destinationId}`, body)).body.tokenCleared, undefined, "plus de jeton à effacer");
    assert.equal((await s.req("PUT", `/destinations/${s.destinationId}/token`, { token: TOKEN })).status, 200);
    const account = await s.req("PUT", `/destinations/${s.destinationId}`, { ...body, account: "autre" });
    assert.deepEqual([account.body.token.present, account.body.tokenCleared], [false, true]);
    assert.equal((await s.req("GET", "/destinations")).body.destinations[0].token.present, false);
  });

  test("adresse changée directement dans la base : le chiffré ne se lit pas pour une autre origine", async () => {
    const s = await start();
    const other = await fakeWordPress({ token: TOKEN });
    cleanups.push(() => other.close());
    for (const [column, value] of [["base_url", other.url], ["account", "autre"]] as const) {
      const db = new DatabaseSync(join(s.dataDir, "vision.sqlite"));
      const saved = db.prepare(`SELECT ${column} AS value FROM destinations WHERE id = ?`).get(s.destinationId) as { value: string };
      db.prepare(`UPDATE destinations SET ${column} = ? WHERE id = ?`).run(value, s.destinationId);
      const listed = (await s.req("GET", "/destinations")).body.destinations[0];
      assert.deepEqual([listed.token.present, listed.token.unreadable], [true, true], column);
      assert.deepEqual((await s.req("POST", `/destinations/${s.destinationId}/test`)).body.code, "no_token", column);
      db.prepare(`UPDATE destinations SET ${column} = ? WHERE id = ?`).run(saved.value, s.destinationId);
      db.close();
    }
    assert.equal(other.calls.length, 0);
    assert.equal((await s.req("POST", `/destinations/${s.destinationId}/test`)).body.ok, true, "réglages d'origine : le jeton se lit de nouveau");
  });
});

describe("4. adresse seule dans un paragraphe", () => {
  test("le site n'embarque rien : l'adresse part neutralisée, et se lit comme elle a été écrite", async () => {
    const s = await start({ wp: { failOnEmbed: true } });
    const { documentId } = await s.submit([9]);
    assert.deepEqual(results(await s.publish(documentId, "j1-s1", { languages: ["ru"], confirm: confirmAll })), [["ru", "created"]]);
    assert.deepEqual(s.wp.embedded, []);
    const { content } = s.wp.site("ru").posts[0]!;
    assert.equal(content.includes("://"), false, content);
    assert.match(content, /<p>https:&#47;&#47;exemple\.test\/video<\/p>/);
  });
});

describe("5. rapprochement avec un article existant : numéro complet et forme d'un titre d'ordre", () => {
  test("un titre libre qui contient un chiffre ne se rapproche pas d'un ordre de ce numéro", async () => {
    const s = await start();
    const { documentId } = await s.submit([7]);
    const category = s.wp.category("ru", "Приказы");
    s.wp.seed("ru", { title: "Приказ № 2", status: "publish", date: "1928-10-08T12:00:00", categories: [category] });
    assert.deepEqual(results(await s.publish(documentId, "j1-s1", { languages: ["ru"], confirm: confirmAll })), [["ru", "created"]]);
    assert.equal(s.wp.site("ru").posts.at(-1)!.title, "О 2-мъ слетѣ");
  });

  test("« № 7а » n'est pas « № 7 » : titres des trois langues, rapprochement, et « créer quand même »", async () => {
    const s = await start();
    const { documentId } = await s.submit([6]);
    await s.translate(documentId, "j1-s1");
    const category = s.wp.category("ru", "Приказы");
    s.wp.seed("ru", { title: "Приказ № 7", status: "publish", date: "1928-10-07T12:00:00", categories: [category] });
    // Le numéro est dans le titre, mais ce n'est pas un titre d'ordre.
    s.wp.seed("ru", { title: "Отчётъ о приказѣ № 7а", status: "publish", date: "1928-10-07T12:00:00", categories: [category] });
    const view = await s.overview(documentId);
    assert.deepEqual(["ru", "fr", "en"].map((language) => view.blocks[0].languages[language].title), ["Приказъ № 7а.", "Prikaz n° 7а", "Prikaz No. 7а"]);
    assert.deepEqual(results(await s.publish(documentId, "j1-s1", { confirm: confirmAll })), [["ru", "created"], ["fr", "created"], ["en", "created"]]);
    assert.deepEqual([s.wp.site("fr").posts[0]!.title, s.wp.site("en").posts[0]!.title], ["Prikaz n° 7а", "Prikaz No. 7а"]);

    // Même numéro complet, même jour, forme d'un titre d'ordre : équivalent ; l'utilisateur rattache ou crée quand même.
    const other = await start();
    const again = await other.submit([6]);
    const rubric = other.wp.category("ru", "Приказы");
    const twin = other.wp.seed("ru", { title: "Приказ № 7А", status: "publish", date: "1928-10-07T09:00:00", categories: [rubric] });
    const found = await other.publish(again.documentId, "j1-s1", { languages: ["ru"], confirm: confirmAll });
    assert.deepEqual([results(found), found[0].candidates.map((candidate: any) => candidate.postId)], [[["ru", "blocked", "equivalent_found"]], [twin]]);
    assert.equal(writes(other.wp).length, 0);
    const both = await other.req("POST", `/documents/${again.documentId}/blocks/j1-s1/publish`, { destinationId: other.destinationId, languages: ["ru"], confirm: { ...confirmAll, attach: true, createAnyway: true } });
    assert.deepEqual([both.status, both.body.error.code], [400, "invalid_request"]);
    assert.deepEqual(results(await other.publish(again.documentId, "j1-s1", { languages: ["ru"], confirm: { ...confirmAll, createAnyway: true } })), [["ru", "created"]]);
    assert.deepEqual(other.wp.site("ru").posts.map((post) => [post.title, post.status]), [["Приказ № 7А", "publish"], ["Приказъ № 7а.", "draft"]]);
  });
});

describe("6. titre relu avec ses entités", () => {
  test("réponse de la création perdue : la reprise reconnaît son propre brouillon et n'en crée pas un second", async () => {
    const s = await start();
    const { documentId } = await s.submit([8]);
    s.wp.loseNext((made) => made.method === "POST" && made.path === "/ru/wp-json/wp/v2/posts");
    assert.deepEqual(results(await s.publish(documentId, "j1-s1", { languages: ["ru"], confirm: confirmAll })), [["ru", "failed", "server"]]);
    const [draft] = s.wp.site("ru").posts;
    assert.equal(draft!.title, "L&#039;ordre &amp; l&#039;&#91;avis&#93; &lt;b&gt;", "le site garde le titre tel qu'il a été envoyé");
    const found = await s.publish(documentId, "j1-s1", { languages: ["ru"], confirm: confirmAll });
    assert.deepEqual(results(found), [["ru", "blocked", "equivalent_found"]]);
    assert.deepEqual(found[0].candidates, [{ postId: draft!.id, title: "L'ordre & l'[avis] <b>", status: "draft", link: `${s.wp.url}/ru/?p=${draft!.id}` }]);
    assert.equal(s.wp.site("ru").posts.length, 1);
    assert.deepEqual(results(await s.publish(documentId, "j1-s1", { languages: ["ru"], confirm: { ...confirmAll, attach: true } })), [["ru", "attached"]]);
    assert.equal(s.wp.site("ru").posts.length, 1);
  });
});

describe("7. liaison interrompue", () => {
  test("réponse de la liaison perdue : la reprise retrouve le brouillon provisoire, sans second article ni brouillon orphelin", async () => {
    const s = await start();
    const { documentId } = await s.submit([1, 2]);
    await s.translate(documentId, "j1-s1", ["fr"]);
    s.wp.loseNext((made) => made.path.endsWith("/create-translation"));
    assert.deepEqual(results(await s.publish(documentId, "j1-s1", { languages: ["ru", "fr"], confirm: confirmAll })), [["ru", "created"], ["fr", "failed", "server"]]);
    assert.deepEqual(s.wp.site("fr").posts.map((post) => post.title), ["From ru: Приказъ № 1."]);
    assert.deepEqual(results(await s.publish(documentId, "j1-s1", { languages: ["fr"], confirm: confirmAll })), [["fr", "created"]]);
    assert.deepEqual(s.wp.site("fr").posts.map((post) => [post.title, post.status]), [["Prikaz n° 1", "draft"]]);
    assert.deepEqual(s.wp.site("ru").posts[0]!.translations, { 1: s.wp.site("fr").posts[0]!.id });
    assert.equal((await cellOf(s, documentId, "fr")).article.linked, true);
    assert.equal(s.wp.calls.filter((made) => made.path.endsWith("/create-translation")).length, 1, "la liaison n'est pas redemandée");
  });

  test("un vieux brouillon « From … » du même titre n'est pas pris pour celui de l'essai", async () => {
    const s = await start();
    const { documentId } = await s.submit([1, 2]);
    await s.translate(documentId, "j1-s1", ["fr"]);
    await s.publish(documentId, "j1-s1", { languages: ["ru"], confirm: confirmAll });
    const old = s.wp.seed("fr", { title: "From ru: Приказъ № 1.", content: "<p>Ancien essai, repris à la main.</p>", status: "draft", modified: "2020-01-01T00:00:00" });
    s.wp.loseNext((made) => made.path.endsWith("/create-translation"));
    await s.publish(documentId, "j1-s1", { languages: ["fr"], confirm: confirmAll });
    assert.deepEqual(results(await s.publish(documentId, "j1-s1", { languages: ["fr"], confirm: confirmAll })), [["fr", "created"]]);
    assert.equal(s.wp.post("fr", old)!.content, "<p>Ancien essai, repris à la main.</p>");
    assert.deepEqual(s.wp.site("fr").posts.map((post) => post.title), ["From ru: Приказъ № 1.", "Prikaz n° 1"]);
  });

  test("deux ordres de même titre : le brouillon orphelin du premier n'est pas adopté par le second, rien n'y est écrit", async () => {
    const s = await start();
    // Premier ordre : la réponse de la liaison se perd, son brouillon provisoire reste sur le site, et l'essai est abandonné.
    const first = await s.submit([1, 2]);
    await s.translate(first.documentId, "j1-s1", ["fr"]);
    s.wp.loseNext((made) => made.path.endsWith("/create-translation"));
    assert.deepEqual(results(await s.publish(first.documentId, "j1-s1", { languages: ["ru", "fr"], confirm: confirmAll })), [["ru", "created"], ["fr", "failed", "server"]]);
    const orphan = { ...s.wp.site("fr").posts[0]! };
    assert.equal(orphan.title, "From ru: Приказъ № 1.");

    // Second ordre, même numéro donc même titre, dans la même séance : sa liaison échoue avant d'avoir rien créé.
    const second = await s.submit([1, 2]);
    const blockId = (await s.overview(second.documentId)).blocks[0].id;
    await s.translate(second.documentId, blockId, ["fr"]);
    const confirm = { ...confirmAll, createAnyway: true };
    s.wp.failNext((made) => made.path.endsWith("/create-translation"), 500);
    assert.deepEqual(results(await s.publish(second.documentId, blockId, { languages: ["ru", "fr"], confirm })), [["ru", "created"], ["fr", "failed", "server"]]);
    assert.equal(s.wp.site("fr").posts.length, 1, "seul le brouillon du premier ordre est là");

    // La reprise ne prend pas ce brouillon pour le sien : il existait avant sa demande de liaison.
    assert.deepEqual(results(await s.publish(second.documentId, blockId, { languages: ["fr"], confirm })), [["fr", "created"]]);
    assert.deepEqual(s.wp.post("fr", orphan.id), orphan, "rien n'est écrit dans le brouillon de l'autre ordre");
    assert.deepEqual(s.wp.site("fr").posts.map((post) => post.title), ["From ru: Приказъ № 1.", "Prikaz n° 1"]);
    const mine = s.wp.site("fr").posts[1]!;
    assert.deepEqual(s.wp.site("ru").posts[1]!.translations, { 1: mine.id });
    assert.equal(postWrites(s, new RegExp(`^/wp-json/wp/v2/posts/${orphan.id}$`)).length, 0);
    // La reprise du premier ordre, elle, retrouve toujours son propre brouillon.
    assert.deepEqual(results(await s.publish(first.documentId, "j1-s1", { languages: ["fr"], confirm })), [["fr", "created"]]);
    assert.deepEqual(s.wp.site("ru").posts[0]!.translations, { 1: orphan.id });
    assert.equal(s.wp.site("fr").posts.length, 2);
  });

  test("le plus grand identifiant ne se lit pas : le relevé retient les brouillons déjà présents, la garde est la même", async () => {
    const s = await start();
    const { documentId } = await s.submit([1, 2]);
    await s.translate(documentId, "j1-s1", ["fr"]);
    await s.publish(documentId, "j1-s1", { languages: ["ru"], confirm: confirmAll });
    const other = s.wp.seed("fr", { title: "From ru: Приказъ № 1.", content: "<p>Autre ordre.</p>", status: "draft" });
    s.wp.failNext((made) => made.query.get("orderby") === "id", 400);
    s.wp.failNext((made) => made.path.endsWith("/create-translation"), 500);
    assert.deepEqual(results(await s.publish(documentId, "j1-s1", { languages: ["fr"], confirm: confirmAll })), [["fr", "failed", "server"]]);
    assert.deepEqual(results(await s.publish(documentId, "j1-s1", { languages: ["fr"], confirm: confirmAll })), [["fr", "created"]]);
    assert.equal(s.wp.post("fr", other)!.content, "<p>Autre ordre.</p>");
    assert.equal(s.wp.site("fr").posts.length, 2);
    assert.equal(s.wp.calls.filter((made) => made.query.get("orderby") === "id").length, 1, "le relevé est pris une fois, avant la première demande");
  });

  test("refus « existe déjà » : un brouillon provisoire de même titre présent avant la demande n'est pas adopté", async () => {
    const s = await start();
    const { documentId } = await s.submit([1, 2]);
    await s.translate(documentId, "j1-s1", ["fr"]);
    await s.publish(documentId, "j1-s1", { languages: ["ru"], confirm: confirmAll });
    // Le brouillon d'un autre ordre de même titre, et une traduction reliée à la main que l'application ne connaît pas.
    const other = s.wp.seed("fr", { title: "From ru: Приказъ № 1.", content: "<p>Autre ordre.</p>", status: "draft" });
    const manual = s.wp.seed("fr", { title: "Traduction faite à la main", status: "publish", date: "1930-01-01T12:00:00" });
    s.wp.site("ru").posts[0]!.translations = { 1: manual };
    assert.deepEqual(results(await s.publish(documentId, "j1-s1", { languages: ["fr"], confirm: confirmAll })), [["fr", "failed", "translation_exists"]]);
    assert.equal(s.wp.post("fr", other)!.content, "<p>Autre ordre.</p>");
    assert.equal(postWrites(s, /^\/wp-json\/wp\/v2\/posts/).length, 0);
  });

  test("la route répond que la traduction existe déjà : jamais de création non reliée", async () => {
    const s = await start();
    const { documentId } = await s.submit([1, 2]);
    await s.translate(documentId, "j1-s1", ["fr"]);
    await s.publish(documentId, "j1-s1", { languages: ["ru"], confirm: confirmAll });
    // Une traduction faite et reliée à la main sur le site, que l'application ne connaît pas.
    const manual = s.wp.seed("fr", { title: "Traduction faite à la main", status: "publish", date: "1930-01-01T12:00:00" });
    s.wp.site("ru").posts[0]!.translations = { 1: manual };
    const outcomes = await s.publish(documentId, "j1-s1", { languages: ["fr"], confirm: confirmAll });
    assert.deepEqual(results(outcomes), [["fr", "failed", "translation_exists"]]);
    assert.match(outcomes[0].message, /[Rr]attache/);
    assert.equal(s.wp.site("fr").posts.length, 1, "aucun article non relié n'est créé");
    assert.equal(postWrites(s, /^\/wp-json\/wp\/v2\/posts/).length, 0);
  });
});

describe("8. « Publier en brouillon tous les blocs prêts » et les articles en ligne", () => {
  test("un bloc dont un article est en ligne ne part pas sans la confirmation « online »", async () => {
    const s = await start();
    const { documentId, jobIds } = await s.submit([1, 2]);
    await s.publish(documentId, "j1-s1", { languages: ["ru"], confirm: confirmAll });
    await s.publish(documentId, "j1-s2", { languages: ["ru"], confirm: confirmAll });
    const post = s.wp.site("ru").posts[0]!;
    s.wp.edit("ru", post.id, { status: "publish" });
    assert.equal((await s.req("POST", `/documents/${documentId}/publication/refresh`, { destinationId: s.destinationId })).status, 200);
    await correct(s, jobIds[0]!, 1, (segments) => { segments[0].texte = "Первый приказ, исправленный."; segments[1].texte = "Второй приказ, исправленный, начат и"; });
    const path = `/documents/${documentId}/publish`;
    const cautious = await s.req("POST", path, { destinationId: s.destinationId, languages: ["ru"], confirm: { ...confirmAll, overwrite: true } });
    assert.deepEqual(cautious.body.queued, [{ blockId: "j1-s2", languages: ["ru"] }]);
    assert.deepEqual(cautious.body.skipped, [{ blockId: "j1-s1", reasons: [{ code: "online", detail: "ru" }] }]);
    await s.runner.drain();
    assert.doesNotMatch(post.content, /исправленный/);
    const sent = await s.req("POST", path, { destinationId: s.destinationId, languages: ["ru"], confirm: { ...confirmAll, overwrite: true, online: true } });
    assert.deepEqual(sent.body.queued, [{ blockId: "j1-s1", languages: ["ru"] }]);
    await s.runner.drain();
    assert.match(post.content, /исправленный/);
    assert.equal(post.status, "publish");
  });
});

describe("10. rattacher pendant un envoi du même bloc", () => {
  test("refusé tant qu'une demande attend ou tourne pour ce bloc", async () => {
    const s = await start();
    const { documentId } = await s.submit([1, 2]);
    const existing = s.wp.seed("ru", { title: "Ordre saisi autrement", status: "publish", date: "1928-10-04T12:00:00" });
    s.store.setPaused(true);
    assert.equal((await s.req("POST", `/documents/${documentId}/blocks/j1-s1/publish`, { destinationId: s.destinationId, languages: ["ru"], confirm: confirmAll })).status, 202);
    const refused = await s.req("POST", `/documents/${documentId}/blocks/j1-s1/publication/ru/attach`, { destinationId: s.destinationId, postId: existing });
    assert.deepEqual([refused.status, refused.body.error.code], [409, "conflict"]);
    assert.equal((await cellOf(s, documentId, "ru")).article, undefined);
    assert.equal(s.wp.calls.length, 0, "le site n'est même pas interrogé");
    // Un autre bloc du même document n'est pas concerné.
    assert.equal((await s.req("POST", `/documents/${documentId}/blocks/j1-s2/publication/ru/attach`, { destinationId: s.destinationId, postId: existing })).status, 200);
    assert.equal((await s.req("POST", `/documents/${documentId}/blocks/j1-s1/publish/cancel`)).status, 200);
    s.store.setPaused(false);
  });
});

describe("relecture du service : un article du site n'appartient qu'à un bloc", () => {
  test("un article déjà lié à un bloc ne se rattache pas à un second, ni à la main ni par l'équivalent trouvé", async () => {
    const s = await start();
    const first = await s.submit([1, 2]);
    await s.publish(first.documentId, "j1-s1", { languages: ["ru"], confirm: confirmAll });
    const post = s.wp.site("ru").posts[0]!;
    // Le même ordre, numérisé une seconde fois dans un autre document.
    const second = await s.submit([1, 2]);
    const blockId = `j${second.jobIds[0]}-s1`;
    const found = await s.publish(second.documentId, blockId, { languages: ["ru"], confirm: confirmAll });
    assert.deepEqual([results(found), found[0].candidates[0].postId], [[["ru", "blocked", "equivalent_found"]], post.id]);
    const twice = await s.publish(second.documentId, blockId, { languages: ["ru"], confirm: { ...confirmAll, attach: true } });
    assert.deepEqual(results(twice), [["ru", "blocked", "equivalent_found"]]);
    assert.match(twice[0].message, /déjà celui d'un autre bloc/);
    const manual = await s.req("POST", `/documents/${second.documentId}/blocks/${blockId}/publication/ru/attach`, { destinationId: s.destinationId, postId: post.id });
    assert.deepEqual([manual.status, manual.body.error.code], [409, "article_in_use"]);
    assert.equal((await cellOf(s, second.documentId, "ru")).article, undefined);
    // Les deux issues restent : oublier l'autre lien puis rattacher, ou créer quand même.
    assert.deepEqual(results(await s.publish(second.documentId, blockId, { languages: ["ru"], confirm: { ...confirmAll, createAnyway: true } })), [["ru", "created"]]);
    assert.equal(s.wp.site("ru").posts.length, 2);
  });
});

describe("11. oublier un lien orphelin", () => {
  test("le lien s'oublie par sa propre clé : celui du bloc courant, de même identifiant, reste", async () => {
    const s = await start();
    const { documentId, jobIds } = await s.submit([1, 2]);
    await s.publish(documentId, "j1-s1", { languages: ["ru"], confirm: confirmAll });
    const first = s.wp.site("ru").posts[0]!.id;
    // En-tête corrigé : l'identité du bloc change, son identifiant d'écran reste « j1-s1 ».
    await correct(s, jobIds[0]!, 1, (segments) => { segments[0].numero = "№ 8"; });
    await s.publish(documentId, "j1-s1", { languages: ["ru"] });
    let view = await s.overview(documentId);
    const second = view.blocks[0].languages.ru.article;
    assert.notEqual(second.postId, first);
    assert.deepEqual(view.orphans.map((orphan: any) => [orphan.blockId, orphan.language, orphan.postId]), [["j1-s1", "ru", first]]);
    const orphan = view.orphans[0];
    assert.ok(Number.isInteger(orphan.id) && orphan.id !== second.id, "chaque lien porte sa clé");
    assert.equal((await s.req("DELETE", `/documents/${documentId}/publications/${orphan.id}`)).status, 200);
    view = await s.overview(documentId);
    assert.deepEqual(view.orphans, []);
    assert.equal(view.blocks[0].languages.ru.article.postId, second.postId, "le lien du bloc courant n'est pas touché");
    assert.equal((await s.req("DELETE", `/documents/${documentId}/publications/${orphan.id}`)).status, 404);
    // Un lien d'un autre document ne s'oublie pas par celui-ci.
    const elsewhere = await s.submit([1]);
    assert.equal((await s.req("DELETE", `/documents/${elsewhere.documentId}/publications/${second.id}`)).status, 404);
    assert.equal((await s.overview(documentId)).blocks[0].languages.ru.article.postId, second.postId);
    assert.equal(s.wp.site("ru").posts.length, 2, "rien n'est supprimé sur le site");
  });
});
