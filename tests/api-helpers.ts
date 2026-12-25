// Doublures partagées par les tests de l'API et de la ligne de commande (données fictives).
import { request } from "node:http";
import type { IncomingHttpHeaders } from "node:http";
import { connect } from "node:net";
import type {
  Attempt, AttemptRequest, DeleteAttemptResult, DeleteManyResult, DeleteResult, DocumentDetail, DocumentSummary, Job, JobFilter, JobState, JobSummary, KnownPage, NewDocument, NewPage, PagePreparation, Profile, Provider,
  QueueStatus, Store, Validation,
} from "../src/types.ts";

export const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
export const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]);
export const WEBP = Buffer.from("RIFF\x04\x00\x00\x00WEBPVP8 ", "latin1");
export const GIF = Buffer.from("GIF89a-fictif", "latin1");

export const profiles = new Map<string, Profile>([
  ["fiche", { id: "fiche", version: "2", schema: { type: "object" }, prompt: "Lis.", settings: {} }],
  ["distant", {
    id: "distant", version: "1", schema: { type: "object" }, prompt: "Lis.",
    settings: { provider: "gemini", model: "gemini-profil" },
  }],
]);

function provider(id: string, local: boolean): Provider {
  return { id, local, defaultModel: `${id}-defaut`, extract: async () => { throw new Error("non utilisé"); } };
}
const providers = [provider("ollama", true), provider("gemini", false)];
export const listProviders = (): Provider[] => providers;
export const getProvider = (id: string): Provider => {
  const found = providers.find((p) => p.id === id);
  if (!found) throw new Error(`Fournisseur inconnu : ${id}`);
  return found;
};

export class FakeStore implements Store {
  jobs = new Map<number, Job>();
  submissions: NewDocument[] = [];
  closed = false;
  #nextDocument = 1;
  #nextJob = 1;

  paused = false;
  #documents = new Map<number, NewDocument>();

  #addJob(documentId: number, pageIndex: number, page: NewPage): number {
    const document = this.#documents.get(documentId)!;
    const id = this.#nextJob++;
    this.jobs.set(id, {
      id, documentId, pageIndex, pageName: page.name, state: "pending",
      tries: 0, retainedAttemptId: id, errors: [], author: document.author, reviews: [],
      attempts: [{ id, provider: document.provider, state: "pending", tries: 0, retained: true, createdAt: "2026-01-01T00:00:00.000Z", errors: [] }],
      profileId: document.profileId, profileVersion: document.profileVersion, provider: document.provider,
      ...(document.model !== undefined && { model: document.model }),
      documentName: document.name ?? document.pages[0].name,
      ...(document.reference !== undefined && { documentReference: document.reference }),
      createdAt: "2026-01-01T00:00:00.000Z",
    });
    return id;
  }
  submit(document: NewDocument): { documentId: number; jobIds: number[] } {
    this.submissions.push(document);
    const documentId = this.#nextDocument++;
    this.#documents.set(documentId, document);
    return { documentId, jobIds: document.pages.map((page, pageIndex) => this.#addJob(documentId, pageIndex, page)) };
  }
  /** Doublure simple : pas de reconnaissance des doublons (voir les tests de la base). */
  addPages(documentId: number, pages: NewPage[]): { jobIds: number[] } | null {
    if (!this.#documents.has(documentId)) return null;
    const { total } = this.documentProgress(documentId);
    return { jobIds: pages.map((page, index) => this.#addJob(documentId, total + index, page)) };
  }
  getJob(id: number): Job | null {
    const job = this.jobs.get(id);
    return job ? structuredClone(job) : null;
  }
  #filtered(filter: JobState | JobFilter = {}): Job[] {
    const { state, reviewed, documentId } = typeof filter === "string" ? { state: filter } as JobFilter : filter;
    return [...this.jobs.values()].filter((j) =>
      (!state || j.state === state) && (reviewed === undefined || j.reviews.length > 0 === reviewed) &&
      (documentId === undefined || j.documentId === documentId));
  }
  listJobs(filter?: JobState | JobFilter, page: { limit?: number; offset?: number } = {}): JobSummary[] {
    const { limit, offset = 0 } = page;
    return this.#filtered(filter)
      .slice(offset, limit === undefined ? undefined : offset + limit)
      .map(({ extraction, reviews, errors, attempts, ...job }) => ({
        ...job, attemptCount: attempts.length, errors: errors.map(({ code, message, at }) => ({ code, message, at })), reviews: reviews.length,
        ...(extraction && { usedModel: extraction.model, durationMs: extraction.durationMs }),
      }));
  }
  countJobs(filter?: JobFilter): number {
    return this.#filtered(filter).length;
  }
  readPageImage(jobId: number): Buffer | null {
    return this.jobs.has(jobId) ? PNG : null;
  }
  setPreparation(jobId: number, preparation: PagePreparation): boolean {
    const job = this.jobs.get(jobId);
    if (job) job.preparation = preparation;
    return job !== undefined;
  }
  async readPreparedImage(jobId: number): Promise<Buffer | null> {
    return this.readPageImage(jobId);
  }
  nextToReview(jobId: number): number | null {
    return this.#filtered({ state: "done", reviewed: false }).find((j) => j.id !== jobId)?.id ?? null;
  }
  listDocuments(): { documents: DocumentSummary[]; total: number } {
    return { documents: [], total: 0 };
  }
  lookupPages(): KnownPage[] {
    return [];
  }
  queueStatus(): QueueStatus {
    return { paused: this.paused, current: null, pending: this.#filtered("pending").length, medianDurationMs: {} };
  }
  setPaused(paused: boolean): void {
    this.paused = paused;
  }
  documentProgress(documentId: number): { done: number; total: number } {
    const pages = [...this.jobs.values()].filter((j) => j.documentId === documentId);
    return { done: pages.filter((j) => j.state === "done").length, total: pages.length };
  }
  cancel(id: number): boolean {
    const job = this.jobs.get(id);
    if (!job || (job.state !== "pending" && job.state !== "running")) return false;
    job.state = "cancelled";
    return true;
  }
  retry(id: number): boolean {
    const job = this.jobs.get(id);
    if (!job || (job.state !== "error" && job.state !== "cancelled")) return false;
    job.state = "pending";
    return true;
  }
  addReview(jobId: number, data: unknown, author: string): Validation {
    const job = this.jobs.get(jobId);
    if (!job) return { ok: false, errors: ["travail inconnu"] };
    if (data !== null && typeof data === "object" && "inconnu" in data) {
      return { ok: false, errors: ["champ non prévu : inconnu"] };
    }
    job.reviews.push({ data, author, createdAt: "2026-01-01T00:00:00.000Z" });
    return { ok: true, data };
  }
  /** Doublure simple : les essais sont éprouvés sur une vraie base (voir api-attempts.test.ts). */
  createAttempts(requests: AttemptRequest[]): { ok: false; missing: number[] } {
    return { ok: false, missing: requests.map((request) => request.jobId) };
  }
  documentJobIds(): number[] | null {
    return null;
  }
  getAttempt(): Attempt | null {
    return null;
  }
  retainAttempt(): { ok: false; reason: "missing" } {
    return { ok: false, reason: "missing" };
  }
  deleteAttempt(): DeleteAttemptResult {
    return { ok: false, reason: "missing" };
  }
  cancelAttempt(): boolean | null {
    return null;
  }
  retryAttempt(): boolean | null {
    return null;
  }
  /** Doublure simple : la suppression est essayée sur une vraie base (voir api-deletion.test.ts). */
  getDocument(): DocumentDetail | null {
    return null;
  }
  deleteDocument(id: number): DeleteResult {
    return { ok: false, reason: "missing", missing: [id] };
  }
  deleteDocuments(ids: number[]): DeleteManyResult {
    return { ok: false, reason: "missing", missing: ids };
  }
  deletePage(jobId: number): DeleteResult {
    return { ok: false, reason: "missing", missing: [jobId] };
  }
  close(): void {
    this.closed = true;
  }
  /** Termine un travail avec une proposition fictive. */
  finish(id: number): void {
    const job = this.jobs.get(id)!;
    job.state = "done";
    job.extraction = {
      data: { nom: "Exemple" }, raw: '{"nom":"Exemple"}', provider: "ollama", model: "m",
      profileId: "fiche", profileVersion: "2", durationMs: 5, createdAt: "2026-01-01T00:00:00.000Z",
    };
  }
}

/** `body` : le JSON de la réponse, ou null si elle n'en est pas. */
export interface Reply { status: number; headers: IncomingHttpHeaders; text: string; bytes: Buffer; body: any }

/** Requête HTTP brute : permet de forger Host et Origin, ce que fetch interdit. */
export function call(
  url: string,
  options: { method?: string; headers?: Record<string, string>; body?: unknown; raw?: string; chunked?: boolean } = {},
): Promise<Reply> {
  const payload = options.raw ?? (options.body === undefined ? undefined : JSON.stringify(options.body));
  const headers: Record<string, string> = {
    ...(payload === undefined ? {} : { "content-type": "application/json" }),
    ...options.headers,
  };
  return new Promise((resolve, reject) => {
    const req = request(url, { method: options.method ?? "GET", headers, agent: false }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (c: Buffer) => chunks.push(c));
      res.on("end", () => {
        const bytes = Buffer.concat(chunks);
        const text = bytes.toString("utf8");
        const json = /json/.test(res.headers["content-type"] ?? "") && text !== "";
        resolve({ status: res.statusCode!, headers: res.headers, text, bytes, body: json ? JSON.parse(text) : null });
      });
    });
    req.on("error", reject);
    if (payload !== undefined && options.chunked) {
      req.write(payload);
      req.end();
    } else {
      req.end(payload);
    }
  });
}

/**
 * Requête écrite telle quelle sur la connexion : `call` passe par URL, qui résout « .. » et « %2e%2e »
 * avant l'envoi. Sert à vérifier ce que le service fait d'un chemin non normalisé.
 */
export function callRawPath(url: string, path: string): Promise<{ status: number; text: string; body: any }> {
  const { hostname, port, host } = new URL(url);
  return new Promise((resolve, reject) => {
    const socket = connect(Number(port), hostname, () => {
      socket.write(`GET ${path} HTTP/1.1\r\nHost: ${host}\r\nConnection: close\r\n\r\n`);
    });
    const chunks: Buffer[] = [];
    socket.on("data", (chunk: Buffer) => chunks.push(chunk));
    socket.on("error", reject);
    socket.on("close", () => {
      const reply = Buffer.concat(chunks).toString("utf8");
      const text = reply.slice(reply.indexOf("\r\n\r\n") + 4);
      let body = null;
      try { body = JSON.parse(text); } catch { /* pas du JSON */ }
      resolve({ status: Number(reply.split(" ")[1]), text, body });
    });
  });
}
