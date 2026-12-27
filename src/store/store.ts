// Base SQLite et stockage des images. Seul accès aux données par node:sqlite
// (api/lock.ts s'en sert aussi, pour le verrou du service).
import { createHash } from "node:crypto";
import { chmodSync, closeSync, existsSync, openSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { assemble, blockKeys } from "../assembly/index.ts";
import type { AssemblyPage } from "../assembly/index.ts";
import { isIdentity, parsePreparation, prepare } from "../images/index.ts";
import { applicableGlossary, renderGlossary, unsetGlossary } from "../profiles/glossary.ts";
import { GLOSSARY_TABLES, createGlossaryStore } from "./glossary.ts";
import { isObject } from "../shared/guards.ts";
import { checkCorrection, mainOutput, requestedSources, sourceCanon } from "../profiles/outputs.ts";
import { MAX_TITLE } from "../publishing/template.ts";
import { pageContext, validateData } from "../profiles/index.ts";
import type {
  Attempt, AttemptRequest, AttemptSummary, BlockStore, BlockTransform, DeleteAttemptResult, DeleteManyResult, DeleteOptions, DeleteResult, Deleted,
  DocumentBlock, DocumentBlocks, DocumentDetail, GlossaryEntry, GlossaryImpact, GlossaryLine, GlossaryStore, DocumentSummary, Extraction, ExtractionContext, Job, JobContext,
  JobError, JobFilter, JobState, JobSummary, KnownPage, ListRange, NewDocument,
  NewPage, NewPreset, PagePreparation, Preset, PresetResult, PresetStore, Profile, ProfileTransform, PromptContext, PublicationStore, PublishOutcome, QueueStatus, SaveCorrectionResult,
  SecretStore, Store, Submission,
} from "../types.ts";
import { removeImageFiles, removeStalePrepared, storedHashes } from "./cleanup.ts";
import { createDataDir } from "./data-dir.ts";
import { diffData, type FieldDiff } from "./diff.ts";
import { readImage, saveImage } from "./images.ts";
import { createPreparedCache } from "./prepared.ts";
import { INTENT_TABLES, PUBLICATION_TABLES, createPublicationStore } from "./publications.ts";
import type { PublishTask } from "./publications.ts";
import type { PrepareImage } from "./prepared.ts";

// Schéma de la première version : un travail par page, une proposition par travail. Les versions
// suivantes le complètent, jusqu'à la version 6 qui le convertit (voir ATTEMPTS).
const LEGACY_SCHEMA = `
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
// Version 5 : suppression de documents. Une proposition reste immuable : son effacement n'est admis que
// pour un travail déclaré dans « deletions », table que seule la suppression remplit et vide, dans sa
// propre transaction. Hors de là elle est vide, et tout DELETE sur « extractions » est refusé.
// `key` : colonne qui identifie la proposition (« job_id » avant la version 6, « attempt_id » ensuite).
const deletionGuard = (key: "job_id" | "attempt_id") => `
CREATE TABLE IF NOT EXISTS deletions (${key} INTEGER PRIMARY KEY);
DROP TRIGGER IF EXISTS extractions_no_delete;
CREATE TRIGGER extractions_no_delete BEFORE DELETE ON extractions
  WHEN NOT EXISTS (SELECT 1 FROM deletions WHERE ${key} = OLD.${key})
  BEGIN SELECT RAISE(ABORT, 'proposition immuable'); END;
`;
// Version 6 : plusieurs essais d'extraction par page. Un travail (« jobs ») reste l'identité stable d'une
// page ; chaque essai (« attempts ») a sa cible, son état, ses erreurs et sa proposition ; le travail
// désigne son essai retenu. Les relectures sont rattachées au travail, donc à la page.
// Conversion : l'ancienne table des travaux devient celle des essais (chaque travail est le premier
// essai, retenu, de sa page, sous le même identifiant) ; les propositions ne sont ni recopiées ni
// modifiées, seule leur colonne de rattachement est renommée. Les relectures sont recopiées telles quelles
// dans une table rattachée au travail. Tout se fait dans une transaction, vérifiée avant d'être validée.
const ATTEMPTS = `
DROP TRIGGER IF EXISTS extractions_no_update;
DROP TRIGGER IF EXISTS extractions_no_delete;
DROP TABLE IF EXISTS deletions;
ALTER TABLE jobs RENAME TO attempts;
CREATE TABLE jobs (
  id INTEGER PRIMARY KEY,
  page_id INTEGER NOT NULL UNIQUE REFERENCES pages(id),
  retained_attempt_id INTEGER NOT NULL REFERENCES attempts(id) DEFERRABLE INITIALLY DEFERRED,
  created_at TEXT NOT NULL
);
INSERT INTO jobs (id, page_id, retained_attempt_id, created_at)
  SELECT a.id, a.page_id, a.id, COALESCE(a.created_at, d.created_at)
  FROM attempts a JOIN pages p ON p.id = a.page_id JOIN documents d ON d.id = p.document_id;
CREATE TABLE attempts_new (
  id INTEGER PRIMARY KEY,
  job_id INTEGER NOT NULL REFERENCES jobs(id),
  provider TEXT NOT NULL,
  model TEXT,
  state TEXT NOT NULL CHECK (state IN ('pending', 'running', 'done', 'error', 'cancelled')),
  tries INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  started_at TEXT
);
INSERT INTO attempts_new (id, job_id, provider, model, state, tries, created_at, started_at)
  SELECT a.id, a.id, d.provider, d.model, a.state, a.attempts, COALESCE(a.created_at, d.created_at), a.started_at
  FROM attempts a JOIN pages p ON p.id = a.page_id JOIN documents d ON d.id = p.document_id;
DROP TABLE attempts;
ALTER TABLE attempts_new RENAME TO attempts;
CREATE INDEX attempts_state ON attempts (state, id);
CREATE INDEX attempts_job ON attempts (job_id);
CREATE TABLE reviews_new (
  id INTEGER PRIMARY KEY,
  job_id INTEGER NOT NULL REFERENCES jobs(id),
  data TEXT NOT NULL,
  author TEXT NOT NULL,
  created_at TEXT NOT NULL
);
INSERT INTO reviews_new (id, job_id, data, author, created_at) SELECT id, job_id, data, author, created_at FROM reviews;
`;
const ATTEMPTS_END = `
DROP TABLE reviews;
ALTER TABLE reviews_new RENAME TO reviews;
CREATE INDEX reviews_job ON reviews (job_id);
ALTER TABLE extractions RENAME COLUMN job_id TO attempt_id;
DROP INDEX IF EXISTS job_errors_job;
ALTER TABLE job_errors RENAME COLUMN job_id TO attempt_id;
CREATE INDEX job_errors_job ON job_errors (attempt_id);
CREATE TRIGGER extractions_no_update BEFORE UPDATE ON extractions
  BEGIN SELECT RAISE(ABORT, 'proposition immuable'); END;
${deletionGuard("attempt_id")}
`;
const ATTEMPTS_VERSION = 6;
/** Copie de la base faite avant la conversion à la version 6, dans le dossier de données. */
const BACKUP_BEFORE_ATTEMPTS = "vision-avant-essais.sqlite";
// Version 7 : transformations de blocs. Une ligne par (document, bloc, transformation) : la demande en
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
const TRANSFORMS_VERSION = 7;
// Version 8 : effacements d'image restés en échec, et identité des blocs.
// « pending_removals » : empreintes des pages supprimées dont les fichiers restent à effacer ; la ligne
// est écrite dans la transaction de la suppression et retirée quand le fichier est parti. Le ramassage
// au démarrage ne reprend que ces empreintes : aucun fichier n'est effacé parce que la base l'ignore.
// « documents.submit_token » : jeton de la tentative de soumission qui a créé le document, pour qu'une
// reprise après coupure retrouve ce document-là et jamais un autre qui contiendrait les mêmes images.
// « block_transforms » : un résultat est rattaché à l'identité de son bloc (« block_key », voir
// blockKeys) et non plus à son rang dans le document ; « block_id » garde l'identifiant du bloc au
// moment de la demande. Les lignes d'avant ont une identité nulle : elle est établie à l'ouverture
// quand le texte source du résultat est encore celui du bloc, sinon la ligne est mise de côté.
const REMOVALS_AND_BLOCK_KEYS = `
CREATE TABLE IF NOT EXISTS pending_removals (sha256 TEXT PRIMARY KEY, at TEXT NOT NULL);
`;
const SUBMIT_TOKEN_INDEX = "CREATE UNIQUE INDEX IF NOT EXISTS documents_submit_token ON documents (submit_token) WHERE submit_token IS NOT NULL";
const BLOCK_KEYS = `
ALTER TABLE block_transforms RENAME TO block_transforms_old;
CREATE TABLE block_transforms (
  id INTEGER PRIMARY KEY,
  document_id INTEGER NOT NULL REFERENCES documents(id),
  block_id TEXT NOT NULL,
  block_key TEXT,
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
  UNIQUE (document_id, block_key, transform_id)
);
INSERT INTO block_transforms (id, document_id, block_id, transform_id, state, provider, model, requested_at, started_at,
    error_code, error_message, error_at, result, result_sha256, result_provider, result_model, result_duration_ms,
    result_at, result_uncertain)
  SELECT id, document_id, block_id, transform_id, state, provider, model, requested_at, started_at,
    error_code, error_message, error_at, result, result_sha256, result_provider, result_model, result_duration_ms,
    result_at, result_uncertain FROM block_transforms_old;
DROP TABLE block_transforms_old;
CREATE INDEX block_transforms_state ON block_transforms (state, requested_at, id);
`;
const SCHEMA_VERSION = 8;
// Version 9 : destinations de publication, articles connus et demandes de publication (voir publications.ts).
const PUBLICATIONS_VERSION = 9;
// Version 10 : liaisons demandées au module de langues et pas encore abouties (voir publications.ts).
const INTENTS_VERSION = 10;
// Version 11 : sorties nommées d'une transformation (titre et texte d'une traduction rendus par un seul
// appel). « result_outputs » : les sorties du résultat gardé, en JSON ; nul pour un résultat d'avant, qui
// reste un texte seul dans « result ». « error_raw » : réponse du modèle refusée, gardée avec l'erreur.
const OUTPUTS_VERSION = 11;
// Version 12 : correction manuelle d'un résultat de transformation, gardée à côté de lui sur la même ligne
// (donc rattachée à la même identité de bloc) ; le résultat du modèle n'est jamais réécrit. « manual » et
// « manual_outputs » : texte principal et sorties corrigés, comme « result » et « result_outputs » ;
// « manual_sha256 » : empreinte de la source à l'enregistrement ; « manual_at » : sa date. Nuls sans correction.
const CORRECTIONS_VERSION = 12;
const CORRECTION_COLUMNS: [string, string, string][] = ["manual", "manual_outputs", "manual_sha256", "manual_at"].map((column) => ["block_transforms", column, "TEXT"]);
// Version 13 : glossaire local d'un profil (voir glossary.ts). Aucune ligne existante n'est touchée : sans
// entrée locale, le glossaire effectif est celui du fichier et les empreintes des traductions gardées ne changent pas.
const GLOSSARY_VERSION = 13;
// Version 14 : relevé du site visé gardé avec une intention de liaison (« publish_intents.baseline », voir
// publications.ts). Colonne ajoutée si elle manque : les intentions gardées restent, sans relevé.
const BASELINE_VERSION = 14;
// Version 15 : date de publication vue sur le site (« publications.remote_date »), date envoyée au site et
// quand (« sent_date », « sent_date_at »). Colonnes ajoutées si elles manquent ; les liens gardés restent, sans
// ces dates tant que l'état n'est pas relevé, ou l'article envoyé, de nouveau.
const REMOTE_DATE_VERSION = 15;
/** Longueur gardée d'une réponse refusée : de quoi comprendre, sans garder un texte en boucle. */
const MAX_ERROR_RAW = 20_000;
/** Identité d'une ligne dont le bloc n'a pas pu être établi : elle ne correspond à aucun bloc. */
const ORPHAN = "orphan:";

const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");

// Un document sans nom porte celui de sa première page.
const DOCUMENT_NAME =
  "COALESCE(d.name, (SELECT f.name FROM pages f WHERE f.document_id = d.id ORDER BY f.page_index LIMIT 1))";
const HAS_REVIEW = "EXISTS (SELECT 1 FROM reviews r WHERE r.job_id = j.id)";
// Un travail et sa page ; « a » est son essai retenu : c'est lui qui donne l'état, la cible et la proposition.
const FROM_JOBS = `FROM jobs j JOIN attempts a ON a.id = j.retained_attempt_id
JOIN pages p ON p.id = j.page_id JOIN documents d ON d.id = p.document_id`;

const SELECT_JOBS = `
SELECT j.id, a.id AS attempt_id, a.state, a.tries, j.created_at,
       p.document_id, p.page_index, p.name, p.sha256, p.rotation, p.crop,
       d.author, d.profile_id, d.profile_version, a.provider, a.model, d.reference, ${DOCUMENT_NAME} AS document_name,
       e.model AS used_model, e.duration_ms,
       (SELECT COUNT(*) FROM reviews r WHERE r.job_id = j.id) AS reviews,
       (SELECT COUNT(*) FROM attempts x WHERE x.job_id = j.id) AS attempt_count
${FROM_JOBS}
LEFT JOIN extractions e ON e.attempt_id = a.id`;

interface JobRow {
  id: number; attempt_id: number; state: JobState; tries: number; created_at: string; document_id: number; page_index: number;
  name: string; sha256: string; author: string; profile_id: string; profile_version: string; provider: string;
  model: string | null; reference: string | null; document_name: string; used_model: string | null;
  duration_ms: number | null; reviews: number; attempt_count: number; rotation: number; crop: string | null;
}

const SELECT_ATTEMPTS = `
SELECT a.id, a.job_id, a.provider, a.model, a.state, a.tries, a.created_at, e.model AS used_model, e.duration_ms,
       e.created_at AS finished_at, a.id = j.retained_attempt_id AS retained
FROM attempts a JOIN jobs j ON j.id = a.job_id LEFT JOIN extractions e ON e.attempt_id = a.id`;

interface AttemptRow {
  id: number; job_id: number; provider: string; model: string | null; state: JobState; tries: number; created_at: string;
  used_model: string | null; duration_ms: number | null; finished_at: string | null; retained: number;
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
  /** Travail (page) et essai traité ; pour le premier essai d'une page, les deux identifiants sont égaux. */
  jobId: number;
  attemptId: number;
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
  /** Transformation à sorties nommées : ce que chaque sortie demandée transforme (`text` en est la réunion). */
  sources?: Record<string, string>;
  /** Termes du glossaire du profil à joindre à la consigne ; absents si la transformation ne l'emploie pas. */
  glossary?: GlossaryLine[];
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
  completeTransform(id: number, result: { text: string; outputs?: Record<string, string>; provider: string; model: string; durationMs: number; sourceSha256: string; uncertain: boolean }): void;
  failTransform(id: number, error: { code: string; message: string; raw?: string }): void;
  requeueTransform(id: number): void;
  claim(): Task | null; // null aussi quand la file est en pause
  readImage(sha256: string): Buffer;
  /** Image tournée et recadrée, tirée du cache ou calculée ; lève une ImageError si c'est impossible. */
  preparedImage(sha256: string, preparation: PagePreparation): Promise<Buffer>;
  // Les opérations qui suivent désignent un essai (Task.attemptId).
  /** Pour que cancel() interrompe l'appel ; `model` : modèle réellement appelé, montré dans l'état de la file. */
  track(attemptId: number, controller: AbortController, model?: string): void;
  isPaused(): boolean;
  release(attemptId: number): void;
  // Sans effet si l'essai n'est plus « en cours » (annulé ou supprimé entre-temps).
  /** L'essai terminé devient l'essai retenu de sa page, sauf si elle est relue à partir d'un essai terminé. */
  complete(attemptId: number, extraction: Omit<Extraction, "createdAt">): void;
  fail(attemptId: number, error: { code: string; message: string; raw?: string }): void;
  requeue(attemptId: number): void;
  onQueued(listener: () => void): () => void;
  /**
   * Publication en attente la plus ancienne ; null s'il n'y en a pas, si la file est en pause, ou si une
   * page ou une transformation attend : elles passent toujours avant.
   */
  claimPublication(): PublishTask | null;
  trackPublication(id: number, controller: AbortController): void;
  releasePublication(id: number): void;
  // Sans effet si la demande n'est plus « en cours » (annulée entre-temps).
  completePublication(id: number, outcomes: PublishOutcome[]): void;
  failPublication(id: number, error: { code: string; message: string }): void;
  requeuePublication(id: number): void;
}

export type LocalStore = Store & {
  /**
   * Reprend les effacements d'image consignés par une suppression et restés en échec, après avoir
   * revérifié qu'aucune page ne référence l'empreinte, puis retire du cache les images préparées sans
   * original ; appelé au démarrage du service. Un fichier que la base ne connaît pas n'est jamais
   * effacé. Rend le nombre de fichiers effacés et d'échecs.
   */
  sweepFiles(): { removed: number; failed: number };
  /** Nombre d'images du dossier que la base ne référence pas et n'a pas consignées : seulement comptées. */
  unknownFiles(): number;
  /** Document créé avec ce jeton de tentative ; null s'il n'y en a pas. */
  findSubmission(token: string): Submission | null;
  queue: Queue;
  blocks: BlockStore;
  /** Glossaire effectif de chaque profil et glossaire local de l'utilisateur. */
  glossary: GlossaryStore;
  publications: PublicationStore;
  secrets: SecretStore;
  presets: PresetStore;
  diff(jobId: number): FieldDiff[] | null; // proposition contre dernière relecture
};

export interface StoreDeps {
  profiles: Map<string, Profile>;
  /** Traitement d'image, à la place de sharp (essais : bibliothèque absente, nombre de calculs). */
  prepareImage?: PrepareImage;
  /** Journal des incidents (fichier impossible à effacer), sans nom de page ni donnée. */
  logError?: (message: string) => void;
}

// sharp n'est chargé qu'au premier appel : une base sans page préparée ne le demande jamais.
const prepareWithSharp: PrepareImage = async (image, preparation) => (await prepare(image, preparation)).bytes;

export function openStore(dataDir: string, deps: StoreDeps): LocalStore {
  createDataDir(dataDir);
  const imageDir = join(dataDir, "store");
  const preparedDir = join(dataDir, "prepared");
  const prepared = createPreparedCache(preparedDir, deps.prepareImage ?? prepareWithSharp);
  const logError = deps.logError ?? console.error;
  const databaseFile = join(dataDir, "vision.sqlite");
  // La base est créée lisible du seul propriétaire, quel que soit l'umask ; son journal en hérite.
  // Une base existante garde ses droits.
  if (!existsSync(databaseFile)) closeSync(openSync(databaseFile, "a", 0o600));
  const db = new DatabaseSync(databaseFile);
  db.exec("PRAGMA busy_timeout = 5000");
  enableWal(db);
  db.exec("PRAGMA foreign_keys = ON");
  // Le contenu d'une ligne supprimée est écrasé par des zéros, dans la base comme dans son journal.
  db.exec("PRAGMA secure_delete = ON");
  db.function("fold", { deterministic: true }, fold);

  /** Appels en cours, par essai. */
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
  // Avant la version 6 (et pour une base neuve, créée puis convertie) : pas encore de table des essais.
  const isLegacy = () => get("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'attempts'") === undefined;
  if (isLegacy()) {
    transaction(() => {
      if (isLegacy()) db.exec(LEGACY_SCHEMA);
    });
  }
  if (version() < 1) {
    transaction(() => {
      if (version() >= 1) return;
      db.exec(SETTINGS);
      const legacy = isLegacy();
      for (const [table, column] of ADDED_COLUMNS) {
        if (table === "jobs" && !legacy) continue;
        const known = all<{ name: string }>(`PRAGMA table_info(${table})`).some((row) => row.name === column);
        if (!known) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} TEXT`);
      }
      if (legacy) {
        run(`UPDATE jobs SET created_at = (SELECT d.created_at FROM pages p JOIN documents d ON d.id = p.document_id
             WHERE p.id = jobs.page_id) WHERE created_at IS NULL`);
      }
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
  if (version() < 5) {
    transaction(() => {
      if (version() >= 5) return;
      db.exec(deletionGuard(isLegacy() ? "job_id" : "attempt_id"));
      db.exec("PRAGMA user_version = 5");
    });
  }
  // Conversion aux essais multiples. Elle vaut aussi pour une base d'essai qui aurait reçu les
  // transformations de blocs sous le numéro 6 (ou 5) sans la table des essais : c'est l'absence de cette
  // table qui décide, pas le seul numéro de version.
  if (version() < ATTEMPTS_VERSION || isLegacy()) {
    // Une base qui porte des travaux est d'abord copiée en entier à côté d'elle : la conversion touche
    // aux tables des travaux et des relectures. Sans cette copie, pas de conversion.
    const backup = join(dataDir, BACKUP_BEFORE_ATTEMPTS);
    if (isLegacy() && get("SELECT 1 FROM jobs LIMIT 1") && !existsSync(backup)) {
      db.prepare("VACUUM INTO ?").run(backup);
      chmodSync(backup, 0o600);
    }
    // Les clés étrangères se coupent hors transaction ; elles sont vérifiées avant de valider.
    db.exec("PRAGMA foreign_keys = OFF");
    try {
      transaction(() => {
        if (isLegacy()) {
          const count = (table: string) => get<{ n: number }>(`SELECT COUNT(*) AS n FROM ${table}`)!.n;
          const refuse = (reason: string) => {
            throw new Error(`migration vers les essais multiples refusée (${reason}) : la base n'a pas été modifiée`);
          };
          const before = { jobs: count("jobs"), reviews: count("reviews"), extractions: count("extractions"), errors: count("job_errors") };
          db.exec(ATTEMPTS);
          if (count("jobs") !== before.jobs || count("attempts") !== before.jobs) refuse("travail sans page ni document");
          const same = get<{ n: number }>(
            `SELECT COUNT(*) AS n FROM reviews o JOIN reviews_new n ON n.id = o.id
             WHERE n.job_id = o.job_id AND n.data = o.data AND n.author = o.author AND n.created_at = o.created_at`)!.n;
          if (same !== before.reviews || count("reviews_new") !== before.reviews) refuse("relectures non recopiées à l'identique");
          db.exec(ATTEMPTS_END);
          if (count("extractions") !== before.extractions || count("job_errors") !== before.errors) refuse("propositions ou erreurs manquantes");
          if (all("PRAGMA foreign_key_check").length > 0) refuse("rattachements incohérents");
        }
        if (version() < ATTEMPTS_VERSION) db.exec(`PRAGMA user_version = ${ATTEMPTS_VERSION}`);
      });
    } finally {
      db.exec("PRAGMA foreign_keys = ON");
    }
  }
  if (version() < TRANSFORMS_VERSION) {
    transaction(() => {
      if (version() >= TRANSFORMS_VERSION) return;
      db.exec(TRANSFORM_TABLES); // « si absent » : sans effet sur une base qui porte déjà la table
      db.exec(`PRAGMA user_version = ${TRANSFORMS_VERSION}`);
    });
  }
  if (version() < SCHEMA_VERSION) {
    transaction(() => {
      if (version() >= SCHEMA_VERSION) return;
      // Chaque étape se vérifie elle-même : une base à jour dont la version a été perdue se rouvre sans erreur.
      db.exec(REMOVALS_AND_BLOCK_KEYS);
      addColumns([["documents", "submit_token", "TEXT"]]);
      db.exec(SUBMIT_TOKEN_INDEX);
      const keyed = all<{ name: string }>("PRAGMA table_info(block_transforms)").some((row) => row.name === "block_key");
      if (!keyed) db.exec(BLOCK_KEYS);
      db.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`);
    });
  }
  if (version() < PUBLICATIONS_VERSION) {
    transaction(() => {
      if (version() >= PUBLICATIONS_VERSION) return;
      db.exec(PUBLICATION_TABLES); // « si absent » : sans effet sur une base qui porte déjà ces tables
      db.exec(`PRAGMA user_version = ${PUBLICATIONS_VERSION}`);
    });
  }
  if (version() < INTENTS_VERSION) {
    transaction(() => {
      if (version() >= INTENTS_VERSION) return;
      db.exec(INTENT_TABLES); // « si absente » : destinations, liens et demandes de la version 9 ne sont pas touchés
      if (!all<{ name: string }>("PRAGMA table_info(publications)").some((column) => column.name === "site_verified")) {
        db.exec("ALTER TABLE publications ADD COLUMN site_verified INTEGER NOT NULL DEFAULT 0");
      }
      db.exec(`PRAGMA user_version = ${INTENTS_VERSION}`);
    });
  }
  if (version() < OUTPUTS_VERSION) {
    transaction(() => {
      if (version() >= OUTPUTS_VERSION) return;
      // Colonnes ajoutées si elles manquent : aucun résultat gardé n'est réécrit.
      addColumns([["block_transforms", "result_outputs", "TEXT"], ["block_transforms", "error_raw", "TEXT"]]);
      db.exec(`PRAGMA user_version = ${OUTPUTS_VERSION}`);
    });
  }
  if (version() < CORRECTIONS_VERSION) {
    transaction(() => {
      if (version() >= CORRECTIONS_VERSION) return;
      // Colonnes ajoutées si elles manquent : aucun résultat gardé, aucune correction déjà là n'est réécrit.
      addColumns(CORRECTION_COLUMNS);
      db.exec(`PRAGMA user_version = ${CORRECTIONS_VERSION}`);
    });
  }
  if (version() < GLOSSARY_VERSION) {
    transaction(() => {
      if (version() >= GLOSSARY_VERSION) return;
      db.exec(GLOSSARY_TABLES); // « si absente » : sans effet sur une base qui porte déjà la table
      db.exec(`PRAGMA user_version = ${GLOSSARY_VERSION}`);
    });
  }
  if (version() < BASELINE_VERSION) {
    transaction(() => {
      if (version() >= BASELINE_VERSION) return;
      addColumns([["publish_intents", "baseline", "TEXT"]]);
      db.exec(`PRAGMA user_version = ${BASELINE_VERSION}`);
    });
  }
  if (version() < REMOTE_DATE_VERSION) {
    transaction(() => {
      if (version() >= REMOTE_DATE_VERSION) return;
      addColumns([["publications", "remote_date", "TEXT"], ["publications", "sent_date", "TEXT"], ["publications", "sent_date_at", "TEXT"]]);
      // Quand la date d'un article déjà envoyé l'a-t-elle été ? Après l'arrivée du document : assez pour distinguer
      // une date remplacée à la mise en ligne d'une date choisie sur le site. La date elle-même n'est pas connue.
      run("UPDATE publications SET sent_date_at = (SELECT created_at FROM documents WHERE documents.id = publications.document_id) WHERE sent_date_at IS NULL AND sent_sha256 IS NOT NULL");
      db.exec(`PRAGMA user_version = ${REMOTE_DATE_VERSION}`);
    });
  }
  // Une déclaration de suppression ne survit jamais à sa transaction ; une ligne posée à la main est retirée.
  if (get("SELECT 1 FROM deletions LIMIT 1")) run("DELETE FROM deletions");

  // Change l'état d'un essai seulement s'il est dans l'un des états attendus.
  const move = (attemptId: number, to: JobState, ...from: JobState[]): boolean =>
    run(`UPDATE attempts SET state = ? WHERE id = ? AND state IN (${from.map(() => "?")})`, to, attemptId, ...from)
      .changes > 0;

  function extractionOf(attemptId: number): Extraction | undefined {
    const row = get<Record<string, string> & { duration_ms: number; rotation: number; crop: string | null }>(
      "SELECT * FROM extractions WHERE attempt_id = ?", attemptId);
    return row && {
      data: JSON.parse(row.data!), raw: row.raw!, provider: row.provider!, model: row.model!,
      profileId: row.profile_id!, profileVersion: row.profile_version!,
      durationMs: row.duration_ms, createdAt: row.created_at!, preparation: toPreparation(row),
      ...(row.context != null && { context: toContextTrace(row.context) }),
    };
  }

  function errorsOf(attemptId: number): JobError[] {
    return all<{ code: string; message: string; raw: string | null; at: string }>(
      "SELECT code, message, raw, at FROM job_errors WHERE attempt_id = ? ORDER BY id", attemptId,
    ).map(({ code, message, raw, at }) => ({ code, message, ...(raw === null ? {} : { raw }), at }));
  }
  const withoutRaw = (errors: JobError[]) => errors.map(({ code, message, at }) => ({ code, message, at }));

  function toAttemptSummary(row: AttemptRow): AttemptSummary {
    return {
      id: row.id,
      provider: row.provider,
      ...(row.model !== null && { model: row.model }),
      ...(row.used_model !== null && { usedModel: row.used_model }),
      state: row.state,
      tries: row.tries,
      retained: row.retained === 1,
      ...(row.duration_ms !== null && { durationMs: row.duration_ms }),
      createdAt: row.created_at,
      ...(row.finished_at !== null && { finishedAt: row.finished_at }),
      errors: withoutRaw(errorsOf(row.id)),
    };
  }
  const attemptsOf = (jobId: number) =>
    all<AttemptRow>(`${SELECT_ATTEMPTS} WHERE a.job_id = ? ORDER BY a.id`, jobId).map(toAttemptSummary);
  const attemptRow = (jobId: number, attemptId: number) =>
    get<AttemptRow>(`${SELECT_ATTEMPTS} WHERE a.job_id = ? AND a.id = ?`, jobId, attemptId);

  function getAttempt(jobId: number, attemptId: number): Attempt | null {
    const row = attemptRow(jobId, attemptId);
    if (!row) return null;
    const extraction = extractionOf(row.id);
    return { ...toAttemptSummary(row), jobId: row.job_id, errors: errorsOf(row.id), ...(extraction && { extraction }) };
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
      `SELECT MIN(j.id) AS id FROM pages p JOIN jobs j ON j.page_id = p.id
       WHERE p.sha256 = ? AND j.id < ? AND EXISTS (SELECT 1 FROM attempts a JOIN extractions e ON e.attempt_id = a.id WHERE a.job_id = j.id)`,
      row.sha256, row.id)!.id;
    return {
      id: row.id,
      documentId: row.document_id,
      pageIndex: row.page_index,
      pageName: row.name,
      state: row.state,
      tries: row.tries,
      retainedAttemptId: row.attempt_id,
      author: row.author,
      ...contextOf(row),
      ...(duplicate !== null && { duplicateOf: duplicate }),
      preparation: toPreparation(row),
    };
  }

  function toSummary(row: JobRow): JobSummary {
    // Essai en attente ou en cours autre que l'essai retenu : une relance qui n'a pas encore abouti.
    const waiting = row.attempt_count > 1 ? get<{ id: number; state: JobState; provider: string; model: string | null }>(
      `SELECT id, state, provider, model FROM attempts WHERE job_id = ? AND id <> ? AND state IN ('pending', 'running')
       ORDER BY state = 'running' DESC, id LIMIT 1`, row.id, row.attempt_id) : undefined;
    return {
      ...baseOf(row), errors: withoutRaw(errorsOf(row.attempt_id)), reviews: row.reviews, attemptCount: row.attempt_count,
      ...(waiting && { activeAttempt: { id: waiting.id, state: waiting.state, provider: waiting.provider, ...(waiting.model !== null && { model: waiting.model }) } }),
    };
  }

  function toJob(row: JobRow): Job {
    const extraction = extractionOf(row.attempt_id);
    return {
      ...baseOf(row),
      errors: errorsOf(row.attempt_id),
      ...(extraction && { extraction }),
      attempts: attemptsOf(row.id),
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
    restore: () => void saveImage(imageDir, page.bytes),
  }));
  // Sous le verrou d'écriture, une fois les pages inscrites : une suppression faite entre l'écriture de
  // l'image et cette transaction (autre processus) a pu effacer un fichier alors sans référence.
  function ensureImages(pages: ReturnType<typeof savePages>): void {
    for (const page of pages) if (!existsSync(join(imageDir, page.sha256))) page.restore();
  }

  // Un identifiant supprimé n'est jamais réattribué : un onglet resté ouvert sur un travail supprimé ne
  // doit pas écrire dans un autre. SQLite reprendrait sinon le plus grand identifiant libéré.
  const setting = (key: string) => get<{ value: string }>("SELECT value FROM settings WHERE key = ?", key)?.value;
  // Travaux et essais partagent une même suite : le premier essai d'une page porte l'identifiant du travail.
  function nextId(table: "documents" | "jobs"): number {
    const { id } = get<{ id: number }>(table === "documents"
      ? "SELECT COALESCE(MAX(id), 0) AS id FROM documents"
      : "SELECT MAX(COALESCE((SELECT MAX(id) FROM jobs), 0), COALESCE((SELECT MAX(id) FROM attempts), 0)) AS id")!;
    return Math.max(id, Number(setting(`last_id.${table}`) ?? 0)) + 1;
  }
  function keepIds(): void {
    for (const table of ["documents", "jobs"] as const) {
      run("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value",
        `last_id.${table}`, String(nextId(table) - 1));
    }
  }

  function insertAttempt(id: number, jobId: number, target: { provider: string; model?: string | null }, at: string): void {
    run("INSERT INTO attempts (id, job_id, provider, model, state, created_at) VALUES (?, ?, ?, ?, 'pending', ?)",
      id, jobId, target.provider, target.model ?? null, at);
  }

  type Target = { provider: string; model?: string | null };
  function insertPage(documentId: number, index: number, page: ReturnType<typeof savePages>[number], target: Target): number {
    const pageId = insert(
      `INSERT INTO pages (document_id, page_index, name, sha256, mime, source_url, rotation, crop)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      documentId, index, page.name, page.sha256, page.mime, page.sourceUrl ?? null,
      page.preparation?.rotation ?? 0, cropColumn(page.preparation));
    const id = nextId("jobs");
    const at = now();
    // Le travail désigne son premier essai avant qu'il existe : le rattachement est vérifié à la validation.
    run("INSERT INTO jobs (id, page_id, retained_attempt_id, created_at) VALUES (?, ?, ?, ?)", id, pageId, id, at);
    insertAttempt(id, id, target, at);
    return id;
  }

  function submit(document: NewDocument) {
    if (!deps.profiles.has(document.profileId)) throw new Error(`profil inconnu : ${document.profileId}`);
    if (!document.author.trim()) throw new Error("auteur requis");
    if (document.pages.length === 0) throw new Error("un document doit contenir au moins une page");

    const pages = savePages(document.pages);
    const submitted = transaction(() => {
      const documentId = insert(
        `INSERT INTO documents (id, profile_id, profile_version, provider, model, author, created_at, name, reference, submit_token)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        nextId("documents"), document.profileId, document.profileVersion, document.provider, document.model ?? null,
        document.author, now(), document.name?.trim() || null, document.reference?.trim() || null, document.token ?? null);
      const jobIds = pages.map((page, index) => insertPage(documentId, index, page, document));
      ensureImages(pages);
      return { documentId, jobIds };
    });
    notify();
    return submitted;
  }

  function findSubmission(token: string): Submission | null {
    const document = get<{ id: number; profile_id: string; provider: string; model: string | null }>(
      "SELECT id, profile_id, provider, model FROM documents WHERE submit_token = ?", token);
    if (!document) return null;
    return {
      documentId: document.id, profileId: document.profile_id, provider: document.provider,
      ...(document.model !== null && { model: document.model }),
      pages: all<{ sha256: string; id: number }>(
        "SELECT p.sha256, j.id FROM pages p JOIN jobs j ON j.page_id = p.id WHERE p.document_id = ? ORDER BY p.page_index", document.id,
      ).map((row) => ({ sha256: row.sha256, jobId: row.id })),
    };
  }

  function addPages(documentId: number, added: NewPage[]) {
    if (added.length === 0) throw new Error("au moins une page est attendue");
    const exists = () => get("SELECT 1 FROM documents WHERE id = ?", documentId) !== undefined;
    if (!exists()) return null; // avant d'écrire la moindre image
    const pages = savePages(added);
    let created = 0;
    const jobIds = transaction(() => {
      // Les pages ajoutées prennent la cible du document.
      const target = get<{ provider: string; model: string | null }>("SELECT provider, model FROM documents WHERE id = ?", documentId);
      if (!target) return null;
      let next = get<{ next: number }>(
        "SELECT COALESCE(MAX(page_index), -1) + 1 AS next FROM pages WHERE document_id = ?", documentId)!.next;
      const ids = pages.map((page) => {
        // Même image déjà dans ce document (lot renvoyé après une coupure) : son travail, pas une nouvelle page.
        const known = get<{ id: number }>(
          `SELECT j.id FROM pages p JOIN jobs j ON j.page_id = p.id
           WHERE p.document_id = ? AND p.sha256 = ? ORDER BY p.page_index LIMIT 1`, documentId, page.sha256);
        if (known) return known.id;
        created++;
        return insertPage(documentId, next++, page, target);
      });
      ensureImages(pages);
      return ids;
    });
    if (created > 0) notify();
    return jobIds && { jobIds };
  }

  function whereJobs(filter: JobFilter): { where: string; params: Param[] } {
    const clauses: string[] = [];
    const params: Param[] = [];
    if (filter.state) {
      // L'état est celui de l'essai retenu ; une page dont un autre essai attend ou tourne se trouve aussi par là.
      clauses.push("(a.state = ? OR (? IN ('pending', 'running') AND EXISTS (SELECT 1 FROM attempts x WHERE x.job_id = j.id AND x.state = ?)))");
      params.push(filter.state, filter.state, filter.state);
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

  interface DocumentRow {
    id: number; name: string; reference: string | null; profile_id: string; provider: string; model: string | null;
    created_at: string; total: number; done: number; reviewed: number;
  }
  const countPages = (condition = "") =>
    `(SELECT COUNT(*) FROM pages p JOIN jobs j ON j.page_id = p.id JOIN attempts a ON a.id = j.retained_attempt_id
      WHERE p.document_id = d.id ${condition})`;
  const SELECT_DOCUMENTS =
    `SELECT d.id, ${DOCUMENT_NAME} AS name, d.reference, d.profile_id, d.provider, d.model, d.created_at,
            ${countPages()} AS total, ${countPages("AND a.state = 'done'")} AS done, ${countPages(`AND ${HAS_REVIEW}`)} AS reviewed
     FROM documents d`;
  const toDocument = (row: DocumentRow): DocumentSummary => ({
    id: row.id,
    name: row.name,
    ...(row.reference !== null && { reference: row.reference }),
    profileId: row.profile_id,
    provider: row.provider,
    ...(row.model !== null && { model: row.model }),
    createdAt: row.created_at,
    progress: { done: row.done, total: row.total },
    reviewed: row.reviewed,
  });

  function listDocuments(filter: { q?: string } = {}, { limit = -1, offset = 0 }: ListRange = {}) {
    const q = filter.q ? fold(filter.q) : null;
    const where = q === null ? "" : `WHERE instr(fold(${DOCUMENT_NAME}), ?) OR instr(fold(d.reference), ?)`;
    const params = q === null ? [] : [q, q];
    const rows = all<DocumentRow>(`${SELECT_DOCUMENTS} ${where} ORDER BY d.id DESC LIMIT ? OFFSET ?`, ...params, limit, offset);
    const { total } = get<{ total: number }>(`SELECT COUNT(*) AS total FROM documents d ${where}`, ...params)!;
    return { documents: rows.map(toDocument), total };
  }

  // --- Suppression ---

  /** Travaux (donc pages) visés, avec ce que chacun emporte. */
  interface Doomed { job_id: number; page_id: number; document_id: number; page_index: number; sha256: string; extractions: number; reviews: number }
  const SELECT_DOOMED = `
    SELECT j.id AS job_id, p.id AS page_id, p.document_id, p.page_index, p.sha256,
           (SELECT COUNT(*) FROM extractions e JOIN attempts a ON a.id = e.attempt_id WHERE a.job_id = j.id) AS extractions,
           (SELECT COUNT(*) FROM reviews r WHERE r.job_id = j.id) AS reviews
    FROM jobs j JOIN pages p ON p.id = j.page_id`;

  function getDocument(id: number): DocumentDetail | null {
    const row = get<DocumentRow>(`${SELECT_DOCUMENTS} WHERE d.id = ?`, id);
    if (!row) return null;
    const doomed = all<Doomed>(`${SELECT_DOOMED} WHERE p.document_id = ?`, id);
    return {
      ...toDocument(row),
      counts: {
        pages: doomed.length,
        extractions: doomed.reduce((sum, page) => sum + page.extractions, 0),
        reviews: doomed.reduce((sum, page) => sum + page.reviews, 0),
      },
    };
  }

  function reviewsByDocument(doomed: Doomed[]): { id: number; reviews: number }[] {
    const byDocument = new Map<number, number>();
    for (const page of doomed) if (page.reviews > 0) byDocument.set(page.document_id, (byDocument.get(page.document_id) ?? 0) + page.reviews);
    return [...byDocument].map(([id, reviews]) => ({ id, reviews }));
  }

  /**
   * Seul chemin par lequel une proposition disparaît. À appeler dans une transaction : les essais sont
   * déclarés dans « deletions », effacés avec leur proposition et leurs erreurs, puis la déclaration est
   * retirée. `between` s'exécute quand plus rien ne dépend des essais, juste avant leur effacement.
   * Un échec en route annule tout, déclaration comprise.
   */
  function eraseAttempts(attemptIds: number[], between: () => void = () => {}): void {
    keepIds();
    const declare = db.prepare("INSERT INTO deletions (attempt_id) VALUES (?)");
    for (const id of attemptIds) declare.run(id);
    const declared = "(SELECT attempt_id FROM deletions)";
    run(`DELETE FROM extractions WHERE attempt_id IN ${declared}`);
    run(`DELETE FROM job_errors WHERE attempt_id IN ${declared}`);
    between();
    run(`DELETE FROM attempts WHERE id IN ${declared}`);
    run("DELETE FROM deletions");
  }

  /** Pages entières : tous leurs essais, leurs relectures, puis le travail et la page. Rend les essais effacés. */
  function erase(doomed: Doomed[]): number[] {
    const attemptsOfJob = db.prepare("SELECT id FROM attempts WHERE job_id = ?");
    const attemptIds = doomed.flatMap(({ job_id }) => (attemptsOfJob.all(job_id) as { id: number }[]).map((row) => row.id));
    const removeReviews = db.prepare("DELETE FROM reviews WHERE job_id = ?");
    eraseAttempts(attemptIds, () => {
      for (const { job_id } of doomed) removeReviews.run(job_id);
    });
    const removeJob = db.prepare("DELETE FROM jobs WHERE id = ?");
    const removePage = db.prepare("DELETE FROM pages WHERE id = ?");
    // L'effacement des fichiers est consigné ici, avec la suppression : s'il échoue ou si le service
    // s'arrête avant, le démarrage suivant sait exactement quels fichiers reprendre.
    const consign = db.prepare("INSERT OR IGNORE INTO pending_removals (sha256, at) VALUES (?, ?)");
    const at = now();
    for (const { job_id, page_id, sha256: hash } of doomed) {
      removeJob.run(job_id);
      removePage.run(page_id);
      consign.run(hash, at);
    }
    return attemptIds;
  }

  const countOf = (doomed: Doomed[], documents: number): Deleted => ({
    documents,
    pages: doomed.length,
    extractions: doomed.reduce((sum, page) => sum + page.extractions, 0),
    reviews: doomed.reduce((sum, page) => sum + page.reviews, 0),
  });

  /**
   * Efface les images et le cache des empreintes données, toutes consignées dans « pending_removals »,
   * après avoir revérifié qu'aucune page ne les référence. Sous le verrou d'écriture, pour qu'aucune
   * soumission ne s'intercale entre la vérification et l'effacement. La consigne est levée quand le
   * fichier est parti ou qu'une page le référence de nouveau ; elle reste si l'effacement échoue.
   * Ne lève jamais : ce qui reste consigné sera repris au prochain démarrage.
   */
  function removeConsigned(hashes: Iterable<string>): { removed: number; failed: number } {
    try {
      const result = transaction(() => {
        const referenced = db.prepare("SELECT 1 FROM pages WHERE sha256 = ? LIMIT 1");
        const consigned = db.prepare("SELECT 1 FROM pending_removals WHERE sha256 = ?");
        const lift = db.prepare("DELETE FROM pending_removals WHERE sha256 = ?");
        const candidates = [...new Set(hashes)].filter((hash) => consigned.get(hash) !== undefined);
        const free = candidates.filter((hash) => referenced.get(hash) === undefined);
        const removal = removeImageFiles(imageDir, preparedDir, free);
        for (const hash of candidates) if (!removal.failedHashes.has(hash)) lift.run(hash);
        return removal;
      });
      if (result.failed > 0) {
        logError(`Suppression : ${result.failed} fichier(s) d'image n'ont pas pu être effacés (${[...result.codes].join(", ")}) ; ils le seront à un prochain démarrage du service.`);
      }
      return { removed: result.removed, failed: result.failed };
    } catch (error) {
      const code = (error as { code?: unknown }).code;
      logError(`Suppression : fichiers d'image non vérifiés (${typeof code === "string" ? code : "erreur interne"}) ; ils le seront à un prochain démarrage du service.`);
      return { removed: 0, failed: 0 };
    }
  }

  function sweepFiles(): { removed: number; failed: number } {
    const consigned = all<{ sha256: string }>("SELECT sha256 FROM pending_removals").map((row) => row.sha256);
    const images = consigned.length > 0 ? removeConsigned(consigned) : { removed: 0, failed: 0 };
    let cache = { removed: 0, failed: 0 };
    try {
      cache = removeStalePrepared(imageDir, preparedDir);
    } catch { /* cache illisible : il sera nettoyé une autre fois */ }
    return { removed: images.removed + cache.removed, failed: images.failed + cache.failed };
  }

  function unknownFiles(): number {
    const known = db.prepare("SELECT 1 WHERE EXISTS (SELECT 1 FROM pages WHERE sha256 = ?1) OR EXISTS (SELECT 1 FROM pending_removals WHERE sha256 = ?1)");
    return storedHashes(imageDir).filter((hash) => known.get(hash) === undefined).length;
  }

  // Transformations de blocs d'un document. Les deux rendent celles qui étaient en cours : leur appel
  // est interrompu une fois la transaction validée.
  const runningTransforms = (documentId: number) =>
    all<{ id: number }>("SELECT id FROM block_transforms WHERE document_id = ? AND state = 'running'", documentId).map((row) => row.id);
  function eraseTransforms(documentId: number): number[] {
    const running = runningTransforms(documentId);
    run("DELETE FROM block_transforms WHERE document_id = ?", documentId);
    return running;
  }
  function cancelTransforms(documentId: number): number[] {
    const running = runningTransforms(documentId);
    run("UPDATE block_transforms SET state = 'cancelled' WHERE document_id = ? AND state IN ('pending', 'running')", documentId);
    return running;
  }

  /** Après la transaction : les appels en cours (essais supprimés, transformations) sont interrompus, puis les fichiers partent. */
  function afterErase(doomed: Doomed[], attemptIds: number[], stopped: number[], unpublished: number[] = []): void {
    // L'essai n'existe plus : le résultat tardif de l'appel, s'il arrive, ne trouve rien à compléter.
    for (const id of attemptIds) active.get(id)?.controller.abort();
    for (const id of stopped) activeTransforms.get(id)?.controller.abort();
    publishing.queue.abort(unpublished);
    removeConsigned(doomed.map((page) => page.sha256));
  }

  function deleteDocuments(requested: number[], options: DeleteOptions = {}): DeleteManyResult {
    const ids = [...new Set(requested)];
    let doomed: Doomed[] = [];
    let erased: number[] = [];
    const stopped: number[] = [];
    const unpublished: number[] = [];
    const result = transaction((): DeleteManyResult => {
      const exists = db.prepare("SELECT 1 FROM documents WHERE id = ?");
      const missing = ids.filter((id) => exists.get(id) === undefined);
      if (missing.length > 0) return { ok: false, reason: "missing", missing };
      const pagesOf = db.prepare(`${SELECT_DOOMED} WHERE p.document_id = ? ORDER BY p.page_index`);
      const perDocument = ids.map((id) => ({ id, pages: pagesOf.all(id) as unknown as Doomed[] }));
      const found = perDocument.flatMap((document) => document.pages);
      const reviewed = reviewsByDocument(found);
      if (options.unlessReviewed && reviewed.length > 0) {
        return { ok: false, reason: "has_reviews", reviews: reviewed.reduce((sum, document) => sum + document.reviews, 0), documents: reviewed };
      }
      erased = erase(found);
      const removeDocument = db.prepare("DELETE FROM documents WHERE id = ?");
      for (const id of ids) {
        stopped.push(...eraseTransforms(id));
        // Les liens vers les articles sont oubliés avec le document ; rien n'est touché sur le site.
        unpublished.push(...publishing.queue.eraseDocument(id));
        removeDocument.run(id);
      }
      doomed = found;
      return {
        ok: true,
        deleted: countOf(found, ids.length),
        documents: perDocument.map((document) => ({ id: document.id, deleted: countOf(document.pages, 1) })),
      };
    });
    if (result.ok) afterErase(doomed, erased, stopped, unpublished);
    return result;
  }

  function deleteDocument(id: number, options?: DeleteOptions): DeleteResult {
    const result = deleteDocuments([id], options);
    return result.ok ? { ok: true, deleted: result.deleted } : result;
  }

  function deletePage(jobId: number, options: DeleteOptions = {}): DeleteResult {
    let doomed: Doomed[] = [];
    let erased: number[] = [];
    let stopped: number[] = [];
    let unpublished: number[] = [];
    const result = transaction((): DeleteResult => {
      const page = get<Doomed>(`${SELECT_DOOMED} WHERE j.id = ?`, jobId);
      if (!page) return { ok: false, reason: "missing", missing: [jobId] };
      if (options.unlessReviewed && page.reviews > 0) {
        return { ok: false, reason: "has_reviews", reviews: page.reviews, documents: reviewsByDocument([page]) };
      }
      erased = erase([page]);
      // Les pages suivantes remontent d'un rang, en deux temps : l'unicité (document, rang) est vérifiée
      // ligne à ligne, et l'ordre de mise à jour n'est pas garanti.
      run("UPDATE pages SET page_index = -page_index WHERE document_id = ? AND page_index > ?", page.document_id, page.page_index);
      run("UPDATE pages SET page_index = -page_index - 1 WHERE document_id = ? AND page_index < 0", page.document_id);
      const emptied = get("SELECT 1 FROM pages WHERE document_id = ? LIMIT 1", page.document_id) === undefined;
      // Le texte des blocs voisins change : une demande en attente ou en cours partirait d'un texte
      // dépassé. Un résultat gardé reste sur son bloc, et son empreinte le dit périmé si le texte a
      // changé ; ceux des blocs que cette page ouvrait partent avec elle.
      stopped = emptied ? eraseTransforms(page.document_id) : cancelTransforms(page.document_id);
      if (!emptied) run("DELETE FROM block_transforms WHERE document_id = ? AND block_key LIKE ?", page.document_id, `j${page.job_id}:%`);
      // Publications : même règle. Les demandes en attente partiraient d'un texte dépassé ; les liens des
      // blocs que cette page ouvrait partent avec elle (l'article reste sur le site).
      unpublished = emptied ? publishing.queue.eraseDocument(page.document_id) : publishing.queue.pageDeleted(page.document_id, page.job_id);
      if (emptied) run("DELETE FROM documents WHERE id = ?", page.document_id);
      doomed = [page];
      return { ok: true, deleted: countOf(doomed, emptied ? 1 : 0) };
    });
    if (result.ok) afterErase(doomed, erased, stopped, unpublished);
    return result;
  }

  // --- Essais ---

  function createAttempts(requests: AttemptRequest[]) {
    const result = transaction(() => {
      const exists = db.prepare("SELECT 1 FROM jobs WHERE id = ?");
      const missing = [...new Set(requests.map((request) => request.jobId))].filter((id) => exists.get(id) === undefined);
      if (missing.length > 0) return { ok: false as const, missing };
      const at = now();
      return {
        ok: true as const,
        attempts: requests.map((request) => {
          const attemptId = nextId("jobs");
          insertAttempt(attemptId, request.jobId, request, at);
          return { jobId: request.jobId, attemptId };
        }),
      };
    });
    if (result.ok && result.attempts.length > 0) notify();
    return result;
  }

  function documentJobIds(documentId: number): number[] | null {
    if (get("SELECT 1 FROM documents WHERE id = ?", documentId) === undefined) return null;
    return all<{ id: number }>(
      "SELECT j.id FROM pages p JOIN jobs j ON j.page_id = p.id WHERE p.document_id = ? ORDER BY p.page_index", documentId,
    ).map((row) => row.id);
  }

  function retainAttempt(jobId: number, attemptId: number) {
    return transaction(() => {
      const row = attemptRow(jobId, attemptId);
      if (!row) return { ok: false as const, reason: "missing" as const };
      if (row.state !== "done") return { ok: false as const, reason: "not_done" as const };
      run("UPDATE jobs SET retained_attempt_id = ? WHERE id = ?", attemptId, jobId);
      return { ok: true as const };
    });
  }

  function deleteAttempt(jobId: number, attemptId: number): DeleteAttemptResult {
    const result = transaction((): DeleteAttemptResult => {
      const row = attemptRow(jobId, attemptId);
      if (!row) return { ok: false, reason: "missing" };
      // Le plus récent essai terminé, sinon le plus récent tout court, prend la place de l'essai retenu.
      const heir = get<{ id: number }>(
        "SELECT id FROM attempts WHERE job_id = ? AND id <> ? ORDER BY state = 'done' DESC, id DESC LIMIT 1", jobId, attemptId);
      if (!heir) return { ok: false, reason: "last" };
      if (row.retained === 1) run("UPDATE jobs SET retained_attempt_id = ? WHERE id = ?", heir.id, jobId);
      eraseAttempts([attemptId]);
      return { ok: true, retainedAttemptId: row.retained === 1 ? heir.id : get<{ id: number }>("SELECT retained_attempt_id AS id FROM jobs WHERE id = ?", jobId)!.id };
    });
    if (result.ok) active.get(attemptId)?.controller.abort();
    return result;
  }

  /** null : essai inconnu de ce travail ; false : son état ne le permet pas. */
  function cancelAttempt(jobId: number, attemptId: number): boolean | null {
    if (!attemptRow(jobId, attemptId)) return null;
    if (!move(attemptId, "cancelled", "pending", "running")) return false;
    active.get(attemptId)?.controller.abort();
    return true;
  }

  function retryAttempt(jobId: number, attemptId: number): boolean | null {
    if (!attemptRow(jobId, attemptId)) return null;
    if (!move(attemptId, "pending", "error", "cancelled")) return false;
    notify();
    return true;
  }

  function lookupPages(hashes: string[]): KnownPage[] {
    return [...new Set(hashes)].flatMap((sha256) => {
      const row = get<JobRow>(`${SELECT_JOBS} WHERE p.sha256 = ? ORDER BY j.id DESC LIMIT 1`, sha256);
      if (!row) return [];
      return [{
        sha256, documentId: row.document_id, documentName: row.document_name, jobId: row.id, state: row.state,
        reviews: row.reviews, profileId: row.profile_id, provider: row.provider, ...(row.model !== null && { model: row.model }),
        ...(row.used_model !== null && { usedModel: row.used_model }), createdAt: row.created_at,
      }];
    });
  }

  function nextToReview(jobId: number): number | null {
    const toReview = `a.state = 'done' AND NOT ${HAS_REVIEW}`;
    const here = get<{ document_id: number; page_index: number }>(
      "SELECT p.document_id, p.page_index FROM jobs j JOIN pages p ON p.id = j.page_id WHERE j.id = ?", jobId);
    if (!here) return null;
    const next = get<{ id: number }>(
      `SELECT j.id ${FROM_JOBS}
       WHERE p.document_id = ? AND p.page_index > ? AND ${toReview} ORDER BY p.page_index LIMIT 1`,
      here.document_id, here.page_index,
    ) ?? get<{ id: number }>(`SELECT j.id ${FROM_JOBS} WHERE j.id <> ? AND ${toReview} ORDER BY j.id LIMIT 1`, jobId);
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
    id: number; document_id: number; block_id: string; block_key: string | null; transform_id: string; state: string;
    provider: string; model: string | null; started_at: string | null;
    error_code: string | null; error_message: string | null; error_at: string | null;
    result: string | null; result_sha256: string | null; result_provider: string | null; result_model: string | null;
    result_duration_ms: number | null; result_at: string | null; result_uncertain: number;
    result_outputs: string | null; error_raw: string | null;
    manual: string | null; manual_outputs: string | null; manual_sha256: string | null; manual_at: string | null;
  }
  const activeTransforms = new Map<number, { controller: AbortController; model?: string }>();

  /**
   * Pages du document dans l'ordre, chacune avec sa dernière relecture, sinon la proposition de son
   * essai retenu. L'état est celui de l'essai retenu : en erreur, annulé ou absent, la page manque à
   * l'assemblage, même relue ; une relance en attente ou en cours à côté d'un essai retenu terminé n'y
   * change rien.
   */
  function assemblyPages(documentId: number): AssemblyPage[] {
    return all<{ page_index: number; name: string; id: number; state: JobState | null; data: string | null; review: string | null }>(
      `SELECT p.page_index, p.name, j.id, a.state, e.data,
              (SELECT r.data FROM reviews r WHERE r.job_id = j.id ORDER BY r.id DESC LIMIT 1) AS review
       FROM pages p JOIN jobs j ON j.page_id = p.id
       LEFT JOIN attempts a ON a.id = j.retained_attempt_id LEFT JOIN extractions e ON e.attempt_id = a.id
       WHERE p.document_id = ? ORDER BY p.page_index`, documentId,
    ).map((row) => {
      const data = row.review ?? row.data;
      return {
        pageIndex: row.page_index, jobId: row.id, name: row.name, state: row.state ?? "error",
        ...(data !== null && { data: JSON.parse(data) as unknown }),
      };
    });
  }

  /** Sorties gardées d'un résultat ; un résultat d'avant les sorties nommées (texte seul) vaut sa sortie principale. */
  function outputsOf(kept: { text: string | null; outputs: string | null }, main: string): Record<string, string> {
    if (kept.outputs !== null) {
      try {
        const parsed: unknown = JSON.parse(kept.outputs);
        if (isObject(parsed)) return Object.fromEntries(Object.entries(parsed).filter((entry): entry is [string, string] => typeof entry[1] === "string"));
      } catch { /* colonne illisible : le texte gardé parle */ }
    }
    return kept.text ? { [main]: kept.text } : {};
  }

  /** `requested` : sorties que le bloc demande aujourd'hui ; un résultat auquel l'une d'elles manque est périmé (titre jamais traduit). */
  function toBlockTransform(id: string, row: TransformRow | undefined, blockSha256: string, declared?: Pick<ProfileTransform, "source" | "outputs">, requested: string[] = []): BlockTransform {
    if (!row) return { id, state: "absent" };
    const main = mainOutput(declared);
    // Une correction manuelle, quand il y en a une, est ce qui est lu : texte, sorties et empreinte sont les siens.
    const corrected = row.result !== null && row.manual !== null && row.manual_sha256 !== null;
    const kept = corrected ? { text: row.manual, outputs: row.manual_outputs, sha256: row.manual_sha256! } : { text: row.result, outputs: row.result_outputs, sha256: row.result_sha256! };
    const outputs = main === undefined || row.result === null ? undefined : outputsOf(kept, main);
    const result = row.result === null ? undefined : {
      text: outputs ? outputs[main!] ?? "" : kept.text!, ...(outputs && { outputs }), sourceSha256: kept.sha256, provider: row.result_provider!, model: row.result_model!,
      durationMs: row.result_duration_ms!, createdAt: row.result_at!,
      stale: kept.sha256 !== blockSha256 || (outputs !== undefined && requested.some((name) => !Object.hasOwn(outputs, name))), uncertain: row.result_uncertain === 1,
      ...(corrected && { manual: { at: row.manual_at ?? "" } }),
    };
    // Annulée, ou terminée : c'est le résultat gardé qui parle.
    const settled = result ? (result.stale ? "stale" : "done") : "absent";
    const state = row.state === "pending" || row.state === "running" || row.state === "error" ? row.state : settled;
    return {
      id, state,
      ...(state === "error" && { error: { code: row.error_code ?? "provider", message: row.error_message ?? "", at: row.error_at ?? "", ...(row.error_raw !== null && row.error_raw !== undefined && { raw: row.error_raw }) } }),
      ...(result && { result }),
    };
  }

  // Glossaire effectif d'un profil (son fichier et les entrées locales de l'utilisateur) : le seul glossaire
  // que lisent le choix des termes, l'empreinte de péremption et les termes montrés.
  const localGlossary = createGlossaryStore({ run, all, transaction, now, profiles: deps.profiles });
  const effectiveGlossary = (profileId: string) => localGlossary.effective(profileId);
  /** Termes du glossaire qu'une transformation joint à sa consigne pour ce texte ; aucun si elle ne l'emploie pas. */
  const glossaryOf = (glossary: readonly GlossaryEntry[], transform: { glossary?: boolean; language?: string } | undefined, text: string): GlossaryLine[] =>
    (transform?.glossary && transform.language !== undefined ? applicableGlossary(glossary, transform.language, text) : []);
  /**
   * Empreinte de ce dont un résultat est tiré : le texte source et, s'il y en a, les termes du glossaire
   * joints. Modifier une entrée appliquée périme donc la traduction ; sans terme joint, c'est l'empreinte du texte seul.
   */
  const sourceHash = (text: string, glossary: GlossaryLine[]) => sha256(glossary.length === 0 ? text : `${text}\n\u0000glossary\n${renderGlossary(glossary)}`);
  /**
   * Ce qu'une transformation demande pour un bloc : ses sources (le texte, ou chaque sortie demandée), les
   * termes du glossaire qui y figurent, titre compris, et l'empreinte de l'ensemble.
   */
  function demandOf(effective: readonly GlossaryEntry[], transform: Omit<ProfileTransform, "prompt"> | undefined, block: { text: string; key: Record<string, string | null> }) {
    const sources = requestedSources(transform, block);
    const text = Object.values(sources).join("\n");
    const glossary = glossaryOf(effective, transform, text);
    return { sources, text, glossary, sha256: sourceHash(sourceCanon(transform, sources), glossary) };
  }

  function documentBlocks(documentId: number): DocumentBlocks | null {
    const document = get<{ name: string; reference: string | null; profile_id: string; provider: string; model: string | null }>(
      `SELECT ${DOCUMENT_NAME} AS name, d.reference, d.profile_id, d.provider, d.model FROM documents d WHERE d.id = ?`, documentId);
    if (!document) return null;
    const profile = deps.profiles.get(document.profile_id);
    const { done, total } = get<{ done: number; total: number }>(
      `SELECT COUNT(*) FILTER (WHERE a.state = 'done') AS done, COUNT(*) AS total ${FROM_JOBS} WHERE p.document_id = ?`, documentId)!;
    const declared = profile?.assembly ? profile.transforms ?? [] : [];
    const effective = effectiveGlossary(document.profile_id);
    // Un résultat n'est montré que sur le bloc dont l'identité est la sienne : une ligne qui ne
    // correspond plus à aucun bloc reste de côté, elle n'est jamais attribuée à un autre.
    const rows = new Map(all<TransformRow>("SELECT * FROM block_transforms WHERE document_id = ? AND block_key IS NOT NULL", documentId)
      .map((row) => [`${row.block_key}\n${row.transform_id}`, row]));
    const blocks = profile?.assembly ? assemble(profile.assembly, assemblyPages(documentId)) : [];
    const keys = blockKeys(blocks);
    // Transformations que le profil ne déclare plus mais dont ce document garde un résultat sur un de ses
    // blocs : elles restent consultables, marquées comme d'une ancienne version, et ne se relancent pas.
    const retired = [...new Set([...rows.values()]
      .filter((row) => row.result !== null && keys.includes(row.block_key!) && !declared.some((transform) => transform.id === row.transform_id))
      .map((row) => row.transform_id))].sort();
    const shown = [...declared.map(({ id }) => id), ...retired];
    const extraTextFields = (profile?.assembly?.extraTextFields ?? []).map((field) => ({
      field,
      label: Object.fromEntries(Object.entries(profile?.labels ?? {}).flatMap(([language, fields]) =>
        (fields[field]?.label ? [[language, fields[field].label] as [string, string]] : []))),
    }));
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
      transforms: [
        ...declared.map(({ prompt: _prompt, ...transform }) => transform),
        ...retired.map((id) => ({ id, label: { fr: id }, retired: true as const })),
      ],
      ...(extraTextFields.length > 0 && { extraTextFields }),
      ...(profile?.assembly?.markup !== undefined && { markup: profile.assembly.markup }),
      ...(profile?.assembly?.endFields !== undefined && { endFields: profile.assembly.endFields, textField: profile.assembly.textField }),
      blocks: blocks.map((block, index) => {
        const hash = sha256(block.text);
        return {
          ...block, sha256: hash,
          // Une transformation qui porte sur un champ du bloc ne périme que si ce champ change ; une
          // traduction à sorties nommées, si le texte ou le titre qu'elle traduit change.
          transforms: shown.map((id) => {
            const transform = declared.find((candidate) => candidate.id === id);
            const { sources, text, glossary, sha256: demanded } = demandOf(effective, transform, block);
            const shownTransform = toBlockTransform(id, rows.get(`${keys[index]}\n${id}`), demanded, transform, Object.keys(sources));
            // Les termes joints ne sont montrés qu'avec le résultat qu'ils ont produit.
            if (shownTransform.state !== "done") return shownTransform;
            const unset = transform?.glossary && transform.language !== undefined ? unsetGlossary(effective, transform.language, text) : [];
            return { ...shownTransform, ...(glossary.length > 0 && { glossary }), ...(unset.length > 0 && { glossaryUnset: unset }) };
          }),
        };
      }),
    };
  }
  /** Identité du bloc désigné par son identifiant, parmi les blocs du document tels qu'ils sont à l'instant. */
  function blockKeyOf(view: DocumentBlocks, blockId: string): string | undefined {
    const index = view.blocks.findIndex((block) => block.id === blockId);
    return index === -1 ? undefined : blockKeys(view.blocks)[index];
  }

  /**
   * Lignes d'avant la version 8, désignées par le rang de la page (« p2-s1 ») : l'identité n'est établie
   * que si le bloc de ce rang existe et que le texte source du résultat est encore le sien. Sinon la
   * ligne est mise de côté (identité « orphan: »), sa demande annulée : elle n'est attribuée à aucun bloc.
   */
  function adoptLegacyTransforms(): void {
    if (get("SELECT 1 FROM block_transforms WHERE block_key IS NULL LIMIT 1") === undefined) return;
    transaction(() => {
      const legacy = all<TransformRow>("SELECT * FROM block_transforms WHERE block_key IS NULL ORDER BY id");
      const views = new Map<number, DocumentBlocks | null>();
      for (const row of legacy) {
        if (!views.has(row.document_id)) views.set(row.document_id, documentBlocks(row.document_id));
        const view = views.get(row.document_id);
        const position = /^p([1-9]\d*)-s([1-9]\d*)$/.exec(row.block_id);
        const jobId = position && get<{ id: number }>(
          "SELECT j.id FROM pages p JOIN jobs j ON j.page_id = p.id WHERE p.document_id = ? AND p.page_index = ?",
          row.document_id, Number(position[1]) - 1)?.id;
        const blockId = jobId ? `j${jobId}-s${position![2]}` : undefined;
        const block = blockId === undefined ? undefined : view?.blocks.find((candidate) => candidate.id === blockId);
        const key = block && row.result !== null && row.result_sha256 === block.sha256 ? blockKeyOf(view!, block.id) : undefined;
        const taken = key !== undefined && get(
          "SELECT 1 FROM block_transforms WHERE document_id = ? AND block_key = ? AND transform_id = ?", row.document_id, key, row.transform_id) !== undefined;
        if (key !== undefined && !taken) {
          run("UPDATE block_transforms SET block_key = ?, block_id = ? WHERE id = ?", key, block!.id, row.id);
        } else {
          run(`UPDATE block_transforms SET block_key = ?, state = CASE WHEN state IN ('pending', 'running') THEN 'cancelled' ELSE state END WHERE id = ?`,
            `${ORPHAN}${row.id}`, row.id);
        }
      }
    });
  }

  const blockStore: BlockStore = {
    list: documentBlocks,
    request(documentId, blockId, transformId, target, options = {}) {
      const queued = transaction(() => {
        // Sous le verrou : l'identité est celle du bloc tel qu'il est à l'instant de la demande.
        const view = documentBlocks(documentId);
        const key = view?.transforms.some((transform) => transform.id === transformId && !transform.retired) ? blockKeyOf(view, blockId) : undefined;
        if (key === undefined) return null;
        const row = get<{ state: string; manual: string | null }>(
          "SELECT state, manual FROM block_transforms WHERE document_id = ? AND block_key = ? AND transform_id = ?",
          documentId, key, transformId);
        if (row?.state === "pending" || row?.state === "running") return false;
        // Une correction manuelle n'est remplacée que sur demande explicite.
        if (row && row.manual !== null && !options.replaceManual) return "manual" as const;
        // Le dernier résultat reste en place jusqu'à ce que le nouveau le remplace.
        run(`INSERT INTO block_transforms (document_id, block_id, block_key, transform_id, state, provider, model, requested_at)
             VALUES (?, ?, ?, ?, 'pending', ?, ?, ?)
             ON CONFLICT (document_id, block_key, transform_id) DO UPDATE SET
               state = 'pending', block_id = excluded.block_id, provider = excluded.provider, model = excluded.model,
               requested_at = excluded.requested_at, started_at = NULL, error_code = NULL, error_message = NULL, error_at = NULL, error_raw = NULL`,
          documentId, blockId, key, transformId, target.provider, target.model ?? null, now());
        return true;
      });
      if (queued === null) return "missing";
      if (queued === "manual") return "manual";
      if (queued) notify();
      return queued ? "queued" : "busy";
    },
    requestMany(documentId, { blockIds, transformIds, target, except }) {
      const queued = transaction(() => {
        const view = documentBlocks(documentId);
        if (!view) return null;
        const effective = effectiveGlossary(view.profileId);
        const keys = blockKeys(view.blocks);
        const done: { blockId: string; transformId: string }[] = [];
        const manual: { blockId: string; transformId: string }[] = [];
        const held: { blockId: string; transformId: string }[] = [];
        view.blocks.forEach((block, index) => {
          if (blockIds && !blockIds.includes(block.id)) return;
          for (const transform of view.transforms) {
            if (transform.retired || !transformIds.includes(transform.id)) continue;
            const found = block.transforms.find((candidate) => candidate.id === transform.id);
            const state = found?.state ?? "absent";
            // À jour, en attente ou en cours : rien à refaire. Sans rien à transformer : rien à demander.
            if (state === "done" || state === "pending" || state === "running" || demandOf(effective, transform, block).text === "") continue;
            // Corrigé à la main (périmé, ou resté en erreur après une relance) : un lot ne l'écrase jamais.
            if (found?.result?.manual) {
              manual.push({ blockId: block.id, transformId: transform.id });
              continue;
            }
            const where = target(transform.id);
            if (!where) continue;
            // Exceptée par la demande (une saisie y est en cours) : laissée telle quelle, et nommée.
            if (except?.some((item) => item.blockId === block.id && item.transformId === transform.id)) {
              held.push({ blockId: block.id, transformId: transform.id });
              continue;
            }
            run(`INSERT INTO block_transforms (document_id, block_id, block_key, transform_id, state, provider, model, requested_at)
                 VALUES (?, ?, ?, ?, 'pending', ?, ?, ?)
                 ON CONFLICT (document_id, block_key, transform_id) DO UPDATE SET
                   state = 'pending', block_id = excluded.block_id, provider = excluded.provider, model = excluded.model,
                   requested_at = excluded.requested_at, started_at = NULL, error_code = NULL, error_message = NULL, error_at = NULL, error_raw = NULL`,
              documentId, block.id, keys[index]!, transform.id, where.provider, where.model ?? null, now());
            done.push({ blockId: block.id, transformId: transform.id });
          }
        });
        return { queued: done, manual, ...(except && { held }) };
      });
      if (queued && queued.queued.length > 0) notify();
      return queued;
    },
    cancel(documentId, blockId, transformId) {
      const view = documentBlocks(documentId);
      const key = view && blockKeyOf(view, blockId);
      if (!key) return false;
      const row = get<{ id: number }>(
        `UPDATE block_transforms SET state = 'cancelled'
         WHERE document_id = ? AND block_key = ? AND transform_id = ? AND state IN ('pending', 'running') RETURNING id`,
        documentId, key, transformId);
      if (!row) return false;
      activeTransforms.get(row.id)?.controller.abort();
      return true;
    },
    deleteResult(documentId, blockId, transformId) {
      return transaction(() => {
        const view = documentBlocks(documentId);
        const key = view && blockKeyOf(view, blockId);
        const row = key ? get<{ id: number; state: string }>(
          "SELECT id, state FROM block_transforms WHERE document_id = ? AND block_key = ? AND transform_id = ?", documentId, key, transformId) : undefined;
        if (!row) return "missing";
        if (row.state === "pending" || row.state === "running") return "busy";
        run("DELETE FROM block_transforms WHERE id = ?", row.id);
        return "deleted";
      });
    },
    saveCorrection(documentId, blockId, transformId, outputs) {
      return transaction((): SaveCorrectionResult => {
        // Sous le verrou : la correction vaut pour le bloc et sa source tels qu'ils sont à cet instant.
        const view = documentBlocks(documentId);
        const block = view?.blocks.find((candidate) => candidate.id === blockId);
        const transform = view?.transforms.find((candidate) => candidate.id === transformId && !candidate.retired);
        const key = view && block && transform ? blockKeyOf(view, blockId) : undefined;
        if (!view || !block || !transform || key === undefined) return { outcome: "missing" };
        const row = get<{ id: number; state: string; result: string | null }>(
          "SELECT id, state, result FROM block_transforms WHERE document_id = ? AND block_key = ? AND transform_id = ?", documentId, key, transformId);
        if (!row || row.result === null) return { outcome: "no_result" };
        if (row.state === "pending" || row.state === "running") return { outcome: "busy" };
        const demand = demandOf(effectiveGlossary(view.profileId), transform, block);
        const checked = checkCorrection(outputs, Object.keys(demand.sources), transform, MAX_TITLE);
        if ("refusal" in checked) return { outcome: "invalid", ...checked.refusal };
        const main = mainOutput(transform);
        // Une relance restée en erreur ou annulée est close : c'est la correction qui parle.
        run(`UPDATE block_transforms SET manual = ?, manual_outputs = ?, manual_sha256 = ?, manual_at = ?, state = 'done',
               error_code = NULL, error_message = NULL, error_at = NULL, error_raw = NULL WHERE id = ?`,
          main === undefined ? checked.outputs.text ?? "" : checked.outputs[main] ?? "", main === undefined ? null : JSON.stringify(checked.outputs),
          demand.sha256, now(), row.id);
        return { outcome: "saved" };
      });
    },
    removeCorrection(documentId, blockId, transformId) {
      return transaction(() => {
        const view = documentBlocks(documentId);
        const key = view && blockKeyOf(view, blockId);
        const row = key ? get<{ id: number; state: string }>(
          "SELECT id, state FROM block_transforms WHERE document_id = ? AND block_key = ? AND transform_id = ? AND manual IS NOT NULL", documentId, key, transformId) : undefined;
        if (!row) return "missing";
        if (row.state === "pending" || row.state === "running") return "busy";
        run("UPDATE block_transforms SET manual = NULL, manual_outputs = NULL, manual_sha256 = NULL, manual_at = NULL WHERE id = ?", row.id);
        return "removed";
      });
    },
  };

  const hasPendingTransforms = () => get("SELECT 1 FROM block_transforms WHERE state = 'pending' LIMIT 1") !== undefined;
  const failTransform = (id: number, error: { code: string; message: string; raw?: string }) => void run(
    "UPDATE block_transforms SET state = 'error', error_code = ?, error_message = ?, error_at = ?, error_raw = ? WHERE id = ? AND state = 'running'",
    error.code, error.message, now(), error.raw?.slice(0, MAX_ERROR_RAW) ?? null, id);


  function claimTransform(): TransformTask | null {
    for (;;) {
      // Un essai de page qui attend passe avant, quel que soit l'appelant.
      if (!hasPendingTransforms() || isPaused() || hasPending()) return null;
      const row = get<TransformRow>(
        `UPDATE block_transforms SET state = 'running', started_at = ?
         WHERE id = (SELECT id FROM block_transforms WHERE state = 'pending' ORDER BY requested_at, id LIMIT 1) RETURNING *`, now());
      if (!row) return null;
      // Le bloc est recalculé maintenant : une relecture faite depuis la demande est prise en compte.
      // Il est retrouvé par son identité : un segment ajouté avant lui depuis ne détourne pas la demande.
      const view = documentBlocks(row.document_id);
      const block = view && row.block_key !== null ? view.blocks[blockKeys(view.blocks).indexOf(row.block_key)] : undefined;
      if (block && block.id !== row.block_id) run("UPDATE block_transforms SET block_id = ? WHERE id = ?", block.id, row.id);
      if (!view || !block || !view.transforms.some((transform) => transform.id === row.transform_id && !transform.retired)) {
        failTransform(row.id, { code: "block_missing", message: "Ce bloc ou cette transformation n'existe plus : les pages ou le profil ont changé depuis la demande." });
        continue;
      }
      const declared = view.transforms.find((transform) => transform.id === row.transform_id);
      const demand = demandOf(effectiveGlossary(view.profileId), declared, block);
      if (demand.text === "") {
        failTransform(row.id, { code: "empty_block", message: "Ce bloc n'a pas de texte à transformer." });
        continue;
      }
      return {
        id: row.id, documentId: row.document_id, blockId: block.id, transformId: row.transform_id,
        profileId: view.profileId, provider: row.provider, ...(row.model !== null && { model: row.model }),
        text: demand.text, sourceSha256: demand.sha256, uncertain: block.uncertain.length > 0,
        ...(declared?.outputs && { sources: demand.sources }),
        ...(demand.glossary.length > 0 && { glossary: demand.glossary }),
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
    const running = get<{ id: number; job_id: number; provider: string; model: string | null; started_at: string | null }>(
      "SELECT id, job_id, provider, model, started_at FROM attempts WHERE state = 'running' ORDER BY id LIMIT 1");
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
        ? { jobId: running.job_id, attemptId: running.id, provider: running.provider, ...(model !== undefined && { model }), startedAt: running.started_at ?? now() }
        : null,
      pending: get<{ pending: number }>("SELECT COUNT(*) AS pending FROM attempts WHERE state = 'pending'")!.pending,
      medianDurationMs: Object.fromEntries([...durations].map(([name, sorted]) => [name, median(sorted)])),
      ...(transforms && { transforms }),
      ...(publishing.queue.status() && { publications: publishing.queue.status() }),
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

  /**
   * Traductions à jour d'un profil que ce glossaire périmerait : celles dont l'empreinte demandée change.
   * Lecture seule : rien n'est écrit ni mis en file.
   */
  function glossaryImpact(profileId: string, after: readonly GlossaryEntry[]): GlossaryImpact {
    const impact = { stale: 0, corrected: 0, documents: 0 };
    const before = effectiveGlossary(profileId);
    for (const { id } of all<{ id: number }>("SELECT id FROM documents WHERE profile_id = ? ORDER BY id", profileId)) {
      const view = documentBlocks(id);
      let touched = false;
      for (const block of view?.blocks ?? []) {
        for (const shown of block.transforms) {
          const transform = view!.transforms.find((candidate) => candidate.id === shown.id);
          if (shown.state !== "done" || !transform || transform.retired || !transform.glossary) continue;
          if (demandOf(after, transform, block).sha256 === demandOf(before, transform, block).sha256) continue;
          impact.stale += 1;
          if (shown.result?.manual) impact.corrected += 1;
          touched = true;
        }
      }
      if (touched) impact.documents += 1;
    }
    return impact;
  }
  const glossary: GlossaryStore = {
    effective: localGlossary.effective,
    view: localGlossary.view,
    match: localGlossary.match,
    impact(profileId, change) {
      const plan = localGlossary.plan(profileId, change);
      return plan.ok ? { ok: true, impact: glossaryImpact(profileId, plan.effective) } : plan;
    },
    apply: (profileId, change) => transaction(() => {
      const plan = localGlossary.plan(profileId, change);
      if (!plan.ok) return plan;
      plan.write();
      return { ok: true };
    }),
  };

  const hasPending = () => get("SELECT 1 FROM attempts WHERE state = 'pending' LIMIT 1") !== undefined;

  const publishing = createPublicationStore({
    run, get, all, transaction, now, notify, fold, documentBlocks, isPaused,
    hasEarlierWork: () => hasPending() || hasPendingTransforms(),
  });

  const queue: Queue = {
    recover() {
      run("UPDATE attempts SET state = 'pending' WHERE state = 'running'");
      run("UPDATE block_transforms SET state = 'pending' WHERE state = 'running'");
      publishing.queue.recover();
    },
    hasPending: () => hasPending() || hasPendingTransforms() || publishing.queue.hasPending(),
    claimPublication: publishing.queue.claim,
    trackPublication: publishing.queue.track,
    releasePublication: publishing.queue.release,
    completePublication: publishing.queue.complete,
    failPublication: publishing.queue.fail,
    requeuePublication: publishing.queue.requeue,
    claimTransform,
    trackTransform: (id, controller, model) => void activeTransforms.set(id, { controller, model }),
    releaseTransform: (id) => void activeTransforms.delete(id),
    completeTransform(id, result) {
      run(`UPDATE block_transforms SET state = 'done', result = ?, result_sha256 = ?, result_provider = ?, result_model = ?,
             result_duration_ms = ?, result_at = ?, result_uncertain = ?, result_outputs = ?,
             manual = NULL, manual_outputs = NULL, manual_sha256 = NULL, manual_at = NULL,
             error_code = NULL, error_message = NULL, error_at = NULL, error_raw = NULL
           WHERE id = ? AND state = 'running'`,
        result.text, result.sourceSha256, result.provider, result.model, result.durationMs, now(), result.uncertain ? 1 : 0,
        result.outputs ? JSON.stringify(result.outputs) : null, id);
    },
    failTransform,
    requeueTransform: (id) => void run("UPDATE block_transforms SET state = 'pending' WHERE id = ? AND state = 'running'", id),
    claim() {
      // Lecture seule quand la file est vide : pas de verrou d'écriture à chaque interrogation.
      if (!hasPending() || isPaused()) return null;
      const claimed = get<{ id: number; job_id: number; provider: string; model: string | null }>(
        `UPDATE attempts SET state = 'running', tries = tries + 1, started_at = ?
         WHERE id = (SELECT id FROM attempts WHERE state = 'pending' ORDER BY id LIMIT 1)
         RETURNING id, job_id, provider, model`, now());
      if (!claimed) return null;
      const row = get<{
        document_id: number; page_index: number; sha256: string; mime: string; rotation: number; crop: string | null; profile_id: string;
      }>(
        `SELECT p.document_id, p.page_index, p.sha256, p.mime, p.rotation, p.crop, d.profile_id
         FROM jobs j JOIN pages p ON p.id = j.page_id JOIN documents d ON d.id = p.document_id
         WHERE j.id = ?`, claimed.job_id)!;
      // Page précédente : sa dernière relecture si elle a été relue, et la proposition de son essai retenu.
      const previous = get<{ data: string | null; raw: string | null; review: string | null }>(
        `SELECT e.data, e.raw, (SELECT r.data FROM reviews r WHERE r.job_id = j.id ORDER BY r.id DESC LIMIT 1) AS review
         FROM pages p JOIN jobs j ON j.page_id = p.id LEFT JOIN extractions e ON e.attempt_id = j.retained_attempt_id
         WHERE p.document_id = ? AND p.page_index = ?`, row.document_id, row.page_index - 1);
      const known = previous && (previous.data !== null || previous.review !== null) ? previous : undefined;
      const { prompt, trace } = pageContext(deps.profiles.get(row.profile_id), known && {
        data: known.data === null ? null : JSON.parse(known.data), raw: known.raw ?? "",
        ...(known.review !== null && { review: { data: JSON.parse(known.review) } }),
      });
      return {
        jobId: claimed.job_id, attemptId: claimed.id, sha256: row.sha256, mime: row.mime, profileId: row.profile_id,
        provider: claimed.provider, model: claimed.model ?? undefined,
        context: prompt, contextTrace: trace,
        preparation: toPreparation(row),
      };
    },
    readImage: (sha256) => readImage(imageDir, sha256),
    preparedImage: (sha256, preparation) => prepared(sha256, preparation, () => readImage(imageDir, sha256)),
    track: (attemptId, controller, model) => void active.set(attemptId, { controller, model }),
    isPaused,
    release: (attemptId) => void active.delete(attemptId),
    complete(attemptId, extraction) {
      transaction(() => {
        if (!move(attemptId, "done", "running")) return;
        run(
          `INSERT INTO extractions
             (attempt_id, data, raw, provider, model, profile_id, profile_version, duration_ms, created_at, rotation, crop,
              context)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          attemptId, JSON.stringify(extraction.data), extraction.raw, extraction.provider, extraction.model,
          extraction.profileId, extraction.profileVersion, extraction.durationMs, now(),
          extraction.preparation?.rotation ?? 0, cropColumn(extraction.preparation),
          extraction.context ? JSON.stringify({ data: extraction.context.data, tail: extraction.context.tail }) : null);
        // Une page relue garde l'essai terminé à partir duquel elle l'a été : l'utilisateur choisit.
        run(
          `UPDATE jobs SET retained_attempt_id = ?1
           WHERE id = (SELECT job_id FROM attempts WHERE id = ?1)
             AND NOT (EXISTS (SELECT 1 FROM reviews r WHERE r.job_id = jobs.id)
                      AND (SELECT state FROM attempts WHERE id = jobs.retained_attempt_id) = 'done')`, attemptId);
      });
    },
    fail(attemptId, error) {
      transaction(() => {
        if (!move(attemptId, "error", "running")) return;
        run("INSERT INTO job_errors (attempt_id, code, message, raw, at) VALUES (?, ?, ?, ?, ?)",
          attemptId, error.code, error.message, error.raw ?? null, now());
      });
    },
    requeue: (attemptId) => void move(attemptId, "pending", "running"),
    onQueued(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };

  adoptLegacyTransforms();

  return {
    queue,
    blocks: blockStore,
    glossary,
    publications: publishing.publications,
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
        `SELECT COUNT(*) AS total ${FROM_JOBS} ${where}`, ...params)!.total;
    },
    readPageImage,
    setPreparation,
    readPreparedImage,
    nextToReview,
    listDocuments,
    getDocument,
    deleteDocument,
    deleteDocuments,
    deletePage,
    sweepFiles,
    unknownFiles,
    findSubmission,
    lookupPages,
    queueStatus,
    setPaused,
    documentProgress(documentId) {
      const { done, total } = get<{ done: number; total: number }>(
        `SELECT COUNT(*) FILTER (WHERE a.state = 'done') AS done, COUNT(*) AS total ${FROM_JOBS} WHERE p.document_id = ?`, documentId)!;
      return { done, total };
    },
    createAttempts,
    documentJobIds,
    getAttempt,
    retainAttempt,
    deleteAttempt,
    cancelAttempt,
    retryAttempt,
    cancel(id) {
      // Tous les essais en attente ou en cours de la page.
      const cancelled = all<{ id: number }>(
        "UPDATE attempts SET state = 'cancelled' WHERE job_id = ? AND state IN ('pending', 'running') RETURNING id", id);
      for (const attempt of cancelled) active.get(attempt.id)?.controller.abort();
      return cancelled.length > 0;
    },
    retry(id) {
      // L'essai retenu.
      const retained = get<{ id: number }>("SELECT retained_attempt_id AS id FROM jobs WHERE id = ?", id);
      if (!retained || !move(retained.id, "pending", "error", "cancelled")) return false;
      notify();
      return true;
    },
    addReview(jobId, data, author) {
      if (!author.trim()) return { ok: false, errors: ["auteur requis"] };
      // La relecture part de l'essai retenu et se rattache à la page.
      const retained = get<{ id: number }>("SELECT retained_attempt_id AS id FROM jobs WHERE id = ?", jobId);
      const extraction = retained && extractionOf(retained.id);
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
