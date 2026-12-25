// Images des pages : un fichier par contenu, nommé par son empreinte SHA-256.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export function saveImage(dir: string, bytes: Buffer): string {
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const file = join(dir, sha256);
  if (!existsSync(file)) {
    mkdirSync(dir, { recursive: true });
    // Écriture vidée sur le disque puis renommage : ni arrêt ni coupure de courant ne laissent un
    // fichier tronqué sous l'empreinte.
    const temporary = `${file}.${process.pid}.tmp`;
    writeFileSync(temporary, bytes, { flush: true });
    renameSync(temporary, file);
  }
  return sha256;
}

export const readImage = (dir: string, sha256: string): Buffer => readFileSync(join(dir, sha256));
