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
  /** Gabarit de publication des blocs vers un site ; absent : le profil ne publie rien. Ne vaut qu'avec `assembly`. */
  publish?: PublishTemplate;
  /** Glossaire du profil (profiles/<id>/glossary.json, facultatif) : équivalents imposés aux traductions. */
  glossary?: GlossaryEntry[];
}
/** Terme du fonds et ses équivalents par langue ; une langue sans équivalent sûr est simplement absente. */
/** `variants` : autres graphies du terme source ; le terme est reconnu si l'une d'elles figure dans le texte. */
export interface GlossaryEntry { source: string; variants?: string[]; targets: Record<string, string>; note?: string }
/**
 * Entrée du glossaire local d'un profil, tenue par l'utilisateur dans sa base. `entry` remplace l'entrée du
 * fichier de même terme, ou s'y ajoute ; null : l'entrée du fichier est seulement désactivée.
 */
export interface LocalGlossaryEntry { source: string; entry: GlossaryEntry | null; disabled: boolean }
/** D'où vient une entrée montrée : du fichier du profil, du fichier mais modifiée ici, d'ici seulement, ou désactivée ici. */
export type GlossaryOrigin = "profile" | "modified" | "local" | "disabled";
/** Entrée telle que l'écran la montre. `profile` : sa valeur dans le fichier du profil ; `overridden` : une valeur locale la remplace. */
export interface GlossaryRow extends GlossaryEntry { origin: GlossaryOrigin; overridden: boolean; profile?: GlossaryEntry }
/** Graphie portée à la fois par une entrée locale et par une entrée du fichier : la locale l'emporte. */
export interface GlossaryConflict { term: string; kept: string; dropped: string }
export interface GlossaryView { profileId: string; languages: string[]; entries: GlossaryRow[]; conflicts: GlossaryConflict[] }
export type GlossaryChange =
  | {
    action: "save"; entry: GlossaryEntry;
    /**
     * Terme de l'entrée que l'on modifie (celui du profil qu'elle remplace, ou celui de l'entrée locale, que
     * l'on peut renommer). Absent : c'est un ajout, refusé si une entrée porte déjà ce terme.
     */
    replaces?: string;
    /** L'entrée est enregistrée désactivée (modification d'une entrée désactivée) ; active sinon. */
    disabled?: boolean;
  }
  | { action: "disable" | "enable" | "remove"; source: string };
/** Refus d'une entrée : le champ fautif (« source », « variants/1 », « targets/fr », « note » ; vide : l'entrée entière). */
export interface GlossaryIssue { field: string; message: string }
export type GlossaryRefusal = { ok: false; reason: "missing" } | { ok: false; reason: "invalid"; issues: GlossaryIssue[] };
/** Traductions à jour qu'une modification du glossaire périmerait ; `corrected` : celles qui portent une correction manuelle. */
export interface GlossaryImpact { stale: number; corrected: number; documents: number }
/** Entrée reconnue dans un texte : la graphie trouvée et le passage du texte qui lui correspond. */
export interface GlossaryMatch { source: string; found: string; text: string }
export interface GlossaryStore {
  /** Glossaire effectif d'un profil : fichier du profil et entrées locales fusionnés ; vide pour un profil inconnu. */
  effective(profileId: string): GlossaryEntry[];
  /** null : profil inconnu. */
  view(profileId: string): GlossaryView | null;
  /** Ce que la modification périmerait, sans rien écrire. */
  impact(profileId: string, change: GlossaryChange): { ok: true; impact: GlossaryImpact } | GlossaryRefusal;
  /** Écrit la modification dans le glossaire local ; aucune traduction n'est relancée. */
  apply(profileId: string, change: GlossaryChange): { ok: true } | GlossaryRefusal;
  /** Entrées reconnues dans un texte, désactivées comprises ; calcul local. null : profil inconnu. */
  match(profileId: string, text: string): (GlossaryMatch & { origin: GlossaryOrigin; targets: Record<string, string> })[] | null;
}
/** Entrée du glossaire jointe à une traduction : le terme source et son équivalent dans la langue visée. */
export interface GlossaryLine { source: string; target: string; note?: string }
/**
 * Gabarit de publication (src/publishing) : pour chaque langue de destination, le titre, les parties du
 * corps dans l'ordre et les rubriques. Un titre ou un intertitre est une liste de modèles essayés dans
 * l'ordre : le premier dont tous les champs ont une valeur est retenu. Un modèle cite un champ gardé
 * avec le bloc (« {number} »), son numéro sans sa marque (« {number|number} » : « № 7а » donne « 7а ») ou
 * le résultat d'une transformation (« {transform:resume} ») ou l'une de ses sorties nommées
 * (« {transform:fr.title} »). `source` : langue dont l'article est créé
 * d'abord, et d'où partent les autres ; `dateField` : champ du bloc qui porte la date de publication
 * (JJ/MM/AAAA) ; `numberField` : champ du bloc qui porte son numéro, d'où vient le rapprochement avec un
 * article déjà sur le site (sans lui, seul un titre identique rapproche).
 */
export interface PublishTemplate {
  source: string;
  dateField: string;
  numberField?: string;
  languages: Record<string, PublishLanguage>;
}
export interface PublishLanguage { title: string[]; body: PublishPart[]; categories: PublishCategory[] }
export type PublishPart =
  /** Texte du bloc : le texte assemblé ou un texte supplémentaire (`field`), ou le résultat d'une transformation (« fr.text » : sa sortie nommée). */
  | { type: "text"; field: string }
  | { type: "text"; transform: string }
  | { type: "separator" }
  /**
   * Intertitre tiré du premier modèle applicable. `optional` : omis quand aucun modèle ne s'applique, ou
   * quand son texte répète le titre de l'article ou l'intertitre qui le précède (le titre propre d'un ordre
   * numéroté, que le titre de l'article ne porte pas).
   */
  | { type: "heading"; templates: string[]; optional?: true }
  | { type: "heading"; sameAsTitle: true }
  /**
   * Ligne seule (une signature) : un paragraphe tiré du premier modèle applicable, comme un titre ; omise
   * quand aucun ne s'applique. `align` : « right », rendu par une classe fixe, jamais par un style libre.
   */
  | { type: "line"; templates: string[]; align?: "right" }
  /**
   * Partie repliée, placée telle quelle dans l'article (« details » et son résumé, `summary`, texte fixe du
   * profil) : son corps est fait des mêmes parties, sans autre partie repliée. Un intertitre dont aucun modèle
   * ne peut être rempli y est omis, au lieu d'empêcher l'article.
   */
  | { type: "details"; summary: string; body: PublishPart[] };
/**
 * Rubrique désignée par son nom ; `parent` : nom de sa rubrique mère, nommée avant elle dans la liste ;
 * `slug` : son identifiant dans les adresses du site, en caractères latins. Déclaré, il désigne la rubrique
 * avant le nom (elle peut être renommée sur le site) et il est donné à celle que vision crée.
 */
export interface PublishCategory { name: string; parent?: string; slug?: string }
/**
 * Assemblage (src/assembly) : `textField` porte le texte d'un segment ; `continuesField` (booléen) dit
 * que le premier segment d'une page poursuit la page précédente ; `continuesNextField` (booléen,
 * facultatif) dit que le texte du dernier segment n'est pas terminé sur la page ; `keyFields` TITRENT un
 * bloc (première valeur non vide parmi ses parties) ; `headingFields` OUVRENT un bloc (par défaut le
 * premier champ clé) : un segment « suite » sans en-tête prolonge le bloc, quels que soient ses autres
 * champs ; `extraTextFields` : autres textes du segment assemblés de la même façon (réécriture produite
 * à la lecture) ; `closingFields` : champs dont la présence dit que le texte s'achève dans ce segment (date et
 * lieu en fin d'ordre) ; `joiner` sépare deux pages (une espace par défaut) ; `extraKeyFields` : champs
 * gardés avec le bloc comme les champs clés (première valeur non vide), sans entrer dans son titre ;
 * `blockLabel` : nom d'un bloc dans l'interface, par langue, au singulier et au pluriel (« ordre », « ordres ») ;
 * `openUntilClosed` : seul un en-tête ouvre un bloc tant que le bloc courant n'est pas clos par un champ de
 * `closingFields` sur un segment qui n'annonce pas lui-même une suite — un segment sans en-tête s'y rattache, même s'il ne se dit pas « suite » ; `markup` :
 * balisage des textes des segments (« markdown » : sous-ensemble fermé, voir src/publishing/markdown.ts),
 * respecté à la jointure des pages et converti à la publication.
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
  extraKeyFields?: string[];
  blockLabel?: Record<string, { one: string; other: string }>;
  joiner?: string;
  /** Demande au moins un champ dans `closingFields`. */
  openUntilClosed?: boolean;
  /**
   * Règle `openUntilClosed` : champs (un titre) dont la présence ouvre un bloc sans en-tête, quand le segment
   * ne se dit pas « suite » et que le segment d'avant dit que son texte est terminé. Sans cette annonce, ou
   * après une page manquante, le segment reste rattaché au bloc ouvert.
   */
  startFields?: string[];
  markup?: "markdown";
  /**
   * Pour un texte du bloc (`textField`, `extraTextFields`), le champ gardé avec le bloc que l'interface
   * montre à la fin de ce texte (une signature, sortie du texte à la lecture) : { "text": "signature" }.
   */
  endFields?: Record<string, string>;
}
/**
 * `prompt` : contenu du fichier de consigne ; `{{text}}` y reçoit le texte du bloc, ajouté à la fin sinon.
 * `source` : champ gardé avec le bloc (titre) dont la valeur est transformée à la place du texte assemblé.
 * `outputs` : sorties nommées, produites par UN appel au modèle qui répond en JSON (voir profiles/outputs.ts) ;
 * chacune transforme le texte assemblé, ou le champ du bloc qu'elle nomme (`source`). Une sortie dont la
 * source est vide n'est pas demandée. Dans la consigne : `{{nom}}` reçoit la source, `{{#nom}}…{{/nom}}`
 * n'est gardé que si la sortie est demandée, `{{output}}` reçoit la forme de la réponse attendue.
 */
export interface ProfileTransform {
  id: string;
  label: Record<string, string>;
  prompt: string;
  source?: string;
  outputs?: Record<string, { source?: string }>;
  /** Vrai : la consigne reçoit les termes du glossaire du profil présents dans le texte, pour la langue `language`. */
  glossary?: boolean;
  /** Langue cible de la transformation (« fr », « en ») ; requise avec `glossary`. */
  language?: string;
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
  /** Publications de blocs en attente ou en cours ; absent quand il n'y en a aucune. */
  publications?: {
    pending: number;
    current: { documentId: number; blockId: string; startedAt: string } | null;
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
  /** Texte rendu ; pour une transformation à sorties nommées, celui de sa sortie principale (vide si elle manque). */
  text: string;
  /**
   * Sorties nommées, pour une transformation qui en déclare : seulement celles que le modèle a rendues.
   * Un résultat gardé d'avant les sorties nommées (texte seul) vaut sa sortie principale.
   */
  outputs?: Record<string, string>;
  /** Empreinte de ce dont ce résultat a été tiré : texte du bloc, champs sources et glossaire joint. */
  sourceSha256: string;
  provider: string;
  model: string;
  durationMs: number;
  createdAt: string;
  /** Le texte du bloc, un champ source ou une entrée appliquée du glossaire a changé depuis. */
  stale: boolean;
  /** Le bloc était incertain quand il a été transformé. */
  uncertain: boolean;
  /**
   * Présent : `text` et `outputs` sont une correction saisie à la main, enregistrée à côté du résultat du
   * modèle (jamais écrasé) ; `sourceSha256` et `stale` sont alors ceux de la correction. Fournisseur, modèle
   * et date restent ceux du résultat du modèle qu'elle corrige.
   */
  manual?: { at: string };
}
/** Issue de l'enregistrement d'une correction ; « invalid » dit le motif (`reason`) et nomme la sortie en cause (`field`) quand il y en a une. */
export type SaveCorrectionResult =
  | { outcome: "saved" | "missing" | "busy" | "no_result" }
  | { outcome: "invalid"; reason: string; field?: string; message: string };
export interface BlockTransform {
  id: string;
  state: TransformState;
  /** Termes du glossaire joints à la consigne du résultat gardé ; absents s'il n'y en avait pas ou si le résultat est périmé. */
  glossary?: GlossaryLine[];
  /** Termes du glossaire présents dans le texte, sans équivalent fixé pour la langue : traduits librement. */
  glossaryUnset?: string[];
  /** `raw` : réponse du modèle refusée (sortie non conforme), gardée telle quelle. */
  error?: { code: string; message: string; at: string; raw?: string };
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
  /** Balisage des textes des blocs et de leurs transformations (règle `markup`) : l'écran les montre mis en forme. */
  markup?: "markdown";
  /** Champ du bloc montré à la fin de chaque texte (règle `endFields`), et nom du texte assemblé (`textField`). */
  endFields?: Record<string, string>;
  textField?: string;
  blocks: DocumentBlock[];
}
export interface BlockStore {
  /** Blocs recalculés à chaque appel (relecture d'abord) ; null : document inconnu. */
  list(documentId: number): DocumentBlocks | null;
  /**
   * Met en file ; « busy » : déjà en attente ou en cours ; « missing » : document, bloc ou transformation
   * inconnus ; « manual » : le résultat porte une correction manuelle et `replaceManual` n'est pas donné —
   * rien n'est mis en file. Avec `replaceManual`, la correction reste lue jusqu'au nouveau résultat, qui la remplace.
   */
  request(documentId: number, blockId: string, transformId: string, target: { provider: string; model?: string }, options?: { replaceManual?: boolean }): "queued" | "busy" | "missing" | "manual";
  /** false si rien n'est en attente ni en cours ; interrompt l'appel en cours. */
  cancel(documentId: number, blockId: string, transformId: string): boolean;
  /**
   * Met en file, pour chaque bloc désigné (tous par défaut), les transformations désignées qui manquent,
   * sont périmées ou en erreur. Rend ce qui a été mis en file (`queued`) ; un bloc sans rien à transformer
   * est ignoré. Un résultat corrigé à la main n'est jamais relancé par lot : il est sauté et nommé (`manual`).
   * `except` : transformations à laisser telles quelles ; celles qui seraient parties sont nommées (`held`).
   */
  requestMany(documentId: number, options: { blockIds?: string[]; transformIds: string[]; target: (transformId: string) => { provider: string; model?: string } | null; except?: { blockId: string; transformId: string }[] }): (Record<"queued" | "manual", { blockId: string; transformId: string }[]> & { held?: { blockId: string; transformId: string }[] }) | null;
  /**
   * Enregistre une correction manuelle des sorties que ce bloc demande aujourd'hui, à côté du résultat du
   * modèle, et la rattache à l'empreinte courante de la source (elle est donc à jour). Rien ne part à un
   * fournisseur. « no_result » : aucun résultat du modèle à corriger ; « busy » : un calcul attend ou tourne.
   */
  saveCorrection(documentId: number, blockId: string, transformId: string, outputs: unknown): SaveCorrectionResult;
  /** Retire la correction : le résultat du modèle est de nouveau lu. « missing » : aucune correction. */
  removeCorrection(documentId: number, blockId: string, transformId: string): "removed" | "busy" | "missing";
  /** Efface le résultat gardé (transformation déclarée ou retirée) ; « busy » : un calcul attend ou tourne ; « missing » : rien à effacer. */
  deleteResult(documentId: number, blockId: string, transformId: string): "deleted" | "busy" | "missing";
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
// --- Destinations et publication (src/publishing, tables de la base) ---
/** Site d'un réseau WordPress pour une langue : son chemin sous l'adresse de base (« /ru », vide pour le site principal) et son identifiant dans le réseau. */
export interface DestinationSite {
  path: string;
  blogId: number;
  /** Rubriques ajoutées à celles du gabarit pour ce site (sous-rubrique propre au site). */
  categories?: PublishCategory[];
  /** Vrai : chemin et identifiant viennent de la détection (le site les a déclarés), pas d'une saisie à la main. */
  detected?: true;
}
export interface NewDestination {
  name: string;
  /** Adresse de base, en HTTPS. */
  baseUrl: string;
  /** Identifiant du compte qui publie. */
  account: string;
  /** Correspondance langue → site. */
  sites: Record<string, DestinationSite>;
}
/** Destination telle que la base la garde : le jeton n'y est jamais en clair. */
export interface StoredDestination extends NewDestination {
  id: number;
  token: { sealed: string; updatedAt: string } | null;
  updatedAt: string;
}
/** `tokenCleared` : l'origine (schéma, hôte, port) ou le compte ont changé, et le jeton enregistré a été effacé dans la même écriture. */
export type DestinationResult = { ok: true; destination: StoredDestination; tokenCleared: boolean } | { ok: false; reason: "name_taken" | "missing" };
export interface DestinationStore {
  list(): StoredDestination[];
  get(id: number): StoredDestination | null;
  create(destination: NewDestination): DestinationResult;
  /** Un jeton ne survit pas à un changement d'origine ou de compte : il serait envoyé à un autre hôte, ou pour un autre compte. */
  update(id: number, destination: NewDestination, options?: { forgetPublications?: boolean }): DestinationResult;
  /**
   * Supprime la destination et son jeton ; les liens vers ses articles doivent avoir été oubliés avant, ou
   * l'être ici avec `forgetPublications`. Dans les deux écritures, l'oubli demandé réussit ou échoue avec elles.
   */
  delete(id: number, options?: { forgetPublications?: boolean }): boolean;
  /** null : destination inconnue. */
  setToken(id: number, sealed: string): { updatedAt: string } | null;
  /** false s'il n'y avait pas de jeton. */
  deleteToken(id: number): boolean;
}
/** Article distant d'un bloc dans une langue : ce que l'application en sait, jamais son contenu. */
export interface Publication {
  /** Clé propre du lien, donnée par la base : c'est elle qui désigne un lien dont le bloc n'existe plus. */
  id?: number;
  documentId: number;
  /** Identité stable du bloc (voir blockKeys), la même que pour les transformations. */
  blockKey: string;
  blockId: string;
  language: string;
  destinationId: number;
  sitePath: string;
  blogId: number;
  postId: number;
  link?: string;
  /** Statut distant connu (« draft », « publish »…). */
  remoteStatus?: string;
  /** Date de publication vue sur le site (heure du site) au dernier relevé ou au dernier envoi. */
  remoteDate?: string;
  /** Date de publication envoyée au site (un brouillon seul en reçoit une), et quand : ce que l'article devrait encore porter. */
  sentDate?: string;
  sentDateAt?: string;
  /** Date de modification relevée sur le site après le dernier envoi, au rattachement, ou à la vérification d'un brouillon provisoire. */
  remoteModified?: string;
  /** Dernière date de modification vue sur le site ; différente de `remoteModified` : l'article y a été modifié depuis. */
  seenModified?: string;
  /** Empreinte du contenu envoyé ; absente tant que rien n'a été envoyé (article rattaché, brouillon provisoire). */
  sentSha256?: string;
  sentAt?: string;
  /** Article qui existait sur le site et a été rattaché : il n'a pas été créé par l'application. */
  attached: boolean;
  /** Brouillon créé par le module de langues, pas encore mis à jour : à reprendre, jamais à recréer. */
  provisional: boolean;
  /** Liaison avec l'article de la langue source : faite, à faire à la main, ou sans objet (null). */
  linked: boolean | null;
  /** Une liaison aboutie a prouvé que cet identifiant de site correspond bien à ce chemin (voir le test de connexion). */
  siteVerified?: boolean;
}
/**
 * Confirmations explicites passées avec une demande de publication. `online` : remplacer le contenu d'un
 * article qui n'est plus un brouillon (en ligne, programmé, privé, en attente), exigée à chaque envoi ;
 * `createAnyway` : créer un article bien qu'un équivalent existe sur le site (exclut `attach`).
 */
export interface PublishConfirm {
  uncertain?: boolean; unreviewed?: boolean; overwrite?: boolean; createCategories?: boolean; attach?: boolean; online?: boolean; createAnyway?: boolean;
}
export type PublishOutcomeResult = "created" | "updated" | "unchanged" | "attached" | "blocked" | "failed";
/** Issue de la publication d'un bloc dans une langue. `reason` : code du blocage ou de l'erreur. */
export interface PublishOutcome {
  language: string;
  result: PublishOutcomeResult;
  reason?: string;
  /** Champ, transformation ou confirmation en cause. */
  detail?: string;
  message?: string;
  /** Rubriques absentes du site (blocage « categories_missing »). */
  categories?: string[];
  /** Articles équivalents trouvés sur le site (blocage « equivalent_found »). */
  candidates?: { postId: number; title: string; status: string; link?: string }[];
  /** La liaison avec l'article source n'a pas pu être faite : elle reste à faire à la main. */
  unlinked?: true;
  /** Statut de l'article relu sur le site (blocages « online_article », « provisional_changed »). */
  status?: string;
}
/**
 * Liaison demandée au module de langues et pas encore aboutie : écrite avant l'appel, pour qu'une réponse
 * perdue ou un arrêt se reprenne sur le brouillon que le site a peut-être créé, sans en créer un second.
 */
/**
 * Relevé du site visé pris avant de demander une liaison : le plus grand identifiant d'article présent ou,
 * s'il ne se lit pas, les identifiants des brouillons déjà là. Un brouillon que la reprise adopte est
 * forcément postérieur à ce relevé.
 */
export type IntentBaseline = { maxPostId: number } | { draftIds: number[] };
/** `baseline` absent : intention écrite avant que le relevé existe (base d'avant la version 14). */
export interface PublishIntent { documentId: number; blockKey: string; language: string; destinationId: number; sourcePostId: number; startedAt: string; baseline?: IntentBaseline }
export interface PublishRequest { destinationId: number; languages: string[]; confirm: PublishConfirm }
/** Dernière demande de publication d'un bloc. */
export interface PublishJob extends PublishRequest {
  id: number;
  documentId: number;
  blockKey: string;
  blockId: string;
  state: JobState;
  requestedAt: string;
  finishedAt?: string;
  error?: { code: string; message: string; at: string };
  /** Une issue par langue demandée, quand la demande a été traitée. */
  outcomes?: PublishOutcome[];
}
export interface PublicationStore {
  destinations: DestinationStore;
  /** Articles connus des blocs d'un document. */
  records(documentId: number): Publication[];
  /** Crée ou remplace l'article connu du bloc dans cette langue. */
  saveRecord(record: Publication): void;
  /**
   * Enregistre un article rattaché, sous le verrou d'écriture : « busy » si une demande attend ou tourne pour
   * ce bloc, « exists » si le bloc a déjà un article dans cette langue ; rien n'est alors écrit.
   */
  attach(record: Publication): "saved" | "busy" | "exists";
  /** Oublie le lien, sans rien toucher sur le site ; false s'il n'y en avait pas. */
  forget(documentId: number, blockKey: string, language: string): boolean;
  /** Oublie le lien désigné par sa propre clé, s'il est bien de ce document. */
  forgetRecord(documentId: number, id: number): boolean;
  /** Liaison en cours pour ce bloc dans cette langue ; null s'il n'y en a pas. */
  intent(documentId: number, blockKey: string, language: string): PublishIntent | null;
  /** Garde l'intention existante (sa date et son relevé) si elle vise la même destination et le même article source ; sinon la remplace. */
  saveIntent(intent: Omit<PublishIntent, "startedAt">): PublishIntent;
  clearIntent(documentId: number, blockKey: string, language: string): void;
  /** Bloc et langue auxquels cet article du site est déjà lié, dans n'importe quel document ; null s'il ne l'est pas. */
  linkOf(destinationId: number, sitePath: string, postId: number): { documentId: number; blockId: string; language: string } | null;
  /** Couples chemin ↔ identifiant de site qu'une liaison aboutie a prouvés pour cette destination. */
  verifiedSites(destinationId: number): { sitePath: string; blogId: number }[];
  /** Nombre d'articles connus rattachés à une destination, et leur oubli en bloc. */
  countForDestination(destinationId: number): number;
  forgetDestination(destinationId: number): number;
  /** Dernière demande de chaque bloc d'un document. */
  jobs(documentId: number): PublishJob[];
  /** Met en file ; « busy » : une demande attend ou tourne déjà pour ce bloc ; « missing » : document ou bloc inconnu. */
  request(documentId: number, blockId: string, request: PublishRequest): "queued" | "busy" | "missing";
  /** false si rien n'attend ni ne tourne pour ce bloc ; interrompt l'appel en cours. */
  cancel(documentId: number, blockId: string): boolean;
  /** Travaux (pages) du document qui portent au moins une relecture. */
  reviewedJobs(documentId: number): Set<number>;
  /** Par document : nombre de blocs ayant au moins un article sur un site. */
  publishedBlocks(documentId: number): number;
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
