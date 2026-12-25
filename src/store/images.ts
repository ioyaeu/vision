// Images des pages : un fichier par contenu, nommé par son empreinte SHA-256.
import { createHash } from "node:crypto";
import { closeSync, constants, existsSync, mkdirSync, openSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export function saveImage(dir: string, bytes: Buffer): string {
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const file = join(dir, sha256);
  if (!existsSync(file)) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    // Écriture vidée sur le disque puis renommage : ni arrêt ni coupure de courant ne laissent un
    // fichier tronqué sous l'empreinte.
    const temporary = `${file}.${process.pid}.tmp`;
    writeFileSync(temporary, bytes, { flush: true, mode: 0o600 });
    renameSync(temporary, file);
  }
  return sha256;
}

const SHA256 = /^[0-9a-f]{64}$/;
// Un lien symbolique posé à la place d'une image n'est pas suivi (sans effet sous Windows).
const READ_NO_FOLLOW = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0);

/**
 * Lit une image par son empreinte. Le nom vient de la base : tout ce qui n'est pas une empreinte
 * est refusé, pour ne jamais lire un fichier hors du dossier des images.
 */
export function readImage(dir: string, sha256: string): Buffer {
  if (!SHA256.test(sha256)) throw Object.assign(new Error("empreinte d'image invalide"), { code: "ENOENT" });
  const file = openSync(join(dir, sha256), READ_NO_FOLLOW);
  try {
    return readFileSync(file);
  } finally {
    closeSync(file);
  }
}
