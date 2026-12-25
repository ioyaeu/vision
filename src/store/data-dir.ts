// Le dossier de données contient des documents personnels : il est créé lisible du seul propriétaire.
import { mkdirSync } from "node:fs";

export function createDataDir(dataDir: string): void {
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
}
