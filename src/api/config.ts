// Configuration par variables d'environnement.
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

export interface Config {
  dataDir: string;
  host: string;
  port: number;
  origins: string[];
  ollamaUrl?: string;
  maxImageBytes: number;
}

export const PROFILES_DIR = fileURLToPath(new URL("../../profiles", import.meta.url));
/** Interface web servie par le service (fichiers statiques, sans compilation). */
export const WEB_DIR = fileURLToPath(new URL("../../web", import.meta.url));
// Dans le dépôt, où qu'on lance la commande : data/ y est ignoré par git.
const DEFAULT_DATA_DIR = fileURLToPath(new URL("../../data", import.meta.url));

/** Entier borné lu parmi des textes nommés (environnement, adresse) ; absent ou vide : la valeur par défaut. */
export function integer<Fallback extends number | undefined>(
  values: Record<string, string | undefined>, name: string, fallback: Fallback, min: number, max: number,
): number | Fallback {
  const text = values[name];
  if (!text) return fallback;
  const value = Number(text);
  if (!/^\d+$/.test(text) || value < min || value > max) {
    throw new Error(`${name} : un entier entre ${min} et ${max} est attendu.`);
  }
  return value;
}

export function loadConfig(env: Record<string, string | undefined>): Config {
  return {
    dataDir: env.VISION_DATA ? resolve(env.VISION_DATA) : DEFAULT_DATA_DIR,
    host: env.VISION_HOST || "127.0.0.1",
    port: integer(env, "VISION_PORT", 8377, 0, 65535),
    origins: (env.VISION_ORIGINS ?? "").split(",").map((origin) => origin.trim()).filter(Boolean),
    // Variable dédiée seulement ; à défaut, l'adresse locale du fournisseur (http://localhost:11434).
    ollamaUrl: env.VISION_OLLAMA_URL?.trim() || undefined,
    maxImageBytes: integer(env, "VISION_MAX_IMAGE_BYTES", 30 * 1024 * 1024, 1, 256 * 1024 * 1024),
  };
}
