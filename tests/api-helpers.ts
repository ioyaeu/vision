// Doublures partagées par les tests de l'API et de la ligne de commande (données fictives).
import { request } from "node:http";
import type { IncomingHttpHeaders } from "node:http";
import type { Job, JobState, JobSummary, NewDocument, Profile, Provider, Store, Validation } from "../src/types.ts";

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

  submit(document: NewDocument): { documentId: number; jobIds: number[] } {
    this.submissions.push(document);
    const documentId = this.#nextDocument++;
    const jobIds = document.pages.map((page, pageIndex) => {
      const id = this.#nextJob++;
      this.jobs.set(id, {
        id, documentId, pageIndex, pageName: page.name, state: "pending",
        attempts: 0, errors: [], author: document.author, reviews: [],
      });
      return id;
    });
    return { documentId, jobIds };
  }
  getJob(id: number): Job | null {
    const job = this.jobs.get(id);
    return job ? structuredClone(job) : null;
  }
  listJobs(state?: JobState, page: { limit?: number; offset?: number } = {}): JobSummary[] {
    const { limit, offset = 0 } = page;
    return [...this.jobs.values()]
      .filter((j) => !state || j.state === state)
      .slice(offset, limit === undefined ? undefined : offset + limit)
      .map(({ extraction: _extraction, reviews: _reviews, errors, ...job }) => ({
        ...job, errors: errors.map(({ code, message, at }) => ({ code, message, at })),
      }));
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

export interface Reply { status: number; headers: IncomingHttpHeaders; text: string; body: any }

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
        const text = Buffer.concat(chunks).toString("utf8");
        resolve({ status: res.statusCode!, headers: res.headers, text, body: text ? JSON.parse(text) : null });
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
