// Essai de la détection du cadre de la feuille sur une image.
//   node tools/detect-page.ts <image> [--out <fichier>] [--margin <fraction>]
// Affiche le cadre proposé et sa confiance ; avec --out, écrit l'image recadrée.
import { readFile, writeFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { MIN_CONFIDENCE, detectPage, prepare } from "../src/images/index.ts";

const USAGE = "Usage : node tools/detect-page.ts <image> [--out <fichier>] [--margin <fraction>]";

async function main(): Promise<number> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { out: { type: "string" }, margin: { type: "string" }, help: { type: "boolean", short: "h" } },
  });
  if (values.help || positionals.length !== 1) {
    console.error(USAGE);
    return values.help ? 0 : 2;
  }
  const image = await readFile(positionals[0]!);
  const original = await prepare(image);
  const start = performance.now();
  // Seuil nul : le meilleur candidat est montré même quand il ne serait pas proposé.
  const found = await detectPage(image, {
    minConfidence: 0,
    ...(values.margin === undefined ? {} : { margin: Number(values.margin) }),
  });
  const duration = performance.now() - start;

  console.log(`image      : ${original.width} × ${original.height} (${original.mime})`);
  console.log(`durée      : ${duration.toFixed(0)} ms`);
  if (!found) {
    console.log("cadre      : aucun (la page entière serait gardée)");
    return 0;
  }
  const { box, confidence } = found;
  const sure = confidence >= MIN_CONFIDENCE;
  const percent = (value: number) => `${(value * 100).toFixed(1)} %`;
  console.log(`cadre      : x ${percent(box.x)}, y ${percent(box.y)}, largeur ${percent(box.width)}, hauteur ${percent(box.height)}`);
  console.log(`en pixels  : ${Math.round(box.x * original.width)}, ${Math.round(box.y * original.height)}, ${Math.round(box.width * original.width)} × ${Math.round(box.height * original.height)}`);
  console.log(`confiance  : ${confidence.toFixed(2)} (seuil ${MIN_CONFIDENCE}) : ${sure ? "cadre proposé" : "trop faible, la page entière serait gardée"}`);
  console.log(`pixels     : ${percent(box.width * box.height)} de l'image d'origine`);
  console.log(`json       : ${JSON.stringify(box)}`);
  if (values.out) {
    const cropped = await prepare(image, { crop: box });
    await writeFile(values.out, cropped.bytes);
    console.log(`écrit      : ${values.out} (${cropped.width} × ${cropped.height}, ${cropped.mime})`);
  }
  return 0;
}

main().then((code) => { process.exitCode = code; }, (error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
