import assert from "node:assert/strict";
import { test } from "node:test";
import sharp from "sharp";
import { DEFAULT_MARGIN, MIN_CONFIDENCE, detectPage, prepare } from "../src/images/index.ts";
import { fractions, png, textLines } from "./images-helpers.ts";
import type { Box, Scene, Shape } from "./images-helpers.ts";

/** Chaque bord du cadre doit tomber à moins de 3 % de l'image du bord attendu. */
const TOLERANCE = 0.03;

function assertBox(actual: Box, expected: Box, tolerance = TOLERANCE): void {
  const edges = (box: Box) => [box.x, box.y, box.x + box.width, box.y + box.height];
  const names = ["gauche", "haut", "droite", "bas"];
  edges(actual).forEach((value, index) => {
    const wanted = edges(expected)[index]!;
    assert.ok(Math.abs(value - wanted) <= tolerance, `bord ${names[index]} : ${value.toFixed(4)} au lieu de ${wanted.toFixed(4)}`);
  });
}

async function expectSheet(scene: Scene, sheet: Shape): Promise<void> {
  const found = await detectPage(await png(scene), { margin: 0 });
  assert.ok(found, "aucun cadre trouvé");
  assert.ok(found.confidence >= MIN_CONFIDENCE && found.confidence <= 1, `confiance ${found.confidence}`);
  assertBox(found.box, fractions(scene, sheet));
}

/** Le cas de référence : capture 3840 × 2160 d'une visionneuse, trois cadres emboîtés. */
function viewer(angle = 1.5): { scene: Scene; sheet: Shape } {
  const sheet: Shape = { cx: 1920, cy: 1010, w: 1560, h: 1900, value: 205, angle };
  const scene: Scene = {
    width: 3840, height: 2160, background: 236, noise: 4,
    shapes: [
      { cx: 1920, cy: 1000, w: 1640, h: 2000, value: 8 },   // fond noir de la numérisation
      sheet, ...textLines(sheet),
      { cx: 3640, cy: 120, w: 280, h: 160, value: 255 },    // panneau de boutons
      { cx: 1920, cy: 2110, w: 1640, h: 100, value: 8 },    // numérisation suivante, sous une bande claire
      { cx: 1920, cy: 2135, w: 1540, h: 50, value: 205 },   // bord de la page suivante
    ],
  };
  return { scene, sheet };
}

/**
 * Les captures réelles : fond de visionneuse uni à 241, bande de numérisation de 28 % à 72 % de
 * la largeur, liseré noir à gauche, en haut (mince) et en bas, mais le papier (190 à 226) va
 * jusqu'au bord droit de la bande et y touche le fond clair. `left` place le bord gauche du papier.
 */
function capture(options: { left?: number; angle?: number; gap?: boolean; panelOnBand?: boolean } = {}): { scene: Scene; expected: Box } {
  const { left = 1190, angle = 0, gap = true, panelOnBand = false } = options;
  const band = { x0: 1075, x1: 2765 };
  // De travers, la feuille déborde de la bande à droite : le fond de la visionneuse la coupe.
  const right = angle === 0 ? band.x1 : band.x1 + 60;
  const sheet: Shape = { cx: (left + right) / 2, cy: 955, w: right - left, h: 1850, value: 208, noise: 18, angle };
  const scene: Scene = {
    width: 3840, height: 2160, background: 241,
    shapes: [
      { cx: (band.x0 + band.x1) / 2, cy: gap ? 1000 : 1080, w: band.x1 - band.x0, h: gap ? 2000 : 2160, value: 2 },
      sheet,
      { cx: sheet.cx - 150, cy: 1150, w: 500, h: 300, value: 185, noise: 10, angle },   // tache plus sombre du papier
      { cx: sheet.cx, cy: 600, w: 260, h: 40, value: 241, angle },                      // reflet au niveau du fond
      { cx: band.x1 - 60, cy: 1400, w: 120, h: 60, value: 240 },                        // reflet contre le fond
      ...textLines({ ...sheet, w: sheet.w * 0.9 }),
      { cx: (band.x1 + 3840) / 2, cy: 1080, w: 3840 - band.x1, h: 2160, value: 241 },   // fond à droite de la bande
      { cx: 3640, cy: 120, w: 280, h: 160, value: 255 },                                // panneau de boutons
      ...(panelOnBand ? [{ cx: band.x1 + 70, cy: 90, w: 180, h: 120, value: 255 }] : []),
      ...(gap ? [{ cx: (band.x0 + band.x1) / 2, cy: 2100, w: band.x1 - band.x0, h: 120, value: 2 }] : []),
      { cx: (band.x0 + band.x1) / 2 + 60, cy: 2130, w: band.x1 - band.x0 - 120, h: 60, value: 210, noise: 12 }, // page suivante
    ],
  };
  const frame = fractions(scene, sheet);
  const x1 = Math.min(frame.x + frame.width, band.x1 / scene.width);
  return { scene, expected: { x: frame.x, y: Math.max(0, frame.y), width: x1 - frame.x, height: frame.height - Math.max(0, -frame.y) } };
}

async function expectCapture(options: Parameters<typeof capture>[0]): Promise<void> {
  const { scene, expected } = capture(options);
  const found = await detectPage(await png(scene), { margin: 0 });
  assert.ok(found, "aucun cadre trouvé");
  assert.ok(found.confidence >= MIN_CONFIDENCE && found.confidence <= 1, `confiance ${found.confidence}`);
  assertBox(found.box, expected);
}

test("capture réelle : le papier touche le fond clair à droite de la bande", async () => {
  await expectCapture({});
});

test("capture réelle : papier décalé, le noir occupe une large part à gauche", async () => {
  await expectCapture({ left: 1750 });
});

test("capture réelle : feuille de travers coupée par le bord de la bande", async () => {
  await expectCapture({ angle: 1 });
  await expectCapture({ angle: -1.5, left: 1300 });
});

test("capture réelle : page suivante sans bande claire de séparation", async () => {
  await expectCapture({ gap: false });
});

test("capture réelle : panneau blanc accolé à la bande", async () => {
  await expectCapture({ panelOnBand: true });
});

test("page blanche avec un grand bloc sombre : le bloc n'est pas pris pour une feuille", async () => {
  const sheet: Shape = { cx: 450, cy: 600, w: 900, h: 1200, value: 241 };
  const block: Shape = { cx: 450, cy: 600, w: 600, h: 800, value: 60 };
  const scene: Scene = { width: 900, height: 1200, background: 241, shapes: [block, ...textLines({ ...block, w: 700 }, 241)] };
  assert.equal(await detectPage(await png(scene)), null);
  assert.equal(await detectPage(await png({ ...scene, shapes: [block, ...textLines(sheet, 60)] })), null);
});

test("feuille claire sur fond sombre", async () => {
  const sheet: Shape = { cx: 620, cy: 440, w: 700, h: 760, value: 225 };
  await expectSheet({ width: 1200, height: 900, background: 20, noise: 6, shapes: [sheet, ...textLines(sheet)] }, sheet);
});

test("feuille légèrement de travers : le cadre englobe toute la feuille", async () => {
  for (const angle of [-4, 2.5, 5]) {
    const sheet: Shape = { cx: 450, cy: 620, w: 600, h: 900, value: 215, angle };
    await expectSheet({ width: 900, height: 1200, background: 25, noise: 8, shapes: [sheet, ...textLines(sheet)] }, sheet);
  }
});

test("feuille qui touche un bord de l'image", async () => {
  const sheet: Shape = { cx: 450, cy: 520, w: 640, h: 1040, value: 220 };
  await expectSheet({ width: 900, height: 1200, background: 15, noise: 5, shapes: [sheet, ...textLines(sheet)] }, sheet);
});

test("le cadre est celui de la feuille, pas du bloc de texte", async () => {
  const sheet: Shape = { cx: 600, cy: 450, w: 620, h: 800, value: 230 };
  const block: Shape = { cx: 600, cy: 450, w: 400, h: 500, value: 120 };
  await expectSheet({ width: 1200, height: 900, background: 10, shapes: [sheet, block] }, sheet);
});

test("capture d'une visionneuse : la feuille seule, sans panneau ni page suivante", async () => {
  const { scene, sheet } = viewer();
  await expectSheet(scene, sheet);
});

test("capture d'une visionneuse : la feuille droite ou penchée de l'autre côté", async () => {
  for (const angle of [0, -1]) {
    const { scene, sheet } = viewer(angle);
    await expectSheet(scene, sheet);
  }
});

test("panneau d'interface posé sur le fond sombre", async () => {
  const sheet: Shape = { cx: 520, cy: 470, w: 640, h: 780, value: 210, angle: 1 };
  const panel: Shape = { cx: 1100, cy: 60, w: 140, h: 80, value: 255 };
  await expectSheet({ width: 1200, height: 900, background: 12, noise: 4, shapes: [sheet, panel, ...textLines(sheet)] }, sheet);
});

test("début de page suivante en bas : la page entière est retenue", async () => {
  const sheet: Shape = { cx: 450, cy: 520, w: 700, h: 900, value: 215 };
  const next: Shape = { cx: 450, cy: 1150, w: 700, h: 100, value: 215 };
  await expectSheet({ width: 900, height: 1200, background: 18, noise: 5, shapes: [sheet, next, ...textLines(sheet)] }, sheet);
});

test("image déjà recadrée : aucun cadre", async () => {
  const sheet: Shape = { cx: 450, cy: 600, w: 900, h: 1200, value: 228 };
  assert.equal(await detectPage(await png({ width: 900, height: 1200, background: 228, noise: 6, shapes: textLines(sheet) })), null);
});

test("page sombre : aucun cadre", async () => {
  assert.equal(await detectPage(await png({ width: 900, height: 1200, background: 35, noise: 10, shapes: [] })), null);
  const sheet: Shape = { cx: 450, cy: 600, w: 600, h: 800, value: 40 };
  assert.equal(await detectPage(await png({ width: 900, height: 1200, background: 225, noise: 5, shapes: [sheet] })), null);
});

test("bruit : aucun cadre", async () => {
  assert.equal(await detectPage(await png({ width: 800, height: 800, background: 128, noise: 127, shapes: [] })), null);
  // Bruit grossier, qui survit à la réduction.
  const coarse = await sharp(await png({ width: 80, height: 80, background: 128, noise: 127, shapes: [] }))
    .resize(800, 800, { kernel: "nearest" }).png().toBuffer();
  assert.equal(await detectPage(coarse), null);
});

test("contraste trop faible : aucun cadre", async () => {
  const sheet: Shape = { cx: 450, cy: 600, w: 600, h: 800, value: 140 };
  assert.equal(await detectPage(await png({ width: 900, height: 1200, background: 120, noise: 4, shapes: [sheet] })), null);
});

test("un seuil de confiance nul rend le meilleur candidat avec sa confiance", async () => {
  const sheet: Shape = { cx: 450, cy: 600, w: 900, h: 1200, value: 228 };
  const image = await png({ width: 900, height: 1200, background: 228, noise: 6, shapes: textLines(sheet) });
  const found = await detectPage(image, { minConfidence: 0 });
  if (found) assert.ok(found.confidence < MIN_CONFIDENCE);
});

test("marge de sécurité : 2 % par défaut, paramétrable, bornée à l'image", async () => {
  const sheet: Shape = { cx: 600, cy: 420, w: 700, h: 800, value: 225 };
  const scene: Scene = { width: 1200, height: 900, background: 20, shapes: [sheet] };
  const image = await png(scene);
  const tight = (await detectPage(image, { margin: 0 }))!.box;
  assert.equal(DEFAULT_MARGIN, 0.02);

  const grow = (margin: number): Box => {
    const x = Math.max(0, tight.x - margin), y = Math.max(0, tight.y - margin);
    return { x, y, width: Math.min(1, tight.x + tight.width + margin) - x, height: Math.min(1, tight.y + tight.height + margin) - y };
  };
  assertBox((await detectPage(image))!.box, grow(0.02), 1e-9);
  assertBox((await detectPage(image, { margin: 0.05 }))!.box, grow(0.05), 1e-9);

  // La feuille est à 20 px du haut : une marge de 10 % ne sort pas de l'image.
  const wide = (await detectPage(image, { margin: 0.1 }))!.box;
  assert.equal(wide.y, 0);
  assert.ok(wide.x >= 0 && wide.x + wide.width <= 1 && wide.y + wide.height <= 1);
  await assert.rejects(detectPage(image, { margin: -0.1 }));
  await assert.rejects(detectPage(image, { margin: 0.6 }));
});

test("le cadre trouvé sert tel quel à prepare", async () => {
  const sheet: Shape = { cx: 600, cy: 420, w: 700, h: 800, value: 225 };
  const image = await png({ width: 1200, height: 900, background: 20, shapes: [sheet] });
  const found = (await detectPage(image))!;
  const result = await prepare(image, { crop: found.box });
  assert.ok(Math.abs(result.width - 748) <= 8 && Math.abs(result.height - 836) <= 8, `${result.width} × ${result.height}`);
});

test("le cadre suit la rotation demandée", async () => {
  const sheet: Shape = { cx: 500, cy: 300, w: 500, h: 400, value: 225 };
  const scene: Scene = { width: 1200, height: 900, background: 20, shapes: [sheet] };
  const found = (await detectPage(await png(scene), { margin: 0, rotation: 90 }))!;
  // Après un quart de tour à droite : x' = 1 - (y + hauteur), y' = x.
  const flat = fractions(scene, sheet);
  assertBox(found.box, { x: 1 - flat.y - flat.height, y: flat.x, width: flat.height, height: flat.width });
});

test("un fichier qui n'est pas une image est refusé", async () => {
  await assert.rejects(detectPage(Buffer.from("pas une image")));
});

test("durée : une image 3840 × 2160 est analysée en moins de 2 s", async () => {
  const image = await png(viewer().scene);
  await detectPage(image); // premier appel : chargement de sharp
  const durations: number[] = [];
  for (let i = 0; i < 3; i++) {
    const start = performance.now();
    assert.ok(await detectPage(image));
    durations.push(performance.now() - start);
  }
  const worst = Math.max(...durations);
  console.log(`détection 3840 × 2160 : ${durations.map((d) => `${d.toFixed(0)} ms`).join(", ")}`);
  assert.ok(worst < 2000, `${worst.toFixed(0)} ms`);
});
