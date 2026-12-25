// Effacement des fichiers d'image d'une page supprimée : l'original, nommé par son empreinte, et ses
// versions préparées en cache. Rien n'est jamais effacé hors de ces deux dossiers, et un original n'est
// effacé que si la base l'a désigné (voir « pending_removals » dans store.ts) : jamais « à l'aveugle ».
import { readdirSync, unlinkSync } from "node:fs";
import { dirname, resolve } from "node:path";

const IMAGE = /^[0-9a-f]{64}$/;
const PREPARED = /^[0-9a-f]{64}\.[0-9a-f]{16}$/;

export interface Removal {
  removed: number; failed: number; codes: Set<string>;
  /** Empreintes dont un fichier au moins est resté : leur effacement est à reprendre. */
  failedHashes: Set<string>;
}

function names(dir: string): string[] {
  try {
    return readdirSync(dir);
  } catch {
    return []; // dossier absent : rien à effacer
  }
}

/** Empreintes des originaux présents dans le dossier des images. */
export function storedHashes(imageDir: string): string[] {
  return names(imageDir).filter((name) => IMAGE.test(name));
}

/**
 * Retire du cache les images préparées dont l'original n'est plus dans le dossier des images : le cache
 * se reconstitue, et une entrée sans original ne sert plus à rien. Les originaux ne sont pas touchés.
 */
export function removeStalePrepared(imageDir: string, preparedDir: string): { removed: number; failed: number } {
  const result = { removed: 0, failed: 0 };
  const stale = names(preparedDir).filter((name) => PREPARED.test(name));
  if (stale.length === 0) return result;
  const originals = new Set(storedHashes(imageDir));
  const root = resolve(preparedDir);
  for (const name of stale) {
    const file = resolve(root, name);
    if (originals.has(name.slice(0, 64)) || dirname(file) !== root) continue;
    try {
      unlinkSync(file);
      result.removed++;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") result.failed++;
    }
  }
  return result;
}

/**
 * Efface l'original et les images préparées de chaque empreinte. Les noms viennent de la base : tout
 * ce qui n'est pas une empreinte est ignoré, et le chemin résolu doit rester un fichier direct du
 * dossier. Un lien symbolique posé à la place d'une image est retiré sans être suivi. Une erreur
 * n'interrompt rien : elle est comptée, avec son code.
 */
export function removeImageFiles(imageDir: string, preparedDir: string, hashes: Iterable<string>): Removal {
  const result: Removal = { removed: 0, failed: 0, codes: new Set(), failedHashes: new Set() };
  const wanted = new Set([...hashes].filter((sha256) => IMAGE.test(sha256)));
  if (wanted.size === 0) return result;

  const remove = (dir: string, name: string, pattern: RegExp, sha256: string) => {
    const root = resolve(dir);
    const file = resolve(root, name);
    if (!pattern.test(name) || dirname(file) !== root) return;
    try {
      unlinkSync(file);
      result.removed++;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code ?? "inconnu";
      if (code === "ENOENT") return; // déjà absent
      result.failed++;
      result.codes.add(code);
      result.failedHashes.add(sha256);
    }
  };
  for (const sha256 of wanted) remove(imageDir, sha256, IMAGE, sha256);
  for (const name of names(preparedDir)) {
    if (PREPARED.test(name) && wanted.has(name.slice(0, 64))) remove(preparedDir, name, PREPARED, name.slice(0, 64));
  }
  return result;
}
