// Le dossier de données contient des documents personnels : il est créé lisible du seul propriétaire.
import { mkdirSync, statSync } from "node:fs";

export function createDataDir(dataDir: string): void {
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
}

/**
 * Avertissement à journaliser quand un dossier de données existant est accessible au groupe ou aux
 * autres comptes du poste, avec la commande qui le réserve à son propriétaire ; null s'il n'y a rien à
 * dire. Les droits d'un dossier existant ne sont jamais modifiés d'office.
 */
export function dataDirWarning(dataDir: string): string | null {
  if (process.platform === "win32") return null;
  let mode: number;
  try {
    mode = statSync(dataDir).mode & 0o777;
  } catch {
    return null; // pas encore créé : il le sera en 700
  }
  if ((mode & 0o077) === 0) return null;
  const quoted = `'${dataDir.replaceAll("'", "'\\''")}'`;
  return `vision : le dossier de données ${dataDir} est accessible à d'autres comptes de ce poste (droits ${mode.toString(8)}) : ` +
    `images, base et clé de chiffrement y sont lisibles. Pour le réserver à votre compte : chmod -R go-rwx ${quoted}`;
}
