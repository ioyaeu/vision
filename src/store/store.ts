// Base SQLite et stockage des images. Seul accès aux données par node:sqlite
// (api/lock.ts s'en sert aussi, pour le verrou du service).
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { validateData } from "../profiles/index.ts";
import type { Extraction, Job, JobState, JobSummary, NewDocument, Profile, Store } from "../types.ts";
import { createDataDir } from "./data-dir.ts";
import { diffData, type FieldDiff } from "./diff.ts";
import { readImage, saveImage } from "./images.ts";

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

const SELECT_JOBS = `
SELECT j.id, j.state, j.attempts, p.document_id, p.page_index, p.name, p.sha256, d.author
FROM jobs j JOIN pages p ON p.id = j.page_id JOIN documents d ON d.id = p.document_id`;

interface JobRow {
  id: number; state: JobState; attempts: number; document_id: number; page_index: number;
  name: string; sha256: string; author: string;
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
  previous?: unknown; // données extraites de la page précédente du document
}

// Opérations réservées au traitement de la file (voir runner.ts).
export interface Queue {
  recover(): void;
  hasPending(): boolean;
  claim(): Task | null;
  readImage(sha256: string): Buffer;
  track(jobId: number, controller: AbortController): void; // pour que cancel() interrompe l'appel
  release(jobId: number): void;
  // Sans effet si le travail n'est plus « en cours » (annulé entre-temps).
  complete(jobId: number, extraction: Omit<Extraction, "createdAt">): void;
  fail(jobId: number, error: { code: string; message: string; raw?: string }): void;
  requeue(jobId: number): void;
  onQueued(listener: () => void): () => void;
}

export type LocalStore = Store & {
  queue: Queue;
  diff(jobId: number): FieldDiff[] | null; // proposition contre dernière relecture
};

export function openStore(dataDir: string, deps: { profiles: Map<string, Profile> }): LocalStore {
  createDataDir(dataDir);
  const imageDir = join(dataDir, "store");
  const db = new DatabaseSync(join(dataDir, "vision.sqlite"));
  db.exec("PRAGMA busy_timeout = 5000");
  enableWal(db);
  db.exec("PRAGMA foreign_keys = ON");
  db.exec(SCHEMA);

  const active = new Map<number, AbortController>();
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

  // Change l'état d'un travail seulement s'il est dans l'un des états attendus.
  const move = (jobId: number, to: JobState, ...from: JobState[]): boolean =>
    run(`UPDATE jobs SET state = ? WHERE id = ? AND state IN (${from.map(() => "?")})`, to, jobId, ...from)
      .changes > 0;

  function extractionOf(jobId: number): Extraction | undefined {
    const row = get<Record<string, string> & { duration_ms: number }>(
      "SELECT * FROM extractions WHERE job_id = ?", jobId);
    return row && {
      data: JSON.parse(row.data!), raw: row.raw!, provider: row.provider!, model: row.model!,
      profileId: row.profile_id!, profileVersion: row.profile_version!,
      durationMs: row.duration_ms, createdAt: row.created_at!,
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
      ...(duplicate !== null && { duplicateOf: duplicate }),
    };
  }

  function toSummary(row: JobRow): JobSummary {
    const errors = all<{ code: string; message: string; at: string }>(
      "SELECT code, message, at FROM job_errors WHERE job_id = ? ORDER BY id", row.id);
    return { ...baseOf(row), errors: errors.map((error) => ({ ...error })) };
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

  function submit(document: NewDocument) {
    if (!deps.profiles.has(document.profileId)) throw new Error(`profil inconnu : ${document.profileId}`);
    if (!document.author.trim()) throw new Error("auteur requis");
    if (document.pages.length === 0) throw new Error("un document doit contenir au moins une page");

    // Les images d'abord : une page enregistrée a toujours son fichier. Chaque contenu est lu une fois
    // puis relâché, pour qu'un gros dossier ne tienne pas tout entier en mémoire.
    const pages = document.pages.map((page) => ({
      name: page.name, mime: page.mime, sourceUrl: page.sourceUrl, sha256: saveImage(imageDir, page.bytes),
    }));
    const submitted = transaction(() => {
      const documentId = insert(
        `INSERT INTO documents (profile_id, profile_version, provider, model, author, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
        document.profileId, document.profileVersion, document.provider, document.model ?? null,
        document.author, now());
      const jobIds = pages.map((page, index) => {
        const pageId = insert(
          `INSERT INTO pages (document_id, page_index, name, sha256, mime, source_url) VALUES (?, ?, ?, ?, ?, ?)`,
          documentId, index, page.name, page.sha256, page.mime, page.sourceUrl ?? null);
        return insert("INSERT INTO jobs (page_id, state) VALUES (?, 'pending')", pageId);
      });
      return { documentId, jobIds };
    });
    notify();
    return submitted;
  }

  const hasPending = () => get("SELECT 1 FROM jobs WHERE state = 'pending' LIMIT 1") !== undefined;

  const queue: Queue = {
    recover: () => void run("UPDATE jobs SET state = 'pending' WHERE state = 'running'"),
    hasPending,
    claim() {
      // Lecture seule quand la file est vide : pas de verrou d'écriture à chaque interrogation.
      if (!hasPending()) return null;
      const claimed = get<{ id: number }>(
        `UPDATE jobs SET state = 'running', attempts = attempts + 1
         WHERE id = (SELECT id FROM jobs WHERE state = 'pending' ORDER BY id LIMIT 1) RETURNING id`);
      if (!claimed) return null;
      const row = get<{
        document_id: number; page_index: number; sha256: string; mime: string;
        profile_id: string; provider: string; model: string | null;
      }>(
        `SELECT p.document_id, p.page_index, p.sha256, p.mime, d.profile_id, d.provider, d.model
         FROM jobs j JOIN pages p ON p.id = j.page_id JOIN documents d ON d.id = p.document_id
         WHERE j.id = ?`, claimed.id)!;
      const previous = get<{ data: string }>(
        `SELECT e.data FROM pages p JOIN jobs j ON j.page_id = p.id JOIN extractions e ON e.job_id = j.id
         WHERE p.document_id = ? AND p.page_index = ?`, row.document_id, row.page_index - 1);
      return {
        jobId: claimed.id, sha256: row.sha256, mime: row.mime, profileId: row.profile_id,
        provider: row.provider, model: row.model ?? undefined,
        previous: previous && JSON.parse(previous.data),
      };
    },
    readImage: (sha256) => readImage(imageDir, sha256),
    track: (jobId, controller) => void active.set(jobId, controller),
    release: (jobId) => void active.delete(jobId),
    complete(jobId, extraction) {
      transaction(() => {
        if (!move(jobId, "done", "running")) return;
        run(
          `INSERT INTO extractions
             (job_id, data, raw, provider, model, profile_id, profile_version, duration_ms, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          jobId, JSON.stringify(extraction.data), extraction.raw, extraction.provider, extraction.model,
          extraction.profileId, extraction.profileVersion, extraction.durationMs, now());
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
    submit,
    getJob,
    listJobs: (state, { limit = -1, offset = 0 } = {}) =>
      all<JobRow>(
        // LIMIT -1 : pas de limite.
        `${SELECT_JOBS} ${state ? "WHERE j.state = ?" : ""} ORDER BY j.id LIMIT ? OFFSET ?`,
        ...(state ? [state] : []), limit, offset,
      ).map(toSummary),
    documentProgress(documentId) {
      const { done, total } = get<{ done: number; total: number }>(
        `SELECT COUNT(*) FILTER (WHERE j.state = 'done') AS done, COUNT(*) AS total
         FROM pages p JOIN jobs j ON j.page_id = p.id WHERE p.document_id = ?`, documentId)!;
      return { done, total };
    },
    cancel(id) {
      if (!move(id, "cancelled", "pending", "running")) return false;
      active.get(id)?.abort();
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
