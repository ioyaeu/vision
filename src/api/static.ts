// Fichiers de l'interface web : la page d'accueil et ce qui est sous assets/, rien d'autre.
import { readFile, realpath } from "node:fs/promises";
import { extname, join, sep } from "node:path";

const TYPES: Record<string, string> = {
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".woff2": "font/woff2",
};
const HTML = "text/html; charset=utf-8";

/** Ni script ni style en ligne, aucune ressource externe, aucune inclusion dans une autre page. */
export const CONTENT_SECURITY_POLICY =
  "default-src 'self'; img-src 'self' blob:; style-src 'self'; script-src 'self'; " +
  "object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'";
/** Réponses qui ne sont pas des pages (JSON, image, export) : rien ne s'y charge ni ne s'y exécute. */
export const DATA_SECURITY_POLICY = "default-src 'none'";

export interface StaticFile { type: string; bytes: Buffer }

/**
 * Lit un fichier seulement si son chemin réel, liens résolus, reste sous le dossier donné.
 * Tout échec (absent, dossier, lien vers l'extérieur) rend null, sans distinction.
 */
async function readInside(dir: string, segments: string[], type: string): Promise<StaticFile | null> {
  try {
    const root = await realpath(dir);
    const file = await realpath(join(root, ...segments));
    if (!file.startsWith(root + sep)) return null;
    return { type, bytes: await readFile(file) };
  } catch {
    return null;
  }
}

export const readIndex = (webDir: string): Promise<StaticFile | null> => readInside(webDir, ["index.html"], HTML);

/** `encoded` : la partie de l'adresse après « /assets/ », telle que reçue (encore encodée). */
export async function readAsset(webDir: string, encoded: string): Promise<StaticFile | null> {
  let segments: string[];
  try {
    // Chaque segment est décodé à part : un « / » encodé reste dans son segment et y est refusé.
    segments = encoded.split("/").map(decodeURIComponent);
  } catch {
    return null;
  }
  // Ni segment vide, ni « . » ou « .. », ni fichier caché, ni séparateur ou caractère de contrôle.
  if (segments.some((segment) => segment === "" || segment.startsWith(".") || /[/\\\p{Cc}]/u.test(segment))) return null;
  const type = TYPES[extname(segments.at(-1)!).toLowerCase()];
  if (!type) return null;
  return readInside(join(webDir, "assets"), segments, type);
}
