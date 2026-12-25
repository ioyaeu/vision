// API HTTP locale (node:http, JSON) et fichiers de l'interface web.
import { isObject } from "../shared/guards.ts";
import { createServer } from "node:http";
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import { finished } from "node:stream/promises";
import type { Job, JobFilter, JobState, ListRange, NewPage, Profile, Provider } from "../types.ts";
import { integer, WEB_DIR } from "./config.ts";
import { detectImageMime } from "./images.ts";
import { isLocalHostHeader } from "./loopback.ts";
import type { ServiceStore } from "./modules.ts";
import { CONTENT_SECURITY_POLICY, readAsset, readIndex } from "./static.ts";
import type { StaticFile } from "./static.ts";
import { AUTHOR, resolveTarget } from "./submission.ts";

export interface ApiDeps {
  store: ServiceStore;
  profiles: Map<string, Profile>;
  listProviders: () => Provider[];
  getProvider: (id: string) => Provider;
  defaultProvider: string;
  /** Origines navigateur autorisées en plus de celle du service ; les clients sans en-tête Origin sont toujours acceptés. */
  origins: string[];
  maxImageBytes: number;
  /** Plafond d'une requête entière (par défaut quatre images de taille maximale). */
  maxBodyBytes?: number;
  logError?: (message: string) => void;
  /** Dossier de l'interface web (par défaut web/ du dépôt). */
  webDir?: string;
}

const MAX_REVIEW_BYTES = 5 * 1024 * 1024;
const MAX_LOOKUP_BYTES = 256 * 1024;
const MAX_LOOKUP = 1000;
const MAX_TEXT = 200;
const MAX_LIMIT = 1000;
const MAX_OFFSET = 1_000_000_000;
const JOB_STATES: JobState[] = ["pending", "running", "done", "error", "cancelled"];

class HttpError extends Error {
  status: number;
  code: string;
  details?: unknown;
  constructor(status: number, code: string, message: string, details?: unknown) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}
const invalid = (message: string) => new HttpError(400, "invalid_request", message);
const notFound = (message = "Introuvable.") => new HttpError(404, "not_found", message);

interface Context {
  deps: ApiDeps;
  req: IncomingMessage;
  query: URLSearchParams;
  params: string[];
}
/** Réponse qui n'est pas du JSON : fichier de l'interface ou image d'une page. */
class Raw {
  type: string;
  bytes: Buffer;
  headers: Record<string, string>;
  constructor(type: string, bytes: Buffer, headers: Record<string, string>) {
    this.type = type;
    this.bytes = bytes;
    this.headers = headers;
  }
}
type Result = [status: number, body: unknown];
type Handler = (context: Context) => Result | Promise<Result>;

async function readJson(req: IncomingMessage, limit: number): Promise<unknown> {
  if (!/^application\/json\s*(;|$)/i.test(req.headers["content-type"] ?? "")) {
    throw new HttpError(415, "unsupported_media_type", "Le corps doit être en application/json.");
  }
  let chunks: Buffer[] = [];
  let size = 0;
  // Au-delà du plafond, on lit sans rien garder pour que le client reçoive la réponse.
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > limit) chunks = [];
    else chunks.push(chunk as Buffer);
  }
  if (size > limit) throw new HttpError(413, "body_too_large", `Requête trop grosse (maximum ${limit} octets).`);
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw invalid("JSON illisible.");
  }
}

function decodePage(page: unknown, index: number, maxImageBytes: number): NewPage {
  const where = `Page ${index + 1}`;
  if (!isObject(page)) throw invalid(`${where} : un objet est attendu.`);
  const { name, data, sourceUrl } = page;
  // Les noms de pages s'affichent dans un terminal : pas de caractères de contrôle.
  if (typeof name !== "string" || name === "" || name.length > 255 || /\p{Cc}/u.test(name)) {
    throw invalid(`${where} : « name » est requis (255 caractères au plus, sans caractère de contrôle).`);
  }
  if (typeof data !== "string" || data.length % 4 === 1 || !/^[A-Za-z0-9+/]+={0,2}$/.test(data)) {
    throw invalid(`${where} : « data » doit contenir l'image en base64.`);
  }
  if (sourceUrl !== undefined && typeof sourceUrl !== "string") throw invalid(`${where} : « sourceUrl » doit être un texte.`);
  const bytes = Buffer.from(data, "base64");
  if (bytes.length > maxImageBytes) {
    throw new HttpError(413, "image_too_large", `Image trop grosse : ${name} (maximum ${maxImageBytes} octets).`);
  }
  const mime = detectImageMime(bytes);
  if (!mime) throw new HttpError(415, "unsupported_format", `Format non pris en charge : ${name} (PNG, JPEG ou WebP).`);
  return sourceUrl === undefined ? { name, bytes, mime } : { name, bytes, mime, sourceUrl };
}

// Texte libre facultatif (nom, référence, recherche) : vide ou absent, il est ignoré.
function optionalText(value: unknown, key: string): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string" || value.length > MAX_TEXT || /\p{Cc}/u.test(value)) {
    throw invalid(`« ${key} » doit être un texte de ${MAX_TEXT} caractères au plus, sans caractère de contrôle.`);
  }
  return value.trim() || undefined;
}

// Toutes les pages sont vérifiées avant la première écriture.
function decodePages(pages: unknown, maxImageBytes: number): NewPage[] {
  if (!Array.isArray(pages) || pages.length === 0) throw invalid("« pages » doit contenir au moins une image.");
  return pages.map((page, index) => decodePage(page, index, maxImageBytes));
}

const submitDocument: Handler = async ({ deps, req }) => {
  const body = await readJson(req, deps.maxBodyBytes ?? 4 * deps.maxImageBytes);
  if (!isObject(body)) throw invalid("Un objet JSON est attendu.");
  const { profile: profileId, provider, model, pages } = body;
  if (typeof profileId !== "string") throw invalid("« profile » est requis.");
  for (const [key, value] of Object.entries({ provider, model })) {
    if (value !== undefined && (typeof value !== "string" || value === "")) throw invalid(`« ${key} » doit être un texte.`);
  }
  const name = optionalText(body.name, "name");
  const reference = optionalText(body.reference, "reference");
  if (!Array.isArray(pages) || pages.length === 0) throw invalid("« pages » doit contenir au moins une image.");
  const profile = deps.profiles.get(profileId);
  if (!profile) throw new HttpError(400, "unknown_profile", `Profil inconnu : ${profileId}`);
  let target;
  try {
    target = resolveTarget(profile, { provider: provider as string | undefined, model: model as string | undefined }, deps);
  } catch (error) {
    throw new HttpError(400, "unknown_provider", (error as Error).message);
  }
  const result = deps.store.submit({
    profileId: profile.id, profileVersion: profile.version, ...target, author: AUTHOR,
    pages: decodePages(pages, deps.maxImageBytes),
    ...(name !== undefined && { name }), ...(reference !== undefined && { reference }),
  });
  return [201, result];
};

const ID = /^[1-9]\d{0,14}$/;

const addPages: Handler = async ({ deps, req, params }) => {
  const body = await readJson(req, deps.maxBodyBytes ?? 4 * deps.maxImageBytes);
  if (!isObject(body)) throw invalid("Un objet JSON est attendu.");
  const pages = decodePages(body.pages, deps.maxImageBytes);
  const result = ID.test(params[0]) ? deps.store.addPages(Number(params[0]), pages) : null;
  if (!result) throw notFound(`Document introuvable : ${params[0]}`);
  return [201, result];
};

const lookupPages: Handler = async ({ deps, req }) => {
  const body = await readJson(req, MAX_LOOKUP_BYTES);
  const hashes = isObject(body) ? body.sha256 : undefined;
  if (!Array.isArray(hashes) || hashes.length > MAX_LOOKUP ||
      !hashes.every((hash) => typeof hash === "string" && /^[0-9a-f]{64}$/.test(hash))) {
    throw invalid(`« sha256 » doit lister ${MAX_LOOKUP} empreintes au plus, en hexadécimal minuscule.`);
  }
  return [200, { known: deps.store.lookupPages(hashes) }];
};

function findJob({ deps, params }: Context): Job {
  const id = ID.test(params[0]) ? Number(params[0]) : null;
  const job = id === null ? null : deps.store.getJob(id);
  if (!job) throw notFound(`Travail introuvable : ${params[0]}`);
  return job;
}

/** Travail complet, avec l'avancement (pages terminées du document). */
function jobView(deps: ApiDeps, id: number): unknown {
  const job = deps.store.getJob(id)!;
  const progress = deps.store.documentProgress(job.documentId);
  return { ...job, progress, diff: deps.store.diff?.(id) ?? undefined };
}

// Pagination facultative : sans « limit », toute la liste est rendue.
function listRange(query: URLSearchParams): ListRange {
  const params = Object.fromEntries(query);
  try {
    return {
      limit: integer(params, "limit", undefined, 1, MAX_LIMIT),
      offset: integer(params, "offset", undefined, 0, MAX_OFFSET),
    };
  } catch (error) {
    throw invalid((error as Error).message);
  }
}

function jobFilter(query: URLSearchParams): JobFilter {
  const state = query.get("state") as JobState | null;
  if (state !== null && !JOB_STATES.includes(state)) throw invalid(`État inconnu (attendu : ${JOB_STATES.join(", ")}).`);
  const reviewed = query.get("reviewed");
  if (reviewed !== null && reviewed !== "true" && reviewed !== "false") throw invalid("« reviewed » vaut true ou false.");
  const document = query.get("document");
  if (document !== null && !ID.test(document)) throw invalid("« document » doit être un identifiant de document.");
  const q = optionalText(query.get("q"), "q");
  return {
    ...(state !== null && { state }),
    ...(reviewed !== null && { reviewed: reviewed === "true" }),
    ...(document !== null && { documentId: Number(document) }),
    ...(q !== undefined && { q }),
  };
}

const servedFile = (file: StaticFile | null): Result => {
  if (!file) throw notFound();
  return [200, new Raw(file.type, file.bytes, {
    "content-security-policy": CONTENT_SECURITY_POLICY, "cache-control": "no-cache",
  })];
};

const setPaused = (paused: boolean): Handler => ({ deps }) => {
  deps.store.setPaused(paused);
  return [200, deps.store.queueStatus()];
};

function changeState(action: "cancel" | "retry", refusal: string): Handler {
  return (context) => {
    const { id } = findJob(context);
    if (!context.deps.store[action](id)) throw new HttpError(409, "conflict", refusal);
    return [200, jobView(context.deps, id)];
  };
}

const routes: [RegExp, Record<string, Handler>][] = [
  [/^\/$/, { GET: async ({ deps }) => servedFile(await readIndex(deps.webDir ?? WEB_DIR)) }],
  [/^\/assets\/(.+)$/, { GET: async ({ deps, params }) => servedFile(await readAsset(deps.webDir ?? WEB_DIR, params[0])) }],
  [/^\/profiles$/, {
    GET: ({ deps }) => [200, {
      profiles: [...deps.profiles.values()].map(({ id, version, settings, schema, labels }) =>
        ({ id, version, settings, schema, labels: labels ?? {} })),
    }],
  }],
  [/^\/providers$/, {
    GET: ({ deps }) => [200, {
      providers: deps.listProviders().map(({ id, local, defaultModel }) =>
        ({ id, local, defaultModel, default: id === deps.defaultProvider })),
    }],
  }],
  [/^\/documents$/, {
    GET: ({ deps, query }) => {
      const q = optionalText(query.get("q"), "q");
      return [200, deps.store.listDocuments(q === undefined ? {} : { q }, listRange(query))];
    },
    POST: submitDocument,
  }],
  [/^\/documents\/([^/]+)\/pages$/, { POST: addPages }],
  [/^\/pages\/lookup$/, { POST: lookupPages }],
  [/^\/queue$/, { GET: ({ deps }) => [200, deps.store.queueStatus()] }],
  [/^\/queue\/pause$/, { POST: setPaused(true) }],
  [/^\/queue\/resume$/, { POST: setPaused(false) }],
  [/^\/jobs$/, {
    GET: ({ deps, query }) => {
      const filter = jobFilter(query);
      const range = listRange(query);
      return [200, { jobs: deps.store.listJobs(filter, range), total: deps.store.countJobs(filter) }];
    },
  }],
  [/^\/jobs\/([^/]+)$/, { GET: (context) => [200, jobView(context.deps, findJob(context).id)] }],
  [/^\/jobs\/([^/]+)\/extraction$/, {
    GET: (context) => {
      const { extraction } = findJob(context);
      if (!extraction) throw notFound("Ce travail n'a pas encore d'extraction.");
      return [200, extraction];
    },
  }],
  [/^\/jobs\/([^/]+)\/image$/, {
    GET: (context) => {
      const bytes = context.deps.store.readPageImage(findJob(context).id);
      if (!bytes) throw notFound("Image introuvable.");
      // Type tiré des octets, jamais d'une valeur enregistrée : seuls les formats acceptés sont annoncés.
      return [200, new Raw(detectImageMime(bytes) ?? "application/octet-stream", bytes, {
        "cache-control": "private, max-age=3600",
      })];
    },
  }],
  [/^\/jobs\/([^/]+)\/next$/, {
    GET: (context) => {
      const { id } = findJob(context);
      if ((context.query.get("reviewed") ?? "false") !== "false") throw invalid("Seul « reviewed=false » est prévu.");
      return [200, { id: context.deps.store.nextToReview(id) }];
    },
  }],
  [/^\/jobs\/([^/]+)\/reviews$/, {
    POST: async (context) => {
      const { id } = findJob(context);
      const body = await readJson(context.req, MAX_REVIEW_BYTES);
      if (!isObject(body) || !("data" in body)) throw invalid("« data » est requis.");
      const result = context.deps.store.addReview(id, body.data, AUTHOR);
      if (!result.ok) throw new HttpError(422, "invalid_review", "Relecture refusée.", result.errors);
      return [201, jobView(context.deps, id)];
    },
  }],
  [/^\/jobs\/([^/]+)\/cancel$/, { POST: changeState("cancel", "Seul un travail en attente ou en cours peut être annulé.") }],
  [/^\/jobs\/([^/]+)\/retry$/, { POST: changeState("retry", "Seul un travail en erreur ou annulé peut être relancé.") }],
];

function send(res: ServerResponse, status: number, body?: unknown): void {
  if (body === undefined) {
    res.writeHead(status).end();
    return;
  }
  if (body instanceof Raw) {
    res.writeHead(status, { ...body.headers, "content-type": body.type, "content-length": body.bytes.length }).end(body.bytes);
    return;
  }
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(payload),
  }).end(payload);
}

async function handle(deps: ApiDeps, req: IncomingMessage, res: ServerResponse): Promise<void> {
  res.setHeader("cache-control", "no-store");
  res.setHeader("x-content-type-options", "nosniff");

  if (!isLocalHostHeader(req.headers.host)) {
    throw new HttpError(403, "forbidden_host", "En-tête Host refusé.");
  }
  const { origin } = req.headers;
  // L'interface servie par ce service envoie sa propre origine pour ses écritures. L'en-tête Host, déjà
  // reconnu local, est celui que le navigateur a visé : une page d'une autre origine ne peut pas l'égaler.
  if (origin !== undefined && origin !== `http://${req.headers.host!.toLowerCase()}`) {
    if (!deps.origins.includes(origin)) {
      throw new HttpError(403, "forbidden_origin", "Origine non autorisée (voir VISION_ORIGINS).");
    }
    res.setHeader("access-control-allow-origin", origin);
    res.setHeader("vary", "Origin");
  }
  if (req.method === "OPTIONS") {
    res.setHeader("access-control-allow-methods", "GET, POST");
    res.setHeader("access-control-allow-headers", "content-type");
    res.setHeader("access-control-max-age", "600");
    send(res, 204);
    return;
  }

  const [path, search = ""] = (req.url ?? "/").split("?", 2);
  for (const [pattern, methods] of routes) {
    const match = pattern.exec(path);
    if (!match) continue;
    const handler = Object.hasOwn(methods, req.method!) ? methods[req.method!] : undefined;
    if (!handler) {
      res.setHeader("allow", Object.keys(methods).join(", "));
      throw new HttpError(405, "method_not_allowed", "Méthode non prévue.");
    }
    const [status, body] = await handler({ deps, req, query: new URLSearchParams(search), params: match.slice(1) });
    send(res, status, body);
    return;
  }
  throw notFound();
}

async function fail(deps: ApiDeps, req: IncomingMessage, res: ServerResponse, error: unknown): Promise<void> {
  // Envoi abandonné par le client : plus personne à qui répondre, et ce n'est pas une erreur du service.
  if (req.destroyed && !req.complete) return;
  let failure = error;
  if (!(failure instanceof HttpError)) {
    // Le message reste dans le journal local : il n'est jamais renvoyé au client.
    const log = deps.logError ?? console.error;
    log(`vision : erreur interne (${req.method}) : ${(error as Error)?.message ?? error}`);
    failure = new HttpError(500, "internal", "Erreur interne.");
  }
  if (!req.readableEnded && !req.destroyed) {
    req.resume();
    await finished(req).catch(() => {});
  }
  if (res.headersSent || res.destroyed) return;
  const { status, code, message, details } = failure as HttpError;
  send(res, status, { error: { code, message, details } });
}

export function createApiServer(deps: ApiDeps): Server {
  return createServer((req, res) => {
    handle(deps, req, res).catch((error) => fail(deps, req, res, error));
  });
}
