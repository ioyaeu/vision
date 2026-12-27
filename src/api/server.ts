// API HTTP locale (node:http, JSON) et fichiers de l'interface web.
import { isObject } from "../shared/guards.ts";
import { createServer } from "node:http";
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import { finished } from "node:stream/promises";
import { exportJson, exportText } from "../assembly/export.ts";
import { compareAttempts, matchReview } from "../eval/attempts.ts";
import { ImageError, describeLimit, detectPage, oversized, parsePreparation } from "../images/index.ts";
import { joinModel, splitModel } from "../shared/passes.ts";
import type {
  AttemptRequest, BlockStore, DeleteManyResult, GlossaryChange, GlossaryEntry, GlossaryRefusal, GlossaryStore, DeleteOptions, DeleteResult, DocumentBlock, DocumentBlocks, Job, JobFilter, JobState, ListRange, NewPage, NewPreset,
  PagePreparation, PresetResult, PresetStore, Profile, Provider,
} from "../types.ts";
import { integer, WEB_DIR } from "./config.ts";
import { detectImageMime } from "./images.ts";
import { isLocalHostHeader, isLoopbackAddress } from "./loopback.ts";
import type { ServiceStore } from "./modules.ts";
import { PublishingError } from "../publishing/service.ts";
import type { Publishing } from "../publishing/service.ts";
import { SettingsError } from "./settings.ts";
import type { ProviderSettings } from "./settings.ts";
import { CONTENT_SECURITY_POLICY, DATA_SECURITY_POLICY, readAsset, readIndex } from "./static.ts";
import type { StaticFile } from "./static.ts";
import { AUTHOR, resolveTarget } from "./submission.ts";
import { glossaryFile } from "../profiles/glossary.ts";
import { requestedSources } from "../profiles/outputs.ts";
import { titleOf } from "../publishing/template.ts";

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
  /** Clés, test de connexion et modèles des fournisseurs ; sans lui, ces routes répondent 404. */
  settings?: ProviderSettings;
  /** Montages nommés ; sans eux, ces routes répondent 404. */
  presets?: PresetStore;
  /** Destinations et publication des blocs ; sans elle, ces routes répondent 404. */
  publishing?: Publishing;
  /** Adresse du client, à la place de celle de sa connexion (essais). */
  remoteAddress?: (req: IncomingMessage) => string | undefined;
}

const MAX_REVIEW_BYTES = 5 * 1024 * 1024;
const MAX_LOOKUP_BYTES = 256 * 1024;
const MAX_LOOKUP = 1000;
const MAX_TEXT = 200;
const MAX_SETTINGS_BYTES = 16 * 1024;
const MAX_PRESET_NAME = 100;
const MAX_LIMIT = 1000;
const MAX_OFFSET = 1_000_000_000;
const MAX_DELETE = 500;
const MAX_DELETE_BYTES = 16 * 1024;
const MAX_ATTEMPTS = 500;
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

/** Erreur du traitement d'image, rendue avec son message : il ne cite ni chemin ni donnée. */
function imageFailure(error: unknown, where = ""): unknown {
  if (!(error instanceof ImageError)) return error;
  if (error.code === "invalid") return invalid(where + error.message);
  if (error.code === "unavailable") return new HttpError(503, "image_unavailable", error.message);
  if (error.code === "too_large") return new HttpError(413, "image_too_many_pixels", error.message);
  return new HttpError(422, "image_unreadable", "Image illisible : elle ne peut être ni tournée ni recadrée.");
}

function readPreparation(value: unknown, where = ""): PagePreparation {
  try {
    return parsePreparation(value);
  } catch (error) {
    throw imageFailure(error, where);
  }
}

const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;

/** Image reçue en base64 : taille et format vérifiés sur les octets. */
function decodeImage(data: unknown, name: string, maxImageBytes: number, where: string): { bytes: Buffer; mime: string } {
  if (typeof data !== "string" || data.length % 4 === 1 || !BASE64.test(data)) {
    throw invalid(`${where}« data » doit contenir l'image en base64.`);
  }
  const bytes = Buffer.from(data, "base64");
  if (bytes.length > maxImageBytes) {
    throw new HttpError(413, "image_too_large", `Image trop grosse : ${name} (maximum ${maxImageBytes} octets).`);
  }
  const mime = detectImageMime(bytes);
  if (!mime) throw new HttpError(415, "unsupported_format", `Format non pris en charge : ${name} (PNG, JPEG ou WebP).`);
  // Dimensions lues dans l'en-tête : une image démesurée est refusée avant d'être enregistrée ou décodée.
  const huge = oversized(bytes);
  if (huge) throw new HttpError(413, "image_too_many_pixels", `Image trop grande : ${name} (${describeLimit(huge)}).`);
  return { bytes, mime };
}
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

const SUBMISSION_TOKEN = /^[A-Za-z0-9_-]{16,64}$/;

function decodePage(page: unknown, index: number, maxImageBytes: number): NewPage {
  const where = `Page ${index + 1}`;
  if (!isObject(page)) throw invalid(`${where} : un objet est attendu.`);
  const { name, data, sourceUrl, preparation } = page;
  // Les noms de pages s'affichent dans un terminal : pas de caractères de contrôle.
  if (typeof name !== "string" || name === "" || name.length > 255 || /\p{Cc}/u.test(name)) {
    throw invalid(`${where} : « name » est requis (255 caractères au plus, sans caractère de contrôle).`);
  }
  if (typeof data !== "string" || data.length % 4 === 1 || !BASE64.test(data)) {
    throw invalid(`${where} : « data » doit contenir l'image en base64.`);
  }
  if (sourceUrl !== undefined && typeof sourceUrl !== "string") throw invalid(`${where} : « sourceUrl » doit être un texte.`);
  // « preparation » absente : la page part telle quelle.
  const prepared = preparation === undefined ? undefined : readPreparation(preparation, `${where} : `);
  const { bytes, mime } = decodeImage(data, name, maxImageBytes, `${where} : `);
  return {
    name, bytes, mime, ...(sourceUrl !== undefined && { sourceUrl }), ...(prepared !== undefined && { preparation: prepared }),
  };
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

interface TargetFields { provider?: string; model?: string; reader?: string; withImage?: boolean }

// Fournisseur, modèle et, en double passe, lecteur et option « avec l'image » : types seulement.
function targetFields(body: Record<string, unknown>): TargetFields {
  const { provider, model, reader, withImage } = body;
  for (const [key, value] of Object.entries({ provider, model, reader })) {
    if (value !== undefined && (typeof value !== "string" || value === "" || value.length > MAX_TEXT || /\p{Cc}/u.test(value))) {
      throw invalid(`« ${key} » doit être un texte de ${MAX_TEXT} caractères au plus.`);
    }
  }
  if (withImage !== undefined && typeof withImage !== "boolean") throw invalid("« withImage » vaut true ou false.");
  return { provider, model, reader, withImage } as TargetFields;
}

/**
 * Modèle à enregistrer. En double passe, « reader » et « model » (l'interprète) deviennent le nom
 * composé « lecteur+interprète[+image] », qui reste accepté tel quel dans « model ».
 */
function composeModel(provider: Provider, { model, reader, withImage }: TargetFields): string | undefined {
  const double = provider.doublePassOf !== undefined;
  if (reader === undefined) {
    if (withImage === true) throw invalid("« withImage » demande un lecteur (« reader ») : il ne vaut qu'en double passe.");
    if (double && model !== undefined && !splitModel(model)) {
      throw invalid(`${provider.id} : « model » doit nommer « lecteur+interprète » ou « lecteur+interprète+image », ou être accompagné de « reader ».`);
    }
    return model;
  }
  if (!double) throw invalid(`« reader » ne vaut que pour un fournisseur à double passe ; ${provider.id} lit la page en une passe.`);
  if (model === undefined) throw invalid("En double passe, « model » nomme l'interprète : il est requis avec « reader ».");
  if (reader.includes("+") || model.includes("+")) throw invalid("Avec « reader », ni le lecteur ni l'interprète ne contiennent « + ».");
  return joinModel({ reader, interpreter: model, withImage: withImage === true });
}

function knownProvider(deps: ApiDeps, id: string): Provider {
  try {
    return deps.getProvider(id);
  } catch (error) {
    throw new HttpError(400, "unknown_provider", (error as Error).message);
  }
}

/** Ajoute lecteur, interprète et option à ce qui porte un nom composé de double passe. */
function withPasses<T extends { provider: string; model?: string }>(deps: ApiDeps, item: T): T {
  if (item.model === undefined) return item;
  let double = false;
  try {
    double = deps.getProvider(item.provider).doublePassOf !== undefined;
  } catch {
    // fournisseur retiré depuis : le travail s'affiche tel qu'il est enregistré
  }
  const passes = double ? splitModel(item.model) : null;
  return passes ? { ...item, ...passes } : item;
}

const submitDocument: Handler = async ({ deps, req }) => {
  const body = await readJson(req, deps.maxBodyBytes ?? 4 * deps.maxImageBytes);
  if (!isObject(body)) throw invalid("Un objet JSON est attendu.");
  const { profile: profileId, pages } = body;
  if (typeof profileId !== "string") throw invalid("« profile » est requis.");
  const fields = targetFields(body);
  const name = optionalText(body.name, "name");
  const reference = optionalText(body.reference, "reference");
  const token = body.attemptToken;
  if (token !== undefined && (typeof token !== "string" || !SUBMISSION_TOKEN.test(token))) {
    throw invalid("« attemptToken » doit compter de 16 à 64 caractères parmi les lettres, les chiffres, « - » et « _ ».");
  }
  if (!Array.isArray(pages) || pages.length === 0) throw invalid("« pages » doit contenir au moins une image.");
  const profile = deps.profiles.get(profileId);
  if (!profile) throw new HttpError(400, "unknown_profile", `Profil inconnu : ${profileId}`);
  const chosen = knownProvider(deps, fields.provider ?? profile.settings.provider ?? deps.defaultProvider);
  const target = resolveTarget(profile, { provider: fields.provider, model: composeModel(chosen, fields) }, deps);
  const decoded = decodePages(pages, deps.maxImageBytes);
  // Une tentative ne crée qu'un document : renvoyée après une coupure, elle retrouve le sien au lieu d'en créer un second.
  const known = token === undefined ? null : deps.store.findSubmission?.(token) ?? null;
  if (known) {
    throw new HttpError(409, "submission_exists", "Cette tentative de soumission a déjà créé un document.", { documentId: known.documentId });
  }
  const result = deps.store.submit({
    profileId: profile.id, profileVersion: profile.version, ...target, author: AUTHOR,
    pages: decoded,
    ...(name !== undefined && { name }), ...(reference !== undefined && { reference }), ...(token !== undefined && { token }),
  });
  return [201, result];
};

/** Document créé par une tentative de soumission, retrouvé par son jeton ; 404 si elle n'en a créé aucun. */
const findSubmission: Handler = ({ deps, params }) => {
  const found = SUBMISSION_TOKEN.test(params[0]) ? deps.store.findSubmission?.(params[0]) ?? null : null;
  if (!found) throw notFound("Aucun document n'a été créé par cette tentative.");
  return [200, withPasses(deps, found)];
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
  return [200, { known: deps.store.lookupPages(hashes).map((page) => withPasses(deps, page)) }];
};

function findJob({ deps, params }: Context): Job {
  const id = ID.test(params[0]) ? Number(params[0]) : null;
  const job = id === null ? null : deps.store.getJob(id);
  if (!job) throw notFound(`Travail introuvable : ${params[0]}`);
  return job;
}

/**
 * Appariement de la dernière relecture de la page aux fiches d'une proposition, pour rouvrir le
 * formulaire sans confondre les fiches ; absent sans relecture ou sans proposition.
 */
function reviewMatchOf(deps: ApiDeps, job: Job, proposal: unknown): { reviewMatch?: ReturnType<typeof matchReview> } {
  const review = job.reviews.at(-1);
  if (!review || proposal === undefined) return {};
  return { reviewMatch: matchReview(deps.profiles.get(job.profileId)?.schema ?? {}, proposal, review.data) };
}

/** Travail complet, avec l'avancement (pages terminées du document). */
function jobView(deps: ApiDeps, id: number): unknown {
  const job = deps.store.getJob(id)!;
  const progress = deps.store.documentProgress(job.documentId);
  return {
    ...withPasses(deps, job), attempts: job.attempts.map((attempt) => withPasses(deps, attempt)), attemptCount: job.attempts.length,
    progress, diff: deps.store.diff?.(id) ?? undefined, ...reviewMatchOf(deps, job, job.extraction?.data),
  };
}

const NO_PREPARATION: PagePreparation = { rotation: 0, crop: null };

const setPreparation: Handler = async (context) => {
  const { id } = findJob(context);
  const body = await readJson(context.req, MAX_SETTINGS_BYTES);
  // Remplacement entier ; rien n'est relancé : l'extraction existante garde la préparation qu'elle a utilisée.
  context.deps.store.setPreparation(id, readPreparation(body));
  return [200, jobView(context.deps, id)];
};

const flag = (query: URLSearchParams, key: string): boolean => {
  const value = query.get(key) ?? "0";
  if (value !== "0" && value !== "1") throw invalid(`« ${key} » vaut 1 ou 0.`);
  return value === "1";
};

const pageImage: Handler = async (context) => {
  const prepared = flag(context.query, "prepared");
  const { id } = findJob(context);
  let bytes: Buffer | null;
  try {
    bytes = prepared ? await context.deps.store.readPreparedImage(id) : context.deps.store.readPageImage(id);
  } catch (error) {
    throw imageFailure(error);
  }
  if (!bytes) throw notFound("Image introuvable.");
  // Type tiré des octets, jamais d'une valeur enregistrée : seuls les formats acceptés sont annoncés.
  // L'image d'une page est un document personnel : le navigateur n'en garde aucune copie sur le disque.
  return [200, new Raw(detectImageMime(bytes) ?? "application/octet-stream", bytes, { "cache-control": "no-store" })];
};

const DETECT_KEYS = ["data", "jobId", "rotation"];

/** Cadre de la feuille, proposé et jamais imposé : `{ box, confidence }`, ou `{ box: null }` si rien n'est sûr. */
const detect: Handler = async ({ deps, req }) => {
  const body = await readJson(req, deps.maxBodyBytes ?? 4 * deps.maxImageBytes);
  if (!isObject(body) || Array.isArray(body)) throw invalid("Un objet JSON est attendu.");
  const unknown = Object.keys(body).find((key) => !DETECT_KEYS.includes(key));
  if (unknown !== undefined) throw invalid(`Champ non prévu : « ${unknown.slice(0, 40)} ».`);
  const { data, jobId, rotation } = body;
  if ((data === undefined) === (jobId === undefined)) throw invalid("Donnez l'image (« data », en base64) ou un travail (« jobId »), l'un ou l'autre.");
  if (rotation !== undefined) readPreparation({ rotation });

  let image: Buffer;
  let stored: PagePreparation = NO_PREPARATION;
  if (jobId !== undefined) {
    if (typeof jobId !== "number" || !Number.isSafeInteger(jobId) || jobId < 1) throw invalid("« jobId » doit être un identifiant de travail.");
    const job = deps.store.getJob(jobId);
    const bytes = job && deps.store.readPageImage(jobId);
    if (!job || !bytes) throw notFound(`Travail introuvable : ${jobId}`);
    image = bytes;
    stored = job.preparation ?? NO_PREPARATION;
  } else {
    image = decodeImage(data, "image", deps.maxImageBytes, "").bytes;
  }
  try {
    // Le cadre vaut pour l'image tournée : la rotation demandée, sinon celle enregistrée du travail.
    const found = await detectPage(image, { rotation: (rotation as PagePreparation["rotation"] | undefined) ?? stored.rotation });
    return [200, found ? { box: found.box, confidence: found.confidence } : { box: null }];
  } catch (error) {
    throw imageFailure(error);
  }
};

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

// --- Essais : relance d'une page avec une autre cible, essai retenu, comparaison ---

const TARGET_KEYS = ["provider", "model", "reader", "withImage", "preset"];

/**
 * Cible d'une relance, validée comme à la soumission. Rend la cible à donner à chaque page : sans
 * fournisseur dans la demande, celui de l'essai retenu de la page ; sans rien, toute sa cible.
 */
function attemptTarget(deps: ApiDeps, body: unknown, extraKeys: string[] = []): (job: Job) => { provider: string; model?: string } {
  if (!isObject(body) || Array.isArray(body)) throw invalid("Un objet JSON est attendu.");
  const unknown = Object.keys(body).find((key) => !TARGET_KEYS.includes(key) && !extraKeys.includes(key));
  if (unknown !== undefined) throw invalid(`Champ non prévu : « ${unknown.slice(0, 40)} ».`);
  let fields = targetFields(body);
  const given = Object.values(fields).some((value) => value !== undefined);
  if (body.preset !== undefined) {
    if (given) throw invalid("« preset » remplace « provider », « model », « reader » et « withImage » : donnez l'un ou les autres.");
    if (typeof body.preset !== "number" || !Number.isSafeInteger(body.preset) || body.preset < 1) throw invalid("« preset » doit être un identifiant de montage.");
    const preset = presetsOf(deps).list().find((item) => item.id === body.preset);
    if (!preset) throw new HttpError(400, "unknown_preset", `Montage inconnu : ${body.preset}`);
    fields = { provider: preset.provider, model: preset.model, reader: preset.reader, ...(preset.reader !== undefined && { withImage: preset.withImage === true }) };
  } else if (!given) {
    return (job) => ({ provider: job.provider, ...(job.model !== undefined && { model: job.model }) });
  }
  const resolve = (providerId: string) => {
    const provider = knownProvider(deps, providerId);
    const model = composeModel(provider, fields);
    return { provider: provider.id, ...(model !== undefined && { model }) };
  };
  if (fields.provider === undefined) return (job) => resolve(job.provider);
  const target = resolve(fields.provider);
  return () => target;
}

function createAttempts(deps: ApiDeps, jobs: Job[], target: (job: Job) => { provider: string; model?: string }): Result {
  // Toutes les cibles sont résolues avant la première écriture.
  const requests: AttemptRequest[] = jobs.map((job) => ({ jobId: job.id, ...target(job) }));
  const result = deps.store.createAttempts(requests);
  if (!result.ok) throw new HttpError(404, "not_found", "Travail introuvable : rien n'a été relancé.", { missing: result.missing });
  return [201, { attempts: result.attempts }];
}

const rerunJob: Handler = async (context) => {
  const job = findJob(context);
  return createAttempts(context.deps, [job], attemptTarget(context.deps, await readJson(context.req, MAX_SETTINGS_BYTES)));
};

const rerunDocument: Handler = async ({ deps, req, params }) => {
  const target = attemptTarget(deps, await readJson(req, MAX_SETTINGS_BYTES));
  const ids = ID.test(params[0]) ? deps.store.documentJobIds(Number(params[0])) : null;
  if (!ids) throw notFound(`Document introuvable : ${params[0]}`);
  return createAttempts(deps, ids.flatMap((id) => deps.store.getJob(id) ?? []), target);
};

const rerunJobs: Handler = async ({ deps, req }) => {
  const body = await readJson(req, MAX_DELETE_BYTES);
  const target = attemptTarget(deps, body, ["jobIds"]);
  const { jobIds } = body as Record<string, unknown>;
  if (!Array.isArray(jobIds) || jobIds.length === 0 || jobIds.length > MAX_ATTEMPTS ||
      !jobIds.every((id) => typeof id === "number" && Number.isSafeInteger(id) && id >= 1)) {
    throw invalid(`« jobIds » doit lister de 1 à ${MAX_ATTEMPTS} identifiants de travail.`);
  }
  const ids = [...new Set(jobIds as number[])];
  const jobs = ids.map((id) => deps.store.getJob(id));
  const missing = ids.filter((_id, index) => jobs[index] === null);
  if (missing.length > 0) throw new HttpError(404, "not_found", "Travail introuvable : rien n'a été relancé.", { missing });
  return createAttempts(deps, jobs as Job[], target);
};

/** Identifiant d'essai de l'adresse ; 404 s'il n'en a pas la forme. */
function attemptId(context: Context): number {
  if (!ID.test(context.params[1])) throw notFound(`Essai introuvable : ${context.params[1]}`);
  return Number(context.params[1]);
}
const noAttempt = (id: number) => notFound(`Essai introuvable : ${id}`);

const getAttempt: Handler = (context) => {
  const job = findJob(context);
  const id = attemptId(context);
  const attempt = context.deps.store.getAttempt(job.id, id);
  if (!attempt) throw noAttempt(id);
  return [200, { ...withPasses(context.deps, attempt), ...reviewMatchOf(context.deps, job, attempt.extraction?.data) }];
};

const deleteAttempt: Handler = (context) => {
  const job = findJob(context);
  const id = attemptId(context);
  const result = context.deps.store.deleteAttempt(job.id, id);
  if (result.ok) return [200, { retainedAttemptId: result.retainedAttemptId }];
  if (result.reason === "missing") throw noAttempt(id);
  throw new HttpError(409, "last_attempt", "C'est le dernier essai de cette page : pour l'effacer, supprimez la page.");
};

function changeAttempt(action: "cancelAttempt" | "retryAttempt", refusal: string): Handler {
  return (context) => {
    const job = findJob(context);
    const id = attemptId(context);
    const changed = context.deps.store[action](job.id, id);
    if (changed === null) throw noAttempt(id);
    if (!changed) throw new HttpError(409, "conflict", refusal);
    return [200, jobView(context.deps, job.id)];
  };
}

const setRetained: Handler = async (context) => {
  const job = findJob(context);
  const body = await readJson(context.req, MAX_SETTINGS_BYTES);
  const id = isObject(body) ? body.attemptId : undefined;
  if (typeof id !== "number" || !Number.isSafeInteger(id) || id < 1) throw invalid("« attemptId » doit être un identifiant d'essai.");
  const result = context.deps.store.retainAttempt(job.id, id);
  if (!result.ok && result.reason === "missing") throw noAttempt(id);
  if (!result.ok) throw new HttpError(409, "conflict", "Seul un essai terminé peut être retenu.");
  return [200, jobView(context.deps, job.id)];
};

/** Essais terminés et dernière relecture, champ par champ ; les états n'existent que face à une relecture. */
const compareJob: Handler = (context) => {
  const { deps } = context;
  const job = findJob(context);
  const done = job.attempts.filter((attempt) => attempt.state === "done");
  const proposals = done.flatMap((attempt) => {
    const extraction = deps.store.getAttempt(job.id, attempt.id)?.extraction;
    return extraction ? [{ id: attempt.id, data: extraction.data }] : [];
  });
  const review = job.reviews.at(-1);
  const comparison = compareAttempts(deps.profiles.get(job.profileId)?.schema ?? {}, proposals, review?.data);
  return [200, {
    jobId: job.id,
    review: review ? { author: review.author, createdAt: review.createdAt } : null,
    attempts: done.filter((attempt) => proposals.some((proposal) => proposal.id === attempt.id)).map((attempt) => withPasses(deps, attempt)),
    ...comparison,
  }];
};

// --- Suppression de documents et de pages ---

/** Garde-fou contre la perte de travail : sans « reviews=delete », ce qui porte une relecture n'est pas supprimé. */
function deleteOptions(query: URLSearchParams): DeleteOptions {
  const reviews = query.get("reviews");
  if (reviews !== null && reviews !== "delete") throw invalid("« reviews » ne vaut que « delete ».");
  return { unlessReviewed: reviews !== "delete" };
}

/** Rend le résultat d'une suppression aboutie ; lève 404 ou 409 pour un refus, où rien n'a été supprimé. */
function deletedOr<T extends DeleteResult | DeleteManyResult>(result: T, missing: string): Extract<T, { ok: true }> {
  if (result.ok) return result as Extract<T, { ok: true }>;
  if (result.reason === "missing") throw new HttpError(404, "not_found", missing, { missing: result.missing });
  throw new HttpError(409, "has_reviews",
    `Suppression refusée : ${result.reviews} relecture(s) seraient perdues. Pour les supprimer aussi, ajoutez « reviews=delete ».`,
    { reviews: result.reviews, documents: result.documents });
}

const deleteDocument: Handler = ({ deps, query, params }) => {
  const options = deleteOptions(query);
  const missing = `Document introuvable : ${params[0]}`;
  if (!ID.test(params[0])) throw notFound(missing);
  return [200, { deleted: deletedOr(deps.store.deleteDocument(Number(params[0]), options), missing).deleted }];
};

const deletePage: Handler = ({ deps, query, params }) => {
  const options = deleteOptions(query);
  const missing = `Travail introuvable : ${params[0]}`;
  if (!ID.test(params[0])) throw notFound(missing);
  return [200, { deleted: deletedOr(deps.store.deletePage(Number(params[0]), options), missing).deleted }];
};

const deleteDocuments: Handler = async ({ deps, req, query }) => {
  const options = deleteOptions(query);
  const body = await readJson(req, MAX_DELETE_BYTES);
  if (!isObject(body) || Array.isArray(body)) throw invalid("Un objet JSON est attendu.");
  const unknown = Object.keys(body).find((key) => key !== "ids");
  if (unknown !== undefined) throw invalid(`Champ non prévu : « ${unknown.slice(0, 40)} ».`);
  const { ids } = body;
  if (!Array.isArray(ids) || ids.length === 0 || ids.length > MAX_DELETE ||
      !ids.every((id) => typeof id === "number" && Number.isSafeInteger(id) && id >= 1)) {
    throw invalid(`« ids » doit lister de 1 à ${MAX_DELETE} identifiants de document.`);
  }
  const { deleted, documents } = deletedOr(deps.store.deleteDocuments(ids as number[], options), "Document introuvable : rien n'a été supprimé.");
  return [200, { deleted, documents }];
};

// --- Réglages : clés, test de connexion, modèles, montages ---

function settingsOf(deps: ApiDeps): ProviderSettings {
  if (!deps.settings) throw notFound("Réglages indisponibles.");
  return deps.settings;
}

// Les erreurs des réglages portent leur code et un message sans clé : elles sont rendues telles quelles.
async function settled<T>(work: () => T | Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof SettingsError) throw new HttpError(error.status, error.code, error.message);
    if (error instanceof PublishingError) throw new HttpError(error.status, error.code, error.message, error.details);
    throw error;
  }
}

/** Tant qu'il n'y a pas de comptes, une clé ne s'écrit et ne se supprime que depuis ce poste. */
function assertLocalClient({ deps, req }: Context, what = "Les clés d'API ne se règlent"): void {
  const address = deps.remoteAddress ? deps.remoteAddress(req) : req.socket.remoteAddress;
  if (!isLoopbackAddress(address)) {
    throw new HttpError(403, "local_only", `${what} que depuis le poste qui héberge le service.`);
  }
}

const saveKey: Handler = async (context) => {
  assertLocalClient(context);
  const settings = settingsOf(context.deps);
  const body = await readJson(context.req, MAX_SETTINGS_BYTES);
  const status = await settled(() => settings.setKey(context.params[0], isObject(body) ? body.key : undefined));
  return [200, { id: status.id, key: status.key }];
};

const removeKey: Handler = async (context) => {
  assertLocalClient(context);
  const status = await settled(() => settingsOf(context.deps).deleteKey(context.params[0]));
  if (!status) throw notFound("Aucune clé enregistrée pour ce fournisseur.");
  return [200, { id: status.id, key: status.key }];
};

/**
 * Lecture : la liste gardée en mémoire, sans jamais appeler le fournisseur (une page d'un autre site ne
 * peut pas déclencher d'appel par une simple lecture) ; `{ fetchedAt: null }` tant qu'il n'y en a pas.
 */
const cachedModels: Handler = ({ deps, params }) =>
  settled(() => [200, settingsOf(deps).cachedModels(params[0]) ?? { fetchedAt: null }] as Result);

/** Écriture : interroge le fournisseur et remplace la liste gardée. */
const refreshModels: Handler = ({ deps, params }) =>
  settled(async () => [200, await settingsOf(deps).models(params[0], true)] as Result);

function presetsOf(deps: ApiDeps): PresetStore {
  if (!deps.presets) throw notFound("Montages indisponibles.");
  return deps.presets;
}

async function readPreset({ deps, req }: Context): Promise<NewPreset> {
  const body = await readJson(req, MAX_SETTINGS_BYTES);
  if (!isObject(body)) throw invalid("Un objet JSON est attendu.");
  const name = typeof body.name === "string" ? body.name.trim() : "";
  if (name === "" || name.length > MAX_PRESET_NAME || /\p{Cc}/u.test(name)) {
    throw invalid(`« name » est requis : ${MAX_PRESET_NAME} caractères au plus, sans caractère de contrôle.`);
  }
  const fields = targetFields(body);
  if (fields.provider === undefined) throw invalid("« provider » est requis.");
  const provider = knownProvider(deps, fields.provider);
  const model = composeModel(provider, fields);
  const passes = provider.doublePassOf !== undefined ? splitModel(model) : null;
  if (passes) return { name, provider: provider.id, model: passes.interpreter, reader: passes.reader, withImage: passes.withImage };
  return { name, provider: provider.id, ...(model !== undefined && { model }) };
}

function presetReply(result: PresetResult, created: boolean): Result {
  if (result.ok) return [created ? 201 : 200, result.preset];
  if (result.reason === "name_taken") throw new HttpError(409, "name_taken", "Un montage porte déjà ce nom.");
  throw notFound("Montage introuvable.");
}

// --- Blocs assemblés et transformations ---

const BLOCK_ID = /^j[1-9]\d{0,14}-s[1-9]\d{0,5}$/;
const TRANSFORM_ID = /^[a-z0-9][a-z0-9-]{0,63}$/;
const TRANSFORM_KEYS = ["provider", "model", "replaceManual"];
/** Corps d'une correction manuelle : les textes d'un bloc, titre et signature compris. */
const MAX_CORRECTION_BYTES = 1024 * 1024;

function blocksOf(deps: ApiDeps): BlockStore {
  if (!deps.store.blocks) throw notFound("Blocs indisponibles.");
  return deps.store.blocks;
}

/** Blocs d'un document dont le profil déclare un assemblage. */
function findBlocks({ deps, params }: Context): DocumentBlocks {
  const blocks = blocksOf(deps);
  const view = ID.test(params[0]) ? blocks.list(Number(params[0])) : null;
  if (!view) throw notFound(`Document introuvable : ${params[0]}`);
  if (!view.assembly) throw new HttpError(404, "no_assembly", "Le profil de ce document ne déclare pas d'assemblage : il n'a pas de blocs.");
  return view;
}

/** Bloc et transformation désignés par l'adresse (`params` : document, bloc, transformation). */
function findTransform(context: Context): { view: DocumentBlocks; block: DocumentBlock; transform: DocumentBlocks["transforms"][number] } {
  const view = findBlocks(context);
  const [, blockId, transformId] = context.params;
  const block = BLOCK_ID.test(blockId) ? view.blocks.find((candidate) => candidate.id === blockId) : undefined;
  if (!block) throw notFound("Bloc introuvable : les pages ont peut-être changé depuis.");
  const transform = TRANSFORM_ID.test(transformId) ? view.transforms.find((candidate) => candidate.id === transformId) : undefined;
  if (!transform || transform.retired) throw notFound("Transformation inconnue de ce profil.");
  return { view, block, transform };
}

/** Corps facultatif : absent, il vaut un objet vide. */
async function readOptionalJson(req: IncomingMessage, limit: number): Promise<unknown> {
  const { "content-length": length, "content-type": type, "transfer-encoding": encoding } = req.headers;
  if (length === "0" || (length === undefined && type === undefined && encoding === undefined)) return {};
  return readJson(req, limit);
}

/**
 * Fournisseur et modèle d'une transformation : la demande, sinon ce que déclare le profil, sinon ceux
 * du document. Un document lu en double passe donne le fournisseur doublé et son interprète.
 */
function transformTarget(
  deps: ApiDeps, view: DocumentBlocks, transform: DocumentBlocks["transforms"][number], requested: TargetFields,
): { provider: string; model?: string } {
  let base = { provider: view.provider, model: view.model };
  try {
    const { doublePassOf } = deps.getProvider(view.provider);
    if (doublePassOf !== undefined) base = { provider: doublePassOf, model: splitModel(view.model)?.interpreter };
  } catch {
    // fournisseur du document retiré depuis : la cible déclarée ou demandée décide, sinon l'erreur suit
  }
  const declared = transform.provider !== undefined
    ? { provider: transform.provider, model: transform.model }
    : { provider: base.provider, model: transform.model ?? base.model };
  const provider = knownProvider(deps, requested.provider ?? declared.provider);
  const model = requested.model ?? (provider.id === declared.provider ? declared.model : undefined);
  if (!provider.generateText) {
    throw new HttpError(400, "unsupported_provider", `Le fournisseur « ${provider.id} » ne transforme pas de texte : indiquez-en un autre (« provider »).`);
  }
  return { provider: provider.id, ...(model !== undefined && { model }) };
}

/**
 * Où partirait le texte d'un bloc pour chaque transformation, sans autre choix : fournisseur, modèle
 * (celui par défaut du fournisseur à défaut) et s'il est local. null : aucune cible utilisable.
 */
function transformTargets(deps: ApiDeps, view: DocumentBlocks): Record<string, { provider: string; model: string; local: boolean } | null> {
  return Object.fromEntries(view.transforms.map((transform) => {
    if (transform.retired) return [transform.id, null];
    try {
      const target = transformTarget(deps, view, transform, {});
      const provider = deps.getProvider(target.provider);
      return [transform.id, { provider: provider.id, model: target.model ?? provider.defaultModel, local: provider.local }];
    } catch {
      return [transform.id, null];
    }
  }));
}

/** État de la transformation d'un bloc, relu après une écriture. */
function transformReply(deps: ApiDeps, documentId: number, blockId: string, transformId: string): unknown {
  const block = blocksOf(deps).list(documentId)?.blocks.find((candidate) => candidate.id === blockId);
  return { blockId, transform: block?.transforms.find((candidate) => candidate.id === transformId) ?? { id: transformId, state: "absent" } };
}

const requestTransform: Handler = async (context) => {
  const { view, block, transform } = findTransform(context);
  const body = await readOptionalJson(context.req, MAX_SETTINGS_BYTES);
  if (!isObject(body)) throw invalid("Un objet JSON est attendu.");
  const unknown = Object.keys(body).find((key) => !TRANSFORM_KEYS.includes(key));
  if (unknown !== undefined) throw invalid(`Champ non prévu : « ${unknown.slice(0, 40)} ».`);
  const { replaceManual = false, ...where } = body;
  if (typeof replaceManual !== "boolean") throw invalid("« replaceManual » est un booléen.");
  const target = transformTarget(context.deps, view, transform, targetFields(where));
  if (Object.keys(requestedSources(transform, block)).length === 0) throw new HttpError(409, "empty_block", "Ce bloc n'a pas de texte à transformer.");
  const outcome = blocksOf(context.deps).request(view.documentId, block.id, transform.id, target, { replaceManual });
  if (outcome === "missing") throw notFound("Bloc introuvable : les pages ont peut-être changé depuis.");
  if (outcome === "manual") {
    throw new HttpError(409, "manual_correction", "Ce résultat a été corrigé à la main : la relance remplacerait la correction. Confirmez avec « replaceManual ».");
  }
  if (outcome === "busy") throw new HttpError(409, "conflict", "Cette transformation est déjà en attente ou en cours pour ce bloc.");
  return [202, transformReply(context.deps, view.documentId, block.id, transform.id)];
};

/**
 * Met en file les traductions (transformations qui déclarent une langue) qui manquent, sont périmées ou en
 * erreur, pour les blocs désignés ou pour tous. Sans `blockIds`, les blocs incertains ou incomplets sont
 * laissés de côté et nommés, sauf demande explicite (`includeUncertain`). `except` : traductions à ne pas
 * toucher (une saisie y est en cours à l'écran) ; celles qui seraient parties sont nommées (`held`).
 */
const requestTranslations: Handler = async (context) => {
  const view = findBlocks(context);
  const body = await readOptionalJson(context.req, MAX_SETTINGS_BYTES);
  if (!isObject(body)) throw invalid("Un objet JSON est attendu.");
  const unknown = Object.keys(body).find((key) => !["blockIds", "includeUncertain", "except"].includes(key));
  if (unknown !== undefined) throw invalid(`Champ non prévu : « ${unknown.slice(0, 40)} ».`);
  const { blockIds, includeUncertain = false, except = [] } = body;
  // Traductions à laisser telles quelles : une saisie y est en cours à l'écran, le lot ne passe pas dessous.
  const isRef = (item: unknown): item is { blockId: string; transformId: string } =>
    isObject(item) && Object.keys(item).length === 2 && typeof item.blockId === "string" && BLOCK_ID.test(item.blockId) && typeof item.transformId === "string" && item.transformId.length <= 100;
  if (!Array.isArray(except) || except.length > 200 || !except.every(isRef)) throw invalid("« except » est une liste d'au plus 200 traductions à laisser : { blockId, transformId }.");
  if (typeof includeUncertain !== "boolean") throw invalid("« includeUncertain » est un booléen.");
  if (blockIds !== undefined && (!Array.isArray(blockIds) || blockIds.length === 0 || blockIds.length > 5000 || blockIds.some((id) => typeof id !== "string" || !BLOCK_ID.test(id)))) {
    throw invalid("« blockIds » est une liste non vide d'identifiants de blocs.");
  }
  const wanted = blockIds as string[] | undefined;
  if (wanted?.some((id) => !view.blocks.some((block) => block.id === id))) throw notFound("Bloc introuvable : les pages ont peut-être changé depuis.");
  const targets = transformTargets(context.deps, view);
  const translations = view.transforms.filter((transform) => !transform.retired && transform.language !== undefined && targets[transform.id]).map((transform) => transform.id);
  if (translations.length === 0) throw new HttpError(409, "no_translation", "Ce profil ne déclare aucune traduction, ou aucun fournisseur utilisable ne peut les faire.");
  // Un bloc désigné un à un est une demande explicite ; pour « tous », les blocs douteux attendent.
  const doubtful = (block: DocumentBlock) => block.uncertain.length > 0 || Object.values(block.extraTexts ?? {}).some((extra) => !extra.complete);
  const chosen = view.blocks.filter((block) => (wanted ? wanted.includes(block.id) : includeUncertain || !doubtful(block)));
  const skipped = wanted || includeUncertain ? [] : view.blocks.filter(doubtful).map((block) => block.id);
  const requested = chosen.length === 0 ? null : blocksOf(context.deps).requestMany(view.documentId, {
    blockIds: chosen.map((block) => block.id), transformIds: translations, except: except.map(({ blockId, transformId }) => ({ blockId, transformId })),
    target: (id) => transformTarget(context.deps, view, view.transforms.find((transform) => transform.id === id)!, {}),
  });
  // `manual` : traductions corrigées à la main, périmées ou en erreur, qu'un lot ne relance jamais.
  // `held` : traductions qui seraient parties, laissées parce que la demande les excepte (saisie en cours).
  return [202, { queued: requested?.queued ?? [], skipped, manual: requested?.manual ?? [], held: requested?.held ?? [] }];
};

/**
 * Enregistre une correction manuelle des sorties d'une transformation pour un bloc, à côté du résultat du
 * modèle. Rien n'est transmis à un fournisseur ; la correction est rattachée à la source telle qu'elle est.
 */
const saveCorrection: Handler = async (context) => {
  const { view, block, transform } = findTransform(context);
  const body = await readJson(context.req, MAX_CORRECTION_BYTES);
  if (!isObject(body)) throw invalid("Un objet JSON est attendu.");
  const unknown = Object.keys(body).find((key) => key !== "outputs");
  if (unknown !== undefined) throw invalid(`Champ non prévu : « ${unknown.slice(0, 40)} ».`);
  if (!isObject(body.outputs)) throw invalid("« outputs » est un objet : un texte par sortie.");
  const result = blocksOf(context.deps).saveCorrection(view.documentId, block.id, transform.id, body.outputs);
  if (result.outcome === "invalid") {
    throw new HttpError(400, "invalid_correction", `Correction refusée : ${result.message}`, { reason: result.reason, ...(result.field !== undefined && { field: result.field }) });
  }
  if (result.outcome === "missing") throw notFound("Bloc introuvable : les pages ont peut-être changé depuis.");
  if (result.outcome === "no_result") throw new HttpError(409, "no_result", "Aucun résultat à corriger pour ce bloc : lancez d'abord la transformation.");
  if (result.outcome === "busy") throw new HttpError(409, "conflict", "Cette transformation attend ou tourne : annulez-la d'abord.");
  return [200, transformReply(context.deps, view.documentId, block.id, transform.id)];
};

/** Retire la correction manuelle : le résultat du modèle, resté intact, est de nouveau lu. */
const removeCorrection: Handler = (context) => {
  const { view, block, transform } = findTransform(context);
  const outcome = blocksOf(context.deps).removeCorrection(view.documentId, block.id, transform.id);
  if (outcome === "missing") throw notFound("Aucune correction manuelle pour cette transformation.");
  if (outcome === "busy") throw new HttpError(409, "conflict", "Cette transformation attend ou tourne : annulez-la d'abord.");
  return [200, transformReply(context.deps, view.documentId, block.id, transform.id)];
};

/** Titre qu'aurait chaque bloc dans chaque langue du gabarit de publication, et d'où il vient ; absent sans gabarit. */
function blockTitles(deps: ApiDeps, view: DocumentBlocks): Record<string, Record<string, ReturnType<typeof titleOf>>> | undefined {
  const template = deps.profiles.get(view.profileId)?.publish;
  if (!template) return undefined;
  return Object.fromEntries(view.blocks.map((block) => [block.id, Object.fromEntries(Object.keys(template.languages).map((language) => [language, titleOf(template, language, block)]))]));
}

const cancelTransform: Handler = (context) => {
  const { view, block, transform } = findTransform(context);
  if (!blocksOf(context.deps).cancel(view.documentId, block.id, transform.id)) {
    throw new HttpError(409, "conflict", "Seule une transformation en attente ou en cours peut être annulée.");
  }
  return [200, transformReply(context.deps, view.documentId, block.id, transform.id)];
};

/** Efface le résultat gardé d'une transformation, déclarée ou retirée ; rien n'est relancé. */
const deleteTransformResult: Handler = (context) => {
  const view = findBlocks(context);
  const [, blockId, transformId] = context.params;
  if (!BLOCK_ID.test(blockId) || !TRANSFORM_ID.test(transformId)) throw notFound("Aucun résultat gardé pour cette transformation.");
  const outcome = blocksOf(context.deps).deleteResult(view.documentId, blockId, transformId);
  if (outcome === "missing") throw notFound("Aucun résultat gardé pour cette transformation.");
  if (outcome === "busy") throw new HttpError(409, "conflict", "Cette transformation attend ou tourne : annulez-la d'abord.");
  return [200, transformReply(context.deps, view.documentId, blockId, transformId)];
};

const exportBlocks: Handler = (context) => {
  const view = findBlocks(context);
  const format = context.params[1];
  // Les résultats de transformations retirées du profil ne sont repris que sur demande.
  const options = { retired: flag(context.query, "retired") };
  const text = format === "txt" ? exportText(view, options) : `${JSON.stringify(exportJson(view, options), null, 2)}\n`;
  return [200, new Raw(format === "txt" ? "text/plain; charset=utf-8" : "application/json; charset=utf-8", Buffer.from(text), {
    "content-disposition": `attachment; filename="blocs-document-${view.documentId}.${format}"`,
  })];
};

// --- Glossaire d'un profil ---

const MAX_GLOSSARY_BYTES = 16 * 1024;
const MAX_MATCH_BYTES = 128 * 1024;
const MAX_MATCH_TEXT = 20_000;

/** Glossaire et profil désigné par l'adresse ; 404 sans base locale ou pour un profil inconnu. */
function glossaryOf({ deps, params }: Context): { glossary: GlossaryStore; profileId: string } {
  const profileId = params[0]!;
  if (!deps.store.glossary || !deps.profiles.has(profileId)) throw notFound("Profil introuvable.");
  return { glossary: deps.store.glossary, profileId };
}

// Forme de la demande seulement : le contenu d'une entrée est vérifié par le glossaire lui-même, champ par champ.
function readGlossaryChange(body: unknown, allowed: readonly GlossaryChange["action"][]): GlossaryChange {
  if (!isObject(body)) throw invalid("Un objet est attendu.");
  const { action, entry, source, replaces, disabled, ...rest } = body;
  const term = (value: unknown): value is string => typeof value === "string" && value.trim() !== "" && value.length <= MAX_TEXT;
  if (typeof action !== "string" || !(allowed as readonly string[]).includes(action)) throw invalid(`« action » doit valoir ${allowed.map((name) => `« ${name} »`).join(" ou ")}.`);
  if (Object.keys(rest).length > 0) throw invalid(`Champ inconnu : « ${Object.keys(rest)[0]!.slice(0, 40)} ».`);
  if (action === "save") {
    if (!isObject(entry) || source !== undefined) throw invalid("« entry » doit porter l'entrée à enregistrer.");
    if (replaces !== undefined && !term(replaces)) throw invalid(`« replaces » doit être un terme de ${MAX_TEXT} caractères au plus.`);
    if (disabled !== undefined && typeof disabled !== "boolean") throw invalid("« disabled » est un booléen.");
    return { action, entry: entry as unknown as GlossaryEntry, ...(replaces !== undefined && { replaces }), ...(disabled !== undefined && { disabled }) };
  }
  if (!term(source) || entry !== undefined || replaces !== undefined || disabled !== undefined) throw invalid(`« source » doit être un terme de ${MAX_TEXT} caractères au plus.`);
  return { action: action as "disable" | "enable" | "remove", source };
}

function glossaryRefusal(refusal: GlossaryRefusal): HttpError {
  if (refusal.reason === "missing") return notFound("Entrée du glossaire introuvable.");
  return new HttpError(422, "invalid_glossary_entry", "Entrée du glossaire refusée.", refusal.issues);
}

const getGlossary: Handler = (context) => {
  const { glossary, profileId } = glossaryOf(context);
  return [200, glossary.view(profileId)];
};

function applyGlossaryChange(context: Context, change: GlossaryChange): Result {
  const { glossary, profileId } = glossaryOf(context);
  const result = glossary.apply(profileId, change);
  if (!result.ok) throw glossaryRefusal(result);
  return [200, glossary.view(profileId)];
}

const saveGlossaryEntry: Handler = async (context) => {
  glossaryOf(context);
  return applyGlossaryChange(context, readGlossaryChange(await readJson(context.req, MAX_GLOSSARY_BYTES), ["save", "disable", "enable"]));
};

/** Supprime l'entrée locale : une entrée du profil retrouve sa valeur, une entrée d'ici disparaît. */
const removeGlossaryEntry: Handler = (context) => {
  glossaryOf(context);
  return applyGlossaryChange(context, readGlossaryChange({ action: "remove", source: context.query.get("source") ?? undefined }, ["remove"]));
};

/** Traductions à jour que la modification périmerait ; rien n'est écrit ni relancé. */
const glossaryImpact: Handler = async (context) => {
  const { glossary, profileId } = glossaryOf(context);
  const result = glossary.impact(profileId, readGlossaryChange(await readJson(context.req, MAX_GLOSSARY_BYTES), ["save", "disable", "enable", "remove"]));
  if (!result.ok) throw glossaryRefusal(result);
  return [200, result.impact];
};

/** Essai de reconnaissance : calcul local, aucun appel à un modèle. */
const matchGlossaryText: Handler = async (context) => {
  const { glossary, profileId } = glossaryOf(context);
  const body = await readJson(context.req, MAX_MATCH_BYTES);
  if (!isObject(body) || typeof body.text !== "string" || body.text.trim() === "" || body.text.length > MAX_MATCH_TEXT) {
    throw invalid(`« text » doit être un texte non vide de ${MAX_MATCH_TEXT} caractères au plus.`);
  }
  return [200, { matches: glossary.match(profileId, body.text) ?? [] }];
};

/** Glossaire effectif au format du fichier du profil, pour le reporter dans le dépôt. */
const exportGlossary: Handler = (context) => {
  const { glossary, profileId } = glossaryOf(context);
  return [200, new Raw("application/json; charset=utf-8", Buffer.from(glossaryFile(glossary.effective(profileId))), {
    "content-disposition": `attachment; filename="glossary-${profileId.replace(/[^A-Za-z0-9_-]/g, "_")}.json"`,
  })];
};

// --- Destinations et publication ---

const LANGUAGE_PARAM = /^[a-z]{2,3}(-[A-Za-z0-9]{2,8})?$/;
const MAX_PUBLISH_BYTES = 16 * 1024;

function publishingOf(deps: ApiDeps): Publishing {
  if (!deps.publishing) throw notFound("Publication indisponible.");
  return deps.publishing;
}
const destinationId = (text: string): number => {
  if (!ID.test(text)) throw notFound("Destination introuvable.");
  return Number(text);
};
/** Tant qu'il n'y a pas de comptes, une destination et son jeton ne se règlent que depuis ce poste. */
const destinationWrite = (work: (publishing: Publishing, context: Context, body: unknown) => Result | Promise<Result>, withBody = true): Handler => (context) => settled(async () => {
  const publishing = publishingOf(context.deps);
  assertLocalClient(context, "Les destinations ne se règlent");
  return work(publishing, context, withBody ? await readJson(context.req, MAX_SETTINGS_BYTES) : undefined);
});
/**
 * Travail fait pour un client tant qu'il est là : si sa connexion se ferme avant la réponse, le signal est
 * levé et le travail s'arrête. Le refus qui en sort n'est écrit nulle part : il n'y a plus personne à qui répondre.
 */
async function whileConnected<T>(req: IncomingMessage, work: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const controller = new AbortController();
  const gone = () => controller.abort(new DOMException("Le client a fermé la connexion.", "AbortError"));
  if (req.socket.destroyed) gone();
  req.socket.once("close", gone);
  try {
    return await work(controller.signal);
  } catch (error) {
    if (controller.signal.aborted) throw new HttpError(499, "client_closed", "Le client a fermé la connexion.");
    throw error;
  } finally {
    req.socket.off("close", gone);
  }
}
/** Document d'une route de publication ; 404 s'il n'en a pas la forme. */
const publicationDocument = ({ params }: Context): number => {
  if (!ID.test(params[0])) throw notFound(`Document introuvable : ${params[0]}`);
  return Number(params[0]);
};
/** Bloc et, au besoin, langue désignés par l'adresse : leur forme seulement, le service dit s'ils existent. */
function publicationBlock(context: Context): { documentId: number; blockId: string; language: string } {
  const documentId = publicationDocument(context);
  const [, blockId, language = ""] = context.params;
  // Le profil d'abord : un document qui ne publie pas répond « no_publish », quel que soit le bloc.
  if (publishingOf(context.deps).overview(documentId) === null) throw notFound(`Document introuvable : ${documentId}`);
  if (!BLOCK_ID.test(blockId) || (context.params.length > 2 && !LANGUAGE_PARAM.test(language))) throw notFound("Bloc ou langue introuvable.");
  return { documentId, blockId, language };
}
const published = (work: (publishing: Publishing, context: Context) => Result | Promise<Result>): Handler => (context) =>
  settled(() => work(publishingOf(context.deps), context));

const routes: [RegExp, Record<string, Handler>][] = [
  [/^\/$/, { GET: async ({ deps }) => servedFile(await readIndex(deps.webDir ?? WEB_DIR)) }],
  [/^\/assets\/(.+)$/, { GET: async ({ deps, params }) => servedFile(await readAsset(deps.webDir ?? WEB_DIR, params[0])) }],
  [/^\/profiles$/, {
    GET: ({ deps }) => [200, {
      // La consigne d'une transformation reste au service, comme celle du profil.
      profiles: [...deps.profiles.values()].map(({ id, version, settings, schema, labels, assembly, transforms, publish }) => ({
        id, version, settings, schema, labels: labels ?? {},
        ...(assembly && { assembly }),
        // Du gabarit de publication, l'interface ne reçoit que ses langues : c'est le service qui rend les articles.
        ...(publish && { publish: { source: publish.source, languages: Object.keys(publish.languages) } }),
        ...(transforms && { transforms: transforms.map(({ prompt: _prompt, ...transform }) => transform) }),
      })),
    }],
  }],
  [/^\/profiles\/([^/]+)\/glossary$/, { GET: getGlossary }],
  [/^\/profiles\/([^/]+)\/glossary\.json$/, { GET: exportGlossary }],
  [/^\/profiles\/([^/]+)\/glossary\/entries$/, { PUT: saveGlossaryEntry, DELETE: removeGlossaryEntry }],
  [/^\/profiles\/([^/]+)\/glossary\/impact$/, { POST: glossaryImpact }],
  [/^\/profiles\/([^/]+)\/glossary\/match$/, { POST: matchGlossaryText }],
  [/^\/providers$/, {
    GET: ({ deps }) => [200, {
      providers: deps.listProviders().map(({ id, local, defaultModel, doublePassOf }) =>
        ({ id, local, defaultModel, default: id === deps.defaultProvider, ...(doublePassOf !== undefined && { doublePassOf }) })),
    }],
  }],
  [/^\/providers\/([^/]+)\/models$/, { GET: cachedModels, POST: refreshModels }],
  [/^\/settings\/providers$/, { GET: ({ deps }) => [200, { providers: settingsOf(deps).providers() }] }],
  [/^\/settings\/providers\/([^/]+)\/key$/, { PUT: saveKey, DELETE: removeKey }],
  [/^\/settings\/providers\/([^/]+)\/test$/, {
    POST: ({ deps, params }) => settled(async () => [200, await settingsOf(deps).test(params[0])] as Result),
  }],
  [/^\/presets$/, {
    GET: ({ deps }) => [200, { presets: presetsOf(deps).list() }],
    POST: async (context) => {
      const presets = presetsOf(context.deps);
      return presetReply(presets.create(await readPreset(context)), true);
    },
  }],
  [/^\/presets\/([^/]+)$/, {
    PUT: async (context) => {
      const presets = presetsOf(context.deps);
      if (!ID.test(context.params[0])) throw notFound("Montage introuvable.");
      return presetReply(presets.update(Number(context.params[0]), await readPreset(context)), false);
    },
    DELETE: ({ deps, params }) => {
      if (!ID.test(params[0]) || !presetsOf(deps).delete(Number(params[0]))) throw notFound("Montage introuvable.");
      return [204, undefined];
    },
  }],
  [/^\/documents$/, {
    GET: ({ deps, query }) => {
      const q = optionalText(query.get("q"), "q");
      const { documents, total } = deps.store.listDocuments(q === undefined ? {} : { q }, listRange(query));
      return [200, { documents: documents.map((document) => withPasses(deps, document)), total }];
    },
    POST: submitDocument,
  }],
  [/^\/documents\/delete$/, { POST: deleteDocuments }],
  [/^\/submissions\/([^/]+)$/, { GET: findSubmission }],
  [/^\/documents\/([^/]+)$/, {
    GET: ({ deps, params }) => {
      const document = ID.test(params[0]) ? deps.store.getDocument(Number(params[0])) : null;
      if (!document) throw notFound(`Document introuvable : ${params[0]}`);
      // Profil qui publie : nombre de blocs et de blocs publiés, pour la file et l'en-tête du document.
      const publication = deps.publishing?.counts(document.id) ?? null;
      // Profil qui assemble : nombre de blocs, pour l'en-tête de l'écran du document.
      const blocks = deps.profiles.get(document.profileId)?.assembly ? deps.store.blocks?.list(document.id)?.blocks.length : undefined;
      return [200, { ...withPasses(deps, document), ...(blocks !== undefined && { blocks }), ...(publication && { publication }) }];
    },
    DELETE: deleteDocument,
  }],
  [/^\/documents\/([^/]+)\/pages$/, { POST: addPages }],
  [/^\/documents\/([^/]+)\/attempts$/, { POST: rerunDocument }],
  [/^\/attempts$/, { POST: rerunJobs }],
  [/^\/documents\/([^/]+)\/blocks$/, {
    GET: (context) => {
      const view = findBlocks(context);
      const titles = blockTitles(context.deps, view);
      return [200, { ...view, transformTargets: transformTargets(context.deps, view), ...(titles && { titles }) }];
    },
  }],
  [/^\/documents\/([^/]+)\/blocks\/translations$/, { POST: requestTranslations }],
  [/^\/documents\/([^/]+)\/blocks\.(txt|json)$/, { GET: exportBlocks }],
  [/^\/documents\/([^/]+)\/blocks\/([^/]+)\/transforms\/([^/]+)$/, { POST: requestTransform, DELETE: deleteTransformResult }],
  [/^\/documents\/([^/]+)\/blocks\/([^/]+)\/transforms\/([^/]+)\/cancel$/, { POST: cancelTransform }],
  [/^\/documents\/([^/]+)\/blocks\/([^/]+)\/transforms\/([^/]+)\/correction$/, { PUT: saveCorrection, DELETE: removeCorrection }],
  [/^\/destinations$/, {
    GET: ({ deps }) => [200, { destinations: publishingOf(deps).destinations() }],
    POST: destinationWrite((publishing, _context, body) => [201, publishing.createDestination(body)]),
  }],
  [/^\/destinations\/discover$/, {
    POST: destinationWrite(async (publishing, { req }, body) => [200, await whileConnected(req, (signal) => publishing.discover(body, signal))]),
  }],
  [/^\/destinations\/([^/]+)$/, {
    PUT: destinationWrite((publishing, { params, query }, body) => {
      const forget = query.get("publications");
      if (forget !== null && forget !== "forget") throw invalid("« publications » ne vaut que « forget ».");
      return [200, publishing.updateDestination(destinationId(params[0]), body, { forgetPublications: forget === "forget" })];
    }),
    DELETE: destinationWrite((publishing, { params, query }) => {
      const forget = query.get("publications");
      if (forget !== null && forget !== "forget") throw invalid("« publications » ne vaut que « forget ».");
      publishing.deleteDestination(destinationId(params[0]), { forgetPublications: forget === "forget" });
      return [204, undefined];
    }, false),
  }],
  [/^\/destinations\/([^/]+)\/discover$/, {
    POST: destinationWrite(async (publishing, { params, req }) => [200, await whileConnected(req, (signal) => publishing.discover(destinationId(params[0]), signal))], false),
  }],
  [/^\/destinations\/([^/]+)\/token$/, {
    PUT: destinationWrite((publishing, { params }, body) => [200, publishing.setToken(destinationId(params[0]), isObject(body) ? body.token : undefined)]),
    DELETE: destinationWrite((publishing, { params }) => {
      const view = publishing.deleteToken(destinationId(params[0]));
      if (!view) throw notFound("Aucun mot de passe d'application enregistré pour cette destination.");
      return [200, view];
    }, false),
  }],
  [/^\/destinations\/([^/]+)\/test$/, { POST: published(async (publishing, { params }) => [200, await publishing.test(destinationId(params[0]))]) }],
  [/^\/documents\/([^/]+)\/publication$/, {
    GET: published((publishing, context) => {
      const documentId = publicationDocument(context);
      const destination = context.query.get("destination");
      if (destination !== null && !ID.test(destination)) throw invalid("« destination » doit être un identifiant de destination.");
      const view = publishing.overview(documentId, destination === null ? undefined : Number(destination));
      if (!view) throw notFound(`Document introuvable : ${documentId}`);
      return [200, view];
    }),
  }],
  [/^\/documents\/([^/]+)\/publication\/refresh$/, {
    POST: published(async (publishing, context) => {
      const documentId = publicationDocument(context);
      if (publishing.overview(documentId) === null) throw notFound(`Document introuvable : ${documentId}`);
      return [200, await publishing.refresh(documentId, await readJson(context.req, MAX_PUBLISH_BYTES))];
    }),
  }],
  // Date de leur bloc remise aux articles en ligne qui l'ont perdue : la date seule, jamais le statut ni le contenu.
  [/^\/documents\/([^/]+)\/publication\/dates$/, {
    POST: published(async (publishing, context) => {
      const documentId = publicationDocument(context);
      if (publishing.overview(documentId) === null) throw notFound(`Document introuvable : ${documentId}`);
      return [200, await publishing.restoreDates(documentId, await readJson(context.req, MAX_PUBLISH_BYTES))];
    }),
  }],
  [/^\/documents\/([^/]+)\/publish$/, {
    POST: published(async (publishing, context) => {
      const documentId = publicationDocument(context);
      if (publishing.overview(documentId) === null) throw notFound(`Document introuvable : ${documentId}`);
      const result = publishing.requestAll(documentId, await readJson(context.req, MAX_PUBLISH_BYTES));
      // 202 : des demandes sont en file ; 200 : rien n'est parti, la réponse dit pourquoi.
      return [result.queued.length > 0 ? 202 : 200, result];
    }),
  }],
  [/^\/documents\/([^/]+)\/blocks\/([^/]+)\/publish$/, {
    POST: published(async (publishing, context) => {
      const { documentId, blockId } = publicationBlock(context);
      return [202, publishing.request(documentId, blockId, await readJson(context.req, MAX_PUBLISH_BYTES))];
    }),
  }],
  [/^\/documents\/([^/]+)\/blocks\/([^/]+)\/publish\/cancel$/, {
    POST: published((publishing, context) => {
      const { documentId, blockId } = publicationBlock(context);
      if (!publishing.cancel(documentId, blockId)) throw new HttpError(409, "conflict", "Seule une publication en attente ou en cours peut être annulée.");
      return [200, { blockId, cancelled: true }];
    }),
  }],
  [/^\/documents\/([^/]+)\/blocks\/([^/]+)\/publication\/([^/]+)\/preview$/, {
    GET: published((publishing, context) => {
      const { documentId, blockId, language } = publicationBlock(context);
      return [200, publishing.preview(documentId, blockId, language)];
    }),
  }],
  [/^\/documents\/([^/]+)\/blocks\/([^/]+)\/publication\/([^/]+)\/attach$/, {
    POST: published(async (publishing, context) => {
      const { documentId, blockId, language } = publicationBlock(context);
      return [200, await publishing.attach(documentId, blockId, language, await readJson(context.req, MAX_PUBLISH_BYTES))];
    }),
  }],
  [/^\/documents\/([^/]+)\/blocks\/([^/]+)\/publication\/([^/]+)$/, {
    // Oublie le lien côté application ; rien n'est supprimé sur le site.
    DELETE: published((publishing, context) => {
      const { documentId, blockId, language } = publicationBlock(context);
      if (!publishing.forget(documentId, blockId, language)) throw notFound("Aucun article connu pour ce bloc dans cette langue.");
      return [200, { blockId, language, forgotten: true }];
    }),
  }],
  [/^\/documents\/([^/]+)\/publications\/([^/]+)$/, {
    // Oublie ce lien-là, désigné par sa propre clé (un lien orphelin n'a plus de bloc) ; rien n'est supprimé sur le site.
    DELETE: published((publishing, context) => {
      const documentId = publicationDocument(context);
      if (publishing.overview(documentId) === null) throw notFound(`Document introuvable : ${documentId}`);
      if (!ID.test(context.params[1]!) || !publishing.forgetRecord(documentId, Number(context.params[1]))) throw notFound("Lien de publication introuvable pour ce document.");
      return [200, { id: Number(context.params[1]), forgotten: true }];
    }),
  }],
  [/^\/pages\/lookup$/, { POST: lookupPages }],
  [/^\/queue$/, { GET: ({ deps }) => [200, deps.store.queueStatus()] }],
  [/^\/queue\/pause$/, { POST: setPaused(true) }],
  [/^\/queue\/resume$/, { POST: setPaused(false) }],
  [/^\/jobs$/, {
    GET: ({ deps, query }) => {
      const filter = jobFilter(query);
      const range = listRange(query);
      return [200, { jobs: deps.store.listJobs(filter, range).map((job) => withPasses(deps, job)), total: deps.store.countJobs(filter) }];
    },
  }],
  [/^\/jobs\/([^/]+)$/, { GET: (context) => [200, jobView(context.deps, findJob(context).id)], DELETE: deletePage }],
  [/^\/jobs\/([^/]+)\/extraction$/, {
    GET: (context) => {
      const { extraction } = findJob(context);
      if (!extraction) throw notFound("Ce travail n'a pas encore d'extraction.");
      return [200, extraction];
    },
  }],
  [/^\/jobs\/([^/]+)\/image$/, { GET: pageImage }],
  [/^\/jobs\/([^/]+)\/preparation$/, { PUT: setPreparation }],
  [/^\/images\/detect$/, { POST: detect }],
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
  [/^\/jobs\/([^/]+)\/attempts$/, { POST: rerunJob }],
  [/^\/jobs\/([^/]+)\/attempts\/([^/]+)$/, { GET: getAttempt, DELETE: deleteAttempt }],
  [/^\/jobs\/([^/]+)\/attempts\/([^/]+)\/cancel$/, { POST: changeAttempt("cancelAttempt", "Seul un essai en attente ou en cours peut être annulé.") }],
  [/^\/jobs\/([^/]+)\/attempts\/([^/]+)\/retry$/, { POST: changeAttempt("retryAttempt", "Seul un essai en erreur ou annulé peut être relancé.") }],
  [/^\/jobs\/([^/]+)\/retained$/, { PUT: setRetained }],
  [/^\/jobs\/([^/]+)\/compare$/, { GET: compareJob }],
  [/^\/jobs\/([^/]+)\/cancel$/, { POST: changeState("cancel", "Seul un travail en attente ou en cours peut être annulé.") }],
  [/^\/jobs\/([^/]+)\/retry$/, { POST: changeState("retry", "Seul un travail en erreur ou annulé peut être relancé.") }],
];

function send(res: ServerResponse, status: number, body?: unknown): void {
  if (body === undefined) {
    res.writeHead(status).end();
    return;
  }
  if (body instanceof Raw) {
    // Seule la page de l'interface porte sa propre politique ; image et export n'en chargent ni n'exécutent rien.
    res.writeHead(status, {
      "content-security-policy": DATA_SECURITY_POLICY, ...body.headers, "content-type": body.type, "content-length": body.bytes.length,
    }).end(body.bytes);
    return;
  }
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "content-security-policy": DATA_SECURITY_POLICY,
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(payload),
  }).end(payload);
}

async function handle(deps: ApiDeps, req: IncomingMessage, res: ServerResponse): Promise<void> {
  res.setHeader("cache-control", "no-store");
  res.setHeader("x-content-type-options", "nosniff");
  // Aucune réponse ne se charge depuis une page d'une autre origine (image, script, lecture sans CORS).
  res.setHeader("cross-origin-resource-policy", "same-origin");

  if (!isLocalHostHeader(req.headers.host)) {
    throw new HttpError(403, "forbidden_host", "En-tête Host refusé.");
  }
  const { origin } = req.headers;
  // Le navigateur dit d'où part la requête : celle d'un autre site est refusée, lecture comprise, sauf
  // origine autorisée. Seule exception, l'ouverture de la page d'accueil par un lien : elle ne contient
  // aucune donnée. Un client sans cet en-tête (curl, ligne de commande) n'est pas un navigateur : il passe.
  const fetchSite = req.headers["sec-fetch-site"];
  if (fetchSite === "cross-site" || fetchSite === "same-site") {
    const allowed = origin !== undefined && deps.origins.includes(origin);
    const opensHome = req.method === "GET" && req.headers["sec-fetch-mode"] === "navigate" && (req.url ?? "/").split("?", 1)[0] === "/";
    if (!allowed && !opensHome) {
      throw new HttpError(403, "forbidden_fetch_site", "Requête venue d'un autre site refusée (voir VISION_ORIGINS).");
    }
  }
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
    res.setHeader("access-control-allow-methods", "GET, POST, PUT, DELETE");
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
