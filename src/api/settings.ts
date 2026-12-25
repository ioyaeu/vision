// Réglages des fournisseurs : clés d'API (coffre chiffré de la base, sinon variable VISION_… de
// l'environnement ; une variable de clé sans ce préfixe n'est jamais lue), test de
// connexion et modèles disponibles gardés en mémoire. Une clé ne sort d'ici que vers son fournisseur :
// jamais dans une réponse, un journal ni un message d'erreur.
import { ProviderError } from "../providers/common.ts";
import { environmentKey, missingKeyMessage } from "../providers/cloud.ts";
import { keyVariableOf, listModels, listOcrModels, testConnection } from "../providers/models.ts";
import type { ConnectionResult, ModelInfo } from "../providers/models.ts";
import { VaultError, decrypt, describe, encrypt } from "../secrets/vault.ts";
import type { Provider, SecretStore } from "../types.ts";

export interface KeyStatus {
  /** D'où vient la clé employée : la clé enregistrée prime, la variable VISION_… ne sert qu'à défaut. */
  source: "env" | "stored" | null;
  /** Fin de la clé réellement employée ; jamais celle d'une clé masquée. */
  lastFour?: string;
  updatedAt?: string;
  /** Clé enregistrée que la clé maître actuelle ne déchiffre pas : à ressaisir. */
  unreadable?: true;
  /** Une variable VISION_… est aussi définie, masquée par la clé enregistrée (même illisible). */
  envAlso?: true;
}
export interface ProviderStatus { id: string; local: boolean; defaultModel: string; doublePassOf?: string; key: KeyStatus }
export type ModelList =
  | { models: ModelInfo[]; fetchedAt: string }
  | { readers: ModelInfo[]; interpreters: ModelInfo[]; fetchedAt: string };

export type SettingsErrorCode =
  | "not_found" | "invalid_request"
  | "provider_unreachable" | "provider_auth" | "provider_missing_key" | "provider_quota" | "provider_error";

/** Erreur à rendre telle quelle au client : son message ne porte jamais de clé. */
export class SettingsError extends Error {
  status: number;
  code: SettingsErrorCode;
  constructor(status: number, code: SettingsErrorCode, message: string) {
    super(message);
    this.name = "SettingsError";
    this.status = status;
    this.code = code;
  }
}

export interface ProviderSettings {
  providers(): ProviderStatus[];
  setKey(providerId: string, key: unknown): ProviderStatus;
  /** false si aucune clé n'était enregistrée. */
  deleteKey(providerId: string): ProviderStatus | false;
  test(providerId: string, signal?: AbortSignal): Promise<ConnectionResult>;
  models(providerId: string, refresh?: boolean): Promise<ModelList>;
  /** Liste gardée en mémoire, sans jamais appeler le fournisseur ; null s'il n'y en a pas encore. */
  cachedModels(providerId: string): ModelList | null;
  /** Clé à donner au fournisseur pour une extraction ; undefined si aucune n'est lisible. */
  resolveKey(providerId: string): string | undefined;
}

export interface ProviderSettingsDeps {
  secrets: SecretStore;
  masterKey: Buffer;
  env: Record<string, string | undefined>;
  listProviders: () => Provider[];
  ollamaUrl?: string;
  /** Adresse d'un fournisseur à la place de la sienne (essais sur faux serveurs). */
  baseUrls?: Record<string, string>;
}

const MIN_KEY = 8;
const MAX_KEY = 512;
const secretName = (providerId: string) => `provider-key:${providerId}`;

export function createProviderSettings(deps: ProviderSettingsDeps): ProviderSettings {
  const cache = new Map<string, ModelList>();
  const loading = new Map<string, Promise<ModelList>>();

  function find(providerId: string): Provider {
    const provider = deps.listProviders().find((candidate) => candidate.id === providerId);
    if (!provider) throw new SettingsError(404, "not_found", "Fournisseur inconnu.");
    return provider;
  }
  // Seul un fournisseur distant dont la variable est connue porte une clé.
  const variableOf = (provider: Provider) => (provider.local ? undefined : keyVariableOf(provider.id));

  function keyed(providerId: string): { provider: Provider; variable: string } {
    const provider = find(providerId);
    const variable = variableOf(provider);
    if (!variable) throw new SettingsError(400, "invalid_request", "Ce fournisseur n'emploie pas de clé d'API.");
    return { provider, variable };
  }

  type Stored = { state: "none" } | { state: "unreadable"; updatedAt: string } | { state: "ok"; key: string; updatedAt: string };
  function readStored(providerId: string): Stored {
    const row = deps.secrets.get(providerId);
    if (!row) return { state: "none" };
    try {
      return { state: "ok", key: decrypt(deps.masterKey, secretName(providerId), row.sealed), updatedAt: row.updatedAt };
    } catch (error) {
      // Clé maître perdue ou changée, valeur altérée : la clé est à ressaisir, le service continue.
      if (error instanceof VaultError) return { state: "unreadable", updatedAt: row.updatedAt };
      throw error;
    }
  }

  const fromEnv = (variable: string) => environmentKey(variable, deps.env);
  const lastFour = (key: string) => {
    const { lastFour: end } = describe(key);
    return end === "" ? {} : { lastFour: end };
  };

  function keyStatus(provider: Provider): KeyStatus {
    const variable = variableOf(provider);
    if (!variable) return { source: null };
    const stored = readStored(provider.id);
    const env = fromEnv(variable);
    const envAlso = env ? { envAlso: true as const } : {};
    if (stored.state === "ok") return { source: "stored", ...lastFour(stored.key), updatedAt: stored.updatedAt, ...envAlso };
    // Illisible : elle garde la main jusqu'à son remplacement ou sa suppression, sans repli sur l'environnement.
    if (stored.state === "unreadable") return { source: "stored", unreadable: true, updatedAt: stored.updatedAt, ...envAlso };
    return env ? { source: "env", ...lastFour(env) } : { source: null };
  }

  const status = (provider: Provider): ProviderStatus => ({
    id: provider.id, local: provider.local, defaultModel: provider.defaultModel,
    ...(provider.doublePassOf !== undefined && { doublePassOf: provider.doublePassOf }),
    key: keyStatus(provider),
  });

  function forget(provider: Provider): void {
    cache.delete(provider.id);
    loading.delete(provider.id);
  }

  // Clé à employer : l'enregistrée d'abord ; la variable VISION_… seulement si rien n'est enregistré.
  function resolve(variable: string, providerId: string): { key: string } | { unreadable: boolean } {
    const stored = readStored(providerId);
    if (stored.state === "ok") return { key: stored.key };
    if (stored.state === "unreadable") return { unreadable: true };
    const env = fromEnv(variable);
    return env ? { key: env } : { unreadable: false };
  }

  // Ce qu'il faut pour appeler le fournisseur, ou la raison de ne pas l'appeler. Sans clé lisible,
  // rien n'est envoyé.
  function access(provider: Provider): { baseUrl?: string; apiKey?: string } | { refusal: string } {
    const variable = variableOf(provider);
    if (!variable) return { baseUrl: deps.baseUrls?.[provider.id] ?? (provider.local ? deps.ollamaUrl : undefined) };
    const found = resolve(variable, provider.id);
    if (!("key" in found)) {
      return {
        refusal: found.unreadable
          ? "La clé enregistrée est illisible avec la clé de chiffrement actuelle : saisissez-la de nouveau ou supprimez-la dans l'écran Réglages."
          : missingKeyMessage(variable),
      };
    }
    return { baseUrl: deps.baseUrls?.[provider.id], apiKey: found.key };
  }

  // Les fournisseurs masquent déjà la clé ; elle est retirée ici une seconde fois, par précaution.
  const scrub = (message: string, apiKey: string | undefined) => (apiKey ? message.replaceAll(apiKey, "***") : message);

  async function fetchModels(provider: Provider): Promise<ModelList> {
    const options = access(provider);
    if ("refusal" in options) throw new SettingsError(502, "provider_missing_key", options.refusal);
    try {
      const fetchedAt = () => new Date().toISOString();
      if (provider.doublePassOf !== undefined) return { ...(await listOcrModels(options)), fetchedAt: fetchedAt() };
      return { models: await listModels(provider.id, options), fetchedAt: fetchedAt() };
    } catch (error) {
      if (!(error instanceof ProviderError)) throw error;
      const codes: Record<string, SettingsErrorCode> = {
        unreachable: "provider_unreachable", timeout: "provider_unreachable", auth: "provider_auth",
        missing_key: "provider_missing_key", quota: "provider_quota",
      };
      throw new SettingsError(502, codes[error.code] ?? "provider_error", scrub(error.message, options.apiKey));
    }
  }

  return {
    providers: () => deps.listProviders().map(status),

    setKey(providerId, key) {
      const { provider } = keyed(providerId);
      const value = typeof key === "string" ? key.trim() : "";
      // La valeur refusée n'est jamais reprise dans le message.
      if (value.length < MIN_KEY || value.length > MAX_KEY || /[^\x21-\x7e]/.test(value)) {
        throw new SettingsError(400, "invalid_request",
          `« key » doit être une clé d'API de ${MIN_KEY} à ${MAX_KEY} caractères, sans espace ni caractère accentué.`);
      }
      deps.secrets.set(provider.id, encrypt(deps.masterKey, secretName(provider.id), value));
      forget(provider);
      return status(provider);
    },

    deleteKey(providerId) {
      const { provider } = keyed(providerId);
      if (!deps.secrets.delete(provider.id)) return false;
      forget(provider);
      return status(provider);
    },

    async test(providerId, signal) {
      const provider = find(providerId);
      const options = access(provider);
      if ("refusal" in options) return { ok: false, code: "auth", message: options.refusal };
      // Un fournisseur à double passe se teste comme celui qu'il double (même serveur).
      const result = await testConnection(provider.doublePassOf ?? provider.id, { ...options, signal });
      return result.ok ? result : { ...result, message: scrub(result.message, options.apiKey) };
    },

    cachedModels: (providerId) => cache.get(find(providerId).id) ?? null,

    async models(providerId, refresh = false) {
      const provider = find(providerId);
      if (!refresh) {
        const known = cache.get(provider.id);
        if (known) return known;
      }
      // Demandes simultanées : un seul appel au fournisseur.
      let pending = loading.get(provider.id);
      if (!pending) {
        pending = fetchModels(provider).then((list) => {
          if (loading.get(provider.id) === pending) cache.set(provider.id, list);
          return list;
        }).finally(() => {
          if (loading.get(provider.id) === pending) loading.delete(provider.id);
        });
        loading.set(provider.id, pending);
      }
      return pending;
    },

    resolveKey(providerId) {
      const provider = deps.listProviders().find((candidate) => candidate.id === providerId);
      const variable = provider && variableOf(provider);
      if (!variable) return undefined;
      const found = resolve(variable, providerId);
      return "key" in found ? found.key : undefined;
    },
  };
}
