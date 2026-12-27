// Dates perdues à la mise en ligne : WordPress remplace la date d'un brouillon mis en ligne par une
// modification groupée. L'application le voit en actualisant, le dit, et remet la date sur demande :
// elle seule, sur les seuls articles en ligne qu'elle a créés. Faux site local, données fictives.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { PAGES, confirmAll, start, writes } from "./publication-helpers.ts";
import type { Started } from "./publication-helpers.ts";

// L'instant de la mise en ligne groupée : maintenant, à l'heure du site.
const BULK = new Date().toISOString().slice(0, 19);
const dates = (s: Started, language: string) => s.wp.site(language).posts.map((post) => post.date);
/** Mise en ligne groupée : statut et date changent ensemble, comme sur un vrai site. */
const bulkPublish = (s: Started, language: string) => { for (const post of s.wp.site(language).posts) s.wp.edit(language, post.id, { status: "publish", date: BULK }); };
const refresh = (s: Started, documentId: number) => s.req("POST", `/documents/${documentId}/publication/refresh`, { destinationId: s.destinationId });
const restore = (s: Started, documentId: number, body: unknown = { destinationId: s.destinationId }) => s.req("POST", `/documents/${documentId}/publication/dates`, body);

async function published(languages = ["ru", "fr"]) {
  const s = await start();
  const { documentId } = await s.submit([1, 2]);
  await s.translate(documentId, "j1-s1", ["fr"]);
  await s.publish(documentId, "j1-s1", { languages, confirm: confirmAll });
  return { s, documentId };
}

describe("dates perdues à la mise en ligne", () => {
  test("vues à l'actualisation : jour du site et jour attendu, sans rien écrire ; un brouillon ou une date juste ne sont pas signalés", async () => {
    const { s, documentId } = await published();
    assert.equal((await s.overview(documentId)).lostDates, 0);
    bulkPublish(s, "ru");
    const before = writes(s.wp).length;
    // Lire l'état n'appelle pas le site : rien n'est encore su.
    assert.equal((await s.overview(documentId)).lostDates, 0);
    const view = (await refresh(s, documentId)).body;
    assert.equal(view.lostDates, 1);
    assert.deepEqual(view.blocks[0].languages.ru.lostDate, { site: BULK.slice(0, 10), expected: "1928-10-04" });
    assert.equal(view.blocks[0].languages.fr.lostDate, undefined);
    assert.equal(writes(s.wp).length, before);
    // Un décalage horaire du site ne change pas le jour : ce n'est pas une date perdue.
    s.wp.edit("ru", s.wp.site("ru").posts[0]!.id, { date: "1928-10-04T10:20:11" });
    assert.equal((await refresh(s, documentId)).body.lostDates, 0);
  });

  test("rétablies : seule la date part, l'article reste en ligne, le reste ne bouge pas", async () => {
    const { s, documentId } = await published();
    bulkPublish(s, "ru");
    bulkPublish(s, "fr");
    s.wp.edit("ru", s.wp.site("ru").posts[0]!.id, { content: "<p>Retouché sur le site.</p>" });
    await refresh(s, documentId);
    const before = writes(s.wp).length;
    const reply = await restore(s, documentId);
    assert.equal(reply.status, 200, reply.text);
    assert.deepEqual([reply.body.restored, reply.body.skipped, reply.body.overview.lostDates], [2, [], 0]);
    assert.deepEqual(writes(s.wp).slice(before).map((made) => made.body), [{ date: "1928-10-04T12:00:00" }, { date: "1928-10-04T12:00:00" }]);
    assert.deepEqual([dates(s, "ru"), dates(s, "fr")], [["1928-10-04T12:00:00"], ["1928-10-04T12:00:00"]]);
    const [post] = s.wp.site("ru").posts;
    assert.deepEqual([post!.status, post!.content], ["publish", "<p>Retouché sur le site.</p>"]);
    // Modifié sur le site avant nous : l'écran continue de le dire, un envoi continue de demander confirmation.
    assert.equal((await s.overview(documentId)).blocks[0].languages.ru.state, "modified");
    // Une seconde demande ne trouve rien à faire.
    const again = await restore(s, documentId);
    assert.deepEqual([again.body.restored, again.body.skipped], [0, []]);
    assert.equal(writes(s.wp).length, before + 2);
  });

  test("article que personne d'autre n'a touché : rétablir sa date ne le fait pas passer pour modifié sur le site", async () => {
    const { s, documentId } = await published(["ru"]);
    const [post] = s.wp.site("ru").posts;
    // Mis en ligne par vision elle-même dans le passé, ou date de modification inchangée : seul l'horodatage relevé compte.
    Object.assign(post!, { status: "publish", date: BULK });
    await refresh(s, documentId);
    assert.equal((await restore(s, documentId)).body.restored, 1);
    assert.equal((await s.overview(documentId)).blocks[0].languages.ru.state, "online");
  });

  test("jamais touchés : brouillon, programmé, privé, article rattaché, disparu, date à venir", async () => {
    for (const status of ["draft", "future", "private", "pending"]) {
      const { s, documentId } = await published(["ru"]);
      s.wp.edit("ru", s.wp.site("ru").posts[0]!.id, { status, date: "2090-01-01T00:00:00" });
      await refresh(s, documentId);
      const before = writes(s.wp).length;
      assert.deepEqual([(await restore(s, documentId)).body.restored, writes(s.wp).length], [0, before], status);
    }
    const s = await start();
    const { documentId } = await s.submit([1, 2]);
    const mine = s.wp.seed("ru", { title: "Saisi à la main", status: "publish", date: BULK });
    assert.equal((await s.req("POST", `/documents/${documentId}/blocks/j1-s1/publication/ru/attach`, { destinationId: s.destinationId, postId: mine })).status, 200);
    assert.equal((await refresh(s, documentId)).body.lostDates, 0, "la date d'un article rattaché est celle de son auteur");
    assert.equal((await restore(s, documentId)).body.restored, 0);
    assert.equal(s.wp.post("ru", mine)!.date, BULK);
  });

  test("changé entre l'actualisation et la demande : l'état du site au moment d'écrire décide, et l'écart est dit", async () => {
    const { s, documentId } = await published();
    bulkPublish(s, "ru");
    bulkPublish(s, "fr");
    await refresh(s, documentId);
    s.wp.edit("ru", s.wp.site("ru").posts[0]!.id, { status: "draft" });
    s.wp.site("fr").posts.length = 0;
    const before = writes(s.wp).length;
    const reply = await restore(s, documentId);
    assert.equal(reply.body.restored, 0);
    assert.deepEqual(reply.body.skipped, [{ blockId: "j1-s1", language: "ru", reason: "not_online" }, { blockId: "j1-s1", language: "fr", reason: "remote_missing" }]);
    assert.equal(writes(s.wp).length, before);
    assert.deepEqual(reply.body.overview.blocks[0].languages.fr.blockers, [{ code: "remote_missing", detail: "fr" }]);
  });

  test("panne en cours de route : ce qui est rétabli reste su, la demande se relance", async () => {
    const { s, documentId } = await published();
    bulkPublish(s, "ru");
    bulkPublish(s, "fr");
    await refresh(s, documentId);
    s.wp.failNext((made) => made.method === "POST" && made.path.startsWith("/wp-json"), 500, { code: "rest_x", message: "panne" });
    const failed = await restore(s, documentId);
    assert.equal(failed.status, 502, failed.text);
    assert.equal(dates(s, "fr")[0], BULK);
    const done = await restore(s, documentId);
    assert.equal(done.status, 200, done.text);
    assert.equal(done.body.overview.lostDates, 0);
    assert.equal(dates(s, "fr")[0], "1928-10-04T12:00:00");
  });

  test("la date remise est celle qui a été envoyée, jamais une lecture faite depuis et pas encore relue", async () => {
    const { s, documentId } = await published(["ru"]);
    bulkPublish(s, "ru");
    // La page est relue autrement après l'envoi : l'ordre porte maintenant une autre date.
    const known = PAGES[1];
    PAGES[1] = (known as Record<string, unknown>[]).map((segment) => (segment.numero === "№ 1" ? { ...segment, date: "04/10/1998" } : segment));
    try {
      assert.equal((await s.req("POST", "/jobs/1/attempts", {})).status, 201);
      await s.runner.drain();
      const view = (await refresh(s, documentId)).body;
      assert.match(view.blocks[0].title, /1998/);
      assert.deepEqual(view.blocks[0].languages.ru.lostDate, { site: BULK.slice(0, 10), expected: "1928-10-04" });
      assert.equal((await restore(s, documentId)).body.restored, 1);
      assert.equal(dates(s, "ru")[0], "1928-10-04T12:00:00");
    } finally {
      PAGES[1] = known;
    }
  });

  test("date corrigée à la main sur le site : ce n'est pas une date perdue", async () => {
    const { s, documentId } = await published(["ru"]);
    s.wp.edit("ru", s.wp.site("ru").posts[0]!.id, { status: "publish", date: "1928-10-14T12:00:00" });
    assert.equal((await refresh(s, documentId)).body.lostDates, 0);
    assert.equal((await restore(s, documentId)).body.restored, 0);
    assert.equal(dates(s, "ru")[0], "1928-10-14T12:00:00");
  });

  test("contenu mis à jour après la mise en ligne : la date perdue reste signalée", async () => {
    const { s, documentId } = await published(["ru"]);
    bulkPublish(s, "ru");
    await refresh(s, documentId);
    const [record] = s.store.publications.records(documentId);
    // Un envoi vers un article en ligne ne touche pas sa date : ce n'est pas lui qui dit depuis quand elle compte.
    s.store.publications.saveRecord({ ...record!, sentAt: "2099-01-01T00:00:00.000Z" });
    assert.equal((await s.overview(documentId)).lostDates, 1);
  });

  /** Lien tel que l'application le gardait avant de suivre les dates, passé par la migration. */
  function asOld(s: Started, documentId: number, changes: Record<string, unknown> = {}): void {
    const { sentDate: _date, ...record } = s.store.publications.records(documentId)[0]!;
    s.store.publications.saveRecord({ ...record, sentDateAt: new Date(Date.now() - 30 * 86_400_000).toISOString(), ...changes });
  }
  /** Relecture de toutes les pages de l'ordre № 1, telles que lues ou avec une autre date. */
  async function review(s: Started, date = "04/10/1928"): Promise<void> {
    const data = (PAGES[1] as Record<string, unknown>[]).map((segment) => (segment.numero === "№ 1" ? { ...segment, date } : segment));
    const reply = await s.req("POST", "/jobs/1/reviews", { data });
    assert.ok(reply.status === 201 || reply.status === 200, reply.text);
  }

  test("lien d'avant ce suivi : la date de l'ordre vaut s'il est relu, ou si rien n'a changé depuis l'envoi ; sinon rien n'est affirmé", async () => {
    const { s, documentId } = await published(["ru"]);
    bulkPublish(s, "ru");
    await refresh(s, documentId);
    asOld(s, documentId);
    assert.equal((await s.overview(documentId)).lostDates, 1);
    // Empreinte différente (mise en forme de l'article changée depuis) et page jamais relue : on ne sait pas.
    asOld(s, documentId, { sentSha256: "0".repeat(64) });
    assert.equal((await s.overview(documentId)).lostDates, 0);
    await review(s);
    assert.equal((await s.overview(documentId)).lostDates, 1);
  });

  test("lien d'avant ce suivi, mis en ligne il y a longtemps, puis contenu renvoyé : la date perdue reste signalée et se remet", async () => {
    const { s, documentId } = await published(["ru"]);
    const longAgo = new Date(Date.now() - 20 * 86_400_000).toISOString().slice(0, 19);
    s.wp.edit("ru", s.wp.site("ru").posts[0]!.id, { status: "publish", date: longAgo });
    asOld(s, documentId, { sentSha256: "0".repeat(64) });
    await review(s);
    assert.equal((await refresh(s, documentId)).body.lostDates, 1);
    assert.deepEqual((await s.publish(documentId, "j1-s1", { languages: ["ru"], confirm: { ...confirmAll, online: true, overwrite: true } })).map((outcome) => outcome.result), ["updated"]);
    assert.equal((await s.overview(documentId)).lostDates, 1);
    assert.equal((await restore(s, documentId)).body.restored, 1);
    assert.equal(dates(s, "ru")[0], "1928-10-04T12:00:00");
  });

  test("date corrigée et relue depuis l'envoi : c'est elle qui est remise, comme la liste le montre", async () => {
    const { s, documentId } = await published(["ru"]);
    bulkPublish(s, "ru");
    await refresh(s, documentId);
    await review(s, "14/10/1928");
    assert.deepEqual((await s.overview(documentId)).blocks[0].languages.ru.lostDate, { site: BULK.slice(0, 10), expected: "1928-10-14" });
    assert.equal((await restore(s, documentId)).body.restored, 1);
    assert.equal(dates(s, "ru")[0], "1928-10-14T12:00:00");
    assert.equal((await s.overview(documentId)).lostDates, 0);
  });

  test("pendant l'écriture : oublier, rattacher, publier, actualiser ou redemander attendent ; le lien n'est jamais réécrit d'un état périmé", async () => {
    const { s, documentId } = await published(["ru"]);
    bulkPublish(s, "ru");
    await refresh(s, documentId);
    s.wp.delayMs = 150;
    const running = restore(s, documentId);
    await new Promise((resolve) => setTimeout(resolve, 60));
    const [record] = s.store.publications.records(documentId);
    const others = [
      s.req("DELETE", `/documents/${documentId}/blocks/j1-s1/publication/ru`), s.req("DELETE", `/documents/${documentId}/publications/${record!.id}`),
      s.req("POST", `/documents/${documentId}/blocks/j1-s1/publish`, { destinationId: s.destinationId, languages: ["ru"], confirm: { ...confirmAll, online: true, overwrite: true } }),
      s.req("POST", `/documents/${documentId}/publish`, { destinationId: s.destinationId, confirm: { ...confirmAll, online: true } }),
      s.req("POST", `/documents/${documentId}/blocks/j1-s1/publication/ru/attach`, { destinationId: s.destinationId, postId: 101 }),
      refresh(s, documentId), restore(s, documentId),
    ];
    assert.deepEqual((await Promise.all(others)).map((reply) => reply.status), others.map(() => 409));
    assert.equal((await running).body.restored, 1);
    s.wp.delayMs = 0;
    // Le verrou est rendu : la suite marche.
    assert.equal((await refresh(s, documentId)).status, 200);
    assert.equal((await s.req("DELETE", `/documents/${documentId}/blocks/j1-s1/publication/ru`)).status, 200);
  });

  test("lien disparu pendant l'écriture (page supprimée) : il ne réapparaît pas", async () => {
    const { s, documentId } = await published(["ru"]);
    bulkPublish(s, "ru");
    await refresh(s, documentId);
    s.wp.delayMs = 120;
    const running = restore(s, documentId);
    await new Promise((resolve) => setTimeout(resolve, 60));
    const [record] = s.store.publications.records(documentId);
    s.store.publications.forget(documentId, record!.blockKey, "ru");
    await running;
    assert.deepEqual(s.store.publications.records(documentId), []);
    // L'actualisation non plus ne fait pas renaître un lien oublié pendant qu'elle lit le site.
    s.wp.delayMs = 0;
    s.store.publications.saveRecord(record!);
    s.wp.delayMs = 120;
    const refreshing = refresh(s, documentId);
    await new Promise((resolve) => setTimeout(resolve, 60));
    s.store.publications.forget(documentId, record!.blockKey, "ru");
    await refreshing;
    assert.deepEqual(s.store.publications.records(documentId), []);
  });

  test("contenu changé pendant l'écriture (retouche, ou filtre du site) : la date est remise, c'est dit, on s'arrête là", async () => {
    const { s, documentId } = await published();
    const [post] = s.wp.site("ru").posts;
    Object.assign(post!, { status: "publish", date: BULK });
    bulkPublish(s, "fr");
    await refresh(s, documentId);
    s.wp.before((made) => made.method === "POST", () => { post!.content = "<p>Retouché à l'instant.</p>"; });
    const reply = await restore(s, documentId);
    assert.deepEqual([reply.body.restored, reply.body.skipped], [1, [{ blockId: "j1-s1", language: "ru", reason: "content_changed" }]]);
    assert.equal(reply.body.overview.blocks[0].languages.ru.state, "modified", "un envoi demandera à l'écraser");
    assert.equal(dates(s, "fr")[0], BULK);
  });

  test("le site retire l'article de la ligne en réponse : on s'arrête là, et on le dit", async () => {
    const { s, documentId } = await published();
    bulkPublish(s, "ru");
    bulkPublish(s, "fr");
    await refresh(s, documentId);
    const [post] = s.wp.site("ru").posts;
    s.wp.after((made) => made.method === "POST", () => { post!.status = "pending"; });
    const reply = await restore(s, documentId);
    assert.deepEqual([reply.body.restored, reply.body.skipped], [0, [{ blockId: "j1-s1", language: "ru", reason: "went_offline" }]]);
    assert.equal(dates(s, "fr")[0], BULK, "les suivants ne sont pas touchés");
    assert.equal(reply.body.overview.blocks[0].languages.ru.article.status, "pending");
  });

  test("article qui porte un cadre ou un script ajoutés sur le site : non réenregistré, WordPress les retirerait", async () => {
    const { s, documentId } = await published(["ru"]);
    bulkPublish(s, "ru");
    for (const added of ["<IFRAME src='https://exemple.test'></iframe>", "<a href=\"#\" onClick=\"x()\">y</a>", "<a href=' javascript:x()'>y</a>"]) {
      s.wp.edit("ru", s.wp.site("ru").posts[0]!.id, { content: `<p>Texte.</p>${added}` });
      await refresh(s, documentId);
      const before = writes(s.wp).length;
      assert.deepEqual((await restore(s, documentId)).body.skipped, [{ blockId: "j1-s1", language: "ru", reason: "protected_html" }], added);
      assert.equal(writes(s.wp).length, before);
    }
    // Un texte qui en parle n'est pas du code.
    s.wp.edit("ru", s.wp.site("ru").posts[0]!.id, { content: "<p>Bon = onze, javascript: le mot, &lt;iframe&gt;.</p>" });
    await refresh(s, documentId);
    assert.equal((await restore(s, documentId)).body.restored, 1);
  });

  test("adresse de l'article : celle que le site donne après le changement de date est retenue", async () => {
    const { s, documentId } = await published(["ru"]);
    bulkPublish(s, "ru");
    const [post] = s.wp.site("ru").posts;
    s.wp.datedLinks = true;
    assert.match((await refresh(s, documentId)).body.blocks[0].languages.ru.article.link, new RegExp(`/${BULK.slice(0, 4)}/`));
    const { overview } = (await restore(s, documentId)).body;
    assert.equal(overview.blocks[0].languages.ru.article.link, `${s.wp.url}/ru/1928/10/04/${post!.id}/`);
  });

  test("date de l'ordre à venir : jamais écrite, l'article quitterait le site", async () => {
    const known = PAGES[1];
    PAGES[1] = (known as Record<string, unknown>[]).map((segment) => (segment.numero === "№ 1" ? { ...segment, date: "04/10/2098" } : segment));
    try {
      const { s, documentId } = await published(["ru"]);
      bulkPublish(s, "ru");
      await refresh(s, documentId);
      const before = writes(s.wp).length;
      assert.deepEqual((await restore(s, documentId)).body.skipped, [{ blockId: "j1-s1", language: "ru", reason: "future_date" }]);
      assert.deepEqual([writes(s.wp).length, s.wp.site("ru").posts[0]!.status], [before, "publish"]);
    } finally {
      PAGES[1] = known;
    }
  });

  test("demande mal formée, destination ou document inconnus : refusées", async () => {
    const { s, documentId } = await published(["ru"]);
    for (const body of [{}, { destinationId: "1" }, { destinationId: s.destinationId, autre: 1 }]) assert.equal((await restore(s, documentId, body)).status, 400, JSON.stringify(body));
    assert.equal((await restore(s, documentId, { destinationId: 9999 })).status, 404);
    assert.equal((await restore(s, 9999)).status, 404);
  });
});
