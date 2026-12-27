// Faux site WordPress multisite pour les essais (aucun test ici) : trois sites, authentification
// Basic, articles, rubriques et route de liaison du module de langues, avec le comportement constaté
// sur le site de destination (brouillon « From ru: … », date du jour, rubrique par défaut, liens
// réciproques). Comme sur un vrai réseau : chaque site numérote ses articles et ses rubriques à part
// (un même identifiant désigne donc un autre article sur le site voisin) ; un article programmé dont
// la date devient passée est mis en ligne par le site ; un paragraphe réduit à une adresse web est
// transformé en contenu embarqué ; un titre est rendu tel qu'il a été envoyé, entités comprises.
// Données fictives ; rien ne sort de la boucle locale.
import { createServer } from "node:http";
import type { IncomingHttpHeaders, IncomingMessage, ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

export interface FakePost {
  id: number;
  title: string;
  content: string;
  status: string;
  /** Date de publication, heure locale du site, sans fuseau (« 1928-10-04T12:00:00 »). */
  date: string;
  modified: string;
  categories: number[];
  comment_status: string;
  ping_status: string;
  /** Liens du module de langues : site → article. */
  translations: Record<number, number>;
}
/** `slug` : fixé à la création d'après le nom, comme sur un vrai site ; renommer la rubrique ne le change pas. */
export interface FakeCategory { id: number; name: string; parent: number; slug?: string }
const slugOf = (name: string) => name.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-|-$/g, "");
export interface FakeSite { path: string; blogId: number; language: string; posts: FakePost[]; categories: FakeCategory[]; roles: string[]; nextPostId: number; nextTermId: number }
/** `raw` : corps reçu, tel quel (XML-RPC). */
export interface FakeCall { method: string; path: string; query: URLSearchParams; headers: IncomingHttpHeaders; body: any; raw: string }

export interface FakeWordPressOptions {
  account?: string;
  token?: string;
  /** Vrai : un « [ » reçu dans un titre ou un contenu est « exécuté » : la requête échoue et le fait est consigné. */
  executeShortcodes?: boolean;
  /** Faux : le module de langues n'est pas installé (la route de liaison répond 404). */
  languageSwitcher?: boolean;
  /** Décalage, en heures, de la date de modification GMT d'un brouillon de liaison, par langue du site visé : un site d'un autre fuseau la rend fausse (constaté). */
  linkedModifiedSkewHours?: Record<string, number>;
  /** Vrai : une adresse seule dans un paragraphe est « embarquée » : la requête échoue (le fait est toujours consigné dans `embedded`). */
  failOnEmbed?: boolean;
  /** Premier identifiant d'article de chaque site, par langue ; par défaut 100 partout : les identifiants se recoupent d'un site à l'autre. */
  firstPostId?: Record<string, number>;
}

export interface FakeWordPress {
  url: string;
  account: string;
  token: string;
  sites: FakeSite[];
  calls: FakeCall[];
  /** Contenus reçus avec un crochet non neutralisé (mode « exécute les crochets »). */
  executed: string[];
  /** Adresses que le site a transformées en contenu embarqué (paragraphe ou ligne réduits à une adresse http(s)). */
  embedded: string[];
  site(language: string): FakeSite;
  post(language: string, id: number): FakePost | undefined;
  /** Article déjà présent sur le site (saisi à la main) ; rend son identifiant. */
  seed(language: string, post: Partial<FakePost> & { title: string }): number;
  category(language: string, name: string, parent?: string, slug?: string): number;
  /** Modification faite sur le site : contenu et date de modification changent. */
  edit(language: string, id: number, changes?: Partial<FakePost>): void;
  /** Réponse imposée à la prochaine requête qui satisfait `match` (panne simulée), une seule fois. */
  failNext(match: (call: FakeCall) => boolean, status: number, body?: unknown): void;
  /** La prochaine requête qui satisfait `match` est traitée par le site, mais sa réponse est perdue : l'appelant reçoit une erreur. */
  loseNext(match: (call: FakeCall) => boolean, status?: number): void;
  /** Toutes les réponses d'erreur répètent l'en-tête d'authentification reçu (essais de non-fuite). */
  echoCredentials: boolean;
  /** Redirection imposée à toutes les requêtes (essais) ; null : aucune. */
  redirectTo: string | null;
  /** XML-RPC : ouvert, désactivé (faute 405), absent (404), ou sans la méthode qui liste les sites. */
  xmlrpc: "on" | "disabled" | "missing" | "no_method";
  /** Adresse d'un site d'une autre origine que le réseau annonce en plus (essais) ; null : aucun. */
  foreignSite: string | null;
  /** Attribut « lang » de la page d'accueil d'un site, par langue ; null : la page n'en porte pas. Par défaut « fr-FR », « ru-RU », « en-US ». */
  homeLang: Record<string, string | null>;
  /** Site lent (essais) : chaque réponse attend ce délai, en millisecondes ; 0 par défaut. */
  delayMs: number;
  /** Une fois : ce que quelqu'un d'autre fait sur le site juste avant, ou juste après, le traitement de la prochaine requête qui satisfait `match`. */
  before(match: (call: FakeCall) => boolean, act: () => void): void;
  after(match: (call: FakeCall) => boolean, act: () => void): void;
  /** Adresses d'articles qui portent leur date (« /ru/1928/10/04/100/ »), comme sur bien des sites. */
  datedLinks: boolean;
  close(): Promise<void>;
}

const DEFAULT_CATEGORY = 1;

export async function fakeWordPress(options: FakeWordPressOptions = {}): Promise<FakeWordPress> {
  const account = options.account ?? "scribe";
  const token = options.token ?? "abcd EFGH 1234 ijkl MNOP 5678";
  const sites: FakeSite[] = [
    { path: "", blogId: 1, language: "fr" }, { path: "/ru", blogId: 2, language: "ru" }, { path: "/en", blogId: 3, language: "en" },
  ].map((site) => ({
    ...site, posts: [], categories: [{ id: DEFAULT_CATEGORY, name: "Non classé", parent: 0 }], roles: ["editor"],
    nextPostId: options.firstPostId?.[site.language] ?? 100, nextTermId: 2,
  }));
  const calls: FakeCall[] = [];
  const executed: string[] = [];
  const embedded: string[] = [];
  const failures: { match: (call: FakeCall) => boolean; status: number; body?: unknown }[] = [];
  let tick = 0;
  // Horloge du site, en temps universel : l'heure réelle, et chaque écriture avance d'une seconde pour que
  // « modified » change toujours.
  const started = Math.floor(Date.now() / 1000) * 1000;
  const now = () => new Date(started + 1000 * tick++).toISOString().slice(0, 19);
  const today = () => new Date(started + 1000 * tick).toISOString().slice(0, 19);

  const hooks: { when: "before" | "after"; match: (call: FakeCall) => boolean; act: () => void }[] = [];
  const around = (when: "before" | "after", call: FakeCall) => {
    const index = hooks.findIndex((hook) => hook.when === when && hook.match(call));
    if (index !== -1) hooks.splice(index, 1)[0]!.act();
  };
  const losses: { match: (call: FakeCall) => boolean; status: number }[] = [];
  let lost: number | null = null;
  const send = (res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}) => {
    // Réponse perdue : le site a fait le travail, l'appelant n'en sait rien.
    if (lost !== null) [status, body, lost] = [lost, { code: "gateway_timeout", message: "Réponse perdue." }, null];
    const payload = JSON.stringify(body);
    res.writeHead(status, { "content-type": "application/json; charset=UTF-8", ...headers });
    res.end(payload);
  };

  const view = (site: FakeSite, post: FakePost) => ({
    id: post.id, date: post.date, date_gmt: post.date, modified: post.modified, modified_gmt: post.modified,
    status: post.status, link: fake.datedLinks ? `${fake.url}${site.path}/${post.date.slice(0, 10).replaceAll("-", "/")}/${post.id}/` : `${fake.url}${site.path}/?p=${post.id}`,
    title: { raw: post.title, rendered: post.title }, content: { raw: post.content, rendered: post.content },
    categories: post.categories, comment_status: post.comment_status, ping_status: post.ping_status,
  });

  function checkShortcodes(res: ServerResponse, ...texts: unknown[]): boolean {
    if (!options.executeShortcodes) return true;
    const found = texts.find((text) => typeof text === "string" && text.includes("["));
    if (found === undefined) return true;
    executed.push(String(found));
    send(res, 500, { code: "shortcode_executed", message: "Un code entre crochets a été exécuté." });
    return false;
  }

  /** Auto-intégration : une adresse http(s) seule sur sa ligne ou dans son paragraphe est transformée par le site. */
  function checkEmbeds(res: ServerResponse, content: unknown): boolean {
    if (typeof content !== "string") return true;
    const found = [...content.matchAll(/^[ \t]*(https?:\/\/[^\s<>"]+)[ \t]*$/gim), ...content.matchAll(/<p(?: [^>]*)?>\s*(https?:\/\/[^\s<>"]+)\s*<\/p>/gi)].map((match) => match[1]!);
    if (found.length === 0) return true;
    embedded.push(...found);
    if (!options.failOnEmbed) return true;
    send(res, 500, { code: "embed_executed", message: "Une adresse a été transformée en contenu embarqué." });
    return false;
  }

  function writePost(site: FakeSite, post: FakePost, body: Record<string, unknown>): string | null {
    if (body.categories !== undefined) {
      const ids = body.categories as number[];
      if (!Array.isArray(ids) || ids.some((id) => !site.categories.some((category) => category.id === id))) return "rest_invalid_param";
      post.categories = ids;
    }
    if (typeof body.title === "string") post.title = body.title;
    if (typeof body.content === "string") post.content = body.content;
    if (typeof body.status === "string") post.status = body.status;
    if (typeof body.date === "string") post.date = body.date;
    if (typeof body.comment_status === "string") post.comment_status = body.comment_status;
    if (typeof body.ping_status === "string") post.ping_status = body.ping_status;
    // Règle de WordPress : un article programmé dont la date est passée est mis en ligne ; un article en
    // ligne daté dans l'avenir devient programmé. Un brouillon reste un brouillon.
    if (post.status === "future" && post.date <= today()) post.status = "publish";
    else if (post.status === "publish" && post.date > today()) post.status = "future";
    post.modified = now();
    return null;
  }

  const xml = (res: ServerResponse, body: string) => {
    res.writeHead(200, { "content-type": "text/xml; charset=UTF-8" });
    res.end(`<?xml version="1.0" encoding="UTF-8"?>\n<methodResponse>${body}</methodResponse>`);
  };
  const xmlFault = (res: ServerResponse, code: number, text: string) => xml(res, `<fault><value><struct><member><name>faultCode</name><value><int>${code}</int></value></member><member><name>faultString</name><value><string>${text}</string></value></member></struct></value></fault>`);
  const xmlText = (text: string) => text.replace(/[&<>]/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[character]!);

  /** XML-RPC, comme WordPress : le compte et le mot de passe d'application sont dans le corps de l'appel. */
  function handleXmlRpc(call: FakeCall, res: ServerResponse): void {
    if (fake.xmlrpc === "missing") {
      res.writeHead(404, { "content-type": "text/html" });
      return void res.end("<html><body>404</body></html>");
    }
    if (call.method !== "POST") {
      res.writeHead(405, { "content-type": "text/plain" });
      return void res.end("XML-RPC server accepts POST requests only.");
    }
    const method = /<methodName>([^<]*)<\/methodName>/.exec(call.raw)?.[1];
    const params = [...call.raw.matchAll(/<param><value><string>([^<]*)<\/string><\/value><\/param>/g)].map((match) =>
      match[1]!.replace(/&(lt|gt|quot|apos|amp);/g, (_whole, name: string) => ({ lt: "<", gt: ">", quot: '"', apos: "'", amp: "&" })[name]!));
    if (fake.xmlrpc === "disabled") return xmlFault(res, 405, "XML-RPC services are disabled on this site.");
    if (method === "system.listMethods") {
      const methods = ["system.listMethods", "wp.getPosts", ...(fake.xmlrpc === "no_method" ? [] : ["wp.getUsersBlogs"])];
      return xml(res, `<params><param><value><array><data>${methods.map((name) => `<value><string>${name}</string></value>`).join("")}</data></array></value></param></params>`);
    }
    if (method !== "wp.getUsersBlogs" || fake.xmlrpc === "no_method") return xmlFault(res, -32601, "server error. requested method does not exist.");
    if (params[0] !== account || params[1] !== token) return xmlFault(res, 403, fake.echoCredentials ? `Incorrect username or password: ${params[1]}` : "Incorrect username or password.");
    const listed = [
      ...sites.filter((site) => site.roles.length > 0).map((site) => ({ blogid: site.blogId, name: `Site fictif (${site.language})`, url: `${fake.url}${site.path}/` })),
      ...(fake.foreignSite === null ? [] : [{ blogid: 9, name: "Ailleurs", url: fake.foreignSite }]),
    ];
    const member = (name: string, value: string) => `<member><name>${name}</name><value>${value}</value></member>`;
    return xml(res, `<params><param><value><array><data>${listed.map((site) => `<value><struct>${
      member("isAdmin", "<boolean>0</boolean>")}${member("url", `<string>${xmlText(site.url)}</string>`)}${member("blogid", `<string>${site.blogid}</string>`)}${
      member("blogName", `<string>${xmlText(site.name)}</string>`)}${member("xmlrpc", `<string>${xmlText(site.url)}xmlrpc.php</string>`)}</struct></value>`).join("")}</data></array></value></param></params>`);
  }

  function handle(call: FakeCall, res: ServerResponse): void {
    const failure = failures.findIndex((candidate) => candidate.match(call));
    if (failure !== -1) {
      const [{ status, body }] = failures.splice(failure, 1);
      return send(res, status, body ?? { code: "simulated_failure", message: "Panne simulée." });
    }
    const loss = losses.findIndex((candidate) => candidate.match(call));
    if (loss !== -1) lost = losses.splice(loss, 1)[0]!.status;
    if (fake.redirectTo !== null) {
      res.writeHead(302, { location: fake.redirectTo });
      return void res.end();
    }
    if (call.path === "/xmlrpc.php") return handleXmlRpc(call, res);
    // Page d'accueil d'un site : publique, avec la langue du site dans l'attribut « lang ».
    const home = call.method === "GET" ? sites.find((candidate) => call.path === `${candidate.path}/`) : undefined;
    if (home) {
      const lang = Object.hasOwn(fake.homeLang, home.language) ? fake.homeLang[home.language] : { fr: "fr-FR", ru: "ru-RU", en: "en-US" }[home.language] ?? home.language;
      res.writeHead(200, { "content-type": "text/html; charset=UTF-8" });
      return void res.end(`<!DOCTYPE html>\n<html${lang ? ` lang="${lang}"` : ""} class="no-js">\n<head><title>Site fictif</title></head><body><p lang="xx">Accueil</p></body></html>`);
    }
    const fail = (status: number, code: string) => send(res, status, {
      code, message: fake.echoCredentials ? `Refus pour ${call.headers.authorization ?? ""}` : "Refusé.", data: { status },
    });
    const match = /^(\/[a-z]{2})?\/wp-json\/(.*)$/.exec(call.path);
    const site = match && sites.find((candidate) => candidate.path === (match[1] ?? ""));
    if (!match || !site) return fail(404, "rest_no_route");
    const expected = `Basic ${Buffer.from(`${account}:${token}`).toString("base64")}`;
    if (call.headers.authorization !== expected) return fail(401, "rest_not_logged_in");
    const route = match[2]!.replace(/\/$/, "");
    const body = (call.body ?? {}) as Record<string, unknown>;

    if (route === "wp/v2/users/me" && call.method === "GET") {
      return send(res, 200, { id: 7, name: "Scribe fictif", slug: account, roles: site.roles });
    }
    if (site.roles.length === 0) return fail(403, "rest_forbidden");

    if (route === "wp/v2/categories" && call.method === "GET") {
      const search = (call.query.get("search") ?? "").toLowerCase();
      const slug = call.query.get("slug");
      const slugged = (category: FakeCategory) => category.slug ?? slugOf(category.name);
      return send(res, 200, site.categories.filter((category) => (slug === null ? category.name.toLowerCase().includes(search) : slugged(category) === slugOf(slug)))
        .slice(0, Number(call.query.get("per_page") ?? 10)).map((category) => ({ ...category, slug: slugged(category) })));
    }
    if (route === "wp/v2/categories" && call.method === "POST") {
      const name = String(body.name ?? "");
      const parent = Number(body.parent ?? 0);
      if (site.categories.some((category) => category.name === name && category.parent === parent)) return fail(400, "term_exists");
      const category = { id: site.nextTermId++, name, parent, slug: String(body.slug ?? slugOf(name)) };
      site.categories.push(category);
      return send(res, 201, category);
    }
    if (route === "wp/v2/posts" && call.method === "GET") {
      const wanted = (call.query.get("categories") ?? "").split(",").filter(Boolean).map(Number);
      const statuses = (call.query.get("status") ?? "publish").split(",");
      const after = call.query.get("after");
      const before = call.query.get("before");
      const found = site.posts.filter((post) =>
        (wanted.length === 0 || post.categories.some((id) => wanted.includes(id))) && statuses.includes(post.status) &&
        (after === null || post.date > after) && (before === null || post.date < before));
      if (call.query.get("orderby") === "id") found.sort((a, b) => (b.id - a.id) * (call.query.get("order") === "asc" ? -1 : 1));
      if (call.query.get("orderby") === "modified") found.sort((a, b) => (a.modified < b.modified ? 1 : -1) * (call.query.get("order") === "asc" ? -1 : 1));
      return send(res, 200, found.slice(0, Number(call.query.get("per_page") ?? 10)).map((post) => view(site, post)));
    }
    if (route === "wp/v2/posts" && call.method === "POST") {
      if (!checkShortcodes(res, body.title, body.content) || !checkEmbeds(res, body.content)) return;
      const post: FakePost = {
        id: site.nextPostId++, title: "", content: "", status: "draft", date: today(), modified: "", categories: [DEFAULT_CATEGORY],
        comment_status: "open", ping_status: "open", translations: {},
      };
      const refusal = writePost(site, post, body);
      if (refusal) return fail(400, refusal);
      site.posts.push(post);
      return send(res, 201, view(site, post));
    }
    const single = /^wp\/v2\/posts\/(\d+)$/.exec(route);
    if (single) {
      const post = site.posts.find((candidate) => candidate.id === Number(single[1]));
      if (!post) return fail(404, "rest_post_invalid_id");
      if (call.method === "GET") return send(res, 200, view(site, post));
      if (call.method === "POST") {
        if (!checkShortcodes(res, body.title, body.content) || !checkEmbeds(res, body.content)) return;
        around("before", call);
        const refusal = writePost(site, post, body);
        if (refusal) return fail(400, refusal);
        around("after", call);
        return send(res, 200, view(site, post));
      }
    }
    if (route === "msls/v1/create-translation" && call.method === "POST") {
      if (options.languageSwitcher === false) return fail(404, "rest_no_route");
      const source = sites.find((candidate) => candidate.blogId === body.source_blog_id);
      const target = sites.find((candidate) => candidate.blogId === body.target_blog_id);
      const original = source?.posts.find((candidate) => candidate.id === body.source_post_id);
      if (!source || !target || !original || source === target) return fail(400, "msls_invalid_request");
      // Supprimer un article retire ses liens (constaté sur le site) : un lien vers un article disparu ne compte plus.
      if (target.posts.some((candidate) => candidate.id === original.translations[target.blogId])) return fail(409, "msls_translation_exists");
      delete original.translations[target.blogId];
      const post: FakePost = {
        id: target.nextPostId++, title: `From ${source.language}: ${original.title}`, content: original.content, status: "draft", date: today(),
        modified: new Date(Date.parse(`${now()}Z`) + 3_600_000 * (options.linkedModifiedSkewHours?.[target.language] ?? 0)).toISOString().slice(0, 19),
        categories: [DEFAULT_CATEGORY], comment_status: "open", ping_status: "open", translations: {},
      };
      target.posts.push(post);
      // Liens réciproques entre tous les articles déjà reliés à la source.
      const group: [number, number][] = [[source.blogId, original.id], ...Object.entries(original.translations).map(([blog, id]) => [Number(blog), id] as [number, number]), [target.blogId, post.id]];
      for (const [blog, id] of group) {
        const member = sites.find((candidate) => candidate.blogId === blog)!.posts.find((candidate) => candidate.id === id)!;
        member.translations = Object.fromEntries(group.filter(([other]) => other !== blog));
      }
      return send(res, 201, { post_id: post.id, edit_url: `${fake.url}${target.path}/wp-admin/post.php?post=${post.id}&action=edit`, post_title: post.title });
    }
    fail(404, "rest_no_route");
  }

  const server = createServer(async (req: IncomingMessage, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const [path, search = ""] = (req.url ?? "/").split("?", 2);
    let body: unknown = null;
    const raw = Buffer.concat(chunks).toString("utf8");
    try {
      body = JSON.parse(raw || "null");
    } catch { /* corps illisible : traité comme absent */ }
    const call = { method: req.method ?? "", path: path!, query: new URLSearchParams(search), headers: req.headers, body, raw };
    calls.push(call);
    if (fake.delayMs > 0) await new Promise((resolve) => setTimeout(resolve, fake.delayMs));
    handle(call, res);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));

  const siteOf = (language: string) => sites.find((site) => site.language === language)!;
  const fake: FakeWordPress = {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    account, token, sites, calls, executed, embedded,
    echoCredentials: false,
    redirectTo: null,
    xmlrpc: "on",
    foreignSite: null,
    homeLang: {},
    delayMs: 0,
    site: siteOf,
    post: (language, id) => siteOf(language).posts.find((post) => post.id === id),
    seed(language, post) {
      const site = siteOf(language);
      const created: FakePost = {
        id: site.nextPostId++, content: "", status: "publish", date: today(), modified: now(), categories: [DEFAULT_CATEGORY],
        comment_status: "closed", ping_status: "closed", translations: {}, ...post,
      };
      site.nextPostId = Math.max(site.nextPostId, created.id + 1);
      site.posts.push(created);
      return created.id;
    },
    category(language, name, parent, slug = slugOf(name)) {
      const site = siteOf(language);
      const parentId = parent === undefined ? 0 : site.categories.find((category) => category.name === parent)!.id;
      const known = site.categories.find((category) => category.name === name && category.parent === parentId);
      if (known) return known.id;
      const category = { id: site.nextTermId++, name, parent: parentId, slug };
      site.categories.push(category);
      return category.id;
    },
    edit(language, id, changes = {}) {
      const post = siteOf(language).posts.find((candidate) => candidate.id === id)!;
      Object.assign(post, changes, { modified: now() });
    },
    before: (match, act) => void hooks.push({ when: "before", match, act }),
    after: (match, act) => void hooks.push({ when: "after", match, act }),
    datedLinks: false,
    failNext: (match, status, body) => void failures.push({ match, status, body }),
    loseNext: (match, status = 504) => void losses.push({ match, status }),
    close: () => {
      server.closeAllConnections();
      return new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
  return fake;
}
