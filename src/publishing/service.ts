// Publication des blocs assemblés vers une destination WordPress : destinations et jeton, état par bloc
// et par langue, demandes mises en file, et leur traitement (brouillon, mise à jour, rattachement,
// liaison des langues). Le jeton ne sort d'ici que vers le site de sa destination : jamais dans une
// réponse, un journal ni un message d'erreur. Lire un état n'appelle jamais le site.
import { blockKeys } from "../assembly/index.ts";
import type { PageRef } from "../assembly/index.ts";
import { VaultError, decrypt, encrypt } from "../secrets/vault.ts";
import { isObject } from "../shared/guards.ts";
import type { PublishTask } from "../store/publications.ts";
import type {
  BlockStore, DestinationSite, DocumentBlock, DocumentBlocks, NewDestination, Profile, Publication, PublicationStore, PublishCategory, PublishConfirm,
  PublishJob, PublishOutcome, PublishTemplate, StoredDestination,
} from "../types.ts";
import { renderArticle, titleNumber } from "./template.ts";
import type { Article, ArticlePart, RenderBlocker } from "./template.ts";
import { WordPressError, checkBaseUrl, checkSitePath, createWordPressClient } from "./wordpress.ts";
import type { RemotePost, WordPressAccess, WordPressClient } from "./wordpress.ts";

/** Erreur à rendre telle quelle au client : son message ne porte jamais de jeton. */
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
}
export type ConnectionTest =
  | { ok: boolean; account?: string; sites: { language: string; path: string; ok: boolean; roles?: string[]; code?: string; message?: string }[] }
  | { ok: false; code: string; message: string };

export type CellState =
  | "to_translate" | "translating" | "translation_stale" | "ready" | "draft" | "online" | "modified" | "attached" | "blocked";
export interface ArticleView {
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
  orphans: { blockId: string; language: string; postId: number; link?: string; destinationId: number }[];
  counts: { blocks: number; published: number };
}
export interface ArticlePreview { language: string; title: string; html: string; date: string; categories: PublishCategory[]; parts: ArticlePart[] }

export interface Publishing {
  destinations(): DestinationView[];
  createDestination(body: unknown): DestinationView;
  updateDestination(id: number, body: unknown): DestinationView;
  /** `forgetPublications` : oublie aussi les liens vers ses articles ; sans lui, refus s'il y en a. */
  deleteDestination(id: number, options?: { forgetPublications?: boolean }): void;
  setToken(id: number, token: unknown): DestinationView;
  /** false s'il n'y avait pas de jeton. */
  deleteToken(id: number): DestinationView | false;
  test(id: number, signal?: AbortSignal): Promise<ConnectionTest>;
  /** null : document inconnu. Lève « no_publish » si son profil ne publie pas. Aucun appel au site. */
  overview(documentId: number, destinationId?: number): PublicationOverview | null;
  /** Blocs et blocs publiés d'un document ; null si le document est inconnu ou si son profil ne publie pas. */
  counts(documentId: number): { blocks: number; published: number } | null;
  preview(documentId: number, blockId: string, language: string): ArticlePreview;
  request(documentId: number, blockId: string, body: unknown): { blockId: string; languages: string[] };
  requestAll(documentId: number, body: unknown): { queued: { blockId: string; languages: string[] }[]; skipped: { blockId: string; reasons: { code: string; detail?: string }[] }[] };
  cancel(documentId: number, blockId: string): boolean;
  attach(documentId: number, blockId: string, language: string, body: unknown, signal?: AbortSignal): Promise<LanguageCell>;
  forget(documentId: number, blockId: string, language: string): boolean;
  /** Relève sur le site le statut et la date de modification des articles connus ; rien n'est écrit sur le site. */
  refresh(documentId: number, body: unknown, signal?: AbortSignal): Promise<PublicationOverview>;
  /** Traite une demande prise dans la file : une issue par langue. Lève seulement sur annulation ou erreur interne. */
  run(task: PublishTask, signal: AbortSignal): Promise<PublishOutcome[]>;
}

const MAX_NAME = 100;
const MAX_SITES = 20;
const MIN_TOKEN = 8;
const MAX_TOKEN = 512;
const LANGUAGE = /^[a-z]{2,3}(-[A-Za-z0-9]{2,8})?$/;
const CONFIRM_KEYS = ["uncertain", "unreviewed", "overwrite", "createCategories", "attach"] as const;
const REFRESH_AT_ONCE = 4;
const tokenName = (id: number) => `destination-token:${id}`;
const invalid = (message: string) => new PublishingError(400, "invalid_request", message);
const TRANSLATION_STATES: Record<string, NonNullable<LanguageCell["translation"]>> = {
  translation_absent: "absent", translation_pending: "pending", translation_error: "error", translation_stale: "stale",
};

function readText(value: unknown, key: string): string {
  const text = typeof value === "string" ? value.trim() : "";
  if (text === "" || text.length > MAX_NAME || /\p{Cc}/u.test(text)) throw invalid(`« ${key} » est requis : ${MAX_NAME} caractères au plus, sans caractère de contrôle.`);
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
    if (!LANGUAGE.test(language)) throw invalid("« sites » : chaque clé est un code de langue (« ru », « fr », « en »).");
    if (!isObject(site) || Object.keys(site).some((key) => !["path", "blogId", "categories"].includes(key))) throw invalid(`${where} : « path », « blogId » et « categories » sont attendus, rien d'autre.`);
    if (typeof site.path !== "string") throw invalid(`${where} : « path » est le chemin du site (« /ru », vide pour le site principal).`);
    let path: string;
    try {
      path = checkSitePath(site.path);
    } catch (error) {
      throw invalid(`${where} : ${(error as Error).message}`);
    }
    if (typeof site.blogId !== "number" || !Number.isSafeInteger(site.blogId) || site.blogId < 1) throw invalid(`${where} : « blogId » est l'identifiant du site dans le réseau (entier positif).`);
    const categories = site.categories === undefined ? undefined : readCategories(site.categories, where);
    return [language, { path, blogId: site.blogId, ...(categories && categories.length > 0 && { categories }) }];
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
  return confirm;
}

const sameTitle = (a: string, b: string) => a.normalize("NFC").replace(/\s+/g, " ").trim().toLowerCase() === b.normalize("NFC").replace(/\s+/g, " ").trim().toLowerCase();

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
    if (typeof body.baseUrl !== "string") throw invalid("« baseUrl » est l'adresse du site, en HTTPS.");
    let baseUrl: string;
    try {
      const url = checkBaseUrl(body.baseUrl, { allowLoopbackHttp });
      baseUrl = url.origin + (url.pathname === "/" ? "" : url.pathname);
    } catch (error) {
      // Le message est écrit par le client : il ne reprend pas l'adresse saisie.
      throw invalid((error as Error).message);
    }
    const account = readText(body.account, "account");
    // « compte:mot de passe » : un deux-points dans le compte fausserait l'authentification.
    if (account.includes(":")) throw invalid("« account » ne peut pas contenir « : ».");
    return { name, baseUrl, account, sites: readSites(body.sites) };
  }

  type Token = { state: "none" } | { state: "unreadable"; updatedAt: string } | { state: "ok"; token: string; updatedAt: string };
  function readToken(destination: StoredDestination): Token {
    if (!destination.token) return { state: "none" };
    try {
      return { state: "ok", token: decrypt(deps.masterKey, tokenName(destination.id), destination.token.sealed), updatedAt: destination.token.updatedAt };
    } catch (error) {
      // Clé maître perdue ou changée : le jeton est à ressaisir, le service continue.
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
        : "Le mot de passe d'application enregistré est illisible avec la clé de chiffrement actuelle : saisissez-le de nouveau dans les Réglages.");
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
    const cited = (templates: string[]) => templates.flatMap((text) => [...text.matchAll(/\{transform:([a-z0-9-]+)\}/g)].map((match) => match[1]!));
    return [...new Set([
      ...declared.body.flatMap((part) => (part.type === "text" && "transform" in part ? [part.transform] : part.type === "heading" && "templates" in part ? cited(part.templates) : [])),
      ...cited(declared.title),
    ])];
  }

  const unreviewedOf = (block: DocumentBlock, reviewed: Set<number>): PageRef[] =>
    [...new Map(block.parts.filter((part) => !reviewed.has(part.jobId)).map((part) => [part.jobId, { pageIndex: part.pageIndex, jobId: part.jobId, name: part.name }])).values()];

  const articleView = (record: Publication): ArticleView => ({
    postId: record.postId,
    ...(record.remoteStatus !== undefined && { status: record.remoteStatus }),
    ...(record.link !== undefined && { link: record.link }),
    attached: record.attached, provisional: record.provisional, linked: record.linked,
    ...(record.sentAt !== undefined && { sentAt: record.sentAt }),
  });

  /** État d'un bloc dans une langue, pour une destination ; `rendered` : l'article qui serait envoyé, s'il peut l'être. */
  function cellOf(context: Loaded, block: DocumentBlock, key: string, language: string, destination: StoredDestination | null, job: PublishJob | undefined): { cell: LanguageCell; article?: Article } {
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
      || (last.reason === "attached_untouched" && known?.sentSha256 !== undefined) || (last.reason === "modified_remotely" && state !== "modified"));
    const outcome = lapsed ? undefined : last;
    return {
      cell: {
        state,
        ...(rendered.ok && { title: rendered.article.title }),
        blockers, action,
        ...(translation !== undefined && { translation }),
        ...(record && { article: articleView(record) }),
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
          const { cell } = cellOf(context, block, key, language, chosen, job);
          // Une transformation qui porte sur un champ du bloc (un titre) ne compte que si ce champ a une valeur.
          const transforms = transformsOf(context.template, language).filter((id) => {
            const source = context.view.transforms.find((transform) => transform.id === id)?.source;
            return source === undefined || (block.key[source] ?? "") !== "";
          });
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
        blockId: record.blockId, language: record.language, postId: record.postId, destinationId: record.destinationId, ...(record.link !== undefined && { link: record.link }),
      })),
      counts: { blocks: blocks.length, published: new Set(context.records.filter((record) => !record.provisional && context.keys.includes(record.blockKey)).map((record) => record.blockKey)).size },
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

  function request(documentId: number, blockId: string, body: unknown): { blockId: string; languages: string[] } {
    const context = loaded(documentId);
    const { block, key } = findBlock(context, blockId);
    const { destination, languages: asked, confirm } = readRequest(context, body);
    const languages = asked ?? Object.keys(context.template.languages).filter((language) => Object.hasOwn(destination.sites, language));
    const unreviewed = unreviewedOf(block, publications.reviewedJobs(documentId));
    const missing = missingConfirmations(block, unreviewed, confirm);
    if (missing.length > 0) {
      throw new PublishingError(409, "confirmation_required",
        "Ce bloc est incertain ou l'une de ses pages n'est pas relue : sa publication demande une confirmation explicite.",
        { confirm: missing, uncertain: block.uncertain, unreviewed });
    }
    const cells = Object.fromEntries(languages.map((language) => [language, cellOf(context, block, key, language, destination, undefined).cell]));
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
      const cells = languages.map((language) => cellOf(context, block, key, language, destination, undefined).cell);
      // Tout ou rien par bloc : une seule langue bloquée, et le bloc entier attend.
      for (const cell of cells) reasons.push(...cell.blockers);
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
   * Rubriques d'un article sur un site : cherchées par nom et rubrique mère, créées seulement si la
   * demande le confirme. Rend leurs identifiants, ou les noms de celles qui manquent.
   */
  async function resolveCategories(client: WordPressClient, site: DestinationSite, wanted: PublishCategory[], create: boolean, signal: AbortSignal): Promise<{ ids: number[] } | { missing: string[] }> {
    const known = new Map<string, number | null>();
    const missing: string[] = [];
    const ids: number[] = [];
    const find = async (name: string, parentId: number): Promise<number | null> => {
      const found = await client.findCategory(site.path, name, parentId, signal);
      if (found !== null) return found;
      if (!create) {
        missing.push(name);
        return null;
      }
      return client.createCategory(site.path, name, parentId, signal);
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
      const id = await find(category.name, parentId);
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
      postId: post.id, ...(post.link !== undefined && { link: post.link }), remoteStatus: post.status, remoteModified: post.modified, seenModified: post.modified,
      sentSha256: article.sha256, sentAt: new Date().toISOString(),
    });
    const noCategories = (missing: string[]) => blocked(language, "categories_missing", "createCategories", { categories: missing });

    if (record && !record.provisional) {
      // Avant d'écraser : l'article est relu sur le site.
      const remote = await client.getPost(record.sitePath, record.postId, signal);
      if (!remote || remote.status === "trash") {
        publications.saveRecord({ ...record, remoteStatus: "missing" });
        return blocked(language, "remote_missing", language);
      }
      const changed = record.remoteModified !== undefined && remote.modified !== record.remoteModified;
      const seen = { ...record, remoteStatus: remote.status, seenModified: remote.modified, ...(remote.link !== undefined && { link: remote.link }) };
      publications.saveRecord(seen);
      // Un article rattaché n'a jamais reçu de contenu de l'application : le modifier demande une confirmation distincte.
      if (record.sentSha256 === undefined && !confirm.overwrite) return blocked(language, "attached_untouched", "overwrite");
      if (changed && !confirm.overwrite) return blocked(language, "modified_remotely", "overwrite");
      if (!changed && record.sentSha256 === article.sha256) return { language, result: "unchanged" };
      const categories = await resolveCategories(client, site, wanted, confirm.createCategories === true, signal);
      if ("missing" in categories) return noCategories(categories.missing);
      const updated = await client.updatePost(record.sitePath, record.postId, fields(categories.ids), signal);
      publications.saveRecord({ ...seen, ...sent(updated) });
      return { language, result: "updated" };
    }

    const categories = await resolveCategories(client, site, wanted, confirm.createCategories === true, signal);
    if ("missing" in categories) return noCategories(categories.missing);

    if (record?.provisional) {
      // Brouillon provisoire d'un envoi interrompu : il est repris, jamais recréé.
      const updated = await client.updatePost(record.sitePath, record.postId, fields(categories.ids), signal);
      publications.saveRecord({ ...record, ...sent(updated), provisional: false });
      return { language, result: "created", ...(record.linked === false && { unlinked: true as const }) };
    }

    // Première création : un article de même numéro et de même jour est-il déjà sur le site ?
    const number = titleNumber(article.title);
    const found = (await client.findPosts(site.path, { categories: categories.ids, day: article.date.slice(0, 10) }, signal)).filter((post) => {
      const other = titleNumber(post.title);
      return number !== null ? other === number : other === null && sameTitle(post.title, article.title);
    });
    if (found.length > 0) {
      if (!confirm.attach || found.length > 1) return blocked(language, "equivalent_found", "attach", { candidates: found.slice(0, 5).map(candidateOf) });
      const [post] = found;
      // Rattaché tel qu'il est : rien n'est envoyé, et il ne sera pas modifié sans confirmation distincte.
      publications.saveRecord({
        ...base, postId: post!.id, ...(post!.link !== undefined && { link: post!.link }), remoteStatus: post!.status, remoteModified: post!.modified, seenModified: post!.modified,
        attached: true, provisional: false, linked: null,
      });
      return { language, result: "attached" };
    }

    // Une autre langue que la source est créée à partir de l'article source, pour être reliée à lui : tant
    // qu'il n'existe pas (bloqué, à rattacher, en échec), elle attend plutôt que de naître sans lien.
    const source = language === context.template.source ? undefined
      : publications.records(context.view.documentId).find((candidate) => candidate.blockKey === key && candidate.language === context.template.source && !candidate.provisional && candidate.destinationId === destination.id && candidate.remoteStatus !== "missing");
    if (source) {
      let translation: { postId: number } | undefined;
      try {
        translation = await client.createTranslation(source.sitePath, { sourcePostId: source.postId, sourceBlogId: source.blogId, targetBlogId: site.blogId }, signal);
      } catch (error) {
        // Module absent ou liaison refusée : l'article est créé quand même, la liaison reste à faire.
        if (!(error instanceof WordPressError) || !["not_found", "refused", "forbidden"].includes(error.code)) throw error;
      }
      if (translation) {
        // L'état est écrit avant la mise à jour : un échec entre les deux se reprend sur ce brouillon.
        const provisional: Publication = { ...base, postId: translation.postId, attached: false, provisional: true, linked: true };
        publications.saveRecord(provisional);
        const updated = await client.updatePost(site.path, translation.postId, fields(categories.ids), signal);
        publications.saveRecord({ ...provisional, ...sent(updated), provisional: false });
        return { language, result: "created" };
      }
    }
    if (language !== context.template.source && !source && Object.hasOwn(destination.sites, context.template.source)) return blocked(language, "source_first", context.template.source);
    const created = await client.createPost(site.path, fields(categories.ids), signal);
    const unlinked = language !== context.template.source;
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

    updateDestination(id, body) {
      findDestination(id);
      const result = destinations.update(id, readDestination(body));
      if (!result.ok) throw result.reason === "name_taken" ? new PublishingError(409, "name_taken", "Une destination porte déjà ce nom.") : new PublishingError(404, "not_found", "Destination introuvable.");
      return toView(result.destination);
    },

    deleteDestination(id, options = {}) {
      findDestination(id);
      const count = publications.countForDestination(id);
      if (count > 0 && !options.forgetPublications) {
        throw new PublishingError(409, "destination_in_use",
          `${count} article(s) publiés sont rattachés à cette destination. Pour la supprimer en oubliant ces liens (rien n'est supprimé sur le site), ajoutez « publications=forget ».`,
          { publications: count });
      }
      if (count > 0) publications.forgetDestination(id);
      destinations.delete(id);
    },

    setToken(id, token) {
      findDestination(id);
      const value = typeof token === "string" ? token.trim() : "";
      // La valeur refusée n'est jamais reprise dans le message.
      if (value.length < MIN_TOKEN || value.length > MAX_TOKEN || /[^\x20-\x7e]/.test(value)) {
        throw invalid(`« token » doit être un mot de passe d'application de ${MIN_TOKEN} à ${MAX_TOKEN} caractères, sans caractère accentué.`);
      }
      destinations.setToken(id, encrypt(deps.masterKey, tokenName(id), value));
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
      const targets = Object.entries(destination.sites).map(([language, site]) => ({ language, path: site.path }));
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
      return { ok: sites.every((site) => site.ok), ...(account !== undefined && { account }), sites };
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
      return { language, title, html, date, categories, parts };
    },

    request,
    requestAll,

    cancel(documentId, blockId) {
      const context = loaded(documentId);
      findBlock(context, blockId);
      return publications.cancel(documentId, blockId);
    },

    async attach(documentId, blockId, language, body, signal) {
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
      if (context.records.some((record) => record.blockKey === key && record.language === language)) {
        throw new PublishingError(409, "already_published", "Ce bloc a déjà un article dans cette langue : oubliez d'abord le lien.");
      }
      const client = clientOf(destination);
      let post: RemotePost | null;
      try {
        post = await client.getPost(site.path, body.postId as number, signal);
      } catch (error) {
        if (error instanceof WordPressError) throw new PublishingError(502, `site_${error.code}`, error.message);
        throw error;
      }
      if (!post || post.status === "trash") throw new PublishingError(404, "remote_missing", "Cet article n'existe pas sur le site.");
      publications.saveRecord({
        documentId, blockKey: key, blockId: block.id, language, destinationId: destination.id, sitePath: site.path, blogId: site.blogId, postId: post.id,
        ...(post.link !== undefined && { link: post.link }), remoteStatus: post.status, remoteModified: post.modified, seenModified: post.modified,
        attached: true, provisional: false, linked: null,
      });
      return cellOf(loaded(documentId), block, key, language, destination, undefined).cell;
    },

    forget(documentId, blockId, language) {
      const context = loaded(documentId);
      // Un lien dont le bloc n'existe plus s'oublie par l'identifiant gardé avec lui.
      const index = context.view.blocks.findIndex((candidate) => candidate.id === blockId);
      const key = index !== -1 ? context.keys[index]! : context.records.find((record) => record.blockId === blockId && record.language === language && !context.keys.includes(record.blockKey))?.blockKey;
      return key !== undefined && publications.forget(documentId, key, language);
    },

    async refresh(documentId, body, signal) {
      const context = loaded(documentId);
      if (!isObject(body) || typeof body.destinationId !== "number" || Object.keys(body).some((name) => name !== "destinationId")) throw invalid("« destinationId » doit être un identifiant de destination.");
      const destination = findDestination(body.destinationId);
      const client = clientOf(destination);
      const pending = context.records.filter((record) => record.destinationId === destination.id && !record.provisional);
      const next = async (): Promise<void> => {
        for (let record = pending.shift(); record; record = pending.shift()) {
          const remote = await client.getPost(record.sitePath, record.postId, signal);
          publications.saveRecord(!remote || remote.status === "trash"
            ? { ...record, remoteStatus: "missing" }
            : { ...record, remoteStatus: remote.status, seenModified: remote.modified, ...(remote.link !== undefined && { link: remote.link }) });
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

    run,
  };
}
