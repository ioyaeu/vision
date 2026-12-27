// Destinations, articles connus et demandes de publication : tables des versions 9 et 10 et leurs accès.
// La base ne voit jamais un jeton en clair : seul son chiffré y est écrit (voir secrets/vault.ts).
import { blockKeys } from "../assembly/index.ts";
import { isObject } from "../shared/guards.ts";
import type {
  IntentBaseline, DestinationResult, DestinationSite, DestinationStore, DocumentBlocks, JobState, NewDestination, Publication, PublicationStore, PublishConfirm,
  PublishIntent, PublishJob, PublishOutcome, QueueStatus, StoredDestination,
} from "../types.ts";

// Version 9. « destinations » : AUTOINCREMENT, pour qu'un identifiant supprimé ne soit jamais réattribué.
// « publications » : un article distant par (document, identité de bloc, langue). « publish_jobs » : la
// dernière demande de publication de chaque bloc, traitée par la file après les pages et les transformations.
export const PUBLICATION_TABLES = `
CREATE TABLE IF NOT EXISTS destinations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  name_key TEXT NOT NULL UNIQUE,
  base_url TEXT NOT NULL,
  account TEXT NOT NULL,
  sites TEXT NOT NULL,
  token_sealed TEXT,
  token_updated_at TEXT,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS publications (
  id INTEGER PRIMARY KEY,
  document_id INTEGER NOT NULL REFERENCES documents(id),
  block_key TEXT NOT NULL,
  block_id TEXT NOT NULL,
  language TEXT NOT NULL,
  destination_id INTEGER NOT NULL,
  site_path TEXT NOT NULL,
  blog_id INTEGER NOT NULL,
  post_id INTEGER NOT NULL,
  link TEXT,
  remote_status TEXT,
  remote_modified TEXT,
  seen_modified TEXT,
  sent_sha256 TEXT,
  sent_at TEXT,
  attached INTEGER NOT NULL DEFAULT 0,
  provisional INTEGER NOT NULL DEFAULT 0,
  linked INTEGER,
  UNIQUE (document_id, block_key, language)
);
CREATE INDEX IF NOT EXISTS publications_destination ON publications (destination_id);
CREATE TABLE IF NOT EXISTS publish_jobs (
  id INTEGER PRIMARY KEY,
  document_id INTEGER NOT NULL REFERENCES documents(id),
  block_key TEXT NOT NULL,
  block_id TEXT NOT NULL,
  destination_id INTEGER NOT NULL,
  languages TEXT NOT NULL,
  confirm TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('pending', 'running', 'done', 'error', 'cancelled')),
  requested_at TEXT NOT NULL,
  started_at TEXT,
  finished_at TEXT,
  error_code TEXT,
  error_message TEXT,
  error_at TEXT,
  outcomes TEXT,
  UNIQUE (document_id, block_key)
);
CREATE INDEX IF NOT EXISTS publish_jobs_state ON publish_jobs (state, requested_at, id);
`;

// Version 10. « publish_intents » : une liaison demandée au module de langues et pas encore aboutie, écrite
// avant l'appel. Ajoutée « si absente » : une base de version 9 garde ses destinations et ses liens.
// « publications.site_verified » (ajoutée par la migration, voir store.ts) : une liaison aboutie a prouvé
// que l'identifiant de site de ce lien correspond à son chemin ; un lien d'avant la version 10 ne le prouve pas.
// « publish_intents.baseline » (version 14, ajoutée par la migration) : relevé du site visé pris avant l'appel,
// en JSON ; nul pour une intention d'avant.
export const INTENT_TABLES = `
CREATE TABLE IF NOT EXISTS publish_intents (
  id INTEGER PRIMARY KEY,
  document_id INTEGER NOT NULL REFERENCES documents(id),
  block_key TEXT NOT NULL,
  language TEXT NOT NULL,
  destination_id INTEGER NOT NULL,
  source_post_id INTEGER NOT NULL,
  started_at TEXT NOT NULL,
  UNIQUE (document_id, block_key, language)
);
`;

/** Origine d'une adresse (schéma, hôte, port) ; l'adresse elle-même si elle ne se lit pas : toute différence compte alors. */
function originOf(address: string): string {
  try {
    return new URL(address).origin;
  } catch {
    return address;
  }
}

/** Publication prise dans la file : le bloc est retrouvé par son identité au moment du traitement. */
export interface PublishTask {
  id: number;
  documentId: number;
  blockId: string;
  blockKey: string;
  destinationId: number;
  languages: string[];
  confirm: PublishConfirm;
}

/** Opérations de la file réservées au traitement (voir runner.ts). */
export interface PublicationQueue {
  recover(): void;
  hasPending(): boolean;
  /** Demande en attente la plus ancienne ; null s'il n'y en a pas, si la file est en pause, ou si une page ou une transformation attend. */
  claim(): PublishTask | null;
  track(id: number, controller: AbortController): void;
  release(id: number): void;
  // Sans effet si la demande n'est plus « en cours » (annulée entre-temps).
  complete(id: number, outcomes: PublishOutcome[]): void;
  fail(id: number, error: { code: string; message: string }): void;
  requeue(id: number): void;
  status(): QueueStatus["publications"];
  /** Efface ce qui tient à un document ; rend les demandes qui étaient en cours, à interrompre après la transaction. */
  eraseDocument(documentId: number): number[];
  /** Page supprimée : les demandes du document sont annulées, les liens des blocs que la page ouvrait sont effacés. */
  pageDeleted(documentId: number, jobId: number): number[];
  abort(ids: number[]): void;
}

type Param = string | number | null;
export interface PublicationContext {
  run(sql: string, ...params: Param[]): { changes: number | bigint; lastInsertRowid: number | bigint };
  get<T>(sql: string, ...params: Param[]): T | undefined;
  all<T>(sql: string, ...params: Param[]): T[];
  transaction<T>(work: () => T): T;
  now(): string;
  notify(): void;
  fold(text: unknown): string;
  documentBlocks(documentId: number): DocumentBlocks | null;
  isPaused(): boolean;
  /** Une page ou une transformation attend : elle passe avant toute publication. */
  hasEarlierWork(): boolean;
}

interface DestinationRow {
  id: number; name: string; base_url: string; account: string; sites: string; token_sealed: string | null; token_updated_at: string | null; updated_at: string;
}
interface PublicationRow {
  id: number; document_id: number; block_key: string; block_id: string; language: string; destination_id: number; site_path: string; blog_id: number; post_id: number;
  link: string | null; remote_status: string | null; remote_date: string | null; sent_date: string | null; sent_date_at: string | null; remote_modified: string | null; seen_modified: string | null; sent_sha256: string | null; sent_at: string | null;
  attached: number; provisional: number; linked: number | null; site_verified: number;
}
interface JobRow {
  id: number; document_id: number; block_key: string; block_id: string; destination_id: number; languages: string; confirm: string; state: JobState;
  requested_at: string; started_at: string | null; finished_at: string | null; error_code: string | null; error_message: string | null; error_at: string | null; outcomes: string | null;
}

/** JSON lu de la base ; une valeur abîmée à la main vaut la valeur de repli. */
function parse<T>(text: string | null, fallback: T): T {
  try {
    return text === null ? fallback : JSON.parse(text) as T;
  } catch {
    return fallback;
  }
}

export function createPublicationStore(ctx: PublicationContext): { publications: PublicationStore; queue: PublicationQueue } {
  const { run, get, all, transaction, now } = ctx;
  const active = new Map<number, AbortController>();

  const toDestination = (row: DestinationRow): StoredDestination => ({
    id: row.id, name: row.name, baseUrl: row.base_url, account: row.account, sites: parse<Record<string, DestinationSite>>(row.sites, {}),
    token: row.token_sealed !== null ? { sealed: row.token_sealed, updatedAt: row.token_updated_at ?? row.updated_at } : null,
    updatedAt: row.updated_at,
  });
  const destinationRow = (id: number) => get<DestinationRow>("SELECT * FROM destinations WHERE id = ?", id);
  // La contrainte d'unicité porte sur le nom sans casse : son refus (code SQLite 19) est un nom déjà pris.
  function writeDestination(write: () => { id: number; tokenCleared: boolean } | null): DestinationResult {
    try {
      const written = write();
      const row = written === null ? undefined : destinationRow(written.id);
      return row ? { ok: true, destination: toDestination(row), tokenCleared: written!.tokenCleared } : { ok: false, reason: "missing" };
    } catch (error) {
      if (((error as { errcode?: number }).errcode ?? 0) % 256 === 19) return { ok: false, reason: "name_taken" };
      throw error;
    }
  }
  const columns = (destination: NewDestination): Param[] =>
    [destination.name, ctx.fold(destination.name), destination.baseUrl, destination.account, JSON.stringify(destination.sites), now()];

  /** Liens et intentions de liaison d'une destination ; à appeler dans une transaction. Rend le nombre de liens effacés. */
  function forgetLinks(destinationId: number): number {
    run("DELETE FROM publish_intents WHERE destination_id = ?", destinationId);
    return Number(run("DELETE FROM publications WHERE destination_id = ?", destinationId).changes);
  }

  const destinations: DestinationStore = {
    list: () => all<DestinationRow>("SELECT * FROM destinations ORDER BY name_key, id").map(toDestination),
    get(id) {
      const row = destinationRow(id);
      return row ? toDestination(row) : null;
    },
    create: (destination) => writeDestination(() => ({ tokenCleared: false, id: Number(run(
      "INSERT INTO destinations (name, name_key, base_url, account, sites, updated_at) VALUES (?, ?, ?, ?, ?, ?)", ...columns(destination)).lastInsertRowid) })),
    // Sous le verrou : l'adresse et le compte d'avant sont comparés à ceux qu'on écrit, et le jeton est effacé
    // dans la même transaction si l'origine ou le compte changent. Il ne part jamais vers un hôte pour lequel il n'a pas été saisi.
    // L'oubli des liens, s'il est demandé, est dans cette même transaction : un nom déjà pris l'annule aussi.
    update: (id, destination, options = {}) => writeDestination(() => transaction(() => {
      const before = destinationRow(id);
      if (!before) return null;
      if (options.forgetPublications) forgetLinks(id);
      const moved = originOf(before.base_url) !== originOf(destination.baseUrl) || before.account !== destination.account;
      run(`UPDATE destinations SET name = ?, name_key = ?, base_url = ?, account = ?, sites = ?, updated_at = ?${moved ? ", token_sealed = NULL, token_updated_at = NULL" : ""} WHERE id = ?`,
        ...columns(destination), id);
      return { id, tokenCleared: moved && before.token_sealed !== null };
    })),
    delete: (id, options = {}) => transaction(() => {
      if (options.forgetPublications) forgetLinks(id);
      run("DELETE FROM publish_intents WHERE destination_id = ?", id);
      return Number(run("DELETE FROM destinations WHERE id = ?", id).changes) > 0;
    }),
    setToken(id, sealed) {
      const updatedAt = now();
      return Number(run("UPDATE destinations SET token_sealed = ?, token_updated_at = ? WHERE id = ?", sealed, updatedAt, id).changes) > 0 ? { updatedAt } : null;
    },
    deleteToken: (id) => Number(run("UPDATE destinations SET token_sealed = NULL, token_updated_at = NULL WHERE id = ? AND token_sealed IS NOT NULL", id).changes) > 0,
  };

  const toRecord = (row: PublicationRow): Publication => ({
    id: row.id, documentId: row.document_id, blockKey: row.block_key, blockId: row.block_id, language: row.language, destinationId: row.destination_id,
    sitePath: row.site_path, blogId: row.blog_id, postId: row.post_id,
    ...(row.link !== null && { link: row.link }),
    ...(row.remote_status !== null && { remoteStatus: row.remote_status }),
    ...(row.remote_date !== null && { remoteDate: row.remote_date }),
    ...(row.sent_date !== null && { sentDate: row.sent_date }),
    ...(row.sent_date_at !== null && { sentDateAt: row.sent_date_at }),
    ...(row.remote_modified !== null && { remoteModified: row.remote_modified }),
    ...(row.seen_modified !== null && { seenModified: row.seen_modified }),
    ...(row.sent_sha256 !== null && { sentSha256: row.sent_sha256 }),
    ...(row.sent_at !== null && { sentAt: row.sent_at }),
    attached: row.attached === 1, provisional: row.provisional === 1, linked: row.linked === null ? null : row.linked === 1,
    ...(row.site_verified === 1 && { siteVerified: true }),
  });

  const toJob = (row: JobRow): PublishJob => {
    const outcomes = parse<PublishOutcome[] | null>(row.outcomes, null);
    return {
      id: row.id, documentId: row.document_id, blockKey: row.block_key, blockId: row.block_id, destinationId: row.destination_id,
      languages: parse<string[]>(row.languages, []), confirm: parse<PublishConfirm>(row.confirm, {}), state: row.state, requestedAt: row.requested_at,
      ...(row.finished_at !== null && { finishedAt: row.finished_at }),
      ...(row.state === "error" && { error: { code: row.error_code ?? "internal", message: row.error_message ?? "", at: row.error_at ?? "" } }),
      ...(row.state === "done" && outcomes && { outcomes }),
    };
  };

  /** Identité du bloc désigné par son identifiant, parmi les blocs du document tels qu'ils sont à l'instant. */
  function keyOf(documentId: number, blockId: string): string | undefined {
    const view = ctx.documentBlocks(documentId);
    const index = view ? view.blocks.findIndex((block) => block.id === blockId) : -1;
    return index === -1 ? undefined : blockKeys(view!.blocks)[index];
  }

  const hasPending = () => get("SELECT 1 FROM publish_jobs WHERE state = 'pending' LIMIT 1") !== undefined;
  const fail = (id: number, error: { code: string; message: string }) => void run(
    "UPDATE publish_jobs SET state = 'error', error_code = ?, error_message = ?, error_at = ?, finished_at = ? WHERE id = ? AND state = 'running'",
    error.code, error.message, now(), now(), id);

  interface IntentRow { document_id: number; block_key: string; language: string; destination_id: number; source_post_id: number; started_at: string; baseline: string | null }
  const isId = (value: unknown): value is number => typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
  /** Relevé gardé avec l'intention ; une valeur qui n'en a pas la forme ne vaut pas relevé. */
  function toBaseline(text: string | null): IntentBaseline | undefined {
    if (text === null) return undefined;
    let value: unknown;
    try {
      value = JSON.parse(text);
    } catch {
      return undefined;
    }
    if (!isObject(value)) return undefined;
    if (isId(value.maxPostId)) return { maxPostId: value.maxPostId };
    return Array.isArray(value.draftIds) && value.draftIds.every(isId) ? { draftIds: value.draftIds } : undefined;
  }
  const intentRow = (documentId: number, blockKey: string, language: string) =>
    get<IntentRow>("SELECT * FROM publish_intents WHERE document_id = ? AND block_key = ? AND language = ?", documentId, blockKey, language);
  const toIntent = (row: IntentRow): PublishIntent => ({
    documentId: row.document_id, blockKey: row.block_key, language: row.language, destinationId: row.destination_id, sourcePostId: row.source_post_id, startedAt: row.started_at,
    ...(toBaseline(row.baseline) !== undefined && { baseline: toBaseline(row.baseline)! }),
  });
  const clearIntent = (documentId: number, blockKey: string, language: string) =>
    void run("DELETE FROM publish_intents WHERE document_id = ? AND block_key = ? AND language = ?", documentId, blockKey, language);

  const publications: PublicationStore = {
    destinations,
    records: (documentId) => all<PublicationRow>("SELECT * FROM publications WHERE document_id = ? ORDER BY id", documentId).map(toRecord),
    attach: (record) => transaction(() => {
      // Sous le verrou : une demande mise en file pendant la lecture de l'article sur le site est vue ici.
      const job = get<{ state: string }>("SELECT state FROM publish_jobs WHERE document_id = ? AND block_key = ?", record.documentId, record.blockKey);
      if (job?.state === "pending" || job?.state === "running") return "busy";
      if (get("SELECT 1 FROM publications WHERE document_id = ? AND block_key = ? AND language = ?", record.documentId, record.blockKey, record.language)) return "exists";
      publications.saveRecord(record);
      return "saved";
    }),
    saveRecord(record) {
      run(`INSERT INTO publications (document_id, block_key, block_id, language, destination_id, site_path, blog_id, post_id, link, remote_status,
             remote_date, sent_date, sent_date_at, remote_modified, seen_modified, sent_sha256, sent_at, attached, provisional, linked, site_verified)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT (document_id, block_key, language) DO UPDATE SET
             block_id = excluded.block_id, destination_id = excluded.destination_id, site_path = excluded.site_path, blog_id = excluded.blog_id,
             post_id = excluded.post_id, link = excluded.link, remote_status = excluded.remote_status, remote_date = excluded.remote_date,
             sent_date = excluded.sent_date, sent_date_at = excluded.sent_date_at, remote_modified = excluded.remote_modified, seen_modified = excluded.seen_modified,
             sent_sha256 = excluded.sent_sha256, sent_at = excluded.sent_at, attached = excluded.attached, provisional = excluded.provisional, linked = excluded.linked,
             site_verified = excluded.site_verified`,
        record.documentId, record.blockKey, record.blockId, record.language, record.destinationId, record.sitePath, record.blogId, record.postId,
        record.link ?? null, record.remoteStatus ?? null, record.remoteDate ?? null, record.sentDate ?? null, record.sentDateAt ?? null, record.remoteModified ?? null, record.seenModified ?? null, record.sentSha256 ?? null, record.sentAt ?? null,
        record.attached ? 1 : 0, record.provisional ? 1 : 0, record.linked === null ? null : record.linked ? 1 : 0, record.siteVerified ? 1 : 0);
    },
    linkOf(destinationId, sitePath, postId) {
      const row = get<{ document_id: number; block_id: string; language: string }>(
        "SELECT document_id, block_id, language FROM publications WHERE destination_id = ? AND site_path = ? AND post_id = ? ORDER BY id LIMIT 1", destinationId, sitePath, postId);
      return row ? { documentId: row.document_id, blockId: row.block_id, language: row.language } : null;
    },
    verifiedSites: (destinationId) => all<{ site_path: string; blog_id: number }>(
      "SELECT DISTINCT site_path, blog_id FROM publications WHERE destination_id = ? AND site_verified = 1 AND provisional = 0", destinationId)
      .map((row) => ({ sitePath: row.site_path, blogId: row.blog_id })),
    forget: (documentId, blockKey, language) => transaction(() => {
      clearIntent(documentId, blockKey, language);
      return Number(run("DELETE FROM publications WHERE document_id = ? AND block_key = ? AND language = ?", documentId, blockKey, language).changes) > 0;
    }),
    forgetRecord: (documentId, id) => transaction(() => {
      const row = get<{ block_key: string; language: string }>("DELETE FROM publications WHERE id = ? AND document_id = ? RETURNING block_key, language", id, documentId);
      if (row) clearIntent(documentId, row.block_key, row.language);
      return row !== undefined;
    }),
    intent(documentId, blockKey, language) {
      const row = intentRow(documentId, blockKey, language);
      return row ? toIntent(row) : null;
    },
    saveIntent: (intent) => transaction(() => {
      const known = intentRow(intent.documentId, intent.blockKey, intent.language);
      if (known && known.destination_id === intent.destinationId && known.source_post_id === intent.sourcePostId) return toIntent(known);
      run(`INSERT INTO publish_intents (document_id, block_key, language, destination_id, source_post_id, started_at, baseline) VALUES (?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT (document_id, block_key, language) DO UPDATE SET
             destination_id = excluded.destination_id, source_post_id = excluded.source_post_id, started_at = excluded.started_at, baseline = excluded.baseline`,
        intent.documentId, intent.blockKey, intent.language, intent.destinationId, intent.sourcePostId, now(), intent.baseline === undefined ? null : JSON.stringify(intent.baseline));
      return toIntent(intentRow(intent.documentId, intent.blockKey, intent.language)!);
    }),
    clearIntent,
    countForDestination: (destinationId) => get<{ n: number }>("SELECT COUNT(*) AS n FROM publications WHERE destination_id = ?", destinationId)!.n,
    forgetDestination: (destinationId) => transaction(() => forgetLinks(destinationId)),
    jobs: (documentId) => all<JobRow>("SELECT * FROM publish_jobs WHERE document_id = ? ORDER BY id", documentId).map(toJob),
    request(documentId, blockId, request) {
      const queued = transaction(() => {
        // Sous le verrou : l'identité est celle du bloc tel qu'il est à l'instant de la demande.
        const key = keyOf(documentId, blockId);
        if (key === undefined) return null;
        const row = get<{ state: string }>("SELECT state FROM publish_jobs WHERE document_id = ? AND block_key = ?", documentId, key);
        if (row?.state === "pending" || row?.state === "running") return false;
        run(`INSERT INTO publish_jobs (document_id, block_key, block_id, destination_id, languages, confirm, state, requested_at)
             VALUES (?, ?, ?, ?, ?, ?, 'pending', ?)
             ON CONFLICT (document_id, block_key) DO UPDATE SET
               block_id = excluded.block_id, destination_id = excluded.destination_id, languages = excluded.languages, confirm = excluded.confirm,
               state = 'pending', requested_at = excluded.requested_at, started_at = NULL, finished_at = NULL,
               error_code = NULL, error_message = NULL, error_at = NULL, outcomes = NULL`,
          documentId, key, blockId, request.destinationId, JSON.stringify(request.languages), JSON.stringify(request.confirm), now());
        return true;
      });
      if (queued === null) return "missing";
      if (queued) ctx.notify();
      return queued ? "queued" : "busy";
    },
    cancel(documentId, blockId) {
      const key = keyOf(documentId, blockId);
      if (!key) return false;
      const row = get<{ id: number }>(
        `UPDATE publish_jobs SET state = 'cancelled', finished_at = ? WHERE document_id = ? AND block_key = ? AND state IN ('pending', 'running') RETURNING id`,
        now(), documentId, key);
      if (!row) return false;
      active.get(row.id)?.abort();
      return true;
    },
    reviewedJobs: (documentId) => new Set(all<{ id: number }>(
      `SELECT j.id FROM pages p JOIN jobs j ON j.page_id = p.id
       WHERE p.document_id = ? AND EXISTS (SELECT 1 FROM reviews r WHERE r.job_id = j.id) ORDER BY p.page_index`, documentId).map((row) => row.id)),
    publishedBlocks: (documentId) =>
      get<{ n: number }>("SELECT COUNT(DISTINCT block_key) AS n FROM publications WHERE document_id = ? AND provisional = 0", documentId)!.n,
  };

  const queue: PublicationQueue = {
    recover: () => void run("UPDATE publish_jobs SET state = 'pending' WHERE state = 'running'"),
    hasPending,
    claim() {
      for (;;) {
        if (!hasPending() || ctx.isPaused() || ctx.hasEarlierWork()) return null;
        const row = get<JobRow>(
          `UPDATE publish_jobs SET state = 'running', started_at = ?
           WHERE id = (SELECT id FROM publish_jobs WHERE state = 'pending' ORDER BY requested_at, id LIMIT 1) RETURNING *`, now());
        if (!row) return null;
        // Le bloc est retrouvé par son identité : une relecture faite depuis la demande est prise en compte.
        const view = ctx.documentBlocks(row.document_id);
        const block = view ? view.blocks[blockKeys(view.blocks).indexOf(row.block_key)] : undefined;
        if (!block) {
          fail(row.id, { code: "block_missing", message: "Ce bloc n'existe plus : les pages ont changé depuis la demande." });
          continue;
        }
        if (block.id !== row.block_id) run("UPDATE publish_jobs SET block_id = ? WHERE id = ?", block.id, row.id);
        return {
          id: row.id, documentId: row.document_id, blockId: block.id, blockKey: row.block_key, destinationId: row.destination_id,
          languages: parse<string[]>(row.languages, []), confirm: parse<PublishConfirm>(row.confirm, {}),
        };
      }
    },
    track: (id, controller) => void active.set(id, controller),
    release: (id) => void active.delete(id),
    complete: (id, outcomes) => void run(
      `UPDATE publish_jobs SET state = 'done', outcomes = ?, finished_at = ?, error_code = NULL, error_message = NULL, error_at = NULL
       WHERE id = ? AND state = 'running'`, JSON.stringify(outcomes), now(), id),
    fail,
    requeue: (id) => void run("UPDATE publish_jobs SET state = 'pending' WHERE id = ? AND state = 'running'", id),
    status() {
      const pending = get<{ pending: number }>("SELECT COUNT(*) AS pending FROM publish_jobs WHERE state = 'pending'")!.pending;
      const row = get<JobRow>("SELECT * FROM publish_jobs WHERE state = 'running' ORDER BY id LIMIT 1");
      if (pending === 0 && !row) return undefined;
      return { pending, current: row ? { documentId: row.document_id, blockId: row.block_id, startedAt: row.started_at ?? now() } : null };
    },
    eraseDocument(documentId) {
      const running = all<{ id: number }>("SELECT id FROM publish_jobs WHERE document_id = ? AND state = 'running'", documentId).map((row) => row.id);
      run("DELETE FROM publish_jobs WHERE document_id = ?", documentId);
      run("DELETE FROM publications WHERE document_id = ?", documentId);
      run("DELETE FROM publish_intents WHERE document_id = ?", documentId);
      return running;
    },
    pageDeleted(documentId, jobId) {
      const running = all<{ id: number }>("SELECT id FROM publish_jobs WHERE document_id = ? AND state = 'running'", documentId).map((row) => row.id);
      run("UPDATE publish_jobs SET state = 'cancelled', finished_at = ? WHERE document_id = ? AND state IN ('pending', 'running')", now(), documentId);
      run("DELETE FROM publish_jobs WHERE document_id = ? AND block_key LIKE ?", documentId, `j${jobId}:%`);
      run("DELETE FROM publications WHERE document_id = ? AND block_key LIKE ?", documentId, `j${jobId}:%`);
      run("DELETE FROM publish_intents WHERE document_id = ? AND block_key LIKE ?", documentId, `j${jobId}:%`);
      return running;
    },
    abort(ids) {
      for (const id of ids) active.get(id)?.abort();
    },
  };

  return { publications, queue };
}
