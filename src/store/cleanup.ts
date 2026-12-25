// Effacement des fichiers d'image que plus aucune page ne référence : l'original, nommé par son
// empreinte, et ses versions préparées en cache. Rien n'est jamais effacé hors de ces deux dossiers.
import { readdirSync, unlinkSync } from "node:fs";
import { dirname, resolve } from "node:path";

const IMAGE = /^[0-9a-f]{64}$/;
const PREPARED = /^[0-9a-f]{64}\.[0-9a-f]{16}$/;

export interface Removal { removed: number; failed: number; codes: Set<string> }

function names(dir: string): string[] {
  try {
    return readdirSync(dir);
  } catch {
    return []; // dossier absent : rien à effacer
  }
}

/** Empreintes ayant au moins un fichier dans l'un des deux dossiers. */
export function storedHashes(imageDir: string, preparedDir: string): string[] {
  return [...new Set([
    ...names(imageDir).filter((name) => IMAGE.test(name)),
    ...names(preparedDir).filter((name) => PREPARED.test(name)).map((name) => name.slice(0, 64)),
  ])];
}

/**
 * Efface l'original et les images préparées de chaque empreinte. Les noms viennent de la base : tout
 * ce qui n'est pas une empreinte est ignoré, et le chemin résolu doit rester un fichier direct du
 * dossier. Un lien symbolique posé à la place d'une image est retiré sans être suivi. Une erreur
 * n'interrompt rien : elle est comptée, avec son code.
 */
export function removeImageFiles(imageDir: string, preparedDir: string, hashes: Iterable<string>): Removal {
  const result: Removal = { removed: 0, failed: 0, codes: new Set() };
  const wanted = new Set([...hashes].filter((sha256) => IMAGE.test(sha256)));
  if (wanted.size === 0) return result;

  const remove = (dir: string, name: string, pattern: RegExp) => {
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
    }
  };
  for (const sha256 of wanted) remove(imageDir, sha256, IMAGE);
  for (const name of names(preparedDir)) {
    if (PREPARED.test(name) && wanted.has(name.slice(0, 64))) remove(preparedDir, name, PREPARED);
  }
  return result;
}
