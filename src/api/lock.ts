// Un seul service traite la file d'un dossier de données.
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { createDataDir } from "../store/data-dir.ts";

/**
 * Verrou exclusif tenu tant que le service vit. C'est un verrou de fichier posé par SQLite :
 * le système le libère même après un arrêt brutal, il n'y a donc jamais de verrou périmé.
 */
export function acquireServeLock(dataDir: string): () => void {
  createDataDir(dataDir);
  const lock = new DatabaseSync(join(dataDir, "serve.lock"));
  try {
    lock.exec("BEGIN EXCLUSIVE");
  } catch (error) {
    lock.close();
    if ((error as { errcode?: number }).errcode !== 5) throw error; // 5 = SQLITE_BUSY
    throw new Error(`Un service tourne déjà sur ${dataDir} : un seul traite la file à la fois.`);
  }
  return () => lock.close();
}
