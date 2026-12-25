// Contrats partagés entre les modules. Ne pas modifier sans accord : plusieurs modules en dépendent.

import type { PROVIDER_ERROR_CODES } from "./shared/errors.ts";

export type JsonSchema = Record<string, unknown>;

// --- Profils (src/profiles/index.ts) ---
export interface Profile {
  id: string;
  version: string;
  schema: JsonSchema;
  prompt: string;
  settings: { provider?: string; model?: string; timeoutMs?: number };
}
export type Validation = { ok: true; data: unknown } | { ok: false; errors: string[] };
export interface PromptContext { existing?: unknown; previous?: unknown }
// Exports attendus :
//   loadProfiles(dir: string): Map<string, Profile>        // lève une erreur nommant le profil si invalide
//   renderPrompt(profile: Profile, ctx?: PromptContext): string
//   validateData(profile: Profile, data: unknown): Validation   // "" et espaces -> null avant validation

// --- Fournisseurs (src/providers/index.ts) ---
export type ProviderErrorCode = (typeof PROVIDER_ERROR_CODES)[number];
export interface ExtractRequest {
  image: Buffer;
  mime: string;
  prompt: string;
  schema: JsonSchema;
  model?: string;
  baseUrl?: string;
  timeoutMs: number;
  maxAttempts?: number;
  signal?: AbortSignal;
  onStatus?: (message: string) => void;
}
export interface ExtractResult { data: unknown; raw: string; model: string; durationMs: number }
export interface Provider {
  id: string;
  local: boolean;
  defaultModel: string;
  extract(request: ExtractRequest): Promise<ExtractResult>;
}
// Exports attendus :
//   class ProviderError extends Error { code: ProviderErrorCode; raw?: string }
//   getProvider(id: string): Provider          // erreur si inconnu
//   listProviders(): Provider[]
//   DEFAULT_PROVIDER = "ollama"

// --- Stockage et file (src/store/index.ts) ---
export type JobState = "pending" | "running" | "done" | "error" | "cancelled";
// bytes peut être lu à la demande (accesseur) : ne le lire qu'une fois.
export interface NewPage { name: string; bytes: Buffer; mime: string; sourceUrl?: string }
export interface NewDocument {
  profileId: string;
  profileVersion: string;
  provider: string;
  model?: string;
  author: string;
  pages: NewPage[];
}
export interface Extraction {
  data: unknown; raw: string; provider: string; model: string;
  profileId: string; profileVersion: string; durationMs: number; createdAt: string;
}
export interface Review { data: unknown; author: string; createdAt: string }
export interface JobError { code: string; message: string; raw?: string; at: string }
export interface Job {
  id: number;
  documentId: number;
  pageIndex: number;
  pageName: string;
  state: JobState;
  attempts: number;
  errors: JobError[];
  author: string;
  extraction?: Extraction;
  reviews: Review[];
  duplicateOf?: number; // job d'une extraction existante pour la même image
}
/** Travail sans les données extraites, les relectures ni les réponses brutes des modèles. */
export type JobSummary = Omit<Job, "extraction" | "reviews" | "errors"> & { errors: Omit<JobError, "raw">[] };
export interface ListRange { limit?: number; offset?: number }
export interface Store {
  submit(document: NewDocument): { documentId: number; jobIds: number[] };
  getJob(id: number): Job | null;
  listJobs(state?: JobState, range?: ListRange): JobSummary[];
  documentProgress(documentId: number): { done: number; total: number };
  cancel(id: number): boolean;   // false si le job n'est ni pending ni running ; interrompt l'appel en cours
  retry(id: number): boolean;    // false si le job n'est pas en erreur ou annulé
  addReview(jobId: number, data: unknown, author: string): Validation;
  close(): void;
}
export interface Runner { start(): void; stop(): Promise<void>; drain(): Promise<void> }
// Exports attendus :
//   openStore(dataDir: string, deps: { profiles: Map<string, Profile> }): Store & { ... }
//   createRunner(store, deps: { profiles, getProvider: (id: string) => Provider, ollamaUrl?: string }): Runner
//   createRunner / openStore : au redémarrage, les jobs "running" repassent "pending"
