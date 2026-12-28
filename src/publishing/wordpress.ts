// Client de l'API REST de WordPress pour une destination : authentification HTTP Basic par mot de passe
// d'application, en en-tête seulement. Le jeton ne sort d'ici que vers l'hôte de la destination : aucune
// redirection n'est suivie vers un autre hôte, aucune écriture n'est rejouée après une redirection, et
// aucun message d'erreur ne reprend le jeton ni le corps d'une réponse du site.
import http from "node:http";
import type { IncomingMessage } from "node:http";
import https from "node:https";
import { isObject } from "../shared/guards.ts";
import { XmlRpcError, buildCall, parseResponse } from "./xmlrpc.ts";

export type WordPressErrorCode =
  | "invalid_address" | "unreachable" | "timeout" | "auth" | "forbidden" | "not_found" | "quota" | "server"
  | "refused" | "redirect" | "invalid_response" | "changed" | "protected_html" | "no_listing";

/** Erreur à rendre telle quelle : son message est écrit ici, il ne porte ni jeton ni texte venu du site. */
export class WordPressError extends Error {
  code: WordPressErrorCode;
  status?: number;
  /** Code d'erreur donné par le site (« rest_cannot_create »), seulement s'il a la forme attendue. */
  remoteCode?: string;
  constructor(code: WordPressErrorCode, message: string, extra: { status?: number; remoteCode?: string } = {}) {
    super(message);
    this.name = "WordPressError";
    this.code = code;
    if (extra.status !== undefined) this.status = extra.status;
    if (extra.remoteCode !== undefined) this.remoteCode = extra.remoteCode;
  }
}

const DEFAULT_TIMEOUT_MS = 30_000;
const DEFAULT_MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
const MAX_REDIRECTS = 3;
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]"]);
const SITE_PATH = /^(\/[A-Za-z0-9_~-][A-Za-z0-9._~-]*)*$/;
const REMOTE_CODE = /^[a-z0-9_]{1,64}$/;
/** Balises, gestionnaires d'événements et adresses « javascript: » que WordPress retire du contenu quand un compte sans droit de HTML libre réenregistre un article. */
const PROTECTED_HTML = /<\/?\s*(?:script|style|iframe|object|embed|applet|form|input|select|textarea|svg|link|meta|noscript)\b|<[^<>]*\s(?:on[a-z]+\s*=|(?:href|src)\s*=\s*["']?\s*javascript:)/i;
const POST_FIELDS = "id,title,status,date,modified,modified_gmt,link";
const ANY_STATUS = "publish,future,draft,pending,private";

/**
 * Adresse de base d'une destination. HTTPS exigé ; `allowLoopbackHttp` (essais sur un faux site local)
 * admet HTTP vers la boucle locale seulement. Le message d'un refus ne reprend jamais l'adresse saisie.
 */
export function checkBaseUrl(text: string, { allowLoopbackHttp = false }: { allowLoopbackHttp?: boolean } = {}): URL {
  const refuse = (reason: string) => new WordPressError("invalid_address", `Adresse de la destination refusée : ${reason}.`);
  let url: URL;
  try {
    url = new URL(String(text).trim());
  } catch {
    throw refuse("une adresse complète en HTTPS est attendue (« https://exemple.org »)");
  }
  const loopback = allowLoopbackHttp && url.protocol === "http:" && LOOPBACK_HOSTS.has(url.hostname);
  if (url.protocol !== "https:" && !loopback) throw refuse("HTTPS est exigé");
  if (url.hostname === "") throw refuse("le nom du site manque");
  if (url.username !== "" || url.password !== "") throw refuse("elle ne doit pas porter d'identifiant ni de mot de passe");
  if (url.search !== "" || url.hash !== "") throw refuse("elle ne doit porter ni requête ni fragment");
  const path = url.pathname.replace(/\/+$/, "");
  if (!SITE_PATH.test(path)) throw refuse("son chemin contient des caractères non prévus");
  url.pathname = path === "" ? "/" : path;
  return url;
}

/** Chemin d'un site du réseau sous l'adresse de base : « » pour le site principal, « /ru » sinon. */
export function checkSitePath(text: string): string {
  const path = String(text).trim().replace(/\/+$/, "");
  if (!SITE_PATH.test(path) || path.split("/").some((part) => part === "." || part === "..")) {
    throw new WordPressError("invalid_address", "Chemin de site refusé : il a la forme « /ru », ou reste vide pour le site principal.");
  }
  return path;
}

export interface WordPressAccess {
  baseUrl: string;
  account: string;
  /** Mot de passe d'application. Jamais journalisé, jamais repris dans un message. */
  token: string;
  allowLoopbackHttp?: boolean;
  timeoutMs?: number;
  maxResponseBytes?: number;
}

export interface RemotePost {
  id: number;
  /** Titre en clair : les entités du titre gardé par le site (« &#039; », « &amp; ») sont décodées, pour le comparer et le montrer en texte. */
  title: string;
  status: string;
  /** Date de publication, heure du site, sans fuseau. */
  date: string;
  /** Date de modification relevée (GMT quand le site la donne). */
  modified: string;
  /** Adresse de l'article, seulement si elle mène au site de la destination. */
  link?: string;
}
/**
 * `replaceCategories` : les rubriques envoyées remplacent celles de l'article (premier remplissage d'un
 * brouillon créé vide par le module de langues, qui porte la rubrique par défaut du site). Sans elle, les
 * rubriques que l'article a déjà sur le site sont gardées et celles envoyées s'y ajoutent : un classement
 * fait à la main n'est jamais retiré.
 */
export interface UpdateOptions { replaceCategories?: boolean }
/** Un article du site avec ce qu'un envoi y écrirait. `closed` : commentaires et rétroliens fermés, comme l'application les laisse. */
export interface RemoteArticle { post: RemotePost; content: string; categories: number[]; closed: boolean }
export interface PostFields { title: string; content: string; date: string; categories: number[] }
/** Ce que l'appelant a lu de l'article avant de décider de l'écrire : s'il a changé depuis, rien n'est écrit. */
export interface PostGuard { status: string; modified: string }

/** Site d'un réseau, tel que le site le déclare pour ce compte : son identifiant, son nom et son chemin sous l'adresse de la destination. */
export interface RemoteSite { blogId: number; path: string; name: string }

export interface WordPressClient {
  /**
   * Sites du réseau auxquels le compte appartient (XML-RPC « wp.getUsersBlogs »), ceux de la destination
   * seulement. Erreur « no_listing » si le site ne se laisse pas interroger ainsi ; rien n'est écrit.
   */
  listSites(signal?: AbortSignal): Promise<RemoteSite[]>;
  /** Langue de la page d'accueil d'un site (attribut « lang » de sa balise html, « fr-FR » → « fr »), lue sans authentification ; null si elle ne se lit pas. */
  homeLanguage(sitePath: string, signal?: AbortSignal): Promise<string | null>;
  /** Rubriques existantes d'un site (cent au plus), avec le nom de leur rubrique mère. */
  listCategories(sitePath: string, signal?: AbortSignal): Promise<{ name: string; parent?: string }[]>;
  /** Compte reconnu sur ce site et ses rôles ; rien n'est écrit. */
  me(sitePath: string, signal?: AbortSignal): Promise<{ name: string; roles: string[] }>;
  /**
   * Rubrique sous cette rubrique mère (0 : à la racine) : celle qui porte ce slug, s'il est donné, sinon celle
   * de ce nom exact (casse ignorée) ; null si elle n'existe pas.
   */
  findCategory(sitePath: string, name: string, parentId: number, slug?: string, signal?: AbortSignal): Promise<number | null>;
  createCategory(sitePath: string, name: string, parentId: number, slug?: string, signal?: AbortSignal): Promise<number>;
  /** null : l'article n'existe pas (ou plus) sur le site. */
  getPost(sitePath: string, id: number, signal?: AbortSignal): Promise<RemotePost | null>;
  /**
   * L'article et tout ce qu'un envoi y écrirait, tels que le site les garde, lus ensemble : contenu, rubriques,
   * commentaires et rétroliens. null : il n'existe pas, ou ce compte ne peut pas les lire.
   */
  getPostContent(sitePath: string, id: number, signal?: AbortSignal): Promise<RemoteArticle | null>;
  /** Toujours en brouillon, commentaires et rétroliens fermés. */
  createPost(sitePath: string, fields: PostFields, signal?: AbortSignal): Promise<RemotePost>;
  /**
   * Titre, contenu, rubriques, commentaires fermés ; le statut n'est jamais envoyé. L'article est relu juste
   * avant l'écriture : s'il n'est plus tel que l'appelant l'a vu (`seen`), erreur « changed » et rien n'est
   * écrit. La date n'est envoyée qu'à un brouillon : sur un article programmé, une date passée le mettrait
   * en ligne ; sur un article en ligne, elle le redaterait.
   */
  updatePost(sitePath: string, id: number, fields: PostFields, seen: PostGuard, signal?: AbortSignal, options?: UpdateOptions): Promise<RemotePost>;
  /**
   * Date d'un article EN LIGNE, et elle seule. Relu juste avant l'écriture : s'il n'est plus en ligne ou plus
   * tel que l'appelant l'a vu, erreur « changed » et rien n'est écrit (dater un article programmé dans le
   * passé le mettrait en ligne). À l'appelant de ne pas donner une date à venir : elle le retirerait du site.
   * WordPress réenregistre le contenu avec la date, et en retire ce que le compte n'a pas le droit d'écrire
   * (cadre, script posés par un administrateur) : un tel article est refusé, erreur « protected_html ».
   * `sameContent` : titre et contenu sont, après l'écriture, ceux qui ont été relus juste avant.
   */
  setPublishedDate(sitePath: string, id: number, date: string, seen: PostGuard, signal?: AbortSignal): Promise<{ post: RemotePost; sameContent: boolean }>;
  /** Brouillons du site, du plus récemment modifié au plus ancien (cent au plus) ; rien n'est écrit. */
  findDrafts(sitePath: string, signal?: AbortSignal): Promise<RemotePost[]>;
  /**
   * Plus grand identifiant d'article du site, tous statuts confondus ; 0 sur un site sans article. Un article
   * créé ensuite porte un identifiant plus grand : c'est ce qui distingue le brouillon d'une liaison de ceux
   * qui étaient déjà là, sans dépendre de l'horloge du site.
   */
  latestPostId(sitePath: string, signal?: AbortSignal): Promise<number>;
  /** Articles de ces rubriques publiés (ou prévus, ou en brouillon) à ce jour (« AAAA-MM-JJ »). */
  findPosts(sitePath: string, query: { categories: number[]; day: string }, signal?: AbortSignal): Promise<RemotePost[]>;
  /** Brouillon provisoire créé sur le site cible et relié à l'article source par le module de langues. */
  createTranslation(sourcePath: string, link: { sourcePostId: number; sourceBlogId: number; targetBlogId: number }, signal?: AbortSignal): Promise<{ postId: number }>;
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
/** Entités d'un nom ou d'un titre rendu par le site (« &amp; », « &#8217; ») : décodées une fois, pour comparer ou montrer en texte, jamais pour afficher du HTML. */
export const decodeEntities = (text: string): string => text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, body: string) => {
  if (body[0] !== "#") return ENTITIES[body.toLowerCase()] ?? whole;
  const code = body[1]!.toLowerCase() === "x" ? Number.parseInt(body.slice(2), 16) : Number.parseInt(body.slice(1), 10);
  return Number.isInteger(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
});
const sameName = (a: string, b: string) => a.normalize("NFC").trim().toLowerCase() === b.normalize("NFC").trim().toLowerCase();

export function createWordPressClient(access: WordPressAccess): WordPressClient {
  const base = checkBaseUrl(access.baseUrl, { allowLoopbackHttp: access.allowLoopbackHttp });
  const timeoutMs = access.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const maxBytes = access.maxResponseBytes ?? DEFAULT_MAX_RESPONSE_BYTES;
  const authorization = `Basic ${Buffer.from(`${access.account}:${access.token}`, "utf8").toString("base64")}`;
  const root = base.pathname === "/" ? "" : base.pathname;

  function address(sitePath: string, route: string, query: Record<string, string | number> = {}): URL {
    const url = new URL(`${root}${checkSitePath(sitePath)}/wp-json/${route}`, base.origin);
    for (const [key, value] of Object.entries(query)) url.searchParams.set(key, String(value));
    return url;
  }

  /** `kind` : JSON authentifié (API REST), XML sans en-tête d'authentification (XML-RPC), ou page publique sans aucune authentification. */
  type Kind = "json" | "xml" | "public";
  const HEADERS: Record<Kind, Record<string, string>> = {
    json: { authorization, accept: "application/json" },
    xml: { accept: "text/xml" },
    public: { accept: "text/html" },
  };
  const CONTENT: Record<Kind, string> = { json: "application/json; charset=utf-8", xml: "text/xml; charset=utf-8", public: "text/plain" };

  function exchange(method: "GET" | "POST", url: URL, payload: Buffer | undefined, signal: AbortSignal, kind: Kind = "json"): Promise<{ response: IncomingMessage; text: string }> {
    return new Promise((resolve, reject) => {
      const transport = url.protocol === "https:" ? https : http;
      const outgoing = transport.request(url, {
        method, agent: false, signal,
        headers: {
          ...HEADERS[kind], "user-agent": "vision",
          ...(payload && { "content-type": CONTENT[kind], "content-length": payload.length }),
        },
      }, (response) => {
        const chunks: Buffer[] = [];
        let size = 0;
        response.on("data", (chunk: Buffer) => {
          size += chunk.length;
          if (size <= maxBytes) return void chunks.push(chunk);
          // Au-delà du plafond, rien n'est gardé et la connexion est coupée.
          reject(new WordPressError("invalid_response", `Réponse du site trop volumineuse (plus de ${maxBytes} octets).`));
          outgoing.destroy();
        });
        response.on("error", reject);
        response.on("end", () => resolve({ response, text: Buffer.concat(chunks).toString("utf8") }));
      });
      outgoing.on("error", reject);
      outgoing.end(payload);
    });
  }

  function refusal(status: number, text: string): WordPressError {
    // Du corps de la réponse, seul le code d'erreur du site est gardé, et seulement s'il en a la forme.
    let remoteCode: string | undefined;
    try {
      const parsed: unknown = JSON.parse(text);
      if (isObject(parsed) && typeof parsed.code === "string" && REMOTE_CODE.test(parsed.code)) remoteCode = parsed.code;
    } catch { /* corps illisible : rien n'en est repris */ }
    const detail = remoteCode === undefined ? "" : ` Code donné par le site : ${remoteCode}.`;
    const extra = { status, ...(remoteCode !== undefined && { remoteCode }) };
    if (status === 401) return new WordPressError("auth", `Le site a refusé l'identifiant ou le mot de passe d'application (401).${detail}`, extra);
    if (status === 403) return new WordPressError("forbidden", `Le compte n'a pas le droit de faire cela sur ce site (403).${detail}`, extra);
    if (status === 404 || status === 410) return new WordPressError("not_found", `Introuvable sur le site (${status}) : adresse, chemin du site ou module absent.${detail}`, extra);
    if (status === 429) return new WordPressError("quota", `Le site limite les appels (429) : réessayez plus tard.${detail}`, extra);
    if (status >= 500) return new WordPressError("server", `Le site a répondu par une erreur (${status}).${detail}`, extra);
    return new WordPressError("refused", `Le site a refusé la demande (${status}).${detail}`, extra);
  }

  async function call(method: "GET" | "POST", url: URL, body?: unknown, signal?: AbortSignal): Promise<unknown> {
    const text = await send(method, url, body === undefined ? undefined : Buffer.from(JSON.stringify(body), "utf8"), signal, "json");
    try {
      return JSON.parse(text) as unknown;
    } catch {
      throw new WordPressError("invalid_response", "Le site n'a pas répondu en JSON : l'adresse est-elle bien celle d'un site WordPress dont l'API REST est ouverte ?");
    }
  }

  /** Corps de la réponse, en texte. Délai, plafond de taille et règle des redirections valent pour tous les appels. */
  async function send(method: "GET" | "POST", url: URL, payload: Buffer | undefined, signal: AbortSignal | undefined, kind: Kind): Promise<string> {
    const timeout = AbortSignal.timeout(timeoutMs);
    const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
    let target = url;
    for (let hop = 0; ; hop++) {
      let reply: { response: IncomingMessage; text: string };
      try {
        reply = await exchange(method, target, payload, combined, kind);
      } catch (error) {
        if (error instanceof WordPressError) throw error;
        // Annulation demandée : elle remonte telle quelle. Délai : erreur explicite.
        if (signal?.aborted) throw signal.reason instanceof Error ? signal.reason : new DOMException("Annulé.", "AbortError");
        if (timeout.aborted) throw new WordPressError("timeout", `Le site n'a pas répondu en ${Math.round(timeoutMs / 1000)} s.`);
        const code = (error as NodeJS.ErrnoException).code;
        throw new WordPressError("unreachable", `Impossible de joindre le site à ${base.origin} (${typeof code === "string" && /^[A-Z_0-9]+$/.test(code) ? code : "connexion interrompue"}).`);
      }
      const status = reply.response.statusCode ?? 0;
      if (status >= 300 && status < 400) {
        let next: URL | null = null;
        try {
          next = new URL(reply.response.headers.location ?? "", target);
        } catch { /* destination illisible */ }
        // Seule une lecture est rejouée, et seulement vers le même hôte : le jeton ne part jamais ailleurs.
        if (method === "GET" && next && next.origin === base.origin && hop < MAX_REDIRECTS) {
          target = next;
          continue;
        }
        const elsewhere = next && next.origin !== base.origin;
        throw new WordPressError("redirect", elsewhere
          ? "Le site redirige vers un autre hôte : la redirection n'est pas suivie. Vérifiez l'adresse de la destination."
          : "Le site répond par une redirection, qui n'est pas suivie. Vérifiez l'adresse et le chemin du site.", { status });
      }
      if (status < 200 || status >= 300) throw refusal(status, reply.text);
      return reply.text;
    }
  }

  const NO_LISTING = "Le site ne permet pas de lister ses sites (XML-RPC désactivé, absent ou refusé) : indiquez-les à la main.";
  /** Appel XML-RPC : le compte et le mot de passe d'application voyagent dans le corps, vers le seul hôte de la destination. */
  async function xmlrpc(method: string, params: string[], signal?: AbortSignal): Promise<unknown> {
    let text: string;
    try {
      text = await send("POST", new URL(`${root}/xmlrpc.php`, base.origin), Buffer.from(buildCall(method, params), "utf8"), signal, "xml");
    } catch (error) {
      // Absent, interdit ou refusé par le serveur : le site ne se laisse pas interroger ainsi. Le reste (injoignable, redirection, délai) remonte tel quel.
      if (error instanceof WordPressError && ["not_found", "forbidden", "refused", "auth", "server"].includes(error.code)) throw new WordPressError("no_listing", NO_LISTING, { status: error.status });
      throw error;
    }
    try {
      return parseResponse(text);
    } catch (error) {
      if (!(error instanceof XmlRpcError)) throw error;
      if (error.fault === 403) throw new WordPressError("auth", "Le site a refusé l'identifiant ou le mot de passe d'application.");
      throw new WordPressError("no_listing", NO_LISTING);
    }
  }

  const invalid = (what: string) => new WordPressError("invalid_response", `Réponse inattendue du site (${what}).`);

  function toPost(value: unknown): RemotePost {
    if (!isObject(value) || typeof value.id !== "number" || !Number.isSafeInteger(value.id) || value.id < 1) throw invalid("article");
    const title = isObject(value.title) ? value.title.raw ?? value.title.rendered : value.title;
    const modified = typeof value.modified_gmt === "string" && value.modified_gmt !== "" ? value.modified_gmt : value.modified;
    let link: string | undefined;
    try {
      const url = new URL(String(value.link));
      if (url.origin === base.origin) link = url.href;
    } catch { /* adresse illisible : pas de lien */ }
    return {
      id: value.id, title: typeof title === "string" ? decodeEntities(title) : "", status: typeof value.status === "string" ? value.status : "",
      date: typeof value.date === "string" ? value.date : "", modified: typeof modified === "string" ? modified : "",
      ...(link !== undefined && { link }),
    };
  }

  const changed = () => new WordPressError("changed", "L'article a changé sur le site pendant l'envoi (statut ou modification) : rien n'a été écrit. Relancez l'envoi.");
  /** Sans date ni statut : ce qui peut s'écrire sur un article quel que soit son statut. */
  const content = (fields: PostFields) => ({
    title: fields.title, content: fields.content, categories: fields.categories, comment_status: "closed", ping_status: "closed",
  });
  /** Contenu brut d'un article lu en édition ; null si le site ne le donne pas. */
  const rawContent = (value: unknown): string | null => (isObject(value) && isObject(value.content) && typeof value.content.raw === "string" ? value.content.raw : null);
  const readPost = async (sitePath: string, id: number, signal?: AbortSignal): Promise<RemotePost> =>
    toPost(await call("GET", address(sitePath, `wp/v2/posts/${id}`, { context: "edit", _fields: POST_FIELDS }), undefined, signal));

  return {
    async listSites(signal) {
      // La méthode est d'abord cherchée dans ce que le site annonce : le compte ne part que si elle existe.
      const methods = await xmlrpc("system.listMethods", [], signal);
      if (!Array.isArray(methods) || !methods.includes("wp.getUsersBlogs")) throw new WordPressError("no_listing", NO_LISTING);
      const blogs = await xmlrpc("wp.getUsersBlogs", [access.account, access.token], signal);
      if (!Array.isArray(blogs)) throw invalid("sites");
      const sites: RemoteSite[] = [];
      for (const blog of blogs.slice(0, 200)) {
        if (!isObject(blog)) continue;
        // Texte ou nombre seulement : une structure ou un tableau à cette place n'est pas un identifiant, le site est ignoré.
        if (typeof blog.blogid !== "string" && typeof blog.blogid !== "number") continue;
        const blogId = Number(blog.blogid);
        let url: URL;
        try {
          url = new URL(String(blog.url));
        } catch {
          continue;
        }
        // Seuls les sites de la destination elle-même, sous son adresse : un site d'une autre origine n'est jamais proposé.
        const full = url.pathname.replace(/\/+$/, "");
        if (url.origin !== base.origin || !Number.isSafeInteger(blogId) || blogId < 1 || !(full === root || full.startsWith(`${root}/`))) continue;
        let path: string;
        try {
          path = checkSitePath(full.slice(root.length));
        } catch {
          continue;
        }
        if (sites.some((site) => site.blogId === blogId || site.path === path)) continue;
        sites.push({ blogId, path, name: typeof blog.blogName === "string" ? blog.blogName.replace(/\p{Cc}/gu, " ").trim().slice(0, 100) : "" });
      }
      return sites.sort((a, b) => a.blogId - b.blogId);
    },

    async homeLanguage(sitePath, signal) {
      try {
        // Page publique : aucun en-tête d'authentification ; une redirection n'est suivie que vers la même origine.
        const html = await send("GET", new URL(`${root}${checkSitePath(sitePath)}/`, base.origin), undefined, signal, "public");
        const tag = /<html\b[^>]*>/i.exec(html.slice(0, 20_000))?.[0] ?? "";
        const lang = /\slang\s*=\s*["']?([A-Za-z]{2,3})(?:[-_][A-Za-z0-9]{1,8})*["'\s>]/.exec(tag)?.[1];
        return lang ? lang.toLowerCase() : null;
      } catch (error) {
        // Annulation : elle remonte. Toute autre panne : la langue reste à choisir.
        if (signal?.aborted) throw error;
        return null;
      }
    },

    async listCategories(sitePath, signal) {
      const value = await call("GET", address(sitePath, "wp/v2/categories", { per_page: 100, _fields: "id,name,parent" }), undefined, signal);
      if (!Array.isArray(value)) throw invalid("rubriques");
      const known = value.filter((category): category is { id: number; name: string; parent?: number } => isObject(category) && typeof category.id === "number" && typeof category.name === "string");
      const clean = (name: string) => decodeEntities(name).replace(/\p{Cc}/gu, " ").trim().slice(0, 200);
      return known.map((category) => {
        const parent = known.find((candidate) => candidate.id === category.parent && category.parent !== 0);
        return { name: clean(category.name), ...(parent && { parent: clean(parent.name) }) };
      }).filter((category) => category.name !== "");
    },

    async me(sitePath, signal) {
      const value = await call("GET", address(sitePath, "wp/v2/users/me", { context: "edit" }), undefined, signal);
      if (!isObject(value)) throw invalid("compte");
      const roles = Array.isArray(value.roles) ? value.roles.filter((role): role is string => typeof role === "string" && /^[a-z0-9_-]{1,40}$/i.test(role)) : [];
      return { name: typeof value.name === "string" ? value.name.replace(/\p{Cc}/gu, " ").slice(0, 100) : "", roles };
    },

    async findCategory(sitePath, name, parentId, slug, signal) {
      const search = async (query: Record<string, string>, same: (category: Record<string, unknown>) => boolean): Promise<number | null> => {
        const value = await call("GET", address(sitePath, "wp/v2/categories", { ...query, per_page: 100, _fields: "id,name,slug,parent" }), undefined, signal);
        if (!Array.isArray(value)) throw invalid("rubriques");
        const found = value.find((category) => isObject(category) && typeof category.id === "number" && (category.parent ?? 0) === parentId && same(category));
        return found ? (found as { id: number }).id : null;
      };
      // Le slug déclaré d'abord : il ne change pas quand la rubrique est renommée sur le site.
      const known = slug === undefined ? null : await search({ slug }, (category) => category.slug === slug);
      return known ?? await search({ search: name }, (category) => typeof category.name === "string" && sameName(decodeEntities(category.name), name));
    },

    async createCategory(sitePath, name, parentId, slug, signal) {
      const value = await call("POST", address(sitePath, "wp/v2/categories"), { name, ...(slug !== undefined && { slug }), ...(parentId > 0 && { parent: parentId }) }, signal);
      if (!isObject(value) || typeof value.id !== "number") throw invalid("rubrique");
      return value.id;
    },

    async getPostContent(sitePath, id, signal) {
      try {
        const read = await call("GET", address(sitePath, `wp/v2/posts/${id}`, { context: "edit", _fields: `${POST_FIELDS},content.raw,categories,comment_status,ping_status` }), undefined, signal);
        const content = rawContent(read);
        if (content === null || !isObject(read) || !Array.isArray(read.categories) || read.categories.some((category) => typeof category !== "number")) return null;
        return { post: toPost(read), content, categories: read.categories as number[], closed: read.comment_status === "closed" && read.ping_status === "closed" };
      } catch (error) {
        if (error instanceof WordPressError && error.code === "not_found") return null;
        throw error;
      }
    },

    async getPost(sitePath, id, signal) {
      try {
        return await readPost(sitePath, id, signal);
      } catch (error) {
        if (error instanceof WordPressError && error.code === "not_found") return null;
        throw error;
      }
    },

    async createPost(sitePath, fields, signal) {
      return toPost(await call("POST", address(sitePath, "wp/v2/posts"), { ...content(fields), date: fields.date, status: "draft" }, signal));
    },

    async updatePost(sitePath, id, fields, seen, signal, options = {}) {
      // Relu au plus près de l'écriture : c'est ce statut-là, pas un statut supposé, qui décide de ce qui part.
      const read = await call("GET", address(sitePath, `wp/v2/posts/${id}`, { context: "edit", _fields: `${POST_FIELDS},categories` }), undefined, signal);
      const current = toPost(read);
      if (current.status !== seen.status || current.modified !== seen.modified) throw changed();
      let categories = fields.categories;
      if (!options.replaceCategories) {
        // Les rubriques déjà posées sur le site restent, dans leur ordre ; celles de l'envoi s'y ajoutent.
        if (!isObject(read) || !Array.isArray(read.categories) || read.categories.some((category) => typeof category !== "number" || !Number.isSafeInteger(category))) throw invalid("rubriques");
        const kept = read.categories as number[];
        categories = [...kept, ...fields.categories.filter((category) => !kept.includes(category))];
      }
      return toPost(await call("POST", address(sitePath, `wp/v2/posts/${id}`), { ...content({ ...fields, categories }), ...(current.status === "draft" && { date: fields.date }) }, signal));
    },

    async setPublishedDate(sitePath, id, date, seen, signal) {
      const read = await call("GET", address(sitePath, `wp/v2/posts/${id}`, { context: "edit", _fields: `${POST_FIELDS},content` }), undefined, signal);
      const current = toPost(read);
      if (current.status !== "publish" || current.status !== seen.status || current.modified !== seen.modified) throw changed();
      const before = rawContent(read);
      if (before === null || PROTECTED_HTML.test(before)) throw new WordPressError("protected_html", "L'article contient un cadre ou un script que ce compte ne peut pas réenregistrer : sa date se remet sur le site.");
      const written = await call("POST", address(sitePath, `wp/v2/posts/${id}`), { date }, signal);
      const post = toPost(written);
      return { post, sameContent: rawContent(written) === before && post.title === current.title };
    },

    async findDrafts(sitePath, signal) {
      const value = await call("GET", address(sitePath, "wp/v2/posts", {
        context: "edit", _fields: POST_FIELDS, per_page: 100, status: "draft", orderby: "modified", order: "desc",
      }), undefined, signal);
      if (!Array.isArray(value)) throw invalid("articles");
      return value.map(toPost);
    },

    async latestPostId(sitePath, signal) {
      const value = await call("GET", address(sitePath, "wp/v2/posts", { context: "edit", _fields: "id", per_page: 1, status: ANY_STATUS, orderby: "id", order: "desc" }), undefined, signal);
      if (!Array.isArray(value)) throw invalid("articles");
      if (value.length === 0) return 0;
      const id = isObject(value[0]) ? value[0].id : undefined;
      if (typeof id !== "number" || !Number.isSafeInteger(id) || id < 1) throw invalid("articles");
      return id;
    },

    async findPosts(sitePath, { categories, day }, signal) {
      // Bornes exclusives côté site : la veille au soir et le lendemain à minuit, puis le jour est revérifié ici.
      const date = new Date(`${day}T00:00:00Z`);
      const shifted = (days: number) => new Date(date.getTime() + days * 86_400_000).toISOString().slice(0, 10);
      const value = await call("GET", address(sitePath, "wp/v2/posts", {
        context: "edit", _fields: POST_FIELDS, per_page: 100, status: ANY_STATUS,
        ...(categories.length > 0 && { categories: categories.join(",") }),
        after: `${shifted(-1)}T23:59:59`, before: `${shifted(1)}T00:00:00`,
      }), undefined, signal);
      if (!Array.isArray(value)) throw invalid("articles");
      return value.map(toPost).filter((post) => post.date.slice(0, 10) === day);
    },

    async createTranslation(sourcePath, link, signal) {
      const value = await call("POST", address(sourcePath, "msls/v1/create-translation"),
        { source_post_id: link.sourcePostId, source_blog_id: link.sourceBlogId, target_blog_id: link.targetBlogId }, signal);
      if (!isObject(value) || typeof value.post_id !== "number" || !Number.isSafeInteger(value.post_id) || value.post_id < 1) throw invalid("liaison");
      return { postId: value.post_id };
    },
  };
}
