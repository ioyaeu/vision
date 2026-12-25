// Images préparées (tournées, recadrées), gardées sur disque à côté des originaux : un fichier par
// couple empreinte de l'original + préparation. Le cache se recalcule : le supprimer ne perd rien.
import { closeSync, constants, mkdirSync, openSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { preparationKey } from "../images/index.ts";
import type { PagePreparation } from "../types.ts";

/** Rend les octets de l'image préparée ; lève une ImageError si le traitement est impossible. */
export type PrepareImage = (image: Buffer, preparation: PagePreparation) => Promise<Buffer>;

const SHA256 = /^[0-9a-f]{64}$/;
const READ_NO_FOLLOW = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0);

function readCached(file: string): Buffer | null {
  let descriptor: number;
  try {
    descriptor = openSync(file, READ_NO_FOLLOW);
  } catch {
    return null; // absent, ou lien symbolique posé à sa place : l'image est recalculée
  }
  try {
    return readFileSync(descriptor);
  } finally {
    closeSync(descriptor);
  }
}

export function createPreparedCache(dir: string, prepareImage: PrepareImage) {
  /** Calculs en cours, par fichier de cache : des demandes simultanées de la même image n'en lancent qu'un. */
  const running = new Map<string, Promise<Buffer>>();

  /** `readOriginal` n'est appelé que si l'image préparée n'est pas déjà en cache. */
  return async function prepared(sha256: string, preparation: PagePreparation, readOriginal: () => Buffer): Promise<Buffer> {
    if (!SHA256.test(sha256)) throw Object.assign(new Error("empreinte d'image invalide"), { code: "ENOENT" });
    const file = join(dir, `${sha256}.${preparationKey(preparation)}`);
    const cached = readCached(file);
    if (cached) return cached;
    const pending = running.get(file);
    if (pending) return pending;
    const work = compute(file, preparation, readOriginal).finally(() => running.delete(file));
    running.set(file, work);
    return work;
  };

  async function compute(file: string, preparation: PagePreparation, readOriginal: () => Buffer): Promise<Buffer> {
    const bytes = await prepareImage(readOriginal(), preparation);
    try {
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      // Écriture puis renommage : une lecture concurrente ne voit jamais un fichier partiel.
      const temporary = `${file}.${process.pid}.tmp`;
      writeFileSync(temporary, bytes, { mode: 0o600 });
      renameSync(temporary, file);
    } catch {
      // Disque plein ou dossier en lecture seule : l'image est rendue, elle sera recalculée la prochaine fois.
    }
    return bytes;
  }
}
