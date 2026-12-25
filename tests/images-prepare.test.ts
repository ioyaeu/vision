import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { test } from "node:test";
import { ImageError, loadSharp, prepare } from "../src/images/index.ts";
import { QUADRANTS, near, pixel, quadrants } from "./images-helpers.ts";

const source = () => quadrants(40, 20).png().toBuffer();

test("sans préparation, les octets d'origine sont rendus inchangés", async () => {
  const image = await source();
  for (const preparation of [undefined, null, {}, { rotation: 0 as const, crop: null }, { crop: { x: 0, y: 0, width: 1, height: 1 } }]) {
    const result = await prepare(image, preparation);
    assert.equal(result.bytes, image);
    assert.deepEqual([result.mime, result.width, result.height], ["image/png", 40, 20]);
  }
});

test("une taille maximale qui n'est pas dépassée ne modifie rien", async () => {
  const image = await source();
  const result = await prepare(image, { maxSize: 100 });
  assert.equal(result.bytes, image);
  assert.deepEqual([result.width, result.height], [40, 20]);
});

test("rotation de 90° : dans le sens des aiguilles d'une montre", async () => {
  const result = await prepare(await source(), { rotation: 90 });
  assert.deepEqual([result.mime, result.width, result.height], ["image/png", 20, 40]);
  assert.ok(near(await pixel(result.bytes, 0.25, 0.25), QUADRANTS.bottomLeft));
  assert.ok(near(await pixel(result.bytes, 0.75, 0.25), QUADRANTS.topLeft));
  assert.ok(near(await pixel(result.bytes, 0.75, 0.75), QUADRANTS.topRight));
});

test("rotations de 180° et 270°", async () => {
  const half = await prepare(await source(), { rotation: 180 });
  assert.deepEqual([half.width, half.height], [40, 20]);
  assert.ok(near(await pixel(half.bytes, 0.25, 0.25), QUADRANTS.bottomRight));
  const three = await prepare(await source(), { rotation: 270 });
  assert.deepEqual([three.width, three.height], [20, 40]);
  assert.ok(near(await pixel(three.bytes, 0.25, 0.25), QUADRANTS.topRight));
});

test("recadrage en fractions de l'image", async () => {
  const result = await prepare(await source(), { crop: { x: 0.5, y: 0, width: 0.5, height: 0.5 } });
  assert.deepEqual([result.width, result.height], [20, 10]);
  for (const [fx, fy] of [[0.1, 0.1], [0.9, 0.9]] as const) {
    assert.ok(near(await pixel(result.bytes, fx, fy), QUADRANTS.topRight));
  }
});

test("le recadrage s'exprime dans l'image déjà tournée", async () => {
  const result = await prepare(await source(), { rotation: 90, crop: { x: 0, y: 0, width: 0.5, height: 0.5 } });
  assert.deepEqual([result.width, result.height], [10, 20]);
  assert.ok(near(await pixel(result.bytes, 0.1, 0.1), QUADRANTS.bottomLeft));
  assert.ok(near(await pixel(result.bytes, 0.9, 0.9), QUADRANTS.bottomLeft));
});

test("taille maximale : le grand côté est réduit, jamais agrandi", async () => {
  const reduced = await prepare(await source(), { maxSize: 10 });
  assert.deepEqual([reduced.width, reduced.height], [10, 5]);
  const kept = await prepare(await source(), { rotation: 90, maxSize: 400 });
  assert.deepEqual([kept.width, kept.height], [20, 40]);
  const cropped = await prepare(await source(), { rotation: 90, crop: { x: 0, y: 0, width: 1, height: 0.5 }, maxSize: 10 });
  assert.deepEqual([cropped.width, cropped.height], [10, 10]);
});

test("l'orientation EXIF est appliquée avant la rotation et le recadrage", async () => {
  // Orientation 6 : l'image stockée 40 × 20 s'affiche tournée de 90° vers la droite, donc 20 × 40.
  const image = await quadrants(40, 20).jpeg({ quality: 95, chromaSubsampling: "4:4:4" }).withMetadata({ orientation: 6 }).toBuffer();
  const untouched = await prepare(image);
  assert.equal(untouched.bytes, image);
  assert.deepEqual([untouched.mime, untouched.width, untouched.height], ["image/jpeg", 20, 40]);

  const cropped = await prepare(image, { crop: { x: 0, y: 0, width: 1, height: 0.5 } });
  assert.deepEqual([cropped.mime, cropped.width, cropped.height], ["image/jpeg", 20, 20]);
  assert.ok(near(await pixel(cropped.bytes, 0.2, 0.5), QUADRANTS.bottomLeft));
  assert.ok(near(await pixel(cropped.bytes, 0.8, 0.5), QUADRANTS.topLeft));

  // L'image rendue est droite par elle-même : l'orientation ne doit pas être appliquée deux fois.
  const again = await prepare(cropped.bytes, { maxSize: 10 });
  assert.deepEqual([again.width, again.height], [10, 10]);
  assert.ok(near(await pixel(again.bytes, 0.2, 0.5), QUADRANTS.bottomLeft));

  const turned = await prepare(image, { rotation: 270 });
  assert.deepEqual([turned.width, turned.height], [40, 20]);
  assert.ok(near(await pixel(turned.bytes, 0.25, 0.25), QUADRANTS.topLeft));
});

test("le format d'origine est gardé", async () => {
  const webp = await prepare(await quadrants(40, 20).webp({ lossless: true }).toBuffer(), { rotation: 180 });
  assert.equal(webp.mime, "image/webp");
  assert.equal(webp.bytes.subarray(8, 12).toString("latin1"), "WEBP");
  const jpeg = await prepare(await quadrants(40, 20).jpeg().toBuffer(), { rotation: 180 });
  assert.equal(jpeg.mime, "image/jpeg");
  assert.deepEqual([...jpeg.bytes.subarray(0, 2)], [0xff, 0xd8]);
  const png = await prepare(await source(), { rotation: 180 });
  assert.equal(png.bytes.subarray(1, 4).toString("latin1"), "PNG");
});

test("les entrées invalides sont refusées", async () => {
  const image = await source();
  const invalid: unknown[] = [
    { rotation: 45 }, { rotation: "90" }, { rotation: -90 },
    { crop: { x: 0.5, y: 0, width: 0.6, height: 1 } },
    { crop: { x: 0, y: 0.2, width: 1, height: 0.9 } },
    { crop: { x: -0.1, y: 0, width: 0.5, height: 0.5 } },
    { crop: { x: 0, y: 0, width: 0, height: 0.5 } },
    { crop: { x: 0, y: 0, width: 0.5, height: Number.NaN } },
    { crop: { x: 0, y: 0, width: 0.5 } },
    { crop: "tout" },
    { maxSize: 0 }, { maxSize: -5 }, { maxSize: 1.5 }, { maxSize: "800" },
    "90",
  ];
  for (const preparation of invalid) {
    await assert.rejects(prepare(image, preparation as never), ImageError, JSON.stringify(preparation));
  }
});

test("un fichier qui n'est pas une image est refusé", async () => {
  await assert.rejects(prepare(Buffer.from("pas une image"), { rotation: 90 }), ImageError);
  await assert.rejects(prepare(Buffer.from("pas une image")), ImageError);
  await assert.rejects(prepare("chemin" as never), ImageError);
});

test("sans sharp, l'erreur nomme la commande d'installation", async () => {
  const missing = Object.assign(new Error("Cannot find package 'sharp'"), { code: "ERR_MODULE_NOT_FOUND" });
  await assert.rejects(loadSharp(() => Promise.reject(missing)), (error: unknown) =>
    error instanceof ImageError && error.message.includes("npm install sharp"));
});

test("sharp n'est jamais importé au chargement du module", () => {
  const directory = new URL("../src/images/", import.meta.url);
  for (const name of readdirSync(directory)) {
    const text = readFileSync(new URL(name, directory), "utf8");
    assert.doesNotMatch(text, /^import\s+(?!type\b)[^;]*from\s+"sharp"/m, name);
  }
});
