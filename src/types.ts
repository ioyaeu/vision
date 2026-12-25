// Contrats partagés entre les modules. Ne pas modifier sans accord : plusieurs modules en dépendent.

import type { Block } from "./assembly/index.ts";
import type { PROVIDER_ERROR_CODES } from "./shared/errors.ts";

export type JsonSchema = Record<string, unknown>;

// --- Profils (src/profiles/index.ts) ---
export interface Profile {
  id: string;
  version: string;
  schema: JsonSchema;
  prompt: string;
  settings: {
    provider?: string; model?: string; timeoutMs?: number;
    /** Contexte de la page précédente joint à la consigne ; `previous: false` le désactive en entier. */
    context?: { previous?: boolean; tailChars?: number };
    /** Champ de texte du schéma dont la fin est rappelée à la page suivante. */
    textField?: string;
    /** Fournisseurs auxquels le schéma n'est pas imposé (la consigne le décrit, la réponse est validée ensuite). */
    freeOutput?: string[];
  };
  /** Libellés des champs par langue (profiles/<id>/labels.json, facultatif). */
  labels?: ProfileLabels;
  /** Règles d'assemblage des segments en blocs ; absentes : le profil n'a pas de blocs. */
  assembly?: AssemblyRules;
  /** Transformations du texte d'un bloc par un modèle ; ne valent qu'avec `assembly`. */
  transforms?: ProfileTransform[];
}
/**
 * Assemblage (src/assembly) : `textField` porte le texte d'un segment ; `continuesField` (booléen) dit
 * que le premier segment d'une page poursuit la page précédente ; `continuesNextField` (booléen,
 * facultatif) dit que le texte du dernier segment n'est pas terminé sur la page ; `keyFields` TITRENT un
 * bloc (première valeur non vide parmi ses parties) ; `headingFields` OUVRENT un bloc (par défaut le
 * premier champ clé) : un segment « suite » sans en-tête prolonge le bloc, quels que soient ses autres
 * champs ; `extraTextFields` : autres textes du segment assemblés de la même façon (réécriture produite
 * à la lecture) ; `closingFields` : champs dont la présence dit que le texte s'achève dans ce segment (date et
 * lieu en fin d'ordre) ; `joiner` sépare deux pages (une espace par défaut).
 */
export interface AssemblyRules {
  textField: string;
  continuesField: string;
  continuesNextField?: string;
  keyFields: string[];
  headingFields?: string[];
  closingFields?: string[];
  /** Autres champs de texte assemblés en parallèle du texte principal, avec la même jointure. */
  extraTextFields?: string[];
  joiner?: string;
}
/** `prompt` : contenu du fichier de consigne ; `{{text}}` y reçoit le texte du bloc, ajouté à la fin sinon. */
export interface ProfileTransform {
  id: string;
  label: Record<string, string>;
  prompt: string;
  provider?: string;
  model?: string;
}
export type ProfileLabels = Record<string, Record<string, { label?: string; help?: string }>>;
export type Validation = { ok: true; data: unknown } | { ok: false; errors: string[] };
/** `previous_tail` : fin du texte de la page précédente. */
export interface PromptContext { existing?: unknown; previous?: unknown; previous_tail?: string }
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
  /** Clé d'un fournisseur distant, résolue par l'appelant (réglages, sinon variable VISION_…). Jamais journalisée. */
  apiKey?: string;
  /** Faux : le schéma n'est pas imposé au modèle (il reste décrit par la consigne) ; la réponse est validée ensuite. */
  enforceSchema?: boolean;
  maxAttempts?: number;
  signal?: AbortSignal;
  onStatus?: (message: string) => void;
}
export interface ExtractResult { data: unknown; raw: string; model: string; durationMs: number }
/** Génération de texte sans image (transformation d'un bloc). Mêmes garde-fous que l'extraction. */
export interface TextRequest {
  prompt: string;
  /** Plafond de jetons produits, proportionné au texte source par l'appelant (voir textCeiling). */
  maxOutputTokens: number;
  model?: string;
  baseUrl?: string;
  timeoutMs: number;
  /** Clé d'un fournisseur distant, résolue par l'appelant. Jamais journalisée. */
  apiKey?: string;
  maxAttempts?: number;
  signal?: AbortSignal;
  onStatus?: (message: string) => void;
}
export interface TextResult { text: string; model: string; durationMs: number }
export interface Provider {
  id: string;
  local: boolean;
  defaultModel: string;
  /** Variante en double passe (lecteur puis interprète) du fournisseur nommé : modèle « lecteur+interprète[+image] ». */
  doublePassOf?: string;
  extract(request: ExtractRequest): Promise<ExtractResult>;
  /** Facultatif : un fournisseur qui ne l'offre pas ne peut pas transformer un bloc. */
  generateText?(request: TextRequest): Promise<TextResult>;
}
// Exports attendus :
//   class ProviderError extends Error { code: ProviderErrorCode; raw?: string }
//   getProvider(id: string): Provider          // erreur si inconnu
//   listProviders(): Provider[]
//   DEFAULT_PROVIDER = "ollama"

// --- Stockage et file (src/store/index.ts) ---
export type JobState = "pending" | "running" | "done" | "error" | "cancelled";
/**
 * Préparation d'une page avant affichage et envoi au modèle : quart de tour dans le sens des aiguilles
 * d'une montre, puis cadre gardé, en fractions (0 à 1) de l'image déjà tournée. L'image d'origine et
 * son empreinte ne changent jamais.
 */
export type PageRotation = 0 | 90 | 180 | 270;
export interface PageBox { x: number; y: number; width: number; height: number }
export interface PagePreparation { rotation: PageRotation; crop: PageBox | null }
// bytes peut être lu à la demande (accesseur) : ne le lire qu'une fois.
export interface NewPage { name: string; bytes: Buffer; mime: string; sourceUrl?: string; preparation?: PagePreparation }
export interface NewDocument {
  profileId: string;
  profileVersion: string;
  provider: string;
  model?: string;
  author: string;
  pages: NewPage[];
  name?: string;      // à défaut : le nom de la première page
  reference?: string; // cote libre
  /** Jeton de la tentative de soumission : il retrouve le document qu'elle a créé, et lui seul. */
  token?: string;
}
/** Document créé par une tentative de soumission, retrouvé par son jeton. */
export interface Submission {
  documentId: number;
  profileId: string;
  provider: string;
  model?: string;
  pages: { sha256: string; jobId: number }[];
}
/** D'où venait le contexte de la page précédente joint à la consigne ; null : rien n'a été joint. */
export interface ExtractionContext {
  data: "review" | "extraction" | null;
  tail: "review" | "extraction" | "transcription" | null;
}
export interface Extraction {
  data: unknown; raw: string; provider: string; model: string;
  profileId: string; profileVersion: string; durationMs: number; createdAt: string;
  /** Préparation avec laquelle la page a été lue ; absente : image d'origine. */
  preparation?: PagePreparation;
  /** Provenance du contexte ; absente pour une extraction antérieure à cette trace. */
  context?: ExtractionContext;
}
export interface Review { data: unknown; author: string; createdAt: string }
export interface JobError { code: string; message: string; raw?: string; at: string }
/** Ce qu'un travail tient de son document et de son extraction, sans donnée extraite. */
export interface JobContext {
  profileId: string;
  profileVersion: string;
  provider: string;
  model?: string;      // modèle demandé
  usedModel?: string;  // modèle de l'extraction
  // Double passe (ajoutés par l'API) : `model` garde le nom composé « lecteur+interprète[+image] ».
  reader?: string;
  interpreter?: string;
  withImage?: boolean;
  durationMs?: number; // durée de l'extraction
  documentName: string;
  documentReference?: string;
  createdAt: string;
}
/**
 * Essai d'extraction d'une page, sans donnée extraite ni réponse brute. Une page garde tous ses essais ;
 * l'un est « retenu » : c'est lui que montrent la file et la relecture, et qui sert de base à la relecture.
 */
export interface AttemptSummary {
  id: number;
  provider: string;
  model?: string;      // modèle demandé
  usedModel?: string;  // modèle de la proposition
  // Double passe (ajoutés par l'API), comme pour un travail.
  reader?: string;
  interpreter?: string;
  withImage?: boolean;
  state: JobState;
  tries: number;       // nombre de prises par la file
  retained: boolean;
  durationMs?: number;
  createdAt: string;
  finishedAt?: string; // date de la proposition
  errors: Omit<JobError, "raw">[];
}
/** Essai complet : erreurs avec la réponse brute, et proposition. */
export type Attempt = Omit<AttemptSummary, "errors"> & { jobId: number; errors: JobError[]; extraction?: Extraction };
/** Essai à créer pour la page d'un travail. */
export interface AttemptRequest { jobId: number; provider: string; model?: string }
export type DeleteAttemptResult =
  | { ok: true; retainedAttemptId: number }
  | { ok: false; reason: "missing" | "last" }; // « last » : dernier essai de la page, on supprime alors la page
/**
 * Un travail est une page à extraire : son identifiant ne change jamais. État, cible, erreurs et
 * proposition sont ceux de son essai retenu ; les relectures sont rattachées à la page.
 */
export interface Job extends JobContext {
  id: number;
  documentId: number;
  pageIndex: number;
  pageName: string;
  state: JobState;
  /** Nombre de prises de l'essai retenu par la file. */
  tries: number;
  retainedAttemptId: number;
  /** Tous les essais de la page, du plus ancien au plus récent. */
  attempts: AttemptSummary[];
  errors: JobError[];
  author: string;
  extraction?: Extraction;
  reviews: Review[];
  duplicateOf?: number; // job d'une extraction existante pour la même image
  /** Préparation enregistrée de la page ; la changer ne relance rien. */
  preparation?: PagePreparation;
}
/** Travail sans les données extraites, les relectures ni les réponses brutes des modèles. */
export type JobSummary = Omit<Job, "extraction" | "reviews" | "errors" | "attempts"> & {
  errors: Omit<JobError, "raw">[];
  reviews: number; // nombre de relectures
  attemptCount: number;
  /** Essai en attente ou en cours autre que l'essai retenu (relance pas encore aboutie). */
  activeAttempt?: { id: number; state: JobState; provider: string; model?: string };
};
export interface ListRange { limit?: number; offset?: number }
export interface JobFilter {
  state?: JobState;    // état de l'essai retenu ; « pending » et « running » : aussi celui d'un autre essai de la page
  reviewed?: boolean;  // avec ou sans relecture
  documentId?: number;
  q?: string;          // nom du document, référence ou nom de la page, sans tenir compte de la casse
}
export interface DocumentSummary {
  id: number;
  name: string;
  reference?: string;
  profileId: string;
  provider: string;
  model?: string;
  // Double passe (ajoutés par l'API), comme pour un travail.
  reader?: string;
  interpreter?: string;
  withImage?: boolean;
  createdAt: string;
  progress: { done: number; total: number };
  reviewed: number; // pages ayant au moins une relecture
}
/** Ce qu'une suppression emporte (ou a emporté). */
export interface Deleted { documents: number; pages: number; extractions: number; reviews: number }
/** Document avec les comptes de ce que sa suppression emporterait. */
export type DocumentDetail = DocumentSummary & { counts: { pages: number; extractions: number; reviews: number } };
export interface DeleteOptions {
  /** Garde-fou contre la perte de travail : refuse si au moins une relecture serait supprimée. */
  unlessReviewed?: boolean;
}
/** Tout ou rien : un refus ne supprime rien. `documents` détaille par document. */
export type DeleteResult =
  | { ok: true; deleted: Deleted }
  | { ok: false; reason: "missing"; missing: number[] }
  | { ok: false; reason: "has_reviews"; reviews: number; documents: { id: number; reviews: number }[] };
export type DeleteManyResult =
  | { ok: true; deleted: Deleted; documents: { id: number; deleted: Deleted }[] }
  | Exclude<DeleteResult, { ok: true }>;
/** Page connue par l'empreinte de son image : son travail le plus récent. */
export interface KnownPage {
  sha256: string;
  documentId: number;
  documentName: string;
  jobId: number;
  state: JobState;
  reviews: number;
  profileId: string;
  /** Cible de l'essai retenu de la page : celle que prendraient des pages ajoutées à son document. */
  provider: string;
  model?: string;
  usedModel?: string;
  createdAt: string;
}
export interface QueueStatus {
  paused: boolean;
  current: { jobId: number; attemptId: number; provider: string; model?: string; startedAt: string } | null;
  pending: number;
  medianDurationMs: Record<string, number>; // par modèle utilisé
  /** Transformations de blocs en attente ou en cours ; absent quand il n'y en a aucune. */
  transforms?: {
    pending: number;
    current: { documentId: number; blockId: string; transformId: string; provider: string; model?: string; startedAt: string } | null;
  };
}
// --- Blocs assemblés et transformations (src/assembly, tables de la base) ---
/**
 * État présenté d'une transformation pour un bloc : jamais demandée (ou annulée sans résultat), en
 * attente, en cours, à jour, périmée (le texte du bloc a changé depuis) ou en erreur.
 */
export type TransformState = "absent" | "pending" | "running" | "done" | "stale" | "error";
/** Dernier résultat gardé : toujours une reconstruction par un modèle, jamais le texte lu. */
export interface TransformResult {
  text: string;
  /** Empreinte du texte du bloc dont ce résultat a été tiré. */
  sourceSha256: string;
  provider: string;
  model: string;
  durationMs: number;
  createdAt: string;
  /** Le texte du bloc a changé depuis. */
  stale: boolean;
  /** Le bloc était incertain quand il a été transformé. */
  uncertain: boolean;
}
export interface BlockTransform {
  id: string;
  state: TransformState;
  error?: { code: string; message: string; at: string };
  result?: TransformResult;
}
export interface DocumentBlock extends Block {
  /** Empreinte du texte assemblé. */
  sha256: string;
  /** Une entrée par transformation déclarée par le profil, dans son ordre. */
  transforms: BlockTransform[];
}
export interface DocumentBlocks {
  documentId: number;
  name: string;
  reference?: string;
  profileId: string;
  provider: string;
  model?: string;
  progress: { done: number; total: number };
  /** Faux : le profil ne déclare pas d'assemblage, le document n'a pas de blocs. */
  assembly: boolean;
  /**
   * Transformations déclarées par le profil, puis celles qu'il ne déclare plus mais dont un résultat
   * est gardé pour ce document (`retired`) : consultables, jamais relançables.
   */
  transforms: (Omit<ProfileTransform, "prompt"> & { retired?: true })[];
  /** Champs de texte supplémentaires des blocs (règle `extraTextFields`), avec leur libellé par langue. */
  extraTextFields?: { field: string; label: Record<string, string> }[];
  blocks: DocumentBlock[];
}
export interface BlockStore {
  /** Blocs recalculés à chaque appel (relecture d'abord) ; null : document inconnu. */
  list(documentId: number): DocumentBlocks | null;
  /** Met en file ; « busy » : déjà en attente ou en cours ; « missing » : document, bloc ou transformation inconnus. */
  request(documentId: number, blockId: string, transformId: string, target: { provider: string; model?: string }): "queued" | "busy" | "missing";
  /** false si rien n'est en attente ni en cours ; interrompt l'appel en cours. */
  cancel(documentId: number, blockId: string, transformId: string): boolean;
}
export interface Store {
  submit(document: NewDocument): { documentId: number; jobIds: number[] };
  /** Ajoute des pages à la suite ; une image déjà dans le document rend son travail existant. null : document inconnu. */
  addPages(documentId: number, pages: NewPage[]): { jobIds: number[] } | null;
  getJob(id: number): Job | null;
  listJobs(filter?: JobState | JobFilter, range?: ListRange): JobSummary[];
  countJobs(filter?: JobFilter): number;
  /** Octets d'origine de la page d'un travail ; null si le travail ou le fichier manque. */
  readPageImage(jobId: number): Buffer | null;
  /** Remplace la préparation de la page d'un travail, sans rien relancer ; false si le travail est inconnu. */
  setPreparation(jobId: number, preparation: PagePreparation): boolean;
  /**
   * Image de la page telle qu'elle part au modèle (cache sur disque) ; sans préparation, les octets
   * d'origine. null si le travail ou le fichier manque ; lève une ImageError si le traitement échoue.
   */
  readPreparedImage(jobId: number): Promise<Buffer | null>;
  /** Travail terminé non relu suivant : pages suivantes du même document, puis le plus ancien ailleurs. */
  nextToReview(jobId: number): number | null;
  listDocuments(filter?: { q?: string }, range?: ListRange): { documents: DocumentSummary[]; total: number };
  lookupPages(sha256: string[]): KnownPage[];
  queueStatus(): QueueStatus;
  /** En pause, le travail en cours se termine et aucun autre ne démarre ; l'état survit au redémarrage. */
  setPaused(paused: boolean): void;
  documentProgress(documentId: number): { done: number; total: number };
  cancel(id: number): boolean;   // annule les essais en attente ou en cours de la page ; false s'il n'y en a pas
  retry(id: number): boolean;    // relance l'essai retenu ; false s'il n'est pas en erreur ou annulé
  /** Ajoute un essai en attente par demande. Tout ou rien : un travail inconnu, et rien n'est créé. */
  createAttempts(requests: AttemptRequest[]): { ok: true; attempts: { jobId: number; attemptId: number }[] } | { ok: false; missing: number[] };
  /** Travaux des pages d'un document, dans l'ordre des pages ; null si le document est inconnu. */
  documentJobIds(documentId: number): number[] | null;
  getAttempt(jobId: number, attemptId: number): Attempt | null;
  /** Désigne l'essai retenu ; seul un essai terminé peut l'être. */
  retainAttempt(jobId: number, attemptId: number): { ok: true } | { ok: false; reason: "missing" | "not_done" };
  /**
   * Suppression définitive d'un essai (proposition et erreurs), par le même chemin que la suppression
   * d'une page. S'il était retenu, le plus récent essai terminé le devient.
   */
  deleteAttempt(jobId: number, attemptId: number): DeleteAttemptResult;
  /** null : essai inconnu de ce travail ; false : son état ne le permet pas. */
  cancelAttempt(jobId: number, attemptId: number): boolean | null;
  retryAttempt(jobId: number, attemptId: number): boolean | null;
  /** La relecture part de l'essai retenu et se rattache à la page. */
  addReview(jobId: number, data: unknown, author: string): Validation;
  /** Document et comptes de ce que sa suppression emporterait ; null si inconnu. */
  getDocument(id: number): DocumentDetail | null;
  /**
   * Suppression définitive d'un document : pages, travaux, erreurs, propositions, relectures, puis les
   * images que plus aucune page ne référence. Un travail en cours est d'abord interrompu.
   */
  deleteDocument(id: number, options?: DeleteOptions): DeleteResult;
  /** Plusieurs documents en une transaction : tout ou rien. */
  deleteDocuments(ids: number[], options?: DeleteOptions): DeleteManyResult;
  /** Une seule page (par son travail) ; les suivantes sont resserrées, un document vidé est supprimé. */
  deletePage(jobId: number, options?: DeleteOptions): DeleteResult;
  close(): void;
}
// --- Réglages : clés chiffrées et montages (tables de la base) ---
/** Chiffrés du coffre, un par nom ; la base ne voit jamais une clé en clair. */
export interface SecretStore {
  get(name: string): { sealed: string; updatedAt: string } | null;
  set(name: string, sealed: string): { updatedAt: string };
  delete(name: string): boolean;
}
/** Montage : une combinaison nommée. En double passe, `model` est l'interprète. */
export interface NewPreset { name: string; provider: string; model?: string; reader?: string; withImage?: boolean }
export interface Preset extends NewPreset { id: number }
export type PresetResult = { ok: true; preset: Preset } | { ok: false; reason: "name_taken" | "missing" };
export interface PresetStore {
  list(): Preset[];
  create(preset: NewPreset): PresetResult;
  update(id: number, preset: NewPreset): PresetResult;
  delete(id: number): boolean;
}
export interface Runner { start(): void; stop(): Promise<void>; drain(): Promise<void> }
// Exports attendus :
//   openStore(dataDir: string, deps: { profiles: Map<string, Profile> }): Store & { ... }
//   createRunner(store, deps: { profiles, getProvider: (id: string) => Provider, ollamaUrl?: string }): Runner
//   createRunner / openStore : au redémarrage, les jobs "running" repassent "pending"
