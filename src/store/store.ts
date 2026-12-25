// Base SQLite et stockage des images. Seul accès aux données par node:sqlite
// (api/lock.ts s'en sert aussi, pour le verrou du service).
import { createHash } from "node:crypto";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { assemble } from "../assembly/index.ts";
import type { AssemblyPage } from "../assembly/index.ts";
import { isIdentity, parsePreparation, prepare } from "../images/index.ts";
import { pageContext, validateData } from "../profiles/index.ts";
import type {
  BlockStore, BlockTransform, DocumentBlocks, DocumentSummary, Extraction, ExtractionContext, Job, JobContext, JobFilter, JobState, JobSummary, KnownPage, ListRange, NewDocument,
  NewPage, NewPreset, PagePreparation, Preset, PresetResult, PresetStore, Profile, PromptContext, QueueStatus,
  SecretStore, Store,
} from "../types.ts";
import { createDataDir } from "./data-dir.ts";
import { diffData, type FieldDiff } from "./diff.ts";
import { readImage, saveImage } from "./images.ts";
import { createPreparedCache } from "./prepared.ts";
import type { PrepareImage } from "./prepared.ts";

const SCHEMA = `
CREATE TABLE IF NOT EXISTS documents (
  id INTEGER PRIMARY KEY,
  profile_id TEXT NOT NULL,
  profile_version TEXT NOT NULL,
  provider TEXT NOT NULL,
  model TEXT,
  author TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS pages (
  id INTEGER PRIMARY KEY,
  document_id INTEGER NOT NULL REFERENCES documents(id),
  page_index INTEGER NOT NULL,
  name TEXT NOT NULL,
  sha256 TEXT NOT NULL,
  mime TEXT NOT NULL,
  source_url TEXT,
  UNIQUE (document_id, page_index)
);
CREATE INDEX IF NOT EXISTS pages_sha256 ON pages (sha256);
CREATE TABLE IF NOT EXISTS jobs (
  id INTEGER PRIMARY KEY,
  page_id INTEGER NOT NULL UNIQUE REFERENCES pages(id),
  state TEXT NOT NULL CHECK (state IN ('pending', 'running', 'done', 'error', 'cancelled')),
  attempts INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS jobs_state ON jobs (state, id);
CREATE TABLE IF NOT EXISTS job_errors (
  id INTEGER PRIMARY KEY,
  job_id INTEGER NOT NULL REFERENCES jobs(id),
  code TEXT NOT NULL,
  message TEXT NOT NULL,
  raw TEXT,
  at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS job_errors_job ON job_errors (job_id);
CREATE TABLE IF NOT EXISTS extractions (
  job_id INTEGER PRIMARY KEY REFERENCES jobs(id),
  data TEXT NOT NULL,
  raw TEXT NOT NULL,
  provider TEXT NOT NULL,
  model TEXT NOT NULL,
  profile_id TEXT NOT NULL,
  profile_version TEXT NOT NULL,
  duration_ms INTEGER NOT NULL,
  created_at TEXT NOT NULL
);
CREATE TRIGGER IF NOT EXISTS extractions_no_update BEFORE UPDATE ON extractions
  BEGIN SELECT RAISE(ABORT, 'proposition immuable'); END;
CREATE TRIGGER IF NOT EXISTS extractions_no_delete BEFORE DELETE ON extractions
  BEGIN SELECT RAISE(ABORT, 'proposition immuable'); END;
CREATE TABLE IF NOT EXISTS reviews (
  id INTEGER PRIMARY KEY,
  job_id INTEGER NOT NULL REFERENCES extractions(job_id),
  data TEXT NOT NULL,
  author TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS reviews_job ON reviews (job_id);
`;

// Ajouts faits après la première version : appliqués une fois, aux bases existantes comme aux neuves.
const SETTINGS = "CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)";
const ADDED_COLUMNS: [table: string, column: string][] = [
  ["documents", "name"], ["documents", "reference"], ["jobs", "created_at"], ["jobs", "started_at"],
];
// Version 2 : clés d'API chiffrées (une par fournisseur) et montages nommés.
const SETTINGS_TABLES = `
CREATE TABLE IF NOT EXISTS provider_keys (
  provider TEXT PRIMARY KEY,
  sealed TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS presets (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  name_key TEXT NOT NULL UNIQUE, -- nom sans casse ni forme Unicode : deux montages ne se distinguent pas par la casse
  provider TEXT NOT NULL,
  model TEXT,
  reader TEXT,
  with_image INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL
);
`;
// Version 3 : préparation de chaque page (rotation, cadre en JSON) et celle de chaque extraction.
const PREPARATION_COLUMNS: [table: string, column: string, type: string][] = [
  ["pages", "rotation", "INTEGER NOT NULL DEFAULT 0"], ["pages", "crop", "TEXT"],
  ["extractions", "rotation", "INTEGER NOT NULL DEFAULT 0"], ["extractions", "crop", "TEXT"],
];
// Version 4 : provenance du contexte de la page précédente joint à chaque extraction (JSON, sans donnée).
// Version 5 : transformations de blocs. Une ligne par (document, bloc, transformation) : la demande en
// cours et le dernier résultat, gardé avec l'empreinte du texte dont il vient tant qu'il n'est pas remplacé.
const TRANSFORM_TABLES = `
CREATE TABLE IF NOT EXISTS block_transforms (
  id INTEGER PRIMARY KEY,
  document_id INTEGER NOT NULL REFERENCES documents(id),
  block_id TEXT NOT NULL,
  transform_id TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('pending', 'running', 'done', 'error', 'cancelled')),
  provider TEXT NOT NULL,
  model TEXT,
  requested_at TEXT NOT NULL,
  started_at TEXT,
  error_code TEXT,
  error_message TEXT,
  error_at TEXT,
  result TEXT,
  result_sha256 TEXT,
  result_provider TEXT,
  result_model TEXT,
  result_duration_ms INTEGER,
  result_at TEXT,
  result_uncertain INTEGER NOT NULL DEFAULT 0,
  UNIQUE (document_id, block_id, transform_id)
);
CREATE INDEX IF NOT EXISTS block_transforms_state ON block_transforms (state, requested_at, id);
`;
const SCHEMA_VERSION = 5;

const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");

// Un document sans nom porte celui de sa première page.
const DOCUMENT_NAME =
  "COALESCE(d.name, (SELECT f.name FROM pages f WHERE f.document_id = d.id ORDER BY f.page_index LIMIT 1))";
const HAS_REVIEW = "EXISTS (SELECT 1 FROM reviews r WHERE r.job_id = j.id)";

const SELECT_JOBS = `
SELECT j.id, j.state, j.attempts, COALESCE(j.created_at, d.created_at) AS created_at,
       p.document_id, p.page_index, p.name, p.sha256, p.rotation, p.crop,
       d.author, d.profile_id, d.profile_version, d.provider, d.model, d.reference, ${DOCUMENT_NAME} AS document_name,
       e.model AS used_model, e.duration_ms,
       (SELECT COUNT(*) FROM reviews r WHERE r.job_id = j.id) AS reviews
FROM jobs j JOIN pages p ON p.id = j.page_id JOIN documents d ON d.id = p.document_id
LEFT JOIN extractions e ON e.job_id = j.id`;

interface JobRow {
  id: number; state: JobState; attempts: number; created_at: string; document_id: number; page_index: number;
  name: string; sha256: string; author: string; profile_id: string; profile_version: string; provider: string;
  model: string | null; reference: string | null; document_name: string; used_model: string | null;
  duration_ms: number | null; reviews: number; rotation: number; crop: string | null;
}

/** Préparation lue de la base. Une valeur abîmée à la main vaut une absence de préparation. */
function toPreparation(row: { rotation: number; crop: string | null }): PagePreparation {
  try {
    return parsePreparation({ rotation: row.rotation, crop: row.crop === null ? null : JSON.parse(row.crop) });
  } catch {
    return { rotation: 0, crop: null };
  }
}
/** Provenance lue de la base ; une valeur abîmée à la main vaut « rien n'a été joint ». */
function toContextTrace(text: string): ExtractionContext {
  const one = <T extends string>(value: unknown, allowed: readonly T[]): T | null =>
    allowed.includes(value as T) ? (value as T) : null;
  let parsed: { data?: unknown; tail?: unknown } = {};
  try {
    parsed = Object(JSON.parse(text));
  } catch { /* valeur illisible */ }
  return {
    data: one(parsed.data, ["review", "extraction"] as const),
    tail: one(parsed.tail, ["review", "extraction", "transcription"] as const),
  };
}
const cropColumn = (preparation: PagePreparation | undefined) =>
  preparation?.crop ? JSON.stringify(preparation.crop) : null;

/** Casse et forme Unicode ignorées (les noms de fichiers de macOS sont décomposés). */
const fold = (text: unknown) => String(text ?? "").normalize("NFC").toLowerCase();

function median(sorted: number[]): number {
  const middle = sorted.length >> 1;
  return sorted.length % 2 ? sorted[middle]! : Math.round((sorted[middle - 1]! + sorted[middle]!) / 2);
}

const WAL_ATTEMPTS = 250; // à 20 ms d'intervalle : environ 5 s, comme busy_timeout

// Le passage en WAL d'une base neuve échoue sans consulter busy_timeout si un autre processus
// l'ouvre au même instant : on réessaie.
function enableWal(db: DatabaseSync): void {
  const pause = new Int32Array(new SharedArrayBuffer(4));
  for (let attempt = 1; ; attempt++) {
    try {
      return db.exec("PRAGMA journal_mode = WAL");
    } catch (error) {
      if ((error as { errcode?: number }).errcode !== 5 || attempt === WAL_ATTEMPTS) throw error;
      Atomics.wait(pause, 0, 0, 20);
    }
  }
}

export interface Task {
  jobId: number;
  sha256: string;
  mime: string;
  profileId: string;
  provider: string;
  model?: string;
  /** Contexte de la page précédente du document, prêt pour la consigne, et sa provenance. */
  context: PromptContext;
  contextTrace: ExtractionContext;
  /** Préparation de la page au moment où le travail est pris. */
  preparation: PagePreparation;
}

/** Transformation prise dans la file : le texte du bloc tel qu'il est assemblé à cet instant. */
export interface TransformTask {
  id: number;
  documentId: number;
  blockId: string;
  transformId: string;
  profileId: string;
  provider: string;
  model?: string;
  text: string;
  sourceSha256: string;
  /** Le bloc est incertain : le résultat en gardera la marque. */
  uncertain: boolean;
}

// Opérations réservées au traitement de la file (voir runner.ts).
export interface Queue {
  recover(): void;
  /** Vrai s'il reste une page ou une transformation en attente. */
  hasPending(): boolean;
  /**
   * Transformation en attente la plus ancienne ; null s'il n'y en a pas ou si la file est en pause.
   * À n'appeler que lorsque claim() n'a plus rien : une page passe toujours avant.
   */
  claimTransform(): TransformTask | null;
  trackTransform(id: number, controller: AbortController, model?: string): void;
  releaseTransform(id: number): void;
  // Sans effet si la transformation n'est plus « en cours » (annulée entre-temps).
  completeTransform(id: number, result: { text: string; provider: string; model: string; durationMs: number; sourceSha256: string; uncertain: boolean }): void;
  failTransform(id: number, error: { code: string; message: string }): void;
  requeueTransform(id: number): void;
  claim(): Task | null; // null aussi quand la file est en pause
  readImage(sha256: string): Buffer;
  /** Image tournée et recadrée, tirée du cache ou calculée ; lève une ImageError si c'est impossible. */
  preparedImage(sha256: string, preparation: PagePreparation): Promise<Buffer>;
  /** Pour que cancel() interrompe l'appel ; `model` : modèle réellement appelé, montré dans l'état de la file. */
  track(jobId: number, controller: AbortController, model?: string): void;
  isPaused(): boolean;
  release(jobId: number): void;
  // Sans effet si le travail n'est plus « en cours » (annulé entre-temps).
  complete(jobId: number, extraction: Omit<Extraction, "createdAt">): void;
  fail(jobId: number, error: { code: string; message: string; raw?: string }): void;
  requeue(jobId: number): void;
  onQueued(listener: () => void): () => void;
}

export type LocalStore = Store & {
  queue: Queue;
  blocks: BlockStore;
  secrets: SecretStore;
  presets: PresetStore;
  diff(jobId: number): FieldDiff[] | null; // proposition contre dernière relecture
};

export interface StoreDeps {
  profiles: Map<string, Profile>;
  /** Traitement d'image, à la place de sharp (essais : bibliothèque absente, nombre de calculs). */
  prepareImage?: PrepareImage;
}

// sharp n'est chargé qu'au premier appel : une base sans page préparée ne le demande jamais.
const prepareWithSharp: PrepareImage = async (image, preparation) => (await prepare(image, preparation)).bytes;

export function openStore(dataDir: string, deps: StoreDeps): LocalStore {
  createDataDir(dataDir);
  const imageDir = join(dataDir, "store");
  const prepared = createPreparedCache(join(dataDir, "prepared"), deps.prepareImage ?? prepareWithSharp);
  const db = new DatabaseSync(join(dataDir, "vision.sqlite"));
  db.exec("PRAGMA busy_timeout = 5000");
  enableWal(db);
  db.exec("PRAGMA foreign_keys = ON");
  db.exec(SCHEMA);
  db.function("fold", { deterministic: true }, fold);

  const active = new Map<number, { controller: AbortController; model?: string }>();
  const listeners = new Set<() => void>();
  const notify = () => listeners.forEach((listener) => listener());
  const now = () => new Date().toISOString();

  type Param = string | number | null;
  const run = (sql: string, ...params: Param[]) => db.prepare(sql).run(...params);
  const get = <T>(sql: string, ...params: Param[]) => db.prepare(sql).get(...params) as T | undefined;
  const all = <T>(sql: string, ...params: Param[]) => db.prepare(sql).all(...params) as T[];
  const insert = (sql: string, ...params: Param[]) => Number(run(sql, ...params).lastInsertRowid);

  function transaction<T>(work: () => T): T {
    db.exec("BEGIN IMMEDIATE");
    try {
      const result = work();
      db.exec("COMMIT");
      return result;
    } catch (error) {
      // SQLite annule parfois de lui-même (disque plein) : ne pas masquer l'erreur d'origine.
      if (db.isTransaction) db.exec("ROLLBACK");
      throw error;
    }
  }

  // Idempotent, et sûr si deux processus ouvrent la base au même instant : la version est relue sous verrou.
  const version = () => get<{ user_version: number }>("PRAGMA user_version")!.user_version;
  if (version() < 1) {
    transaction(() => {
      if (version() >= 1) return;
      db.exec(SETTINGS);
      for (const [table, column] of ADDED_COLUMNS) {
        const known = all<{ name: string }>(`PRAGMA table_info(${table})`).some((row) => row.name === column);
        if (!known) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} TEXT`);
      }
      run(`UPDATE jobs SET created_at = (SELECT d.created_at FROM pages p JOIN documents d ON d.id = p.document_id
           WHERE p.id = jobs.page_id) WHERE created_at IS NULL`);
      db.exec("PRAGMA user_version = 1");
    });
  }
  if (version() < 2) {
    transaction(() => {
      if (version() >= 2) return;
      db.exec(SETTINGS_TABLES);
      db.exec("PRAGMA user_version = 2");
    });
  }
  const addColumns = (columns: [table: string, column: string, type: string][]) => {
    for (const [table, column, type] of columns) {
      const known = all<{ name: string }>(`PRAGMA table_info(${table})`).some((row) => row.name === column);
      if (!known) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`);
    }
  };
  if (version() < 3) {
    transaction(() => {
      if (version() >= 3) return;
      addColumns(PREPARATION_COLUMNS);
      db.exec("PRAGMA user_version = 3");
    });
  }
  if (version() < 4) {
    transaction(() => {
      if (version() >= 4) return;
      addColumns([["extractions", "context", "TEXT"]]);
      db.exec("PRAGMA user_version = 4");
    });
  }
  if (version() < SCHEMA_VERSION) {
    transaction(() => {
      if (version() >= SCHEMA_VERSION) return;
      db.exec(TRANSFORM_TABLES);
      db.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`);
    });
  }

  // Change l'état d'un travail seulement s'il est dans l'un des états attendus.
  const move = (jobId: number, to: JobState, ...from: JobState[]): boolean =>
    run(`UPDATE jobs SET state = ? WHERE id = ? AND state IN (${from.map(() => "?")})`, to, jobId, ...from)
      .changes > 0;

  function extractionOf(jobId: number): Extraction | undefined {
    const row = get<Record<string, string> & { duration_ms: number; rotation: number; crop: string | null }>(
      "SELECT * FROM extractions WHERE job_id = ?", jobId);
    return row && {
      data: JSON.parse(row.data!), raw: row.raw!, provider: row.provider!, model: row.model!,
      profileId: row.profile_id!, profileVersion: row.profile_version!,
      durationMs: row.duration_ms, createdAt: row.created_at!, preparation: toPreparation(row),
      ...(row.context != null && { context: toContextTrace(row.context) }),
    };
  }

  function contextOf(row: JobRow): JobContext {
    return {
      profileId: row.profile_id,
      profileVersion: row.profile_version,
      provider: row.provider,
      ...(row.model !== null && { model: row.model }),
      ...(row.used_model !== null && { usedModel: row.used_model }),
      ...(row.duration_ms !== null && { durationMs: row.duration_ms }),
      documentName: row.document_name,
      ...(row.reference !== null && { documentReference: row.reference }),
      createdAt: row.created_at,
    };
  }

  // Champs communs au travail complet et à son résumé, sans les erreurs.
  function baseOf(row: JobRow) {
    const duplicate = get<{ id: number | null }>(
      `SELECT MIN(e.job_id) AS id FROM pages p JOIN jobs j ON j.page_id = p.id
       JOIN extractions e ON e.job_id = j.id WHERE p.sha256 = ? AND j.id < ?`, row.sha256, row.id)!.id;
    return {
      id: row.id,
      documentId: row.document_id,
      pageIndex: row.page_index,
      pageName: row.name,
      state: row.state,
      attempts: row.attempts,
      author: row.author,
      ...contextOf(row),
      ...(duplicate !== null && { duplicateOf: duplicate }),
      preparation: toPreparation(row),
    };
  }

  function toSummary(row: JobRow): JobSummary {
    const errors = all<{ code: string; message: string; at: string }>(
      "SELECT code, message, at FROM job_errors WHERE job_id = ? ORDER BY id", row.id);
    return { ...baseOf(row), errors: errors.map((error) => ({ ...error })), reviews: row.reviews };
  }

  function toJob(row: JobRow): Job {
    const extraction = extractionOf(row.id);
    return {
      ...baseOf(row),
      errors: all<{ code: string; message: string; raw: string | null; at: string }>(
        "SELECT code, message, raw, at FROM job_errors WHERE job_id = ? ORDER BY id", row.id,
      ).map(({ code, message, raw, at }) => ({ code, message, ...(raw === null ? {} : { raw }), at })),
      ...(extraction && { extraction }),
      reviews: all<{ data: string; author: string; created_at: string }>(
        "SELECT data, author, created_at FROM reviews WHERE job_id = ? ORDER BY id", row.id,
      ).map((review) => ({ data: JSON.parse(review.data), author: review.author, createdAt: review.created_at })),
    };
  }

  function getJob(id: number): Job | null {
    const row = get<JobRow>(`${SELECT_JOBS} WHERE j.id = ?`, id);
    return row ? toJob(row) : null;
  }

  // Les images d'abord : une page enregistrée a toujours son fichier. Chaque contenu est lu une fois
  // puis relâché, pour qu'un gros dossier ne tienne pas tout entier en mémoire.
  const savePages = (pages: NewPage[]) => pages.map((page) => ({
    name: page.name, mime: page.mime, sourceUrl: page.sourceUrl, preparation: page.preparation,
    sha256: saveImage(imageDir, page.bytes),
  }));

  function insertPage(documentId: number, index: number, page: ReturnType<typeof savePages>[number]): number {
    const pageId = insert(
      `INSERT INTO pages (document_id, page_index, name, sha256, mime, source_url, rotation, crop)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      documentId, index, page.name, page.sha256, page.mime, page.sourceUrl ?? null,
      page.preparation?.rotation ?? 0, cropColumn(page.preparation));
    return insert("INSERT INTO jobs (page_id, state, created_at) VALUES (?, 'pending', ?)", pageId, now());
  }

  function submit(document: NewDocument) {
    if (!deps.profiles.has(document.profileId)) throw new Error(`profil inconnu : ${document.profileId}`);
    if (!document.author.trim()) throw new Error("auteur requis");
    if (document.pages.length === 0) throw new Error("un document doit contenir au moins une page");

    const pages = savePages(document.pages);
    const submitted = transaction(() => {
      const documentId = insert(
        `INSERT INTO documents (profile_id, profile_version, provider, model, author, created_at, name, reference)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        document.profileId, document.profileVersion, document.provider, document.model ?? null,
        document.author, now(), document.name?.trim() || null, document.reference?.trim() || null);
      return { documentId, jobIds: pages.map((page, index) => insertPage(documentId, index, page)) };
    });
    notify();
    return submitted;
  }

  function addPages(documentId: number, added: NewPage[]) {
    if (added.length === 0) throw new Error("au moins une page est attendue");
    const exists = () => get("SELECT 1 FROM documents WHERE id = ?", documentId) !== undefined;
    if (!exists()) return null; // avant d'écrire la moindre image
    const pages = savePages(added);
    let created = 0;
    const jobIds = transaction(() => {
      if (!exists()) return null;
      let next = get<{ next: number }>(
        "SELECT COALESCE(MAX(page_index), -1) + 1 AS next FROM pages WHERE document_id = ?", documentId)!.next;
      return pages.map((page) => {
        // Même image déjà dans ce document (lot renvoyé après une coupure) : son travail, pas une nouvelle page.
        const known = get<{ id: number }>(
          `SELECT j.id FROM pages p JOIN jobs j ON j.page_id = p.id
           WHERE p.document_id = ? AND p.sha256 = ? ORDER BY p.page_index LIMIT 1`, documentId, page.sha256);
        if (known) return known.id;
        created++;
        return insertPage(documentId, next++, page);
      });
    });
    if (created > 0) notify();
    return jobIds && { jobIds };
  }

  function whereJobs(filter: JobFilter): { where: string; params: Param[] } {
    const clauses: string[] = [];
    const params: Param[] = [];
    if (filter.state) {
      clauses.push("j.state = ?");
      params.push(filter.state);
    }
    if (filter.reviewed !== undefined) clauses.push(`${filter.reviewed ? "" : "NOT "}${HAS_REVIEW}`);
    if (filter.documentId !== undefined) {
      clauses.push("p.document_id = ?");
      params.push(filter.documentId);
    }
    if (filter.q) {
      clauses.push(`(instr(fold(${DOCUMENT_NAME}), ?) OR instr(fold(d.reference), ?) OR instr(fold(p.name), ?))`);
      const q = fold(filter.q);
      params.push(q, q, q);
    }
    return { where: clauses.length ? `WHERE ${clauses.join(" AND ")}` : "", params };
  }
  const asFilter = (filter: JobState | JobFilter = {}): JobFilter =>
    typeof filter === "string" ? { state: filter } : filter;

  function listDocuments(filter: { q?: string } = {}, { limit = -1, offset = 0 }: ListRange = {}) {
    const q = filter.q ? fold(filter.q) : null;
    const where = q === null ? "" : `WHERE instr(fold(${DOCUMENT_NAME}), ?) OR instr(fold(d.reference), ?)`;
    const params = q === null ? [] : [q, q];
    const count = (condition = "") =>
      `(SELECT COUNT(*) FROM pages p JOIN jobs j ON j.page_id = p.id WHERE p.document_id = d.id ${condition})`;
    const rows = all<{
      id: number; name: string; reference: string | null; profile_id: string; provider: string; model: string | null;
      created_at: string; total: number; done: number; reviewed: number;
    }>(
      `SELECT d.id, ${DOCUMENT_NAME} AS name, d.reference, d.profile_id, d.provider, d.model, d.created_at,
              ${count()} AS total, ${count("AND j.state = 'done'")} AS done, ${count(`AND ${HAS_REVIEW}`)} AS reviewed
       FROM documents d ${where} ORDER BY d.id DESC LIMIT ? OFFSET ?`, ...params, limit, offset);
    const documents: DocumentSummary[] = rows.map((row) => ({
      id: row.id,
      name: row.name,
      ...(row.reference !== null && { reference: row.reference }),
      profileId: row.profile_id,
      provider: row.provider,
      ...(row.model !== null && { model: row.model }),
      createdAt: row.created_at,
      progress: { done: row.done, total: row.total },
      reviewed: row.reviewed,
    }));
    const { total } = get<{ total: number }>(`SELECT COUNT(*) AS total FROM documents d ${where}`, ...params)!;
    return { documents, total };
  }

  function lookupPages(hashes: string[]): KnownPage[] {
    return [...new Set(hashes)].flatMap((sha256) => {
      const row = get<JobRow>(`${SELECT_JOBS} WHERE p.sha256 = ? ORDER BY j.id DESC LIMIT 1`, sha256);
      if (!row) return [];
      return [{
        sha256, documentId: row.document_id, documentName: row.document_name, jobId: row.id, state: row.state,
        reviews: row.reviews, profileId: row.profile_id,
        ...(row.used_model !== null && { usedModel: row.used_model }), createdAt: row.created_at,
      }];
    });
  }

  function nextToReview(jobId: number): number | null {
    const toReview = `j.state = 'done' AND NOT ${HAS_REVIEW}`;
    const here = get<{ document_id: number; page_index: number }>(
      "SELECT p.document_id, p.page_index FROM jobs j JOIN pages p ON p.id = j.page_id WHERE j.id = ?", jobId);
    if (!here) return null;
    const next = get<{ id: number }>(
      `SELECT j.id FROM jobs j JOIN pages p ON p.id = j.page_id
       WHERE p.document_id = ? AND p.page_index > ? AND ${toReview} ORDER BY p.page_index LIMIT 1`,
      here.document_id, here.page_index,
    ) ?? get<{ id: number }>(`SELECT j.id FROM jobs j WHERE j.id <> ? AND ${toReview} ORDER BY j.id LIMIT 1`, jobId);
    return next?.id ?? null;
  }

  function readPageImage(jobId: number): Buffer | null {
    const row = get<{ sha256: string }>(
      "SELECT p.sha256 FROM jobs j JOIN pages p ON p.id = j.page_id WHERE j.id = ?", jobId);
    if (!row) return null;
    try {
      return readImage(imageDir, row.sha256);
    } catch (error) {
      // Fichier absent, ou lien symbolique posé à sa place (ELOOP ; EMLINK sur certains systèmes).
      if (["ENOENT", "ELOOP", "EMLINK"].includes((error as NodeJS.ErrnoException).code ?? "")) return null;
      throw error;
    }
  }

  const pageOf = (jobId: number) => get<{ sha256: string; rotation: number; crop: string | null }>(
    "SELECT p.sha256, p.rotation, p.crop FROM jobs j JOIN pages p ON p.id = j.page_id WHERE j.id = ?", jobId);

  function setPreparation(jobId: number, preparation: PagePreparation): boolean {
    return run("UPDATE pages SET rotation = ?, crop = ? WHERE id = (SELECT page_id FROM jobs WHERE id = ?)",
      preparation.rotation, cropColumn(preparation), jobId).changes > 0;
  }

  async function readPreparedImage(jobId: number): Promise<Buffer | null> {
    const row = pageOf(jobId);
    if (!row) return null;
    const preparation = toPreparation(row);
    if (isIdentity(preparation)) return readPageImage(jobId);
    try {
      return await prepared(row.sha256, preparation, () => readImage(imageDir, row.sha256));
    } catch (error) {
      if (["ENOENT", "ELOOP", "EMLINK"].includes((error as NodeJS.ErrnoException).code ?? "")) return null;
      throw error;
    }
  }

  const isPaused = () => get("SELECT 1 FROM settings WHERE key = 'paused' AND value = '1'") !== undefined;

  // --- Blocs assemblés et transformations ---

  interface TransformRow {
    id: number; document_id: number; block_id: string; transform_id: string; state: string;
    provider: string; model: string | null; started_at: string | null;
    error_code: string | null; error_message: string | null; error_at: string | null;
    result: string | null; result_sha256: string | null; result_provider: string | null; result_model: string | null;
    result_duration_ms: number | null; result_at: string | null; result_uncertain: number;
  }
  const activeTransforms = new Map<number, { controller: AbortController; model?: string }>();

  /** Pages du document dans l'ordre, chacune avec sa dernière relecture, sinon sa proposition. */
  function assemblyPages(documentId: number): AssemblyPage[] {
    return all<{ page_index: number; name: string; id: number; state: JobState; data: string | null; review: string | null }>(
      `SELECT p.page_index, p.name, j.id, j.state, e.data,
              (SELECT r.data FROM reviews r WHERE r.job_id = j.id ORDER BY r.id DESC LIMIT 1) AS review
       FROM pages p JOIN jobs j ON j.page_id = p.id LEFT JOIN extractions e ON e.job_id = j.id
       WHERE p.document_id = ? ORDER BY p.page_index`, documentId,
    ).map((row) => {
      const data = row.review ?? row.data;
      return {
        pageIndex: row.page_index, jobId: row.id, name: row.name, state: row.state,
        ...(data !== null && { data: JSON.parse(data) as unknown }),
      };
    });
  }

  function toBlockTransform(id: string, row: TransformRow | undefined, blockSha256: string): BlockTransform {
    if (!row) return { id, state: "absent" };
    const result = row.result === null ? undefined : {
      text: row.result, sourceSha256: row.result_sha256!, provider: row.result_provider!, model: row.result_model!,
      durationMs: row.result_duration_ms!, createdAt: row.result_at!,
      stale: row.result_sha256 !== blockSha256, uncertain: row.result_uncertain === 1,
    };
    // Annulée, ou terminée : c'est le résultat gardé qui parle.
    const settled = result ? (result.stale ? "stale" : "done") : "absent";
    const state = row.state === "pending" || row.state === "running" || row.state === "error" ? row.state : settled;
    return {
      id, state,
      ...(state === "error" && { error: { code: row.error_code ?? "provider", message: row.error_message ?? "", at: row.error_at ?? "" } }),
      ...(result && { result }),
    };
  }

  function documentBlocks(documentId: number): DocumentBlocks | null {
    const document = get<{ name: string; reference: string | null; profile_id: string; provider: string; model: string | null }>(
      `SELECT ${DOCUMENT_NAME} AS name, d.reference, d.profile_id, d.provider, d.model FROM documents d WHERE d.id = ?`, documentId);
    if (!document) return null;
    const profile = deps.profiles.get(document.profile_id);
    const { done, total } = get<{ done: number; total: number }>(
      `SELECT COUNT(*) FILTER (WHERE j.state = 'done') AS done, COUNT(*) AS total
       FROM pages p JOIN jobs j ON j.page_id = p.id WHERE p.document_id = ?`, documentId)!;
    const declared = profile?.assembly ? profile.transforms ?? [] : [];
    const rows = new Map(all<TransformRow>("SELECT * FROM block_transforms WHERE document_id = ?", documentId)
      .map((row) => [`${row.block_id}\n${row.transform_id}`, row]));
    const blocks = profile?.assembly ? assemble(profile.assembly, assemblyPages(documentId)) : [];
    return {
      documentId,
      name: document.name,
      ...(document.reference !== null && { reference: document.reference }),
      profileId: document.profile_id,
      provider: document.provider,
      ...(document.model !== null && { model: document.model }),
      progress: { done, total },
      assembly: profile?.assembly !== undefined,
      // La consigne reste au service : seuls l'identifiant, les libellés et la cible sont rendus.
      transforms: declared.map(({ prompt: _prompt, ...transform }) => transform),
      blocks: blocks.map((block) => {
        const hash = sha256(block.text);
        return {
          ...block, sha256: hash,
          transforms: declared.map(({ id }) => toBlockTransform(id, rows.get(`${block.id}\n${id}`), hash)),
        };
      }),
    };
  }

  const blockStore: BlockStore = {
    list: documentBlocks,
    request(documentId, blockId, transformId, target) {
      const view = documentBlocks(documentId);
      const known = view?.transforms.some((transform) => transform.id === transformId)
        && view.blocks.some((block) => block.id === blockId);
      if (!known) return "missing";
      const queued = transaction(() => {
        const row = get<{ state: string }>(
          "SELECT state FROM block_transforms WHERE document_id = ? AND block_id = ? AND transform_id = ?",
          documentId, blockId, transformId);
        if (row?.state === "pending" || row?.state === "running") return false;
        // Le dernier résultat reste en place jusqu'à ce que le nouveau le remplace.
        run(`INSERT INTO block_transforms (document_id, block_id, transform_id, state, provider, model, requested_at)
             VALUES (?, ?, ?, 'pending', ?, ?, ?)
             ON CONFLICT (document_id, block_id, transform_id) DO UPDATE SET
               state = 'pending', provider = excluded.provider, model = excluded.model, requested_at = excluded.requested_at,
               started_at = NULL, error_code = NULL, error_message = NULL, error_at = NULL`,
          documentId, blockId, transformId, target.provider, target.model ?? null, now());
        return true;
      });
      if (queued) notify();
      return queued ? "queued" : "busy";
    },
    cancel(documentId, blockId, transformId) {
      const row = get<{ id: number }>(
        `UPDATE block_transforms SET state = 'cancelled'
         WHERE document_id = ? AND block_id = ? AND transform_id = ? AND state IN ('pending', 'running') RETURNING id`,
        documentId, blockId, transformId);
      if (!row) return false;
      activeTransforms.get(row.id)?.controller.abort();
      return true;
    },
  };

  const hasPendingTransforms = () => get("SELECT 1 FROM block_transforms WHERE state = 'pending' LIMIT 1") !== undefined;
  const failTransform = (id: number, error: { code: string; message: string }) => void run(
    "UPDATE block_transforms SET state = 'error', error_code = ?, error_message = ?, error_at = ? WHERE id = ? AND state = 'running'",
    error.code, error.message, now(), id);

  function claimTransform(): TransformTask | null {
    for (;;) {
      if (!hasPendingTransforms() || isPaused()) return null;
      const row = get<TransformRow>(
        `UPDATE block_transforms SET state = 'running', started_at = ?
         WHERE id = (SELECT id FROM block_transforms WHERE state = 'pending' ORDER BY requested_at, id LIMIT 1) RETURNING *`, now());
      if (!row) return null;
      // Le bloc est recalculé maintenant : une relecture faite depuis la demande est prise en compte.
      const view = documentBlocks(row.document_id);
      const block = view?.blocks.find((candidate) => candidate.id === row.block_id);
      if (!view || !block || !view.transforms.some((transform) => transform.id === row.transform_id)) {
        failTransform(row.id, { code: "block_missing", message: "Ce bloc ou cette transformation n'existe plus : les pages ou le profil ont changé depuis la demande." });
        continue;
      }
      if (block.text === "") {
        failTransform(row.id, { code: "empty_block", message: "Ce bloc n'a pas de texte à transformer." });
        continue;
      }
      return {
        id: row.id, documentId: row.document_id, blockId: row.block_id, transformId: row.transform_id,
        profileId: view.profileId, provider: row.provider, ...(row.model !== null && { model: row.model }),
        text: block.text, sourceSha256: block.sha256, uncertain: block.uncertain.length > 0,
      };
    }
  }

  function transformStatus(): QueueStatus["transforms"] {
    const pending = get<{ pending: number }>("SELECT COUNT(*) AS pending FROM block_transforms WHERE state = 'pending'")!.pending;
    const row = get<TransformRow>("SELECT * FROM block_transforms WHERE state = 'running' ORDER BY id LIMIT 1");
    if (pending === 0 && !row) return undefined;
    const model = row && (activeTransforms.get(row.id)?.model ?? row.model ?? undefined);
    return {
      pending,
      current: row ? {
        documentId: row.document_id, blockId: row.block_id, transformId: row.transform_id, provider: row.provider,
        ...(model !== undefined && { model }), startedAt: row.started_at ?? now(),
      } : null,
    };
  }

  function queueStatus(): QueueStatus {
    const running = get<{ id: number; provider: string; model: string | null; started_at: string | null }>(
      `SELECT j.id, d.provider, d.model, j.started_at FROM jobs j JOIN pages p ON p.id = j.page_id
       JOIN documents d ON d.id = p.document_id WHERE j.state = 'running' ORDER BY j.id LIMIT 1`);
    const model = running && (active.get(running.id)?.model ?? running.model ?? undefined);
    const transforms = transformStatus();
    const durations = new Map<string, number[]>();
    for (const row of all<{ model: string; duration_ms: number }>(
      "SELECT model, duration_ms FROM extractions ORDER BY duration_ms")) {
      durations.set(row.model, [...(durations.get(row.model) ?? []), row.duration_ms]);
    }
    return {
      paused: isPaused(),
      current: running
        ? { jobId: running.id, provider: running.provider, ...(model !== undefined && { model }), startedAt: running.started_at ?? now() }
        : null,
      pending: get<{ pending: number }>("SELECT COUNT(*) AS pending FROM jobs WHERE state = 'pending'")!.pending,
      medianDurationMs: Object.fromEntries([...durations].map(([name, sorted]) => [name, median(sorted)])),
      ...(transforms && { transforms }),
    };
  }

  function setPaused(paused: boolean): void {
    if (paused === isPaused()) return;
    run("INSERT INTO settings (key, value) VALUES ('paused', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value",
      paused ? "1" : "0");
    if (!paused) notify(); // le premier travail en attente démarre
  }

  const secrets: SecretStore = {
    get(name) {
      const row = get<{ sealed: string; updated_at: string }>("SELECT sealed, updated_at FROM provider_keys WHERE provider = ?", name);
      return row ? { sealed: row.sealed, updatedAt: row.updated_at } : null;
    },
    set(name, sealed) {
      const updatedAt = now();
      run(`INSERT INTO provider_keys (provider, sealed, updated_at) VALUES (?, ?, ?)
           ON CONFLICT (provider) DO UPDATE SET sealed = excluded.sealed, updated_at = excluded.updated_at`, name, sealed, updatedAt);
      return { updatedAt };
    },
    delete: (name) => run("DELETE FROM provider_keys WHERE provider = ?", name).changes > 0,
  };

  interface PresetRow { id: number; name: string; provider: string; model: string | null; reader: string | null; with_image: number }
  const toPreset = (row: PresetRow): Preset => ({
    id: row.id, name: row.name, provider: row.provider,
    ...(row.model !== null && { model: row.model }),
    ...(row.reader !== null && { reader: row.reader, withImage: row.with_image === 1 }),
  });
  const presetColumns = (preset: NewPreset): Param[] =>
    [preset.name, fold(preset.name), preset.provider, preset.model ?? null, preset.reader ?? null, preset.reader && preset.withImage ? 1 : 0, now()];
  // La contrainte d'unicité porte sur le nom sans casse : son refus (code SQLite 19) est un nom déjà pris.
  function writePreset(write: () => number | null): PresetResult {
    try {
      const id = write();
      const row = id === null ? undefined : get<PresetRow>("SELECT * FROM presets WHERE id = ?", id);
      return row ? { ok: true, preset: toPreset(row) } : { ok: false, reason: "missing" };
    } catch (error) {
      if (((error as { errcode?: number }).errcode ?? 0) % 256 === 19) return { ok: false, reason: "name_taken" };
      throw error;
    }
  }
  const presets: PresetStore = {
    list: () => all<PresetRow>("SELECT * FROM presets ORDER BY name_key, id").map(toPreset),
    create: (preset) => writePreset(() => insert(
      "INSERT INTO presets (name, name_key, provider, model, reader, with_image, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)", ...presetColumns(preset))),
    update: (id, preset) => writePreset(() => (run(
      "UPDATE presets SET name = ?, name_key = ?, provider = ?, model = ?, reader = ?, with_image = ?, updated_at = ? WHERE id = ?",
      ...presetColumns(preset), id).changes > 0 ? id : null)),
    delete: (id) => run("DELETE FROM presets WHERE id = ?", id).changes > 0,
  };

  const hasPending = () => get("SELECT 1 FROM jobs WHERE state = 'pending' LIMIT 1") !== undefined;

  const queue: Queue = {
    recover() {
      run("UPDATE jobs SET state = 'pending' WHERE state = 'running'");
      run("UPDATE block_transforms SET state = 'pending' WHERE state = 'running'");
    },
    hasPending: () => hasPending() || hasPendingTransforms(),
    claimTransform,
    trackTransform: (id, controller, model) => void activeTransforms.set(id, { controller, model }),
    releaseTransform: (id) => void activeTransforms.delete(id),
    completeTransform(id, result) {
      run(`UPDATE block_transforms SET state = 'done', result = ?, result_sha256 = ?, result_provider = ?, result_model = ?,
             result_duration_ms = ?, result_at = ?, result_uncertain = ?, error_code = NULL, error_message = NULL, error_at = NULL
           WHERE id = ? AND state = 'running'`,
        result.text, result.sourceSha256, result.provider, result.model, result.durationMs, now(), result.uncertain ? 1 : 0, id);
    },
    failTransform,
    requeueTransform: (id) => void run("UPDATE block_transforms SET state = 'pending' WHERE id = ? AND state = 'running'", id),
    claim() {
      // Lecture seule quand la file est vide : pas de verrou d'écriture à chaque interrogation.
      if (!hasPending() || isPaused()) return null;
      const claimed = get<{ id: number }>(
        `UPDATE jobs SET state = 'running', attempts = attempts + 1, started_at = ?
         WHERE id = (SELECT id FROM jobs WHERE state = 'pending' ORDER BY id LIMIT 1) RETURNING id`, now());
      if (!claimed) return null;
      const row = get<{
        document_id: number; page_index: number; sha256: string; mime: string; rotation: number; crop: string | null;
        profile_id: string; provider: string; model: string | null;
      }>(
        `SELECT p.document_id, p.page_index, p.sha256, p.mime, p.rotation, p.crop, d.profile_id, d.provider, d.model
         FROM jobs j JOIN pages p ON p.id = j.page_id JOIN documents d ON d.id = p.document_id
         WHERE j.id = ?`, claimed.id)!;
      // Page précédente : sa proposition et, quand elle a été relue, sa dernière relecture.
      const previous = get<{ data: string; raw: string; review: string | null }>(
        `SELECT e.data, e.raw, (SELECT r.data FROM reviews r WHERE r.job_id = e.job_id ORDER BY r.id DESC LIMIT 1) AS review
         FROM pages p JOIN jobs j ON j.page_id = p.id JOIN extractions e ON e.job_id = j.id
         WHERE p.document_id = ? AND p.page_index = ?`, row.document_id, row.page_index - 1);
      const { prompt, trace } = pageContext(deps.profiles.get(row.profile_id), previous && {
        data: JSON.parse(previous.data), raw: previous.raw,
        ...(previous.review !== null && { review: { data: JSON.parse(previous.review) } }),
      });
      return {
        jobId: claimed.id, sha256: row.sha256, mime: row.mime, profileId: row.profile_id,
        provider: row.provider, model: row.model ?? undefined,
        context: prompt, contextTrace: trace,
        preparation: toPreparation(row),
      };
    },
    readImage: (sha256) => readImage(imageDir, sha256),
    preparedImage: (sha256, preparation) => prepared(sha256, preparation, () => readImage(imageDir, sha256)),
    track: (jobId, controller, model) => void active.set(jobId, { controller, model }),
    isPaused,
    release: (jobId) => void active.delete(jobId),
    complete(jobId, extraction) {
      transaction(() => {
        if (!move(jobId, "done", "running")) return;
        run(
          `INSERT INTO extractions
             (job_id, data, raw, provider, model, profile_id, profile_version, duration_ms, created_at, rotation, crop,
              context)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          jobId, JSON.stringify(extraction.data), extraction.raw, extraction.provider, extraction.model,
          extraction.profileId, extraction.profileVersion, extraction.durationMs, now(),
          extraction.preparation?.rotation ?? 0, cropColumn(extraction.preparation),
          extraction.context ? JSON.stringify({ data: extraction.context.data, tail: extraction.context.tail }) : null);
      });
    },
    fail(jobId, error) {
      transaction(() => {
        if (!move(jobId, "error", "running")) return;
        run("INSERT INTO job_errors (job_id, code, message, raw, at) VALUES (?, ?, ?, ?, ?)",
          jobId, error.code, error.message, error.raw ?? null, now());
      });
    },
    requeue: (jobId) => void move(jobId, "pending", "running"),
    onQueued(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };

  return {
    queue,
    blocks: blockStore,
    secrets,
    presets,
    submit,
    getJob,
    addPages,
    listJobs(filter, { limit = -1, offset = 0 } = {}) {
      const { where, params } = whereJobs(asFilter(filter));
      // LIMIT -1 : pas de limite.
      return all<JobRow>(`${SELECT_JOBS} ${where} ORDER BY j.id LIMIT ? OFFSET ?`, ...params, limit, offset).map(toSummary);
    },
    countJobs(filter = {}) {
      const { where, params } = whereJobs(filter);
      return get<{ total: number }>(
        `SELECT COUNT(*) AS total FROM jobs j JOIN pages p ON p.id = j.page_id
         JOIN documents d ON d.id = p.document_id ${where}`, ...params)!.total;
    },
    readPageImage,
    setPreparation,
    readPreparedImage,
    nextToReview,
    listDocuments,
    lookupPages,
    queueStatus,
    setPaused,
    documentProgress(documentId) {
      const { done, total } = get<{ done: number; total: number }>(
        `SELECT COUNT(*) FILTER (WHERE j.state = 'done') AS done, COUNT(*) AS total
         FROM pages p JOIN jobs j ON j.page_id = p.id WHERE p.document_id = ?`, documentId)!;
      return { done, total };
    },
    cancel(id) {
      if (!move(id, "cancelled", "pending", "running")) return false;
      active.get(id)?.controller.abort();
      return true;
    },
    retry(id) {
      if (!move(id, "pending", "error", "cancelled")) return false;
      notify();
      return true;
    },
    addReview(jobId, data, author) {
      if (!author.trim()) return { ok: false, errors: ["auteur requis"] };
      const extraction = extractionOf(jobId);
      if (!extraction) return { ok: false, errors: [`aucune extraction à relire pour le travail ${jobId}`] };
      const profile = deps.profiles.get(extraction.profileId);
      if (!profile) return { ok: false, errors: [`profil inconnu : ${extraction.profileId}`] };
      const validation = validateData(profile, data);
      if (validation.ok) {
        run("INSERT INTO reviews (job_id, data, author, created_at) VALUES (?, ?, ?, ?)",
          jobId, JSON.stringify(validation.data), author, now());
      }
      return validation;
    },
    diff(jobId) {
      const job = getJob(jobId);
      const review = job?.reviews.at(-1);
      return job?.extraction && review ? diffData(job.extraction.data, review.data) : null;
    },
    close: () => db.close(),
  };
}
