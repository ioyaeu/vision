// Lecteur facultatif de la double passe : le texte est reconnu par le framework Vision d'Apple, au
// moyen d'un petit programme Swift compilé à part. macOS seulement, rien d'autre n'en dépend.
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { childEnv } from "./child-env.ts";
import { ProviderError, abbreviate } from "./common.ts";

export const APPLE_VISION = "apple-vision";

const BINARY = fileURLToPath(new URL("../../tools/bin/apple-vision-ocr", import.meta.url));
const MAX_OUTPUT_BYTES = 1024 * 1024;

// Le lecteur n'est proposé que s'il peut tourner : programme de remplacement désigné, ou macOS compilé.
export function appleVisionAvailable(): boolean {
  return Boolean(process.env.VISION_APPLE_OCR) || (process.platform === "darwin" && existsSync(BINARY));
}

export function readWithAppleVision(image: Buffer, signal: AbortSignal): Promise<string> {
  // VISION_APPLE_OCR désigne un autre programme de même usage : image sur l'entrée, texte en sortie.
  const override = process.env.VISION_APPLE_OCR;
  if (!override && process.platform !== "darwin") {
    throw new ProviderError("provider", "Le lecteur Apple Vision n'existe que sur macOS : choisissez un modèle lecteur.");
  }
  return new Promise((resolve, reject) => {
    // L'image passe par l'entrée standard : aucune copie de la page n'est écrite sur disque.
    const child = execFile(override || BINARY, [], { signal, maxBuffer: MAX_OUTPUT_BYTES, env: childEnv() }, (error, stdout, stderr) => {
      if (!error) return resolve(stdout);
      const missing = (error as NodeJS.ErrnoException).code === "ENOENT";
      reject(new ProviderError(
        "provider",
        missing
          ? "Le lecteur Apple Vision n'est pas compilé. Lancez : npm run build:apple-vision"
          : `Apple Vision : ${abbreviate(stderr.trim() || "la lecture a échoué")}`,
      ));
    });
    child.stdin?.on("error", () => {}); // le programme peut finir avant d'avoir tout lu
    child.stdin?.end(image);
  });
}
