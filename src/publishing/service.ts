// Publication des blocs assemblés vers une destination WordPress : destinations et jeton, état par bloc
// et par langue, demandes mises en file, et leur traitement (brouillon, mise à jour, rattachement,
// liaison des langues). Le jeton ne sort d'ici que vers le site de sa destination : jamais dans une
// réponse, un journal ni un message d'erreur. Lire un état n'appelle jamais le site.
// Règle des écritures sur le site : aucune ne part d'un identifiant non vérifié ni d'un statut supposé.
// Un article n'est mis à jour qu'après avoir été relu, par son identifiant, sur le site visé ; un
// identifiant rendu par le module de langues n'est écrit que si l'article qu'il désigne là est bien le
// brouillon provisoire attendu ; hors brouillon, le contenu n'est remplacé qu'avec la confirmation
// « online », à chaque envoi, et ni date ni statut ne partent.
import { blockKeys } from "../assembly/index.ts";
import type { PageRef } from "../assembly/index.ts";
import { VaultError, decrypt, encrypt } from "../secrets/vault.ts";
import { isObject } from "../shared/guards.ts";
import type { PublishTask } from "../store/publications.ts";
import type { IntentBaseline } from "../types.ts";
import type {
  BlockStore, DestinationSite, DocumentBlock, DocumentBlocks, NewDestination, Profile, Publication, PublicationStore, PublishCategory, PublishConfirm,
  PublishJob, PublishOutcome, PublishTemplate, StoredDestination,
} from "../types.ts";
import { numberOf, orderTitleNumber, parseBlockDate, parseReference, renderArticle, sameNumber, transformReferences } from "./template.ts";
import { requestedSources } from "../profiles/outputs.ts";
import type { Article, ArticlePart, RenderBlocker } from "./template.ts";
import { WordPressError, checkBaseUrl, checkSitePath, createWordPressClient } from "./wordpress.ts";
import type { RemoteArticle, RemotePost, WordPressAccess, WordPressClient } from "./wordpress.ts";

/** Erreur à rendre telle quelle au client : son message ne porte jamais de jeton. */
/** Site proposé par la détection ; `language` nul : la langue reste à choisir. */
export interface DiscoveredSite { language: string | null; path: string; blogId: number; name: string; categories: PublishCategory[] }

export class PublishingError extends Error {
  status: number;
  code: string;
  details?: unknown;
  constructor(status: number, code: string, message: string, details?: unknown) {
    super(message);
    this.name = "PublishingError";
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export interface PublishingDeps {
  store: { blocks: BlockStore; publications: PublicationStore };
  profiles: Map<string, Profile>;
  masterKey: Buffer;
  /** Essais sur un faux site local : admet HTTP vers la boucle locale. Jamais en service réel. */
  allowLoopbackHttp?: boolean;
  timeoutMs?: number;
  /** Durée maximale d'une détection des sites, toutes lectures comprises ; une minute par défaut. */
  discoveryTimeoutMs?: number;
  /** Client à la place du vrai (essais). */
  createClient?: (access: WordPressAccess) => WordPressClient;
}

export interface DestinationView extends NewDestination {
  id: number;
  /** Jamais le jeton : seulement s'il y en a un, depuis quand, et s'il est encore lisible. */
  token: { present: boolean; updatedAt?: string; unreadable?: true };
  /** Nombre d'articles connus rattachés à cette destination. */
  publications: number;
  updatedAt: string;
  /** Réponse à une modification : l'origine ou le compte ont changé, le jeton enregistré a été effacé et doit être ressaisi. */
  tokenCleared?: true;
}
/**
 * Correspondance entre le chemin d'un site et son identifiant dans le réseau (`blogId`). Aucune route du
 * site ne la donne sans écrire : elle est « verified » quand une liaison aboutie l'a prouvée (le brouillon
 * créé pour cet identifiant a été retrouvé à ce chemin), « conflict » quand deux langues se contredisent
 * (même identifiant sous deux chemins, ou même chemin pour deux identifiants), « unverified » sinon.
 */
export type BlogCheck = "verified" | "unverified" | "conflict";
export type ConnectionTest =
  | {
    ok: boolean; account?: string; blogIds: BlogCheck;
    sites: { language: string; path: string; ok: boolean; blog?: BlogCheck; roles?: string[]; code?: string; message?: string }[];
  }
  | { ok: false; code: string; message: string };

export type CellState =
  | "to_translate" | "translating" | "translation_stale" | "ready" | "draft" | "online" | "modified" | "attached" | "blocked";
export interface ArticleView {
  /** Clé du lien : c'est par elle qu'il s'oublie. */
  id?: number;
  postId: number; status?: string; link?: string; attached: boolean; provisional: boolean; linked: boolean | null; sentAt?: string;
}
export interface LanguageCell {
  state: CellState;
  /** Titre qui serait envoyé, quand il peut être établi. */
  title?: string;
  blockers: { code: string; detail: string }[];
  /** Ce qu'un envoi ferait maintenant : créer, mettre à jour, ou rien (null). */
  action: "create" | "update" | null;
  /** État des traductions dont cette langue dépend ; absent si elle n'en demande aucune. */
  translation?: "absent" | "pending" | "error" | "stale" | "done";
  /** Transformations dont cette langue dépend, pour les lancer depuis l'écran. */
  transforms?: string[];
  article?: ArticleView;
  /** Article en ligne créé par l'application, dont la date envoyée a été remplacée par le jour de sa mise en ligne (« AAAA-MM-JJ »). */
  lostDate?: { site: string; expected: string };
  /** Dernière issue non aboutie pour cette langue (blocage à confirmer, erreur). */
  outcome?: PublishOutcome;
}
export interface BlockPublication {
  id: string;
  title: string;
  uncertain: boolean;
  /** Pages du bloc sans relecture. */
  unreviewed: PageRef[];
  job?: Pick<PublishJob, "state" | "error" | "outcomes" | "requestedAt" | "finishedAt" | "destinationId" | "languages">;
  languages: Record<string, LanguageCell>;
}
export interface PublicationOverview {
  documentId: number;
  name: string;
  profileId: string;
  blockLabel?: Record<string, { one: string; other: string }>;
  languages: string[];
  source: string;
  destinations: { id: number; name: string; ready: boolean; languages: string[] }[];
  /** Destination retenue pour cet état : celle demandée, sinon celle des articles connus, sinon la première. */
  destinationId: number | null;
  blocks: BlockPublication[];
  /** Articles connus dont le bloc n'existe plus (en-tête corrigé, page retirée) : à oublier ou à rattacher à la main. */
  orphans: { id?: number; blockId: string; language: string; postId: number; link?: string; destinationId: number }[];
  counts: { blocks: number; published: number };
  /** Articles en ligne dont la date est perdue (voir `lostDate`), d'après le dernier relevé. */
  lostDates: number;
}
/**
 * Ce que `restoreDates` a fait ; `skipped` : articles laissés tels quels, ou à vérifier, et pourquoi.
 * « went_offline », « content_changed » : date écrite, mais l'article a quitté la ligne ou son contenu a
 * changé en même temps ; les suivants ne sont pas touchés.
 */
export interface DatesRestored {
  restored: number;
  skipped: { blockId: string; language: string; reason: "busy" | "remote_missing" | "not_online" | "changed" | "protected_html" | "future_date" | "refused" | "went_offline" | "content_changed" }[];
  overview: PublicationOverview;
}
/** `markup` : balisage des textes de l'aperçu (« markdown »), pour que l'écran les montre mis en forme. */
export interface ArticlePreview { language: string; title: string; html: string; date: string; categories: PublishCategory[]; parts: ArticlePart[]; markup?: "markdown" }

export interface Publishing {
  destinations(): DestinationView[];
  createDestination(body: unknown): DestinationView;
  /** `forgetPublications` : oublie les liens vers ses articles si l'adresse change ; sans lui, ce changement est refusé s'il y en a. */
  updateDestination(id: number, body: unknown, options?: { forgetPublications?: boolean }): DestinationView;
  /** `forgetPublications` : oublie aussi les liens vers ses articles ; sans lui, refus s'il y en a. */
  deleteDestination(id: number, options?: { forgetPublications?: boolean }): void;
  setToken(id: number, token: unknown): DestinationView;
  /** false s'il n'y avait pas de jeton. */
  deleteToken(id: number): DestinationView | false;
  test(id: number, signal?: AbortSignal): Promise<ConnectionTest>;
  /**
   * Sites du réseau, proposés pour la correspondance par langue : ceux d'une destination enregistrée (avec
   * son jeton), ou d'une saisie en cours (`{ baseUrl, account, token }`, rien n'est enregistré). Rien n'est écrit sur le site.
   */
  discover(input: number | unknown, signal?: AbortSignal): Promise<{ sites: DiscoveredSite[] }>;
  /** null : document inconnu. Lève « no_publish » si son profil ne publie pas. Aucun appel au site. */
  overview(documentId: number, destinationId?: number): PublicationOverview | null;
  /** Blocs et blocs publiés d'un document ; null si le document est inconnu ou si son profil ne publie pas. */
  counts(documentId: number): { blocks: number; published: number } | null;
  preview(documentId: number, blockId: string, language: string): ArticlePreview;
  request(documentId: number, blockId: string, body: unknown): { blockId: string; languages: string[] };
  requestAll(documentId: number, body: unknown): { queued: { blockId: string; languages: string[] }[]; skipped: { blockId: string; reasons: { code: string; detail?: string }[] }[] };
  cancel(documentId: number, blockId: string): boolean;
  attach(documentId: number, blockId: string, language: string, body: unknown, signal?: AbortSignal): Promise<LanguageCell>;
  /** Oublie le lien du bloc COURANT de cet identifiant ; un lien orphelin s'oublie par sa clé (forgetRecord). */
  forget(documentId: number, blockId: string, language: string): boolean;
  /** Oublie ce lien-là, désigné par sa propre clé, que son bloc existe encore ou non. */
  forgetRecord(documentId: number, recordId: number): boolean;
  /** Relève sur le site le statut et la date de modification des articles connus ; rien n'est écrit sur le site. */
  refresh(documentId: number, body: unknown, signal?: AbortSignal): Promise<PublicationOverview>;
  /**
   * Remet aux articles en ligne qui l'ont perdue la date qui leur avait été envoyée, d'après le dernier
   * relevé : la date seule, jamais le statut ni le contenu. L'article est relu juste avant : l'état du site
   * décide. Pendant ce temps, envoyer, rattacher, oublier ou actualiser ce document est refusé (« conflict »).
   */
  restoreDates(documentId: number, body: unknown, signal?: AbortSignal): Promise<DatesRestored>;
  /** Traite une demande prise dans la file : une issue par langue. Lève seulement sur annulation ou erreur interne. */
  run(task: PublishTask, signal: AbortSignal): Promise<PublishOutcome[]>;
}

const MAX_NAME = 100;
const MAX_SITES = 20;
const DISCOVERY_TIMEOUT_MS = 60_000;
const MIN_TOKEN = 8;
const MAX_TOKEN = 512;
const LANGUAGE = /^[a-z]{2,3}(-[A-Za-z0-9]{2,8})?$/;
/**
 * Contenu d'article ramené à une forme comparable : le site réécrit les entités numériques (« &#039; »
 * devient « &#39; »), les retours à la ligne (« <br /> ») et les fins de ligne ; rien d'autre n'est ignoré.
 */
export const comparableHtml = (html: string): string =>
  html.replace(/\r\n?/g, "\n").replace(/<br[ \t]*\/?>/g, "<br>")
    // Les zéros de tête sont retirés du nombre déjà trouvé, pas cherchés par l'expression : temps linéaire.
    .replace(/&#(\d+);/g, (_whole, digits: string) => `&#${digits.replace(/^0+(?=\d)/, "")};`).trim();

/**
 * L'article du site porte-t-il tout ce qu'un envoi y écrirait ? Même titre, même jour (l'heure suit le
 * fuseau du site), même contenu à la réécriture du site près, toutes les rubriques voulues (un envoi
 * garde celles que le site a en plus : un classement fait à la main), commentaires et rétroliens fermés.
 * Sinon un envoi changerait quelque chose : il n'est pas conforme.
 */
export function sameAsSent(remote: RemoteArticle, article: Article, categories: number[]): boolean {
  return remote.post.title === article.title && remote.post.date.slice(0, 10) === article.date.slice(0, 10)
    && comparableHtml(remote.content) === comparableHtml(article.html)
    && remote.closed && categories.every((id) => remote.categories.includes(id));
}

const CONFIRM_KEYS = ["uncertain", "unreviewed", "overwrite", "createCategories", "attach", "online", "createAnyway"] as const;
const REFRESH_AT_ONCE = 4;
/**
 * Relevé d'un site avant une demande de liaison : son plus grand identifiant d'article ; s'il ne se lit pas,
 * les identifiants de ses brouillons. Une panne du réseau ou un refus d'accès ne sont pas contournés : la
 * demande échoue, comme elle aurait échoué à l'appel suivant.
 */
async function readBaseline(client: WordPressClient, sitePath: string, signal: AbortSignal): Promise<IntentBaseline> {
  try {
    return { maxPostId: await client.latestPostId(sitePath, signal) };
  } catch (error) {
    if (!(error instanceof WordPressError) || !["invalid_response", "refused", "not_found"].includes(error.code)) throw error;
    return { draftIds: (await client.findDrafts(sitePath, signal)).map((post) => post.id) };
  }
}
/** L'article est apparu sur le site après le relevé. */
const isAfter = (baseline: IntentBaseline, postId: number) => ("maxPostId" in baseline ? postId > baseline.maxPostId : !baseline.draftIds.includes(postId));
/** Marge entre l'horloge de ce poste et celle du site, pour juger qu'un brouillon vient d'être créé (intention sans relevé). */
const RECENT_MS = 60 * 60 * 1000;
// Un site d'un autre fuseau que le reste du réseau peut rendre, pour un brouillon de liaison tout juste créé,
// une date de modification GMT décalée de quelques heures (constaté : deux heures de retard). La fenêtre
// « récent » tolère donc le plus grand écart de fuseau possible ; le titre provisoire et l'absence de lien
// connu restent exigés.
const ZONE_SKEW_MS = 14 * 60 * 60 * 1000;
const DAY_MS = 86_400_000;
/**
 * Nom du jeton dans le coffre : il entre dans les données authentifiées du chiffré, avec l'origine
 * (schéma, hôte, port) et le compte pour lesquels le jeton a été saisi. Un chiffré ne se lit donc pas pour
 * une autre origine ni un autre compte, même si l'adresse est changée directement dans la base.
 */
const tokenName = (destination: Pick<StoredDestination, "id" | "baseUrl" | "account">) =>
  `destination-token:${JSON.stringify([destination.id, new URL(destination.baseUrl).origin, destination.account])}`;
/** `details` : champ en cause (`field`) et, pour un site, sa langue : l'écran place le message à côté. */
const invalid = (message: string, details?: { field: string; language?: string }) => new PublishingError(400, "invalid_request", message, details);
const TRANSLATION_STATES: Record<string, NonNullable<LanguageCell["translation"]>> = {
  translation_absent: "absent", translation_pending: "pending", translation_error: "error", translation_stale: "stale",
};

function readText(value: unknown, key: string): string {
  const text = typeof value === "string" ? value.trim() : "";
  if (text === "" || text.length > MAX_NAME || /\p{Cc}/u.test(text)) throw invalid(`« ${key} » est requis : ${MAX_NAME} caractères au plus, sans caractère de contrôle.`, { field: key });
  return text;
}

function readCategories(value: unknown, where: string): PublishCategory[] {
  if (!Array.isArray(value) || value.length > MAX_SITES) throw invalid(`${where} : « categories » doit être une liste de rubriques.`);
  return value.map((category) => {
    if (!isObject(category) || Object.keys(category).some((key) => key !== "name" && key !== "parent")) throw invalid(`${where} : une rubrique porte « name » et, au besoin, « parent ».`);
    const name = readText(category.name, "name");
    return category.parent === undefined ? { name } : { name, parent: readText(category.parent, "parent") };
  });
}

function readSites(value: unknown): Record<string, DestinationSite> {
  if (!isObject(value) || Object.keys(value).length > MAX_SITES) throw invalid("« sites » doit faire correspondre des langues à des sites.");
  return Object.fromEntries(Object.entries(value).map(([language, site]) => {
    const where = `Site « ${language.slice(0, 20)} »`;
    if (!LANGUAGE.test(language)) throw invalid("« sites » : chaque clé est un code de langue (« ru », « fr », « en »).", { field: "language", language: language.slice(0, 20) });
    if (!isObject(site) || Object.keys(site).some((key) => !["path", "blogId", "categories", "detected"].includes(key))) throw invalid(`${where} : « path », « blogId », « categories » et « detected » sont attendus, rien d'autre.`);
    if (typeof site.path !== "string") throw invalid(`${where} : « path » est le chemin du site (« /ru », vide ou « / » pour le site principal).`, { field: "path", language });
    let path: string;
    try {
      path = checkSitePath(site.path);
    } catch (error) {
      throw invalid(`${where} : ${(error as Error).message}`, { field: "path", language });
    }
    if (typeof site.blogId !== "number" || !Number.isSafeInteger(site.blogId) || site.blogId < 1) throw invalid(`${where} : « blogId » est l'identifiant du site dans le réseau (entier positif).`, { field: "blogId", language });
    if (site.detected !== undefined && typeof site.detected !== "boolean") throw invalid(`${where} : « detected » vaut true ou false.`);
    let categories: PublishCategory[] | undefined;
    try {
      categories = site.categories === undefined ? undefined : readCategories(site.categories, where);
    } catch (error) {
      throw error instanceof PublishingError ? invalid(error.message, { field: "categories", language }) : error;
    }
    // « detected » : le chemin et l'identifiant viennent du site lui-même (détection), pas d'une saisie.
    return [language, { path, blogId: site.blogId, ...(categories && categories.length > 0 && { categories }), ...(site.detected === true && { detected: true as const }) }];
  }));
}

function readConfirm(value: unknown): PublishConfirm {
  if (value === undefined) return {};
  if (!isObject(value)) throw invalid("« confirm » doit être un objet.");
  const unknown = Object.keys(value).find((key) => !(CONFIRM_KEYS as readonly string[]).includes(key));
  if (unknown !== undefined) throw invalid(`« confirm » : champ non prévu « ${unknown.slice(0, 40)} ».`);
  const confirm: PublishConfirm = {};
  for (const key of CONFIRM_KEYS) {
    if (value[key] === undefined) continue;
    if (typeof value[key] !== "boolean") throw invalid(`« confirm.${key} » vaut true ou false.`);
    if (value[key]) confirm[key] = true;
  }
  if (confirm.attach && confirm.createAnyway) throw invalid("« confirm.attach » et « confirm.createAnyway » s'excluent : rattacher l'article trouvé, ou en créer un autre.");
  return confirm;
}

const sameTitle = (a: string, b: string) => a.normalize("NFC").replace(/\s+/g, " ").trim().toLowerCase() === b.normalize("NFC").replace(/\s+/g, " ").trim().toLowerCase();

/** Date de modification rendue par le site (temps universel, sans fuseau) ; NaN si elle ne se lit pas. */
const gmt = (text: string): number => Date.parse(/(?:Z|[+-]\d\d:?\d\d)$/.test(text) ? text : `${text}Z`);

/**
 * Titre d'un brouillon provisoire créé par le module de langues à partir de l'article source : « From
 * <langue> : <titre source> » (constaté : « From ru: … »), ou le titre source lui-même.
 */
function provisionalTitle(title: string, sourceTitle: string, sourceLanguage: string): boolean {
  if (sameTitle(title, sourceTitle)) return true;
  const match = /^from\s+([a-z]{2,3})(?:[_-][a-z0-9]+)*\s*:(.*)$/isu.exec(title.trim());
  return match !== null && match[1]!.toLowerCase() === sourceLanguage.split("-")[0]!.toLowerCase() && sameTitle(match[2]!, sourceTitle);
}

/** Le site dit-il que la traduction existe déjà (et non que la route manque ou que la demande est mal formée) ? */
const translationExists = (error: WordPressError): boolean => error.status === 409 || /exist/i.test(error.remoteCode ?? "");

export function createPublishing(deps: PublishingDeps): Publishing {
  const { publications } = deps.store;
  const { destinations } = publications;
  const allowLoopbackHttp = deps.allowLoopbackHttp === true;
  const makeClient = deps.createClient ?? createWordPressClient;

  // --- Destinations ---

  function readDestination(body: unknown): NewDestination {
    if (!isObject(body)) throw invalid("Un objet JSON est attendu.");
    const unknown = Object.keys(body).find((key) => !["name", "baseUrl", "account", "sites"].includes(key));
    if (unknown !== undefined) throw invalid(`Champ non prévu : « ${unknown.slice(0, 40)} ».`);
    const name = readText(body.name, "name");
    if (typeof body.baseUrl !== "string") throw invalid("« baseUrl » est l'adresse du site, en HTTPS.", { field: "baseUrl" });
    let baseUrl: string;
    try {
      const url = checkBaseUrl(body.baseUrl, { allowLoopbackHttp });
      baseUrl = url.origin + (url.pathname === "/" ? "" : url.pathname);
    } catch (error) {
      // Le message est écrit par le client : il ne reprend pas l'adresse saisie.
      throw invalid((error as Error).message, { field: "baseUrl" });
    }
    const account = readText(body.account, "account");
    // « compte:mot de passe » : un deux-points dans le compte fausserait l'authentification.
    if (account.includes(":")) throw invalid("« account » ne peut pas contenir « : ».", { field: "account" });
    return { name, baseUrl, account, sites: readSites(body.sites) };
  }

  /**
   * Sites que le réseau déclare pour ce compte, avec la langue de leur page d'accueil et leurs rubriques.
   * Une langue qui ne se lit pas, ou déjà prise par un autre site, reste à choisir (null). Lecture seule.
   */
  async function discoverWith(client: WordPressClient, signal?: AbortSignal): Promise<DiscoveredSite[]> {
    let sites;
    try {
      sites = await client.listSites(signal);
    } catch (error) {
      if (error instanceof WordPressError) throw new PublishingError(502, `site_${error.code}`, error.message);
      throw error;
    }
    const taken = new Set<string>();
    const found: DiscoveredSite[] = [];
    for (const site of sites.slice(0, MAX_SITES)) {
      const read = await client.homeLanguage(site.path, signal);
      const language = read !== null && LANGUAGE.test(read) && !taken.has(read) ? read : null;
      if (language !== null) taken.add(language);
      // Les rubriques servent à proposer une liste : sans elles, la saisie libre reste possible.
      const categories = await client.listCategories(site.path, signal).catch((error: unknown) => {
        if (signal?.aborted || !(error instanceof WordPressError)) throw error;
        return [];
      });
      found.push({ language, path: site.path, blogId: site.blogId, name: site.name, categories });
    }
    return found;
  }

  // Une détection lit jusqu'à deux pages par site : elle est bornée dans son ensemble, et il n'y en a qu'une à la fois.
  const discoveryTimeoutMs = deps.discoveryTimeoutMs ?? DISCOVERY_TIMEOUT_MS;
  let discovering = false;
  async function discoverOnce(client: WordPressClient, signal?: AbortSignal): Promise<{ sites: DiscoveredSite[] }> {
    if (discovering) throw new PublishingError(409, "conflict", "Une détection des sites est déjà en cours : attendez sa fin avant d'en lancer une autre.");
    discovering = true;
    const deadline = AbortSignal.timeout(discoveryTimeoutMs);
    try {
      return { sites: await discoverWith(client, signal ? AbortSignal.any([signal, deadline]) : deadline) };
    } catch (error) {
      // Demandeur parti : son erreur d'abandon repart telle quelle. Sinon, délai global dépassé : c'est dit comme un site qui ne répond pas.
      if (deadline.aborted && !signal?.aborted && !(error instanceof PublishingError)) {
        throw new PublishingError(502, "site_timeout", `La détection des sites n'a pas abouti en ${Math.round(discoveryTimeoutMs / 1000)} s : le site répond trop lentement. Réessayez, ou saisissez les sites à la main.`);
      }
      throw error;
    } finally {
      discovering = false;
    }
  }

  type Token = { state: "none" } | { state: "unreadable"; updatedAt: string } | { state: "ok"; token: string; updatedAt: string };
  function readToken(destination: StoredDestination): Token {
    if (!destination.token) return { state: "none" };
    try {
      return { state: "ok", token: decrypt(deps.masterKey, tokenName(destination), destination.token.sealed), updatedAt: destination.token.updatedAt };
    } catch (error) {
      // Clé maître perdue ou changée, ou chiffré saisi pour une autre origine ou un autre compte : le jeton
      // est à ressaisir, rien n'est envoyé, le service continue.
      if (error instanceof VaultError) return { state: "unreadable", updatedAt: destination.token.updatedAt };
      throw error;
    }
  }

  function toView(destination: StoredDestination): DestinationView {
    const token = readToken(destination);
    return {
      id: destination.id, name: destination.name, baseUrl: destination.baseUrl, account: destination.account, sites: destination.sites,
      token: token.state === "none" ? { present: false } : { present: true, updatedAt: token.updatedAt, ...(token.state === "unreadable" && { unreadable: true as const }) },
      publications: publications.countForDestination(destination.id),
      updatedAt: destination.updatedAt,
    };
  }

  function findDestination(id: number): StoredDestination {
    const destination = destinations.get(id);
    if (!destination) throw new PublishingError(404, "not_found", "Destination introuvable.");
    return destination;
  }

  /** Client de la destination, ou la raison de ne pas appeler le site. Sans jeton lisible, rien n'est envoyé. */
  function clientOf(destination: StoredDestination): WordPressClient {
    const token = readToken(destination);
    if (token.state !== "ok") {
      throw new PublishingError(409, "no_token", token.state === "none"
        ? "Aucun mot de passe d'application n'est enregistré pour cette destination : saisissez-le dans les Réglages."
        : "Le mot de passe d'application enregistré est illisible avec la clé de chiffrement, l'adresse et le compte actuels : saisissez-le de nouveau dans les Réglages.");
    }
    return makeClient({
      baseUrl: destination.baseUrl, account: destination.account, token: token.token, allowLoopbackHttp,
      ...(deps.timeoutMs !== undefined && { timeoutMs: deps.timeoutMs }),
    });
  }

  // --- État d'un document ---

  interface Loaded { view: DocumentBlocks; profile: Profile; template: PublishTemplate; keys: string[]; records: Publication[] }

  function load(documentId: number): Loaded | null {
    const view = deps.store.blocks.list(documentId);
    if (!view) return null;
    const profile = deps.profiles.get(view.profileId);
    if (!profile?.publish || !profile.assembly) throw new PublishingError(404, "no_publish", "Le profil de ce document ne déclare pas de publication.");
    return { view, profile, template: profile.publish, keys: blockKeys(view.blocks), records: publications.records(documentId) };
  }
  function loaded(documentId: number): Loaded {
    const found = load(documentId);
    if (!found) throw new PublishingError(404, "not_found", `Document introuvable : ${documentId}`);
    return found;
  }
  function findBlock(context: Loaded, blockId: string): { block: DocumentBlock; key: string } {
    const index = context.view.blocks.findIndex((candidate) => candidate.id === blockId);
    if (index === -1) throw new PublishingError(404, "not_found", "Bloc introuvable : les pages ont peut-être changé depuis.");
    return { block: context.view.blocks[index]!, key: context.keys[index]! };
  }

  /** Transformations dont dépend une langue : ses textes traduits et celles que citent ses titres. */
  function transformsOf(template: PublishTemplate, language: string): string[] {
    const declared = template.languages[language];
    if (!declared) return [];
    // Deux sorties d'une même traduction (« fr.title », « fr.text ») : une seule transformation à lancer.
    return [...new Set(transformReferences(declared).map((reference) => parseReference(reference)?.id ?? reference))];
  }

  const unreviewedOf = (block: DocumentBlock, reviewed: Set<number>): PageRef[] =>
    [...new Map(block.parts.filter((part) => !reviewed.has(part.jobId)).map((part) => [part.jobId, { pageIndex: part.pageIndex, jobId: part.jobId, name: part.name }])).values()];

  const articleView = (record: Publication): ArticleView => ({
    ...(record.id !== undefined && { id: record.id }),
    postId: record.postId,
    ...(record.remoteStatus !== undefined && { status: record.remoteStatus }),
    ...(record.link !== undefined && { link: record.link }),
    attached: record.attached, provisional: record.provisional, linked: record.linked,
    ...(record.sentAt !== undefined && { sentAt: record.sentAt }),
  });

  /**
   * Jour du site et jour attendu quand un article en ligne, créé par l'application, a perdu sa date ; `date` :
   * celle à remettre. C'est toujours une date que l'utilisateur a validée : celle du bloc si toutes ses pages
   * sont relues, sinon celle qui a été envoyée, passée par les confirmations d'un envoi — jamais celle d'une
   * page relancée et pas encore relue. Un lien d'avant ce suivi n'a pas de date envoyée : sans relecture, celle
   * du bloc ne vaut que si l'article serait renvoyé à l'identique.
   * Une mise en ligne groupée met l'instant présent : un jour antérieur à l'envoi de la date est une date
   * choisie sur le site, pas une date perdue. Un jour de marge, et le jour seul : l'heure suit le fuseau du site.
   */
  function lostDateOf(context: Loaded, block: DocumentBlock, record: Publication | undefined, now: { sha256: string | undefined; reviewed: boolean }): { site: string; expected: string; date: string } | undefined {
    if (!record || record.provisional || record.attached || record.sentSha256 === undefined || record.remoteStatus !== "publish" || !record.remoteDate) return undefined;
    const own = parseBlockDate(block.key[context.template.dateField]);
    const date = (now.reviewed ? own : null) ?? record.sentDate ?? (record.sentSha256 === now.sha256 ? own : null);
    if (date === null) return undefined;
    const [site, expected] = [record.remoteDate.slice(0, 10), date.slice(0, 10)];
    const since = Date.parse(record.sentDateAt ?? record.sentAt ?? "");
    if (site === expected || (Number.isFinite(since) && site < new Date(since - DAY_MS).toISOString().slice(0, 10))) return undefined;
    return { site, expected, date };
  }

  /** Article qui serait envoyé aujourd'hui pour un lien : celui de son bloc, s'il existe encore et peut être rendu. */
  function articleOfRecord(context: Loaded, record: Publication): Article | undefined {
    const index = context.keys.indexOf(record.blockKey);
    if (index === -1) return undefined;
    const rendered = renderArticle(context.template, context.profile.assembly!, record.language, context.view.blocks[index]!);
    return rendered.ok ? rendered.article : undefined;
  }

  /** État d'un bloc dans une langue, pour une destination ; `rendered` : l'article qui serait envoyé, s'il peut l'être. */
  function cellOf(context: Loaded, block: DocumentBlock, key: string, language: string, destination: StoredDestination | null, job: PublishJob | undefined, reviewed: Set<number>): { cell: LanguageCell; article?: Article } {
    const rendered = renderArticle(context.template, context.profile.assembly!, language, block);
    const record = context.records.find((candidate) => candidate.blockKey === key && candidate.language === language);
    const blockers: { code: string; detail: string }[] = rendered.ok ? [] : [...rendered.blockers];
    if (destination && !Object.hasOwn(destination.sites, language)) blockers.push({ code: "no_site", detail: language });
    if (record && destination && record.destinationId !== destination.id) blockers.push({ code: "other_destination", detail: language });
    if (record?.remoteStatus === "missing") blockers.push({ code: "remote_missing", detail: language });

    const needed = transformsOf(context.template, language);
    const translationBlocker = blockers.find((blocker) => Object.hasOwn(TRANSLATION_STATES, blocker.code));
    const translation = needed.length === 0 ? undefined : translationBlocker ? TRANSLATION_STATES[translationBlocker.code]! : "done";
    const hard = blockers.some((blocker) => !Object.hasOwn(TRANSLATION_STATES, blocker.code));
    const known = record && !record.provisional ? record : undefined;

    let state: CellState;
    if (hard) state = "blocked";
    else if (translationBlocker) state = translationBlocker.code === "translation_pending" ? "translating" : translationBlocker.code === "translation_stale" ? "translation_stale" : "to_translate";
    else if (!known) state = "ready";
    else if (known.seenModified !== undefined && known.remoteModified !== undefined && known.seenModified !== known.remoteModified) state = "modified";
    else if (known.attached && known.sentSha256 === undefined) state = "attached";
    else state = known.remoteStatus === "publish" ? "online" : "draft";

    const sendable = rendered.ok && blockers.length === 0;
    const action = !sendable ? null : !known ? "create" : known.sentSha256 !== rendered.article.sha256 ? "update" : null;
    // Dernière issue non aboutie, tant qu'elle dit encore vrai : un article rattaché depuis, ou l'article
    // source créé depuis, la rendent caduque.
    const sourceKnown = context.records.some((candidate) => candidate.blockKey === key && candidate.language === context.template.source && !candidate.provisional);
    const last = job?.state === "done" ? job.outcomes?.find((candidate) => candidate.language === language && (candidate.result === "blocked" || candidate.result === "failed")) : undefined;
    const lapsed = last !== undefined && ((last.reason === "equivalent_found" && known !== undefined) || (last.reason === "source_first" && sourceKnown)
      || (last.reason === "attached_untouched" && known?.sentSha256 !== undefined) || (last.reason === "modified_remotely" && state !== "modified")
      || (last.reason === "provisional_changed" && !record?.provisional) || (last.reason === "online_article" && (!record || record.remoteStatus === "draft"))
      || (["site_mismatch", "translation_exists", "provisional_ambiguous"].includes(last.reason ?? "") && known !== undefined));
    const outcome = lapsed ? undefined : last;
    const lost = destination && record?.destinationId === destination.id ? lostDateOf(context, block, record, { sha256: rendered.ok ? rendered.article.sha256 : undefined, reviewed: unreviewedOf(block, reviewed).length === 0 }) : undefined;
    return {
      cell: {
        state,
        ...(rendered.ok && { title: rendered.article.title }),
        blockers, action,
        ...(translation !== undefined && { translation }),
        ...(record && { article: articleView(record) }),
        ...(lost && { lostDate: { site: lost.site, expected: lost.expected } }),
        ...(outcome && { outcome }),
      },
      ...(rendered.ok && { article: rendered.article }),
    };
  }

  function overview(documentId: number, destinationId?: number): PublicationOverview | null {
    const context = load(documentId);
    if (!context) return null;
    const all = destinations.list();
    const languages = Object.keys(context.template.languages);
    const chosen = (destinationId !== undefined ? all.find((candidate) => candidate.id === destinationId) : undefined)
      ?? all.find((candidate) => context.records.some((record) => record.destinationId === candidate.id))
      ?? all[0] ?? null;
    const jobs = publications.jobs(documentId);
    const reviewed = publications.reviewedJobs(documentId);
    const blocks: BlockPublication[] = context.view.blocks.map((block, index) => {
      const key = context.keys[index]!;
      const job = jobs.find((candidate) => candidate.blockKey === key);
      return {
        id: block.id, title: block.title, uncertain: block.uncertain.length > 0, unreviewed: unreviewedOf(block, reviewed),
        ...(job && {
          job: {
            state: job.state, requestedAt: job.requestedAt, destinationId: job.destinationId, languages: job.languages,
            ...(job.finishedAt !== undefined && { finishedAt: job.finishedAt }), ...(job.error && { error: job.error }), ...(job.outcomes && { outcomes: job.outcomes }),
          },
        }),
        languages: Object.fromEntries(languages.map((language) => {
          const { cell } = cellOf(context, block, key, language, chosen, job, reviewed);
          // Une transformation ne compte que si ce bloc lui donne quelque chose à transformer.
          const transforms = transformsOf(context.template, language).filter((id) =>
            Object.keys(requestedSources(context.view.transforms.find((transform) => transform.id === id), block)).length > 0);
          return [language, { ...cell, ...(transforms.length > 0 && { transforms }) }];
        })),
      };
    });
    return {
      documentId, name: context.view.name, profileId: context.view.profileId,
      ...(context.profile.assembly!.blockLabel && { blockLabel: context.profile.assembly!.blockLabel }),
      languages, source: context.template.source,
      destinations: all.map((destination) => ({
        id: destination.id, name: destination.name, ready: readToken(destination).state === "ok",
        languages: languages.filter((language) => Object.hasOwn(destination.sites, language)),
      })),
      destinationId: chosen?.id ?? null,
      blocks,
      orphans: context.records.filter((record) => !context.keys.includes(record.blockKey)).map((record) => ({
        ...(record.id !== undefined && { id: record.id }), blockId: record.blockId, language: record.language, postId: record.postId, destinationId: record.destinationId, ...(record.link !== undefined && { link: record.link }),
      })),
      counts: { blocks: blocks.length, published: new Set(context.records.filter((record) => !record.provisional && context.keys.includes(record.blockKey)).map((record) => record.blockKey)).size },
      lostDates: blocks.reduce((sum, block) => sum + Object.values(block.languages).filter((cell) => cell.lostDate).length, 0),
    };
  }

  // --- Demandes ---

  interface Request { destination: StoredDestination; languages: string[] | undefined; confirm: PublishConfirm }
  function readRequest(context: Loaded, body: unknown): Request {
    if (!isObject(body)) throw invalid("Un objet JSON est attendu.");
    const unknown = Object.keys(body).find((key) => !["destinationId", "languages", "confirm"].includes(key));
    if (unknown !== undefined) throw invalid(`Champ non prévu : « ${unknown.slice(0, 40)} ».`);
    if (typeof body.destinationId !== "number" || !Number.isSafeInteger(body.destinationId) || body.destinationId < 1) throw invalid("« destinationId » doit être un identifiant de destination.");
    const known = Object.keys(context.template.languages);
    let languages: string[] | undefined;
    if (body.languages !== undefined) {
      if (!Array.isArray(body.languages) || body.languages.length === 0 || !body.languages.every((language) => typeof language === "string" && known.includes(language))) {
        throw invalid(`« languages » doit lister des langues du gabarit (${known.join(", ")}).`);
      }
      // Dans l'ordre du gabarit, sans doublon.
      languages = known.filter((language) => (body.languages as string[]).includes(language));
    }
    const confirm = readConfirm(body.confirm);
    const destination = findDestination(body.destinationId);
    clientOf(destination); // refus « no_token » avant toute mise en file
    return { destination, languages, confirm };
  }

  /** Confirmations que demande l'état du bloc et que la demande ne porte pas. */
  function missingConfirmations(block: DocumentBlock, unreviewed: PageRef[], confirm: PublishConfirm): ("uncertain" | "unreviewed")[] {
    return [
      ...(block.uncertain.length > 0 && !confirm.uncertain ? ["uncertain" as const] : []),
      ...(unreviewed.length > 0 && !confirm.unreviewed ? ["unreviewed" as const] : []),
    ];
  }

  /**
   * Langues dont l'article connu n'est plus un brouillon (en ligne, programmé, privé, en attente) et qui
   * recevraient un envoi : son contenu serait remplacé, ce qui demande la confirmation « online » à chaque
   * envoi. Jugé ici sur le dernier statut relevé ; l'envoi relit le statut sur le site et rejuge.
   */
  const onlineOf = (cells: [string, LanguageCell][]): { language: string; status: string }[] => cells
    .filter(([, cell]) => cell.action !== null && cell.article?.status !== undefined && cell.article.status !== "draft" && cell.article.status !== "missing")
    .map(([language, cell]) => ({ language, status: cell.article!.status! }));

  /** Documents dont les dates sont en cours d'écriture : rien d'autre ne touche leurs liens pendant ce temps. */
  const dating = new Set<number>();
  function assertNotDating(documentId: number): void {
    if (dating.has(documentId)) throw new PublishingError(409, "conflict", "Les dates de ce document sont en cours de rétablissement sur le site : attendez la fin, puis recommencez.");
  }

  function request(documentId: number, blockId: string, body: unknown): { blockId: string; languages: string[] } {
    assertNotDating(documentId);
    const context = loaded(documentId);
    const { block, key } = findBlock(context, blockId);
    const { destination, languages: asked, confirm } = readRequest(context, body);
    const languages = asked ?? Object.keys(context.template.languages).filter((language) => Object.hasOwn(destination.sites, language));
    const reviewed = publications.reviewedJobs(documentId);
    const unreviewed = unreviewedOf(block, reviewed);
    const missing = missingConfirmations(block, unreviewed, confirm);
    const cells = Object.fromEntries(languages.map((language) => [language, cellOf(context, block, key, language, destination, undefined, reviewed).cell]));
    const online = confirm.online ? [] : onlineOf(Object.entries(cells));
    if (missing.length > 0 || online.length > 0) {
      throw new PublishingError(409, "confirmation_required", [
        ...(missing.length > 0 ? ["Ce bloc est incertain ou l'une de ses pages n'est pas relue : sa publication demande une confirmation explicite."] : []),
        ...(online.length > 0 ? [`Un article de ce bloc n'est plus un brouillon sur le site (${online.map((item) => `${item.language} : ${item.status}`).join(", ")}) : remplacer son contenu demande la confirmation « online », à chaque envoi.`] : []),
      ].join(" "), { confirm: [...missing, ...(online.length > 0 ? ["online" as const] : [])], uncertain: block.uncertain, unreviewed, ...(online.length > 0 && { online }) });
    }
    if (!languages.some((language) => cells[language]!.action !== null || cells[language]!.article !== undefined)) {
      throw new PublishingError(409, "nothing_to_publish", "Aucune langue de ce bloc ne peut être publiée pour l'instant.",
        { languages: Object.fromEntries(languages.map((language) => [language, cells[language]!.blockers])) });
    }
    const outcome = publications.request(documentId, blockId, { destinationId: destination.id, languages, confirm });
    if (outcome === "missing") throw new PublishingError(404, "not_found", "Bloc introuvable : les pages ont peut-être changé depuis.");
    if (outcome === "busy") throw new PublishingError(409, "conflict", "Une publication est déjà en attente ou en cours pour ce bloc.");
    return { blockId, languages };
  }

  function requestAll(documentId: number, body: unknown): ReturnType<Publishing["requestAll"]> {
    assertNotDating(documentId);
    const context = loaded(documentId);
    const { destination, languages: asked, confirm } = readRequest(context, body);
    const languages = asked ?? Object.keys(context.template.languages);
    const reviewed = publications.reviewedJobs(documentId);
    const jobs = publications.jobs(documentId);
    const queued: { blockId: string; languages: string[] }[] = [];
    const skipped: { blockId: string; reasons: { code: string; detail?: string }[] }[] = [];
    context.view.blocks.forEach((block, index) => {
      const key = context.keys[index]!;
      const reasons: { code: string; detail?: string }[] = missingConfirmations(block, unreviewedOf(block, reviewed), confirm).map((code) => ({ code }));
      const cells = languages.map((language) => cellOf(context, block, key, language, destination, undefined, reviewed).cell);
      // Tout ou rien par bloc : une seule langue bloquée, et le bloc entier attend.
      for (const cell of cells) reasons.push(...cell.blockers);
      // Un article qui n'est plus un brouillon ne part jamais dans un envoi groupé sans la confirmation « online ».
      if (!confirm.online) reasons.push(...onlineOf(languages.map((language, at) => [language, cells[at]!])).map((item) => ({ code: "online", detail: item.language })));
      const job = jobs.find((candidate) => candidate.blockKey === key);
      if (job?.state === "pending" || job?.state === "running") reasons.push({ code: "busy" });
      if (reasons.length === 0 && cells.every((cell) => cell.action === null)) reasons.push({ code: "up_to_date" });
      const unique = reasons.filter((reason, at) => reasons.findIndex((other) => other.code === reason.code && other.detail === reason.detail) === at);
      if (unique.length > 0) return void skipped.push({ blockId: block.id, reasons: unique });
      if (publications.request(documentId, block.id, { destinationId: destination.id, languages, confirm }) === "queued") queued.push({ blockId: block.id, languages });
      else skipped.push({ blockId: block.id, reasons: [{ code: "busy" }] });
    });
    return { queued, skipped };
  }

  // --- Traitement d'une demande ---

  const blocked = (language: string, reason: string, detail: string, extra: Partial<PublishOutcome> = {}): PublishOutcome =>
    ({ language, result: "blocked", reason, detail, ...extra });

  /**
   * Rubriques d'un article sur un site : cherchées par slug déclaré, sinon par nom, sous leur rubrique mère, créées seulement si la
   * demande le confirme. Rend leurs identifiants, ou les noms de celles qui manquent.
   */
  async function resolveCategories(client: WordPressClient, site: DestinationSite, wanted: PublishCategory[], create: boolean, signal: AbortSignal): Promise<{ ids: number[] } | { missing: string[] }> {
    const known = new Map<string, number | null>();
    const missing: string[] = [];
    const ids: number[] = [];
    const find = async (name: string, parentId: number, slug?: string): Promise<number | null> => {
      const found = await client.findCategory(site.path, name, parentId, slug, signal);
      if (found !== null) return found;
      if (!create) {
        missing.push(name);
        return null;
      }
      return client.createCategory(site.path, name, parentId, slug, signal);
    };
    for (const category of wanted) {
      let parentId: number | null = 0;
      if (category.parent !== undefined) {
        // Rubrique mère nommée hors de la liste (rubrique du site ajoutée à celles du gabarit) : cherchée à la racine.
        if (!known.has(category.parent)) known.set(category.parent, await find(category.parent, 0));
        parentId = known.get(category.parent)!;
      }
      if (parentId === null) {
        // La mère manque : la fille ne peut pas exister sous elle.
        if (!missing.includes(category.name)) missing.push(category.name);
        known.set(category.name, null);
        continue;
      }
      const id = await find(category.name, parentId, category.slug);
      known.set(category.name, id);
      if (id !== null && !ids.includes(id)) ids.push(id);
    }
    return missing.length > 0 ? { missing: [...new Set(missing)] } : { ids };
  }

  const candidateOf = (post: RemotePost) => ({ postId: post.id, title: post.title.slice(0, 200), status: post.status, ...(post.link !== undefined && { link: post.link }) });

  async function publishLanguage(
    run: { context: Loaded; block: DocumentBlock; key: string; destination: StoredDestination; client: WordPressClient; confirm: PublishConfirm; signal: AbortSignal },
    language: string,
  ): Promise<PublishOutcome> {
    const { context, block, key, destination, client, confirm, signal } = run;
    const site = Object.hasOwn(destination.sites, language) ? destination.sites[language] : undefined;
    if (!site) return blocked(language, "no_site", language);
    const rendered = renderArticle(context.template, context.profile.assembly!, language, block);
    if (!rendered.ok) return blocked(language, rendered.blockers[0]!.code, rendered.blockers[0]!.detail);
    const { article } = rendered;
    const records = publications.records(context.view.documentId);
    const record = records.find((candidate) => candidate.blockKey === key && candidate.language === language);
    if (record && record.destinationId !== destination.id) return blocked(language, "other_destination", language);
    const base = { documentId: context.view.documentId, blockKey: key, blockId: block.id, language, destinationId: destination.id, sitePath: site.path, blogId: site.blogId };
    const wanted = [...article.categories, ...(site.categories ?? [])];
    const fields = (categories: number[]) => ({ title: article.titleHtml, content: article.html, date: article.date, categories });
    const sent = (post: RemotePost) => ({
      postId: post.id, ...(post.link !== undefined && { link: post.link }), remoteStatus: post.status, remoteDate: post.date, remoteModified: post.modified, seenModified: post.modified,
      sentSha256: article.sha256, sentAt: new Date().toISOString(),
      // Seul un brouillon reçoit la date (voir updatePost) : sur un autre article, celle d'avant reste la dernière envoyée.
      ...(post.status === "draft" && { sentDate: article.date, sentDateAt: new Date().toISOString() }),
    });
    const noCategories = (missing: string[]) => blocked(language, "categories_missing", "createCategories", { categories: missing });
    const failed = (reason: string, message: string): PublishOutcome => ({ language, result: "failed", reason, message });
    const seenAs = (post: RemotePost) => ({ status: post.status, modified: post.modified });
    const sourceLanguage = context.template.source;
    // Article de la langue source, d'où partent les autres ; absent pour la langue source elle-même.
    const source = language === sourceLanguage ? undefined
      : records.find((candidate) => candidate.blockKey === key && candidate.language === sourceLanguage && !candidate.provisional && candidate.destinationId === destination.id && candidate.remoteStatus !== "missing");

    if (record) {
      // Avant toute écriture : l'article est relu, par son identifiant, sur le site où il a été vérifié.
      // Ni son existence, ni son statut, ni son contenu ne sont supposés.
      const remote = await client.getPost(record.sitePath, record.postId, signal);
      if (!remote || remote.status === "trash") {
        publications.saveRecord({ ...record, remoteStatus: "missing" });
        return blocked(language, "remote_missing", language);
      }
      const changed = record.remoteModified !== undefined && remote.modified !== record.remoteModified;
      const seen = { ...record, remoteStatus: remote.status, remoteDate: remote.date, seenModified: remote.modified, ...(remote.link !== undefined && { link: remote.link }) };
      publications.saveRecord(seen);
      const online = () => blocked(language, "online_article", "online", { status: remote.status });

      if (record.provisional) {
        // Brouillon provisoire d'un envoi interrompu : il est repris, jamais recréé — s'il est encore ce
        // brouillon. Complété, mis en ligne ou programmé à la main depuis, il n'est pas écrasé sans confirmation.
        const sourceTitle = source ? (await client.getPost(source.sitePath, source.postId, signal))?.title : undefined;
        const untouched = remote.status === "draft" && !changed
          && (sourceTitle !== undefined ? provisionalTitle(remote.title, sourceTitle, sourceLanguage) : /^from\s+\S+\s*:/i.test(remote.title.trim()));
        if (!untouched && !confirm.overwrite) return blocked(language, "provisional_changed", "overwrite", { status: remote.status });
        if (remote.status !== "draft" && !confirm.online) return online();
        const categories = await resolveCategories(client, site, wanted, confirm.createCategories === true, signal);
        if ("missing" in categories) return noCategories(categories.missing);
        // Brouillon créé vide par le module de langues, jamais touché : sa rubrique par défaut est remplacée.
        const updated = await client.updatePost(record.sitePath, record.postId, fields(categories.ids), seenAs(remote), signal, { replaceCategories: untouched });
        publications.saveRecord({ ...seen, ...sent(updated), provisional: false });
        return untouched ? { language, result: "created", ...(record.linked === false && { unlinked: true as const }) } : { language, result: "updated" };
      }

      // Un article rattaché n'a jamais reçu de contenu de l'application : le modifier demande une confirmation distincte.
      if (record.sentSha256 === undefined && !confirm.overwrite) return blocked(language, "attached_untouched", "overwrite");
      if (changed && !confirm.overwrite) return blocked(language, "modified_remotely", "overwrite");
      if (!changed && record.sentSha256 === article.sha256) return { language, result: "unchanged" };
      // En ligne, programmé, privé ou en attente : remplacer son contenu demande une confirmation nommée, à chaque
      // envoi. Sa date et son statut ne sont jamais envoyés (voir updatePost).
      if (remote.status !== "draft" && !confirm.online) return online();
      const categories = await resolveCategories(client, site, wanted, confirm.createCategories === true, signal);
      if ("missing" in categories) return noCategories(categories.missing);
      const updated = await client.updatePost(record.sitePath, record.postId, fields(categories.ids), seenAs(remote), signal);
      publications.saveRecord({ ...seen, ...sent(updated) });
      return { language, result: "updated" };
    }

    // Une autre langue que la source est créée à partir de l'article source, pour être reliée à lui : tant
    // qu'il n'existe pas (bloqué, à rattacher, en échec), elle attend plutôt que de naître sans lien. Jugé
    // avant tout appel : aucune rubrique n'est créée pour un article qui ne partira pas.
    if (language !== sourceLanguage && !source && Object.hasOwn(destination.sites, sourceLanguage)) return blocked(language, "source_first", sourceLanguage);
    const categories = await resolveCategories(client, site, wanted, confirm.createCategories === true, signal);
    if ("missing" in categories) return noCategories(categories.missing);
    /** Cet article du site est-il déjà celui d'un autre bloc ou d'une autre langue ? Deux blocs n'écrivent jamais le même article. */
    const taken = (post: RemotePost) => publications.linkOf(destination.id, site.path, post.id);

    // Première création : un article équivalent est-il déjà sur le site ? Le numéro vient du champ du bloc,
    // jamais d'un titre libre ; un titre distant ne compte que s'il a la forme d'un titre d'ordre du gabarit,
    // avec le même numéro complet. Sans numéro : le même titre, exactement. Dans les deux cas, le même jour.
    if (!confirm.createAnyway) {
      const number = context.template.numberField === undefined ? null : numberOf(block.key[context.template.numberField]);
      const found = (await client.findPosts(site.path, { categories: categories.ids, day: article.date.slice(0, 10) }, signal)).filter((post) => {
        if (number === null) return sameTitle(post.title, article.title);
        const other = orderTitleNumber(context.template, post.title);
        return other !== null && sameNumber(other, number);
      });
      if (found.length > 0) {
        // Deux issues, au choix de l'utilisateur : rattacher (« attach ») ou créer quand même (« createAnyway »).
        if (!confirm.attach || found.length > 1) return blocked(language, "equivalent_found", "attach", { candidates: found.slice(0, 5).map(candidateOf) });
        const [post] = found;
        const other = taken(post!);
        if (other) {
          return blocked(language, "equivalent_found", "attach", {
            candidates: [candidateOf(post!)],
            message: `Cet article est déjà celui d'un autre bloc (document ${other.documentId}, bloc ${other.blockId}, ${other.language}) : il n'est pas rattaché une seconde fois.`,
          });
        }
        // Rattaché tel qu'il est : rien n'est envoyé, et il ne sera pas modifié sans confirmation distincte.
        publications.saveRecord({
          ...base, postId: post!.id, ...(post!.link !== undefined && { link: post!.link }), remoteStatus: post!.status, remoteModified: post!.modified, seenModified: post!.modified,
          attached: true, provisional: false, linked: null,
        });
        return { language, result: "attached" };
      }
    }

    if (source) {
      const sourcePost = await client.getPost(source.sitePath, source.postId, signal);
      if (!sourcePost || sourcePost.status === "trash") {
        publications.saveRecord({ ...source, remoteStatus: "missing" });
        return blocked(language, "source_first", sourceLanguage);
      }
      const where = { documentId: context.view.documentId, blockKey: key, language };
      const earlier = publications.intent(where.documentId, key, language);
      const resumed = earlier !== null && earlier.destinationId === destination.id && earlier.sourcePostId === source.postId;
      // Relevé du site visé, pris AVANT toute demande de liaison et gardé avec l'intention : le brouillon que
      // la liaison crée lui est forcément postérieur. C'est lui, et non l'horloge du site (que son fuseau
      // fausse), qui écarte le brouillon provisoire d'un autre ordre de même titre resté là.
      const baseline = resumed ? earlier.baseline : await readBaseline(client, site.path, signal);
      // L'intention est écrite AVANT l'appel : si la réponse se perd ou si le service s'arrête, la reprise
      // sait qu'un brouillon a peut-être été créé sur le site, et le cherche au lieu d'en demander un second.
      const intent = publications.saveIntent({ ...where, destinationId: destination.id, sourcePostId: source.postId, ...(baseline && { baseline }) });
      /**
       * Le brouillon que le module crée à partir de l'article source : brouillon, titre provisoire, apparu
       * depuis le relevé. Sans relevé (intention d'avant qu'il existe) : modifié depuis `since`, à défaut.
       */
      const isDraftOf = (post: RemotePost, since: number | null) =>
        post.status === "draft" && provisionalTitle(post.title, sourcePost.title, sourceLanguage)
        && (baseline ? isAfter(baseline, post.id) : since === null || gmt(post.modified) >= since - ZONE_SKEW_MS);
      const search = async (since: number | null) => (await client.findDrafts(site.path, signal)).filter((post) => isDraftOf(post, since) && !taken(post));
      // L'identifiant de site de la source est celui des réglages actuels si son chemin n'a pas changé : une
      // faute corrigée dans les réglages vaut aussitôt, sans attendre que le lien soit refait.
      const sourceSite = Object.hasOwn(destination.sites, sourceLanguage) ? destination.sites[sourceLanguage] : undefined;
      const sourceBlogId = sourceSite && sourceSite.path === source.sitePath ? sourceSite.blogId : source.blogId;
      const ambiguous = () => failed("provisional_ambiguous",
        `Plusieurs brouillons provisoires de cet article existent sur le site « ${language} » : aucun n'est choisi d'office. Supprimez ceux qui sont en trop sur le site, ou rattachez celui qui convient.`);

      let draft: RemotePost | undefined;
      /** L'identifiant rendu par la liaison a été retrouvé sur le site visé : chemin et identifiant de site concordent. */
      let proven = false;
      if (resumed) {
        const found = await search(Date.parse(intent.startedAt) - RECENT_MS);
        if (found.length > 1) return ambiguous();
        draft = found[0];
      }
      let unlinked = false;
      if (!draft) {
        const since = Date.now() - RECENT_MS;
        let translation: { postId: number } | undefined;
        try {
          translation = await client.createTranslation(source.sitePath, { sourcePostId: source.postId, sourceBlogId, targetBlogId: site.blogId }, signal);
        } catch (error) {
          if (!(error instanceof WordPressError) || !["not_found", "refused", "forbidden"].includes(error.code)) throw error;
          if (error.code === "refused") {
            // Refus : la traduction existe peut-être déjà. Jamais de création non reliée sans avoir cherché
            // l'article lié ; s'il existe et reste introuvable, l'envoi s'arrête là.
            const found = await search(null);
            if (found.length > 1) return ambiguous();
            draft = found[0];
            if (!draft && translationExists(error)) {
              return failed("translation_exists",
                `Le module de langues indique qu'une traduction de cet article existe déjà sur le site « ${language} », mais son brouillon n'y a pas été retrouvé : aucun article non relié n'est créé. Rattachez l'article lié (« Rattacher à un article existant »), ou retirez la liaison sur le site.`);
            }
          }
          // Module absent ou liaison impossible : l'article est créé quand même, la liaison reste à faire.
          unlinked = !draft;
        }
        if (translation) {
          // L'identifiant rendu n'est pas cru sur parole : l'article qu'il désigne SUR LE SITE VISÉ doit être le
          // brouillon provisoire tout juste créé. Avec un identifiant de site mal réglé, le brouillon est né
          // ailleurs, et ce même identifiant désigne ici un autre article, peut-être en ligne.
          const remote = await client.getPost(site.path, translation.postId, signal);
          if (!remote || !isDraftOf(remote, since) || taken(remote)) {
            return failed("site_mismatch",
              `La liaison a rendu l'article ${translation.postId}, qui n'est pas, sur le site « ${language} » (chemin « ${site.path === "" ? "/" : site.path} », identifiant de site ${site.blogId}), le brouillon qu'elle vient de créer : rien n'y a été écrit. Vérifiez, dans les réglages de la destination, le chemin et l'identifiant de site (« blogId ») des langues « ${language} » et « ${sourceLanguage} ». Si un brouillon « From … » est apparu sur un autre site du réseau, supprimez-le à la main.`);
          }
          draft = remote;
          proven = true;
        }
      }
      if (draft) {
        // L'état est écrit avant la mise à jour : un échec entre les deux se reprend sur ce brouillon. Quand
        // l'identifiant rendu par la liaison a été retrouvé ici (et non le brouillon cherché par son titre),
        // la correspondance chemin ↔ identifiant de site des deux langues est prouvée.
        const provisional: Publication = {
          ...base, postId: draft.id, ...(draft.link !== undefined && { link: draft.link }), remoteStatus: draft.status, remoteModified: draft.modified, seenModified: draft.modified,
          attached: false, provisional: true, linked: true, ...(proven && { siteVerified: true }),
        };
        publications.saveRecord(provisional);
        if (proven && !source.siteVerified) publications.saveRecord({ ...source, blogId: sourceBlogId, siteVerified: true });
        publications.clearIntent(where.documentId, key, language);
        // Brouillon que la liaison vient de créer : sa rubrique par défaut est remplacée. Retrouvé par recherche après
        // un envoi interrompu, quelqu'un a pu le ranger entre-temps : ses rubriques sont gardées.
        const updated = await client.updatePost(site.path, draft.id, fields(categories.ids), seenAs(draft), signal, { replaceCategories: proven });
        publications.saveRecord({ ...provisional, ...sent(updated), provisional: false });
        return { language, result: "created" };
      }
      if (unlinked) publications.clearIntent(where.documentId, key, language);
    }
    const created = await client.createPost(site.path, fields(categories.ids), signal);
    const unlinked = language !== sourceLanguage;
    publications.saveRecord({ ...base, ...sent(created), attached: false, provisional: false, linked: unlinked ? false : null });
    return { language, result: "created", ...(unlinked && { unlinked: true as const }) };
  }

  async function run(task: PublishTask, signal: AbortSignal): Promise<PublishOutcome[]> {
    const context = loaded(task.documentId);
    const index = context.keys.indexOf(task.blockKey);
    if (index === -1) throw new PublishingError(409, "block_missing", "Ce bloc n'existe plus : les pages ont changé depuis la demande.");
    const block = context.view.blocks[index]!;
    const destination = destinations.get(task.destinationId);
    if (!destination) throw new PublishingError(409, "destination_missing", "La destination de cette demande a été supprimée.");
    const client = clientOf(destination);
    // L'état du bloc est rejugé au moment de l'envoi : une page a pu changer depuis la demande.
    const missing = missingConfirmations(block, unreviewedOf(block, publications.reviewedJobs(task.documentId)), task.confirm);
    if (missing.length > 0) return task.languages.map((language) => blocked(language, "confirmation_required", missing[0]!));
    // La langue source d'abord : les autres articles sont créés à partir du sien.
    const ordered = [...task.languages].sort((a, b) => Number(b === context.template.source) - Number(a === context.template.source));
    const outcomes: PublishOutcome[] = [];
    for (const language of ordered) {
      try {
        outcomes.push(await publishLanguage({ context, block, key: task.blockKey, destination, client, confirm: task.confirm, signal }, language));
      } catch (error) {
        if (signal.aborted || !(error instanceof WordPressError)) throw error;
        outcomes.push({ language, result: "failed", reason: error.code, message: error.message });
      }
    }
    return outcomes;
  }

  return {
    destinations: () => destinations.list().map(toView),

    createDestination(body) {
      const result = destinations.create(readDestination(body));
      if (!result.ok) throw new PublishingError(409, "name_taken", "Une destination porte déjà ce nom.");
      return toView(result.destination);
    },

    updateDestination(id, body, options = {}) {
      const current = findDestination(id);
      const next = readDestination(body);
      // Les articles connus sont désignés par leur numéro SUR CE SITE : à une autre adresse, les mêmes
      // numéros désigneraient d'autres articles. L'adresse ne change donc pas tant que ces liens existent.
      const count = next.baseUrl === current.baseUrl ? 0 : publications.countForDestination(id);
      if (count > 0 && !options.forgetPublications) {
        throw new PublishingError(409, "destination_in_use",
          `${count} article(s) publiés sont rattachés à cette destination : son adresse ne peut pas changer tant que ces liens existent. Oubliez-les d'abord (onglet Publication de chaque document, « Oublier le lien »), ou ajoutez « publications=forget » pour les oublier avec ce changement (rien n'est supprimé sur le site).`,
          { publications: count });
      }
      // Origine ou compte modifiés : le jeton est effacé dans la même écriture (voir le magasin), et la réponse le dit.
      // L'oubli des liens est dans cette écriture aussi : si elle est refusée (nom déjà pris), ils restent.
      const result = destinations.update(id, next, { forgetPublications: count > 0 });
      if (!result.ok) throw result.reason === "name_taken" ? new PublishingError(409, "name_taken", "Une destination porte déjà ce nom.") : new PublishingError(404, "not_found", "Destination introuvable.");
      return { ...toView(result.destination), ...(result.tokenCleared && { tokenCleared: true as const }) };
    },

    deleteDestination(id, options = {}) {
      findDestination(id);
      const count = publications.countForDestination(id);
      if (count > 0 && !options.forgetPublications) {
        throw new PublishingError(409, "destination_in_use",
          `${count} article(s) publiés sont rattachés à cette destination. Pour la supprimer en oubliant ces liens (rien n'est supprimé sur le site), ajoutez « publications=forget ».`,
          { publications: count });
      }
      // Oubli et suppression dans la même écriture : l'un ne va pas sans l'autre.
      destinations.delete(id, { forgetPublications: count > 0 });
    },

    async discover(input, signal) {
      if (typeof input === "number") return discoverOnce(clientOf(findDestination(input)), signal);
      if (!isObject(input)) throw invalid("Un objet JSON est attendu.");
      const unknown = Object.keys(input).find((key) => !["baseUrl", "account", "token"].includes(key));
      if (unknown !== undefined) throw invalid(`Champ non prévu : « ${unknown.slice(0, 40)} ».`);
      // Mêmes règles que pour une destination enregistrée ; rien n'est gardé, le jeton ne sert qu'à cet appel.
      const { baseUrl, account } = readDestination({ name: "x", baseUrl: input.baseUrl, account: input.account, sites: {} });
      const token = typeof input.token === "string" ? input.token.trim() : "";
      if (token.length < MIN_TOKEN || token.length > MAX_TOKEN || /[^\x20-\x7e]/.test(token)) throw invalid("« token » est le mot de passe d'application du compte.", { field: "token" });
      return discoverOnce(makeClient({ baseUrl, account, token, allowLoopbackHttp }), signal);
    },

    setToken(id, token) {
      const destination = findDestination(id);
      const value = typeof token === "string" ? token.trim() : "";
      // La valeur refusée n'est jamais reprise dans le message.
      if (value.length < MIN_TOKEN || value.length > MAX_TOKEN || /[^\x20-\x7e]/.test(value)) {
        throw invalid(`« token » doit être un mot de passe d'application de ${MIN_TOKEN} à ${MAX_TOKEN} caractères, sans caractère accentué.`);
      }
      destinations.setToken(id, encrypt(deps.masterKey, tokenName(destination), value));
      return toView(findDestination(id));
    },

    deleteToken(id) {
      findDestination(id);
      return destinations.deleteToken(id) ? toView(findDestination(id)) : false;
    },

    async test(id, signal) {
      const destination = findDestination(id);
      let client: WordPressClient;
      try {
        client = clientOf(destination);
      } catch (error) {
        if (error instanceof PublishingError && error.code === "no_token") return { ok: false, code: "no_token", message: error.message };
        throw error;
      }
      // Chaque site du réseau a ses rôles ; sans correspondance, le site principal est essayé.
      // Correspondance chemin ↔ identifiant de site : contredite par les réglages eux-mêmes, prouvée par une
      // liaison aboutie, ou non vérifiée — aucune route du site ne la donne sans y écrire.
      const declared = Object.values(destination.sites);
      const proven = publications.verifiedSites(destination.id);
      const blogOf = (site: DestinationSite): BlogCheck =>
        declared.some((other) => other !== site && (other.blogId === site.blogId) !== (other.path === site.path)) ? "conflict"
          : proven.some((known) => known.sitePath === site.path && known.blogId === site.blogId) ? "verified" : "unverified";
      const targets: { language: string; path: string; blog?: BlogCheck; detected?: true }[] = Object.entries(destination.sites).map(([language, site]) =>
        ({ language, path: site.path, blog: blogOf(site), ...(site.detected && { detected: true as const }) }));
      const blogIds: BlogCheck = targets.some((target) => target.blog === "conflict") ? "conflict"
        : targets.length > 0 && targets.every((target) => target.blog === "verified") ? "verified" : "unverified";
      if (targets.length === 0) targets.push({ language: "", path: "" });
      let account: string | undefined;
      const sites = [];
      for (const target of targets) {
        try {
          const me = await client.me(target.path, signal);
          account ??= me.name;
          sites.push({ ...target, ok: true, roles: me.roles });
        } catch (error) {
          if (!(error instanceof WordPressError)) throw error;
          sites.push({ ...target, ok: false, code: error.code, message: error.message });
        }
      }
      return { ok: sites.every((site) => site.ok) && blogIds !== "conflict", ...(account !== undefined && { account }), blogIds, sites };
    },

    overview,

    counts(documentId) {
      try {
        return overview(documentId)?.counts ?? null;
      } catch (error) {
        if (error instanceof PublishingError && error.code === "no_publish") return null;
        throw error;
      }
    },

    preview(documentId, blockId, language) {
      const context = loaded(documentId);
      const { block } = findBlock(context, blockId);
      if (!Object.hasOwn(context.template.languages, language)) throw new PublishingError(404, "not_found", "Langue inconnue du gabarit de ce profil.");
      const rendered = renderArticle(context.template, context.profile.assembly!, language, block);
      if (!rendered.ok) throw new PublishingError(409, "not_ready", "Cet article ne peut pas encore être rendu.", { blockers: rendered.blockers });
      const { title, html, date, categories, parts } = rendered.article;
      const markup = context.profile.assembly!.markup;
      return { language, title, html, date, categories, parts, ...(markup !== undefined && { markup }) };
    },

    request,
    requestAll,

    cancel(documentId, blockId) {
      const context = loaded(documentId);
      findBlock(context, blockId);
      return publications.cancel(documentId, blockId);
    },

    async attach(documentId, blockId, language, body, signal) {
      assertNotDating(documentId);
      const context = loaded(documentId);
      const { block, key } = findBlock(context, blockId);
      if (!Object.hasOwn(context.template.languages, language)) throw new PublishingError(404, "not_found", "Langue inconnue du gabarit de ce profil.");
      if (!isObject(body)) throw invalid("Un objet JSON est attendu.");
      const unknown = Object.keys(body).find((name) => !["destinationId", "postId"].includes(name));
      if (unknown !== undefined) throw invalid(`Champ non prévu : « ${unknown.slice(0, 40)} ».`);
      for (const name of ["destinationId", "postId"]) {
        if (typeof body[name] !== "number" || !Number.isSafeInteger(body[name]) || (body[name] as number) < 1) throw invalid(`« ${name} » doit être un identifiant (entier positif).`);
      }
      const destination = findDestination(body.destinationId as number);
      const site = Object.hasOwn(destination.sites, language) ? destination.sites[language] : undefined;
      if (!site) throw new PublishingError(409, "no_site", "Cette destination n'a pas de site pour cette langue.");
      const exists = () => new PublishingError(409, "already_published", "Ce bloc a déjà un article dans cette langue : oubliez d'abord le lien.");
      const busy = () => new PublishingError(409, "conflict", "Une publication est en attente ou en cours pour ce bloc : attendez sa fin, ou annulez-la, avant d'y rattacher un article.");
      if (context.records.some((record) => record.blockKey === key && record.language === language)) throw exists();
      // Pendant un envoi du même bloc, le rattachement écraserait ou verrait écraser l'état que l'envoi écrit.
      if (publications.jobs(documentId).some((job) => job.blockKey === key && (job.state === "pending" || job.state === "running"))) throw busy();
      const client = clientOf(destination);
      let post: RemotePost | null;
      try {
        post = await client.getPost(site.path, body.postId as number, signal);
      } catch (error) {
        if (error instanceof WordPressError) throw new PublishingError(502, `site_${error.code}`, error.message);
        throw error;
      }
      if (!post || post.status === "trash") throw new PublishingError(404, "remote_missing", "Cet article n'existe pas sur le site.");
      const other = publications.linkOf(destination.id, site.path, post.id);
      if (other) {
        throw new PublishingError(409, "article_in_use",
          `Cet article est déjà celui d'un autre bloc (document ${other.documentId}, bloc ${other.blockId}, ${other.language}) : oubliez d'abord ce lien.`, other);
      }
      // Revérifié dans la transaction d'écriture : une demande a pu être mise en file pendant la lecture du site.
      const saved = publications.attach({
        documentId, blockKey: key, blockId: block.id, language, destinationId: destination.id, sitePath: site.path, blogId: site.blogId, postId: post.id,
        ...(post.link !== undefined && { link: post.link }), remoteStatus: post.status, remoteModified: post.modified, seenModified: post.modified,
        attached: true, provisional: false, linked: null,
      });
      if (saved !== "saved") throw saved === "busy" ? busy() : exists();
      return cellOf(loaded(documentId), block, key, language, destination, undefined, publications.reviewedJobs(documentId)).cell;
    },

    forget(documentId, blockId, language) {
      assertNotDating(documentId);
      const context = loaded(documentId);
      // Le bloc courant seulement. Un lien dont le bloc n'existe plus garde l'identifiant d'écran de son
      // ancien bloc, qu'un autre bloc peut porter depuis : il ne s'oublie que par sa propre clé.
      const index = context.view.blocks.findIndex((candidate) => candidate.id === blockId);
      return index !== -1 && publications.forget(documentId, context.keys[index]!, language);
    },

    forgetRecord(documentId, recordId) {
      assertNotDating(documentId);
      loaded(documentId);
      return publications.forgetRecord(documentId, recordId);
    },

    async refresh(documentId, body, signal) {
      assertNotDating(documentId);
      const context = loaded(documentId);
      if (!isObject(body) || typeof body.destinationId !== "number" || Object.keys(body).some((name) => name !== "destinationId")) throw invalid("« destinationId » doit être un identifiant de destination.");
      const destination = findDestination(body.destinationId);
      const client = clientOf(destination);
      // Brouillons provisoires compris : leur statut a pu changer sur le site, et l'écran doit le dire avant l'envoi.
      const pending = context.records.filter((record) => record.destinationId === destination.id);
      const categoriesSeen: Record<string, ReturnType<typeof resolveCategories>> = {};
      const next = async (): Promise<void> => {
        for (let record = pending.shift(); record; record = pending.shift()) {
          const remote = await client.getPost(record.sitePath, record.postId, signal);
          // Lien oublié, remplacé ou réécrit par un envoi pendant la lecture : ce relevé ne le concerne plus.
          const known = publications.records(documentId).find((candidate) => candidate.id === record.id);
          if (!known || known.postId !== record.postId || known.remoteModified !== record.remoteModified || known.sentAt !== record.sentAt) continue;
          if (!remote || remote.status === "trash") {
            publications.saveRecord({ ...record, remoteStatus: "missing" });
            continue;
          }
          const seen = { ...record, remoteStatus: remote.status, remoteDate: remote.date, seenModified: remote.modified, ...(remote.link !== undefined && { link: remote.link }) };
          // Article envoyé par l'application, modifié sur le site depuis ou à mettre à jour : s'il porte déjà ce
          // qui serait envoyé (mis à jour à la main, ou réenregistré sans changement), il est tenu pour envoyé.
          const article = record.provisional || record.attached || record.sentSha256 === undefined ? undefined : articleOfRecord(context, record);
          if (article && (remote.modified !== record.remoteModified || record.sentSha256 !== article.sha256)) {
            // Un article que le site ne laisse pas relire (réponse trop grosse, illisible) garde son état : le relevé continue.
            const read = await client.getPostContent(record.sitePath, record.postId, signal).catch((error: unknown) => {
              if (error instanceof WordPressError && error.code === "invalid_response") return null;
              throw error;
            });
            const still = publications.records(documentId).find((candidate) => candidate.id === record.id);
            if (!still || still.postId !== record.postId || still.remoteModified !== record.remoteModified || still.sentAt !== record.sentAt) continue;
            if (read && read.post.status === remote.status && read.post.modified === remote.modified) {
              // Rubriques voulues, cherchées sans jamais en créer : une seule recherche par site et par liste.
              const site = destination.sites[record.language];
              // Celles du gabarit et celles de la destination, comme un envoi les écrit.
              const all = site ? [...article.categories, ...(site.categories ?? [])] : [];
              const wanted = site && site.path === record.sitePath ? await (categoriesSeen[`${record.language} ${JSON.stringify(all)}`] ??= resolveCategories(client, site, all, false, signal ?? new AbortController().signal)) : undefined;
              const again = publications.records(documentId).find((candidate) => candidate.id === record.id);
              if (!again || again.postId !== record.postId || again.remoteModified !== record.remoteModified || again.sentAt !== record.sentAt) continue;
              if (wanted && "ids" in wanted && sameAsSent(read, article, wanted.ids)) {
                publications.saveRecord({ ...seen, remoteModified: remote.modified, sentSha256: article.sha256, sentDate: article.date, sentDateAt: new Date().toISOString() });
                continue;
              }
            }
          }
          publications.saveRecord(seen);
        }
      };
      try {
        await Promise.all(Array.from({ length: REFRESH_AT_ONCE }, next));
      } catch (error) {
        if (error instanceof WordPressError) throw new PublishingError(502, `site_${error.code}`, error.message);
        throw error;
      }
      return overview(documentId, destination.id)!;
    },

    async restoreDates(documentId, body, signal) {
      const context = loaded(documentId);
      if (!isObject(body) || typeof body.destinationId !== "number" || Object.keys(body).some((name) => name !== "destinationId")) throw invalid("« destinationId » doit être un identifiant de destination.");
      const destination = findDestination(body.destinationId);
      const client = clientOf(destination);
      assertNotDating(documentId);
      dating.add(documentId);
      const reviewed = publications.reviewedJobs(documentId);
      const skipped: DatesRestored["skipped"] = [];
      let restored = 0;
      /** Un article ; false : le site l'a retiré de la ligne ou a changé son contenu en réponse, mieux vaut ne pas continuer. */
      const restoreOne = async (block: DocumentBlock, key: string, language: string): Promise<boolean> => {
        const current = () => publications.records(documentId).find((candidate) => candidate.blockKey === key && candidate.language === language && candidate.destinationId === destination.id);
        const record = current();
        const rendered = renderArticle(context.template, context.profile.assembly!, language, block);
        const now = { sha256: rendered.ok ? rendered.article.sha256 : undefined, reviewed: unreviewedOf(block, reviewed).length === 0 };
        const lost = lostDateOf(context, block, record, now);
        if (!record || !lost) return true;
        const skip = (reason: DatesRestored["skipped"][number]["reason"]) => {
          skipped.push({ blockId: block.id, language, reason });
          return true;
        };
        // Une date à venir retirerait l'article du site (il deviendrait « programmé »).
        if (Date.parse(`${lost.date}Z`) + ZONE_SKEW_MS > Date.now()) return skip("future_date");
        if (publications.jobs(documentId).some((job) => job.blockKey === key && (job.state === "pending" || job.state === "running"))) return skip("busy");
        /** Ce qui vient d'être vu, ajouté au lien tel qu'il est MAINTENANT ; disparu ou changé entre-temps, il n'est pas réécrit. */
        const save = (seen: Partial<Publication>): Publication | undefined => {
          const known = current();
          if (!known || known.postId !== record.postId || known.sitePath !== record.sitePath) return undefined;
          const next = { ...known, ...seen };
          publications.saveRecord(next);
          return next;
        };
        const seenIn = (post: RemotePost) => ({ remoteStatus: post.status, remoteDate: post.date, seenModified: post.modified, ...(post.link !== undefined && { link: post.link }) });
        const remote = await client.getPost(record.sitePath, record.postId, signal);
        if (!remote || remote.status === "trash") {
          save({ remoteStatus: "missing" });
          return skip("remote_missing");
        }
        const seen = save(seenIn(remote));
        if (!seen) return true;
        if (remote.status !== "publish") return skip("not_online");
        // Déjà remise à la main sur le site : rien à écrire.
        if (!lostDateOf(context, block, seen, now)) return true;
        let written: Awaited<ReturnType<WordPressClient["setPublishedDate"]>>;
        try {
          written = await client.setPublishedDate(record.sitePath, record.postId, lost.date, remote, signal);
        } catch (error) {
          if (error instanceof WordPressError && (error.code === "changed" || error.code === "protected_html")) return skip(error.code);
          throw error;
        }
        const { post, sameContent } = written;
        // Article resté tel que l'application l'a envoyé : la nouvelle date de modification est la sienne. Sinon,
        // ou s'il a été retouché entre-temps, il reste dit modifié : un envoi demandera à l'écraser.
        const untouched = sameContent && seen.remoteModified === remote.modified;
        const after = save({ ...seenIn(post), ...(untouched && { remoteModified: post.modified }) });
        if (post.status !== "publish") {
          skip("went_offline");
          return false;
        }
        if (after && lostDateOf(context, block, after, now)) return skip("refused");
        restored += 1;
        // Retouché au même moment, ou filtré par le site en l'enregistrant : à vérifier avant de continuer.
        if (!sameContent) skip("content_changed");
        return sameContent;
      };
      try {
        // Un article à la fois : l'écriture se suit, et une panne laisse un état clair (ce qui est fait est su).
        all: for (const [index, block] of context.view.blocks.entries()) {
          for (const language of Object.keys(context.template.languages)) if (!await restoreOne(block, context.keys[index]!, language)) break all;
        }
      } catch (error) {
        if (error instanceof WordPressError) throw new PublishingError(502, `site_${error.code}`, error.message);
        throw error;
      } finally {
        dating.delete(documentId);
      }
      return { restored, skipped, overview: overview(documentId, destination.id)! };
    },

    run,
  };
}
