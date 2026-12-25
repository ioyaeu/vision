// Ordre naturel, choix des images d'un dossier, lots d'envoi, empreinte.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { describe, test } from "node:test";
import { encodedSize, planBatches, splitBatch } from "../web/assets/js/lib/batches.js";
import { folderName, selectImages } from "../web/assets/js/lib/files.js";
import { sha256Hex, toBase64 } from "../web/assets/js/lib/hash.js";
import { naturalCompare, sortByName } from "../web/assets/js/lib/natural-sort.js";

describe("ordre naturel", () => {
  test("page2 avant page10", () => {
    const names = ["page10.png", "page2.png", "page1.png", "Page3.png"];
    assert.deepEqual([...names].sort(naturalCompare), ["page1.png", "page2.png", "Page3.png", "page10.png"]);
  });

  test("zéros de tête, plusieurs nombres, textes", () => {
    assert.deepEqual(["a-2-10", "a-2-9", "a-10-1", "a-02-1"].sort(naturalCompare), ["a-02-1", "a-2-9", "a-2-10", "a-10-1"]);
    assert.deepEqual(["b", "a10", "a9", "1"].sort(naturalCompare), ["1", "a9", "a10", "b"]);
    assert.equal(naturalCompare("x", "x"), 0);
    assert.ok(naturalCompare("img007", "img7") !== 0, "ordre total");
    assert.equal(Math.sign(naturalCompare("img007", "img7")), -Math.sign(naturalCompare("img7", "img007")));
  });

  test("très grands nombres", () => {
    assert.ok(naturalCompare("s123456789012345678901", "s123456789012345678902") < 0);
  });

  test("sortByName ne modifie pas l'entrée", () => {
    const items = [{ name: "b10" }, { name: "b9" }];
    assert.deepEqual(sortByName(items).map((item) => item.name), ["b9", "b10"]);
    assert.equal(items[0].name, "b10");
  });
});

describe("images d'un dossier", () => {
  const file = (webkitRelativePath: string, type = "") => ({ name: webkitRelativePath.split("/").at(-1)!, type, webkitRelativePath });

  test("images du premier niveau, hors fichiers cachés, en ordre naturel", () => {
    const files = [
      file("liasse/page10.jpg", "image/jpeg"), file("liasse/page2.PNG"), file("liasse/notes.txt", "text/plain"),
      file("liasse/.cache.png", "image/png"), file("liasse/sous/page1.png", "image/png"), file("liasse/p3.webp"),
      file("liasse/p4.jpeg"), file("liasse/scan.tiff", "image/tiff"),
    ];
    assert.deepEqual(selectImages(files).map((f) => f.name), ["p3.webp", "p4.jpeg", "page2.PNG", "page10.jpg"]);
    assert.equal(folderName(files), "liasse");
  });

  test("fichiers déposés sans dossier", () => {
    const files = [{ name: "b.png", type: "image/png" }, { name: "a.png", type: "image/png" }, { name: "c.pdf", type: "application/pdf" }];
    assert.deepEqual(selectImages(files).map((f) => f.name), ["a.png", "b.png"]);
    assert.equal(folderName(files), "");
  });
});

describe("lots", () => {
  test("taille encodée : base64 et enveloppe", () => {
    assert.ok(encodedSize({ size: 3, name: "a" }) >= 4);
    assert.ok(encodedSize({ size: 3_000_000, name: "a.png" }) >= 4_000_000);
    assert.ok(encodedSize({ size: 3_000_000, name: "a.png" }) < 4_001_000);
  });

  test("respecte la taille et le nombre, garde l'ordre", () => {
    const items = Array.from({ length: 10 }, (_, index) => ({ name: `p${index}`, size: 300 }));
    const batches = planBatches(items, { maxBytes: 1500, maxCount: 5 });
    assert.deepEqual(batches.flat(), items);
    for (const batch of batches) {
      assert.ok(batch.length >= 1 && batch.length <= 5);
      assert.ok(batch.reduce((sum, item) => sum + encodedSize(item), 0) <= 1500);
    }
    assert.ok(batches.length >= 4);
    assert.equal(planBatches(items, { maxBytes: 1e9, maxCount: 4 }).length, 3);
  });

  test("une image plus grosse que le lot part seule", () => {
    const batches = planBatches([{ size: 10 }, { size: 5000 }, { size: 10 }, { size: 10 }], { maxBytes: 2000, maxCount: 10 });
    assert.deepEqual(batches.map((batch) => batch.map((item) => item.size)), [[10], [5000], [10, 10]]);
  });

  test("aucune image : aucun lot ; valeurs par défaut", () => {
    assert.deepEqual(planBatches([]), []);
    assert.equal(planBatches(Array.from({ length: 45 }, () => ({ size: 1000 }))).flat().length, 45);
  });

  test("couper un lot refusé en deux", () => {
    assert.deepEqual(splitBatch([1, 2, 3, 4, 5]), [[1, 2, 3], [4, 5]]);
    assert.deepEqual(splitBatch([1]), [[1]]);
  });
});

describe("empreinte et base64", () => {
  test("SHA-256 en hexadécimal minuscule, identique à celui du service", async () => {
    const bytes = new Uint8Array([0, 1, 2, 250, 255]);
    const expected = createHash("sha256").update(bytes).digest("hex");
    assert.equal(await sha256Hex(bytes), expected);
    assert.equal(await sha256Hex(bytes.buffer), expected);
    assert.match(await sha256Hex(new Uint8Array(0)), /^[0-9a-f]{64}$/);
  });

  test("base64 par morceaux", () => {
    const bytes = new Uint8Array(100_003).map((_, index) => (index * 31) % 256);
    assert.equal(toBase64(bytes), Buffer.from(bytes).toString("base64"));
    assert.equal(toBase64(new Uint8Array(0)), "");
  });
});
