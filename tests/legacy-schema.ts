// Schémas d'avant, pour les essais de migration.

// Schéma de la version 5, tel que le service le laissait avant les essais multiples.
export const SCHEMA_V5 = `
CREATE TABLE documents (id INTEGER PRIMARY KEY, profile_id TEXT NOT NULL, profile_version TEXT NOT NULL,
  provider TEXT NOT NULL, model TEXT, author TEXT NOT NULL, created_at TEXT NOT NULL, name TEXT, reference TEXT);
CREATE TABLE pages (id INTEGER PRIMARY KEY, document_id INTEGER NOT NULL REFERENCES documents(id),
  page_index INTEGER NOT NULL, name TEXT NOT NULL, sha256 TEXT NOT NULL, mime TEXT NOT NULL, source_url TEXT,
  rotation INTEGER NOT NULL DEFAULT 0, crop TEXT, UNIQUE (document_id, page_index));
CREATE INDEX pages_sha256 ON pages (sha256);
CREATE TABLE jobs (id INTEGER PRIMARY KEY, page_id INTEGER NOT NULL UNIQUE REFERENCES pages(id),
  state TEXT NOT NULL CHECK (state IN ('pending', 'running', 'done', 'error', 'cancelled')),
  attempts INTEGER NOT NULL DEFAULT 0, created_at TEXT, started_at TEXT);
CREATE INDEX jobs_state ON jobs (state, id);
CREATE TABLE job_errors (id INTEGER PRIMARY KEY, job_id INTEGER NOT NULL REFERENCES jobs(id),
  code TEXT NOT NULL, message TEXT NOT NULL, raw TEXT, at TEXT NOT NULL);
CREATE INDEX job_errors_job ON job_errors (job_id);
CREATE TABLE extractions (job_id INTEGER PRIMARY KEY REFERENCES jobs(id), data TEXT NOT NULL, raw TEXT NOT NULL,
  provider TEXT NOT NULL, model TEXT NOT NULL, profile_id TEXT NOT NULL, profile_version TEXT NOT NULL,
  duration_ms INTEGER NOT NULL, created_at TEXT NOT NULL, rotation INTEGER NOT NULL DEFAULT 0, crop TEXT, context TEXT);
CREATE TRIGGER extractions_no_update BEFORE UPDATE ON extractions
  BEGIN SELECT RAISE(ABORT, 'proposition immuable'); END;
CREATE TABLE reviews (id INTEGER PRIMARY KEY, job_id INTEGER NOT NULL REFERENCES extractions(job_id),
  data TEXT NOT NULL, author TEXT NOT NULL, created_at TEXT NOT NULL);
CREATE INDEX reviews_job ON reviews (job_id);
CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE provider_keys (provider TEXT PRIMARY KEY, sealed TEXT NOT NULL, updated_at TEXT NOT NULL);
CREATE TABLE presets (id INTEGER PRIMARY KEY, name TEXT NOT NULL, name_key TEXT NOT NULL UNIQUE, provider TEXT NOT NULL,
  model TEXT, reader TEXT, with_image INTEGER NOT NULL DEFAULT 0, updated_at TEXT NOT NULL);
CREATE TABLE deletions (job_id INTEGER PRIMARY KEY);
CREATE TRIGGER extractions_no_delete BEFORE DELETE ON extractions
  WHEN NOT EXISTS (SELECT 1 FROM deletions WHERE job_id = OLD.job_id)
  BEGIN SELECT RAISE(ABORT, 'proposition immuable'); END;
PRAGMA user_version = 5;
`;

/** Table des transformations de blocs telle qu'une base d'essai a pu la recevoir avant les essais multiples. */
export const BLOCK_TRANSFORMS_BEFORE_ATTEMPTS = `
CREATE TABLE block_transforms (id INTEGER PRIMARY KEY, document_id INTEGER NOT NULL REFERENCES documents(id),
  block_id TEXT NOT NULL, transform_id TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('pending', 'running', 'done', 'error', 'cancelled')),
  provider TEXT NOT NULL, model TEXT, requested_at TEXT NOT NULL, started_at TEXT,
  error_code TEXT, error_message TEXT, error_at TEXT,
  result TEXT, result_sha256 TEXT, result_provider TEXT, result_model TEXT, result_duration_ms INTEGER, result_at TEXT,
  result_uncertain INTEGER NOT NULL DEFAULT 0, UNIQUE (document_id, block_id, transform_id));
CREATE INDEX block_transforms_state ON block_transforms (state, requested_at, id);
`;
