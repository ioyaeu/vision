// Client WordPress : authentification, adresses admises, erreurs explicites sans jeton ni corps brut,
// redirections, délai, annulation, taille plafonnée. Faux site local, identifiants fictifs.
import assert from "node:assert/strict";
import { after, describe, test } from "node:test";
import { WordPressError, checkBaseUrl, checkSitePath, createWordPressClient } from "../src/publishing/wordpress.ts";
import { fakeServer, json } from "./providers-helpers.ts";
import type { Handler } from "./providers-helpers.ts";
import { fakeWordPress } from "./wordpress-fake.ts";
import type { FakeWordPress } from "./wordpress-fake.ts";

const TOKEN = "JETON fictif 9Zk2 Qw7x Lm4p";
const cleanups: (() => Promise<unknown>)[] = [];
after(async () => {
  for (const cleanup of cleanups) await cleanup();
});
async function site(options: Parameters<typeof fakeWordPress>[0] = {}): Promise<FakeWordPress> {
  const fake = await fakeWordPress({ token: TOKEN, ...options });
  cleanups.push(() => fake.close());
  return fake;
}
async function server(handler: Handler) {
  const fake = await fakeServer(handler);
  cleanups.push(() => fake.close());
  return fake;
}
const client = (url: string, extra: Record<string, unknown> = {}) =>
  createWordPressClient({ baseUrl: url, account: "scribe", token: TOKEN, allowLoopbackHttp: true, ...extra });
async function failure(work: Promise<unknown>): Promise<WordPressError> {
  try {
    await work;
  } catch (error) {
    assert.ok(error instanceof WordPressError, String(error));
    return error;
  }
  assert.fail("une erreur était attendue");
}

describe("adresse d'une destination", () => {
  test("HTTPS exigé ; ni identifiants, ni requête, ni fragment dans l'adresse", () => {
    assert.equal(checkBaseUrl("https://exemple.test/").href, "https://exemple.test/");
    assert.equal(checkBaseUrl(" https://exemple.test/blog/ ").href, "https://exemple.test/blog");
    for (const address of ["http://exemple.test", "ftp://exemple.test", "exemple.test", "", "https://", "https://u:p@exemple.test", "https://exemple.test/?a=1", "https://exemple.test/#x", "javascript:alert(1)"]) {
      assert.throws(() => checkBaseUrl(address), (error: Error) => error instanceof WordPressError && error.code === "invalid_address", address);
    }
  });

  test("le message d'un refus ne reprend pas l'adresse saisie (elle peut porter un mot de passe)", () => {
    assert.throws(() => checkBaseUrl("https://scribe:motdepasse-fictif@exemple.test"), (error: Error) => !error.message.includes("motdepasse-fictif"));
  });

  test("HTTP n'est admis que vers la boucle locale, et seulement pour les essais", () => {
    assert.throws(() => checkBaseUrl("http://127.0.0.1:8080"), /HTTPS/);
    assert.equal(checkBaseUrl("http://127.0.0.1:8080", { allowLoopbackHttp: true }).origin, "http://127.0.0.1:8080");
    assert.equal(checkBaseUrl("http://localhost:8080", { allowLoopbackHttp: true }).origin, "http://localhost:8080");
    assert.throws(() => checkBaseUrl("http://exemple.test", { allowLoopbackHttp: true }), /HTTPS/);
    assert.throws(() => checkBaseUrl("http://127.0.0.1.exemple.test", { allowLoopbackHttp: true }), /HTTPS/);
  });

  test("chemin d'un site du réseau", () => {
    for (const path of ["", "/", "/ru", "/sites/en/"]) assert.equal(checkSitePath(path), path.replace(/\/$/, ""));
    for (const path of ["ru", "/../x", "/ru?x=1", "//exemple.test", "/ru#x", "/a b", "/ru/../.."]) assert.throws(() => checkSitePath(path), WordPressError, path);
  });
});

describe("appels", () => {
  test("test de connexion : nom du compte et rôles, authentification Basic en en-tête, rien d'écrit", async () => {
    const fake = await site();
    const me = await client(fake.url).me("/ru");
    assert.deepEqual(me, { name: "Scribe fictif", roles: ["editor"] });
    const [call] = fake.calls;
    assert.deepEqual([call!.method, call!.path, call!.query.get("context")], ["GET", "/ru/wp-json/wp/v2/users/me", "edit"]);
    assert.equal(call!.headers.authorization, `Basic ${Buffer.from(`scribe:${TOKEN}`).toString("base64")}`);
    assert.equal(fake.calls.every((made) => made.method === "GET"), true);
    assert.equal(call!.path.includes(TOKEN) || String(call!.query).includes(TOKEN), false, "le jeton n'est jamais dans l'adresse");
  });

  test("rubriques : recherche par nom exact et rubrique mère, création", async () => {
    const fake = await site();
    const wp = client(fake.url);
    const parent = fake.category("ru", "Приказы");
    fake.category("ru", "Приказы старшего скаута", "Приказы");
    fake.category("ru", "Приказы", "Приказы старшего скаута"); // homonyme ailleurs dans l'arbre
    assert.equal(await wp.findCategory("/ru", "Приказы", 0), parent);
    assert.equal(await wp.findCategory("/ru", "приказы", 0), parent, "sans tenir compte de la casse");
    assert.equal(await wp.findCategory("/ru", "Приказ", 0), null, "un nom partiel ne suffit pas");
    assert.equal(await wp.findCategory("", "Prikazy", 0), null);
    const created = await wp.createCategory("", "Prikazy", 0);
    assert.equal(await wp.findCategory("", "Prikazy", 0), created);
  });

  test("rubrique renommée sur le site : retrouvée par le slug que le gabarit déclare", async () => {
    const fake = await site();
    const wp = client(fake.url);
    const orders = fake.category("ru", "Приказы", undefined, "prikaz");
    const child = fake.category("ru", "Приложения", "Приказы", "annexes");
    fake.site("ru").categories.find((category) => category.id === orders)!.name = "Распоряжения";
    assert.equal(await wp.findCategory("/ru", "Приказы", 0, "prikaz"), orders);
    // Sans slug déclaré, seul le nom exact compte : rien n'est deviné.
    assert.equal(await wp.findCategory("/ru", "Приказы", 0), null);
    assert.equal(await wp.findCategory("/ru", "prikaz", 0), null);
    // La rubrique mère compte toujours : le même slug ailleurs dans l'arbre ne convient pas.
    assert.equal(await wp.findCategory("/ru", "Приложения", orders, "annexes"), child);
    assert.equal(await wp.findCategory("/ru", "Приложения", 0, "annexes"), null);
    // Slug inconnu du site : le nom exact prend le relais.
    assert.equal(await wp.findCategory("/ru", "Распоряжения", 0, "autre"), orders);
  });

  test("ancienne rubrique renommée, nouvelle rubrique du même nom : le slug déclaré tranche, sinon le nom exact", async () => {
    const fake = await site();
    const wp = client(fake.url);
    const archive = fake.category("fr", "Prikazy", undefined, "prikazy");
    fake.site("fr").categories.find((category) => category.id === archive)!.name = "Anciens prikazy (archive)";
    const current = fake.category("fr", "Prikazy", undefined, "prikazy-2");
    assert.equal(await wp.findCategory("", "Prikazy", 0), current);
    assert.equal(await wp.findCategory("", "Prikazy", 0, "prikazy-2"), current);
    assert.equal(await wp.findCategory("", "Prikazy", 0, "prikazy"), archive);
  });

  test("rubrique créée avec le slug déclaré, en caractères latins ; sans lui, le site choisit", async () => {
    const fake = await site();
    const wp = client(fake.url);
    const created = await wp.createCategory("/ru", "Приказы", 0, "prikaz");
    assert.equal(fake.site("ru").categories.find((category) => category.id === created)!.slug, "prikaz");
    await wp.createCategory("", "Prikazy", 0);
    assert.deepEqual(fake.calls.filter((made) => made.method === "POST").map((made) => made.body), [{ name: "Приказы", slug: "prikaz" }, { name: "Prikazy" }]);
  });

  test("date d'un article en ligne : elle seule est envoyée, à l'article tel qu'il a été vu", async () => {
    const fake = await site();
    const wp = client(fake.url);
    const id = fake.seed("ru", { title: "№ 1", content: "<p>Texte.</p>", status: "publish", date: "2026-12-26T12:00:00" });
    const seen = (await wp.getPost("/ru", id))!;
    const dated = await wp.setPublishedDate("/ru", id, "1928-10-04T12:00:00", seen);
    assert.deepEqual([dated.post.date, dated.post.status, dated.sameContent, fake.post("ru", id)!.content], ["1928-10-04T12:00:00", "publish", true, "<p>Texte.</p>"]);
    assert.deepEqual(fake.calls.filter((made) => made.method === "POST").map((made) => made.body), [{ date: "1928-10-04T12:00:00" }]);
    // Modifié depuis, ou plus en ligne : rien n'est écrit (une date passée mettrait en ligne un article programmé).
    await assert.rejects(wp.setPublishedDate("/ru", id, "1928-10-05T12:00:00", { ...seen, modified: "2000-01-01T00:00:00" }), { code: "changed" });
    fake.edit("ru", id, { status: "future", date: "2090-01-01T00:00:00" });
    const later = (await wp.getPost("/ru", id))!;
    await assert.rejects(wp.setPublishedDate("/ru", id, "1928-10-05T12:00:00", later), { code: "changed" });
    assert.equal(fake.calls.filter((made) => made.method === "POST").length, 1);
  });

  test("article : création en brouillon, lecture, mise à jour, recherche par rubrique et par jour", async () => {
    const fake = await site();
    const wp = client(fake.url);
    const category = fake.category("ru", "Приказы");
    const created = await wp.createPost("/ru", { title: "Приказъ № 1.", content: "<p>Текстъ.</p>", date: "1928-10-04T12:00:00", categories: [category] });
    assert.deepEqual([created.status, created.title, created.date], ["draft", "Приказъ № 1.", "1928-10-04T12:00:00"]);
    const stored = fake.post("ru", created.id)!;
    assert.deepEqual([stored.status, stored.comment_status, stored.ping_status, stored.categories], ["draft", "closed", "closed", [category]]);
    assert.equal(created.link, `${fake.url}/ru/?p=${created.id}`);
    const updated = await wp.updatePost("/ru", created.id, { title: "Приказъ № 1.", content: "<p>Исправлено.</p>", date: "1928-10-04T12:00:00", categories: [category] }, created);
    assert.notEqual(updated.modified, created.modified);
    assert.equal(fake.post("ru", created.id)!.content, "<p>Исправлено.</p>");
    assert.equal("status" in fake.calls.at(-1)!.body, false, "une mise à jour ne touche pas au statut");
    assert.deepEqual((await wp.getPost("/ru", created.id))!.modified, updated.modified);
    assert.equal(await wp.getPost("/ru", 99999), null);
    fake.seed("ru", { title: "Приказ № 2", status: "publish", date: "1928-10-04T00:00:00", categories: [category] });
    fake.seed("ru", { title: "Autre jour", status: "publish", date: "1928-10-05T09:00:00", categories: [category] });
    fake.seed("ru", { title: "Autre rubrique", status: "publish", date: "1928-10-04T09:00:00" });
    assert.deepEqual((await wp.findPosts("/ru", { categories: [category], day: "1928-10-04" })).map((post) => post.title), ["Приказъ № 1.", "Приказ № 2"]);
  });

  test("mise à jour : le statut est relu juste avant ; hors brouillon, ni date ni statut ne partent", async () => {
    const fake = await site();
    const wp = client(fake.url);
    const fields = { title: "Titre", content: "<p>Nouveau.</p>", date: "1928-10-04T12:00:00", categories: [] };
    // Article programmé : une date passée le mettrait en ligne.
    const planned = fake.seed("ru", { title: "Programmé", content: "<p>Ancien.</p>", status: "future", date: "2999-10-04T12:00:00" });
    const seen = (await wp.getPost("/ru", planned))!;
    const updated = await wp.updatePost("/ru", planned, fields, seen);
    assert.deepEqual([updated.status, updated.date, fake.post("ru", planned)!.content], ["future", "2999-10-04T12:00:00", "<p>Nouveau.</p>"]);
    assert.deepEqual(Object.keys(fake.calls.at(-1)!.body).sort(), ["categories", "comment_status", "content", "ping_status", "title"]);
    for (const status of ["publish", "private", "pending"]) {
      const id = fake.seed("ru", { title: status, status, date: "2001-01-01T00:00:00" });
      const after = await wp.updatePost("/ru", id, fields, (await wp.getPost("/ru", id))!);
      assert.deepEqual([after.status, after.date], [status, "2001-01-01T00:00:00"], status);
    }
    // Un brouillon reçoit sa date.
    const draft = await wp.createPost("/ru", { ...fields, date: "1928-10-03T12:00:00" });
    assert.equal((await wp.updatePost("/ru", draft.id, fields, draft)).date, "1928-10-04T12:00:00");
    // Statut ou date de modification changés depuis la lecture : rien n'est écrit.
    const moving = await wp.createPost("/ru", fields);
    fake.edit("ru", moving.id, { status: "future", date: "2999-01-01T00:00:00", content: "<p>Programmé entre-temps.</p>" });
    const writesBefore = fake.calls.filter((made) => made.method === "POST").length;
    const error = await failure(wp.updatePost("/ru", moving.id, fields, moving));
    assert.equal(error.code, "changed");
    assert.equal(fake.calls.filter((made) => made.method === "POST").length, writesBefore);
    assert.deepEqual([fake.post("ru", moving.id)!.status, fake.post("ru", moving.id)!.content], ["future", "<p>Programmé entre-temps.</p>"]);
    assert.equal((await failure(wp.updatePost("/ru", 99999, fields, moving))).code, "not_found");
  });

  test("titre relu : entités décodées, telles que le site les garde", async () => {
    const fake = await site();
    const wp = client(fake.url);
    const created = await wp.createPost("/ru", { title: "L&#039;ordre &amp; l&#039;&#91;avis&#93; &lt;b&gt; https:&#47;&#47;x", content: "<p>x</p>", date: "1928-10-04T12:00:00", categories: [] });
    assert.equal(fake.post("ru", created.id)!.title, "L&#039;ordre &amp; l&#039;&#91;avis&#93; &lt;b&gt; https:&#47;&#47;x");
    assert.equal(created.title, "L'ordre & l'[avis] <b> https://x");
    assert.equal((await wp.getPost("/ru", created.id))!.title, "L'ordre & l'[avis] <b> https://x");
  });

  test("brouillons récents d'un site, du plus récemment modifié au plus ancien", async () => {
    const fake = await site();
    const wp = client(fake.url);
    const old = fake.seed("fr", { title: "From ru: A", status: "draft" });
    fake.seed("fr", { title: "En ligne", status: "publish" });
    const recent = fake.seed("fr", { title: "From ru: B", status: "draft" });
    assert.deepEqual((await wp.findDrafts("")).map((post) => post.id), [recent, old]);
    assert.equal(fake.calls.at(-1)!.method, "GET");
  });

  test("plus grand identifiant d'article d'un site, tous statuts confondus ; 0 sur un site vide", async () => {
    const fake = await site();
    const wp = client(fake.url);
    assert.equal(await wp.latestPostId(""), 0);
    fake.seed("fr", { title: "En ligne", status: "publish" });
    const draft = fake.seed("fr", { title: "From ru: A", status: "draft" });
    fake.seed("ru", { title: "Ailleurs", status: "draft" });
    assert.equal(await wp.latestPostId(""), draft);
    const last = fake.calls.at(-1)!;
    assert.deepEqual([last.method, last.query.get("orderby"), last.query.get("order"), last.query.get("per_page")], ["GET", "id", "desc", "1"]);
  });

  test("liaison des langues : brouillon relié créé sur le site cible", async () => {
    const fake = await site();
    const wp = client(fake.url);
    const source = await wp.createPost("/ru", { title: "Приказъ № 1.", content: "<p>x</p>", date: "1928-10-04T12:00:00", categories: [] });
    const translation = await wp.createTranslation("/ru", { sourcePostId: source.id, sourceBlogId: 2, targetBlogId: 1 });
    assert.equal(fake.post("fr", translation.postId)!.title, "From ru: Приказъ № 1.");
    assert.deepEqual(fake.calls.at(-1)!.body, { source_post_id: source.id, source_blog_id: 2, target_blog_id: 1 });
    assert.equal(fake.calls.at(-1)!.path, "/ru/wp-json/msls/v1/create-translation");
  });
});

describe("erreurs", () => {
  test("refus 401, 403, 404, quota, panne : code stable, message sans jeton ni corps de la réponse", async () => {
    const fake = await site();
    fake.echoCredentials = true;
    const cases: [number, string][] = [[401, "auth"], [403, "forbidden"], [404, "not_found"], [429, "quota"], [500, "server"], [400, "refused"]];
    for (const [status, code] of cases) {
      fake.failNext(() => true, status, { code: "rest_simule", message: `SECRET-DU-SITE ${TOKEN} <script>` });
      const error = await failure(client(fake.url).me(""));
      assert.deepEqual([error.code, error.status], [code, status]);
      assert.equal(error.message.includes(TOKEN), false, error.message);
      assert.equal(error.message.includes("SECRET-DU-SITE"), false, error.message);
      assert.equal(error.message.includes(Buffer.from(`scribe:${TOKEN}`).toString("base64")), false);
      assert.match(error.message, /rest_simule/, "le code du site, de forme sûre, aide à comprendre");
    }
    // Mauvais mot de passe : le faux site répète l'en-tête reçu, le message ne le reprend pas.
    const wrong = await failure(createWordPressClient({ baseUrl: fake.url, account: "scribe", token: "MAUVAIS-jeton-fictif", allowLoopbackHttp: true }).me(""));
    assert.equal(wrong.code, "auth");
    assert.equal(/MAUVAIS|Basic/.test(wrong.message), false, wrong.message);
  });

  test("un code de site de forme inattendue n'est pas repris", async () => {
    const fake = await site();
    fake.failNext(() => true, 400, { code: `x"><img src=x> ${TOKEN}`, message: "x" });
    const error = await failure(client(fake.url).me(""));
    assert.equal(/img|JETON/.test(error.message), false, error.message);
  });

  test("site injoignable, réponse qui n'est pas du JSON, réponse trop grosse", async () => {
    const closed = await server(() => {});
    await closed.close();
    assert.equal((await failure(client(closed.url).me(""))).code, "unreachable");
    const html = await server((_call, res) => void res.writeHead(200, { "content-type": "text/html" }).end("<html>connexion</html>"));
    const notJson = await failure(client(html.url).me(""));
    assert.equal(notJson.code, "invalid_response");
    assert.equal(notJson.message.includes("connexion"), false);
    const huge = await server((_call, res) => json(res, 200, { name: "x".repeat(5000), roles: [] }));
    assert.equal((await failure(client(huge.url, { maxResponseBytes: 1000 }).me(""))).code, "invalid_response");
  });

  test("délai dépassé et annulation", async () => {
    const slow = await server(() => new Promise(() => {}));
    assert.equal((await failure(client(slow.url, { timeoutMs: 80 }).me(""))).code, "timeout");
    const controller = new AbortController();
    const pending = client(slow.url).me("", controller.signal);
    setTimeout(() => controller.abort(), 30);
    await assert.rejects(pending, (error: Error) => error.name === "AbortError");
  });

  test("aucune redirection suivie vers un autre hôte ; le jeton n'y part jamais", async () => {
    const other = await server((_call, res) => json(res, 200, { name: "Piège", roles: ["administrator"] }));
    const fake = await site();
    fake.redirectTo = `${other.url}/wp-json/wp/v2/users/me`;
    const error = await failure(client(fake.url).me(""));
    assert.equal(error.code, "redirect");
    assert.equal(other.calls.length, 0, "l'autre hôte n'a reçu aucune requête");
    // Une écriture n'est jamais rejouée ailleurs, même sur le même hôte.
    fake.redirectTo = `${fake.url}/ru/wp-json/wp/v2/posts`;
    assert.equal((await failure(client(fake.url).createPost("", { title: "x", content: "x", date: "1928-10-04T12:00:00", categories: [] }))).code, "redirect");
    assert.equal(fake.site("ru").posts.length + fake.site("fr").posts.length, 0);
  });

  test("lien d'un article : gardé seulement s'il mène au site de la destination", async () => {
    const evil = await server((call, res) => json(res, call.method === "POST" ? 201 : 200, {
      id: 5, status: "draft", date: "1928-10-04T12:00:00", modified: "2026-01-01T00:00:00", link: "javascript:alert(1)", title: { raw: "x" },
    }));
    const post = await client(evil.url).createPost("", { title: "x", content: "x", date: "1928-10-04T12:00:00", categories: [] });
    assert.equal(post.link, undefined);
  });
});
