// Cadre et rotation d'une page : géométrie sans affichage (fractions, pixels, bornes, taille minimale).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import {
  FULL, HANDLES, MIN_SIZE, applyCrop, applyRotation, applyScope, clampBox, countPrepared, fromOriginal, fromPixels, isFull, isIdentity, keptShare, moveBox, normalizeRotation,
  nudgeBox, resizeBox, rotate, samePreparation, toOriginal, toPixels, toPreparation, turnBox, turnedSize,
} from "../web/assets/js/lib/crop.js";
import type { BoxLike } from "../web/assets/js/lib/crop.js";
import { parsePreparation } from "../src/images/index.ts";

const box = (x: number, y: number, width: number, height: number): BoxLike => ({ x, y, width, height });
const near = (actual: BoxLike, expected: BoxLike) => {
  for (const key of ["x", "y", "width", "height"] as const) {
    assert.ok(Math.abs(actual[key] - expected[key]) < 1e-9, `${key} : ${actual[key]} au lieu de ${expected[key]}`);
  }
};
const inside = (value: BoxLike) =>
  value.x >= 0 && value.y >= 0 && value.x + value.width <= 1 + 1e-9 && value.y + value.height <= 1 + 1e-9 &&
  value.width >= MIN_SIZE - 1e-9 && value.height >= MIN_SIZE - 1e-9;

describe("rotation", () => {
  test("quarts de tour, dans les deux sens", () => {
    assert.equal(rotate(0, 90), 90);
    assert.equal(rotate(270, 90), 0);
    assert.equal(rotate(0, -90), 270);
    assert.equal(rotate(90, 180), 270);
    assert.deepEqual([0, 90, 180, 270, 360, -90, 450].map(normalizeRotation), [0, 90, 180, 270, 0, 270, 90]);
    for (const value of [45, "90", null, undefined, Number.NaN, 1.5]) assert.equal(normalizeRotation(value), 0, String(value));
  });

  test("dimensions de l'image tournée", () => {
    assert.deepEqual(turnedSize(800, 600, 0), { width: 800, height: 600 });
    assert.deepEqual(turnedSize(800, 600, 90), { width: 600, height: 800 });
    assert.deepEqual(turnedSize(800, 600, 180), { width: 800, height: 600 });
    assert.deepEqual(turnedSize(800, 600, 270), { width: 600, height: 800 });
  });

  test("le cadre suit l'image quand on la tourne", () => {
    // Le quart en haut à gauche passe en haut à droite d'un quart de tour à droite.
    near(turnBox(box(0, 0, 0.5, 0.5), 90), box(0.5, 0, 0.5, 0.5));
    near(turnBox(box(0, 0, 0.5, 0.5), 180), box(0.5, 0.5, 0.5, 0.5));
    near(turnBox(box(0, 0, 0.5, 0.5), -90), box(0, 0.5, 0.5, 0.5));
    near(turnBox(box(0.1, 0.2, 0.3, 0.4), 90), box(0.4, 0.1, 0.4, 0.3));
    const start = box(0.1, 0.2, 0.3, 0.4);
    near(turnBox(turnBox(turnBox(turnBox(start, 90), 90), 90), 90), start);
    near(turnBox(turnBox(start, 90), -90), start);
    near(turnBox(turnBox(start, 90), 90), turnBox(start, 180));
    near(turnBox(start, 270), turnBox(start, -90));
    near(turnBox(start, 0), start);
    near(turnBox(FULL, 90), FULL);
  });

  test("cadre de l'image tournée et cadre de l'image d'origine", () => {
    const turned = box(0.4, 0.1, 0.4, 0.3);
    near(toOriginal(turned, 90), box(0.1, 0.2, 0.3, 0.4));
    near(fromOriginal(box(0.1, 0.2, 0.3, 0.4), 90), turned);
    for (const rotation of [0, 90, 180, 270] as const) {
      near(fromOriginal(toOriginal(turned, rotation), rotation), turned);
    }
    near(toOriginal(turned, 0), turned);
  });
});

describe("bornes et taille minimale", () => {
  test("un cadre reste dans l'image et garde une taille minimale", () => {
    near(clampBox(box(0.2, 0.3, 0.4, 0.5)), box(0.2, 0.3, 0.4, 0.5));
    near(clampBox(box(-0.2, -0.1, 0.5, 0.5)), box(0, 0, 0.5, 0.5));
    near(clampBox(box(0.8, 0.9, 0.5, 0.5)), box(0.5, 0.5, 0.5, 0.5));
    near(clampBox(box(0.5, 0.5, 3, 3)), FULL);
    near(clampBox(box(0.5, 0.5, 0, 0)), box(0.5, 0.5, MIN_SIZE, MIN_SIZE));
    near(clampBox(box(0.999, 0.999, 0.0001, 0.0001)), box(1 - MIN_SIZE, 1 - MIN_SIZE, MIN_SIZE, MIN_SIZE));
    near(clampBox(box(0.5, 0.5, 0.1, 0.1), 0.25), box(0.5, 0.5, 0.25, 0.25));
    for (const broken of [null, undefined, {}, box(Number.NaN, 0, 1, 1), { x: "0", y: 0, width: 1, height: 1 }]) {
      near(clampBox(broken as BoxLike), FULL);
    }
  });

  test("image entière ou non", () => {
    assert.equal(isFull(FULL), true);
    assert.equal(isFull(box(0, 0, 1 - 1e-9, 1)), true);
    assert.equal(isFull(box(0, 0, 0.99, 1)), false);
    assert.equal(isFull(null), true);
  });

  test("déplacer : la taille ne change pas, le cadre bute sur les bords", () => {
    near(moveBox(box(0.2, 0.2, 0.4, 0.4), 0.1, -0.1), box(0.3, 0.1, 0.4, 0.4));
    near(moveBox(box(0.2, 0.2, 0.4, 0.4), 5, 5), box(0.6, 0.6, 0.4, 0.4));
    near(moveBox(box(0.2, 0.2, 0.4, 0.4), -5, -5), box(0, 0, 0.4, 0.4));
    near(moveBox(FULL, 0.3, 0.3), FULL);
  });

  test("redimensionner par une poignée : le côté opposé ne bouge pas", () => {
    const start = box(0.2, 0.2, 0.4, 0.4);
    assert.deepEqual([...HANDLES].sort(), ["e", "n", "ne", "nw", "s", "se", "sw", "w"]);
    near(resizeBox(start, "se", 0.1, 0.2), box(0.2, 0.2, 0.5, 0.6));
    near(resizeBox(start, "nw", 0.1, 0.1), box(0.3, 0.3, 0.3, 0.3));
    near(resizeBox(start, "n", 0.3, -0.1), box(0.2, 0.1, 0.4, 0.5));
    near(resizeBox(start, "e", 0.1, 0.3), box(0.2, 0.2, 0.5, 0.4));
    near(resizeBox(start, "w", -0.1, 0.3), box(0.1, 0.2, 0.5, 0.4));
    near(resizeBox(start, "s", 0.3, 0.1), box(0.2, 0.2, 0.4, 0.5));
    near(resizeBox(start, "ne", 0.1, -0.1), box(0.2, 0.1, 0.5, 0.5));
    near(resizeBox(start, "sw", -0.1, 0.1), box(0.1, 0.2, 0.5, 0.5));
    // Butée sur les bords de l'image.
    near(resizeBox(start, "se", 5, 5), box(0.2, 0.2, 0.8, 0.8));
    near(resizeBox(start, "nw", -5, -5), box(0, 0, 0.6, 0.6));
    // Une poignée ne traverse pas le côté opposé : la taille minimale est gardée, le côté fixe aussi.
    near(resizeBox(start, "se", -5, -5), box(0.2, 0.2, MIN_SIZE, MIN_SIZE));
    near(resizeBox(start, "nw", 5, 5), box(0.6 - MIN_SIZE, 0.6 - MIN_SIZE, MIN_SIZE, MIN_SIZE));
    near(resizeBox(start, "w", 5, 0), box(0.6 - MIN_SIZE, 0.2, MIN_SIZE, 0.4));
    near(resizeBox(start, "inconnue" as "n", 0.1, 0.1), start);
  });

  test("toujours un cadre valable, quels que soient les mouvements", () => {
    let current: BoxLike = box(0.3, 0.3, 0.3, 0.3);
    let seed = 7;
    const random = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648) * 2 - 1;
    for (let step = 0; step < 500; step++) {
      const handle = HANDLES[step % HANDLES.length]!;
      current = step % 3 === 0 ? moveBox(current, random(), random()) : resizeBox(current, handle, random(), random());
      assert.ok(inside(current), `${step} : ${JSON.stringify(current)}`);
      // Ce que l'écran produit est toujours accepté par le service.
      assert.doesNotThrow(() => parsePreparation(toPreparation(90, current)));
    }
  });

  test("clavier : les flèches déplacent le cadre ou la poignée qui a le focus", () => {
    const start = box(0.2, 0.2, 0.4, 0.4);
    near(nudgeBox(start, "move", "ArrowRight", 0.01)!, box(0.21, 0.2, 0.4, 0.4));
    near(nudgeBox(start, "move", "ArrowUp", 0.05)!, box(0.2, 0.15, 0.4, 0.4));
    near(nudgeBox(start, "se", "ArrowDown", 0.01)!, box(0.2, 0.2, 0.4, 0.41));
    near(nudgeBox(start, "se", "ArrowLeft", 0.01)!, box(0.2, 0.2, 0.39, 0.4));
    near(nudgeBox(start, "n", "ArrowUp", 0.01)!, box(0.2, 0.19, 0.4, 0.41));
    // Une poignée de côté ne bouge que dans son sens ; une autre touche n'est pas pour le cadre.
    near(nudgeBox(start, "n", "ArrowLeft", 0.01)!, start);
    assert.equal(nudgeBox(start, "move", "Enter", 0.01), null);
    assert.equal(nudgeBox(start, "se", "a", 0.01), null);
  });
});

describe("fractions et pixels", () => {
  test("mêmes arrondis que le service", () => {
    assert.deepEqual(toPixels(box(0.5, 0, 0.5, 1), 80, 40), { left: 40, top: 0, width: 40, height: 40 });
    assert.deepEqual(toPixels(FULL, 3840, 2160), { left: 0, top: 0, width: 3840, height: 2160 });
    // Image tournée d'un quart de tour : le cadre porte sur 2160 × 3840.
    assert.deepEqual(toPixels(box(0.25, 0.5, 0.5, 0.5), 3840, 2160, 90), { left: 540, top: 1920, width: 1080, height: 1920 });
    assert.deepEqual(toPixels(box(0.999, 0.999, 0.5, 0.5), 10, 10), { left: 9, top: 9, width: 1, height: 1 });
    assert.deepEqual(toPixels(box(0, 0, 0.0001, 0.0001), 10, 10), { left: 0, top: 0, width: 1, height: 1 });
  });

  test("aller et retour", () => {
    near(fromPixels({ left: 540, top: 1920, width: 1080, height: 1920 }, 3840, 2160, 90), box(0.25, 0.5, 0.5, 0.5));
    near(fromPixels({ left: 40, top: 0, width: 40, height: 40 }, 80, 40), box(0.5, 0, 0.5, 1));
    const start = box(0.123, 0.456, 0.321, 0.4);
    const back = fromPixels(toPixels(start, 4000, 3000), 4000, 3000);
    for (const key of ["x", "y", "width", "height"] as const) assert.ok(Math.abs(back[key] - start[key]) < 1 / 3000, key);
    near(fromPixels({ left: 0, top: 0, width: 10, height: 10 }, 0, 0), FULL);
  });

  test("part de l'image gardée", () => {
    assert.equal(keptShare(null), 1);
    assert.equal(keptShare(FULL), 1);
    assert.ok(Math.abs(keptShare(box(0.1, 0.1, 0.5, 0.8)) - 0.4) < 1e-9);
  });
});

describe("préparation envoyée au service", () => {
  test("cadre arrondi au millionième, image entière rendue sans cadre", () => {
    assert.deepEqual(toPreparation(90, FULL), { rotation: 90, crop: null });
    assert.deepEqual(toPreparation(0, null), { rotation: 0, crop: null });
    assert.deepEqual(toPreparation(180, box(1 / 3, 0, 2 / 3, 1)), { rotation: 180, crop: { x: 0.333333, y: 0, width: 0.666667, height: 1 } });
    assert.deepEqual(toPreparation(450, box(0.2, 0.2, 0.4, 0.4)), { rotation: 90, crop: { x: 0.2, y: 0.2, width: 0.4, height: 0.4 } });
    // Le service rend exactement ce que l'écran envoie.
    const sent = toPreparation(270, box(0.123456789, 0.2, 0.7654321, 0.75));
    assert.deepEqual(parsePreparation(sent), sent);
  });

  test("aucune préparation, ou la même", () => {
    assert.equal(isIdentity({ rotation: 0, crop: null }), true);
    assert.equal(isIdentity(undefined), true);
    assert.equal(isIdentity({ rotation: 0, crop: FULL }), true);
    assert.equal(isIdentity({ rotation: 90, crop: null }), false);
    assert.equal(isIdentity({ rotation: 0, crop: box(0, 0, 0.5, 1) }), false);
    assert.equal(samePreparation({ rotation: 0, crop: null }, undefined), true);
    assert.equal(samePreparation({ rotation: 90, crop: box(0.1, 0.1, 0.5, 0.5) }, { rotation: 90, crop: box(0.1, 0.1, 0.5, 0.5) }), true);
    assert.equal(samePreparation({ rotation: 90, crop: box(0.1, 0.1, 0.5, 0.5) }, { rotation: 90, crop: box(0.1, 0.1, 0.5, 0.6) }), false);
    assert.equal(samePreparation({ rotation: 90, crop: null }, { rotation: 0, crop: null }), false);
    assert.equal(samePreparation({ rotation: 0, crop: box(0.1, 0.1, 0.5, 0.5) }, { rotation: 0, crop: null }), false);
    // Un écart d'arrondi n'est pas un changement.
    assert.equal(samePreparation({ rotation: 0, crop: box(0.1, 0.1, 0.5, 0.5) }, { rotation: 0, crop: box(0.1000000001, 0.1, 0.5, 0.5) }), true);
  });
});

describe("série de pages", () => {
  const pages = () => [
    { rotation: 0 as const, crop: null },
    { rotation: 90 as const, crop: box(0.1, 0.2, 0.3, 0.4) },
    { rotation: 0 as const, crop: box(0, 0, 0.5, 0.5) },
  ];

  test("même cadre pour toutes les pages modifiables, chacune avec sa propre copie", () => {
    const crop = box(0.2, 0.1, 0.6, 0.8);
    const next = applyCrop(pages(), crop, [true, true, false]);
    assert.deepEqual(next.map((page) => page.crop), [crop, crop, box(0, 0, 0.5, 0.5)]);
    assert.deepEqual(next.map((page) => page.rotation), [0, 90, 0]);
    assert.notEqual(next[0]!.crop, crop);
    assert.notEqual(next[0]!.crop, next[1]!.crop);
    // Sans cadre : toutes les pages modifiables redeviennent entières.
    assert.deepEqual(applyCrop(pages(), null, [true, true, true]).map((page) => page.crop), [null, null, null]);
    assert.deepEqual(applyCrop(pages(), FULL, [true, true, true]).map((page) => page.crop), [null, null, null]);
  });

  test("même rotation pour toutes : le cadre de chaque page suit son image", () => {
    const next = applyRotation(pages(), 90, [true, true, true]);
    assert.deepEqual(next.map((page) => page.rotation), [90, 90, 90]);
    assert.equal(next[0]!.crop, null);
    near(next[1]!.crop!, box(0.1, 0.2, 0.3, 0.4)); // déjà à 90° : inchangé
    near(next[2]!.crop!, box(0.5, 0, 0.5, 0.5)); // le quart haut gauche passe en haut à droite
    const back = applyRotation(next, 0, [false, true, true]);
    assert.deepEqual(back.map((page) => page.rotation), [90, 0, 0]);
    near(back[2]!.crop!, box(0, 0, 0.5, 0.5));
  });

  test("compte des pages recadrées et tournées", () => {
    assert.deepEqual(countPrepared(pages()), { cropped: 2, rotated: 1 });
    assert.deepEqual(countPrepared([{ rotation: 0, crop: FULL }, {}, null]), { cropped: 0, rotated: 0 });
  });
});

describe("écrans", () => {
  const read = (path: string) => readFileSync(join(import.meta.dirname, "..", "web", path), "utf8");

  test("soumission et relecture passent par le même outil de cadre", () => {
    assert.match(read("assets/js/preparation-dialog.js"), /createPreparationTool/);
    assert.match(read("assets/js/screens/submit.js"), /createPreparationDialog/);
    assert.match(read("assets/js/screens/review.js"), /createPreparationTool/);
    assert.match(read("assets/js/preparation-tool.js"), /createCropOverlay/);
    // La géométrie vient de la logique sans affichage, pas des écrans.
    for (const file of ["assets/js/crop-overlay.js", "assets/js/preparation-tool.js", "assets/js/viewer.js"]) {
      assert.match(read(file), /from "\.\/lib\/crop\.js"/, file);
    }
  });

  test("la boîte de préparation est une vraie boîte modale, les poignées de vrais boutons libellés", () => {
    const dialog = read("assets/js/preparation-dialog.js");
    assert.match(dialog, /h\("dialog"/);
    assert.match(dialog, /showModal\(\)/);
    assert.match(dialog, /"aria-labelledby"/);
    const overlay = read("assets/js/crop-overlay.js");
    assert.match(overlay, /h\("button"/);
    assert.match(overlay, /"aria-label": t\(`crop\.handle\.\$\{name\}`\)/);
    const fr = JSON.parse(read("assets/locales/fr.json"));
    for (const handle of HANDLES) assert.ok(`crop.handle.${handle}` in fr, handle);
  });

  test("l'envoi joint la préparation à la page, la relecture l'enregistre", () => {
    assert.match(read("assets/js/screens/submit.js"), /preparation/);
    assert.match(read("assets/js/screens/review.js"), /api\.setPreparation\(/);
    const api = read("assets/js/api.js");
    assert.match(api, /jobs\/\$\{id\}\/preparation/);
    assert.match(api, /images\/detect/);
    assert.match(api, /prepared: 1/);
  });
});

describe("portée d'une application à plusieurs pages", () => {
  test("toutes les pages modifiables", () => {
    assert.deepEqual(applyScope([true, true, false, true], 1, "all"), [true, true, false, true]);
  });

  test("une page sur deux à partir de la page affichée : même parité dans l'ordre du dossier, avant comme après", () => {
    assert.deepEqual(applyScope([true, true, true, true, true, true], 2, "alternate"), [true, false, true, false, true, false]);
    assert.deepEqual(applyScope([true, true, true, true, true], 1, "alternate"), [false, true, false, true, false]);
  });

  test("une page décochée ou déjà envoyée garde sa place : la parité se compte sur le dossier entier", () => {
    // La page 3 (rang 2) est déjà envoyée : elle n'est pas touchée, et ne décale pas les suivantes.
    assert.deepEqual(applyScope([true, true, false, true, true, true, true], 0, "alternate"), [true, false, false, false, true, false, true]);
    // La page affichée n'est pas modifiable : rien d'elle ne part, les autres de son côté suivent quand même la règle.
    assert.deepEqual(applyScope([false, true, true], 0, "alternate"), [false, false, true]);
  });

  test("portée inconnue ou rang hors du dossier : rien n'est touché", () => {
    assert.deepEqual(applyScope([true, true], 0, "autre"), [false, false]);
    assert.deepEqual(applyScope([true, true], 5, "alternate"), [false, false]);
    assert.deepEqual(applyScope([true, true], -1, "all"), [false, false]);
  });
});
