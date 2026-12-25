// Préparation des pages dans la base et dans la file : rotation et cadre enregistrés, original intact,
// image préparée gardée en cache, extraction tracée. Images de synthèse uniquement.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, test } from "node:test";
import sharp from "sharp";

import { ImageError, parsePreparation } from "../src/images/index.ts";
import { createRunner, openStore } from "../src/store/index.ts";
import type { ExtractRequest, NewDocument, PagePreparation, Profile, Provider } from "../src/types.ts";
import { QUADRANTS, near, pixel, quadrants } from "./images-helpers.ts";

const profile: Profile = {
  id: "fiche", version: "1", prompt: "Lis la page.", settings: {},
  schema: { type: "object", additionalProperties: false, required: ["nom"], properties: { nom: { type: ["string", "null"] } } },
};
const profiles = new Map([[profile.id, profile]]);

let root: string;
let dataDir: string;
let image: Buffer; // 80 × 40 : rouge et vert en haut, bleu et jaune en bas
beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "vision-preparation-"));
  dataDir = join(root, "data");
  image = await quadrants(80, 40).png().toBuffer();
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const sha = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
const RIGHT_HALF: PagePreparation = { rotation: 0, crop: { x: 0.5, y: 0, width: 0.5, height: 1 } };
const NONE: PagePreparation = { rotation: 0, crop: null };

function doc(preparations: (PagePreparation | undefined)[], extra: Partial<NewDocument> = {}): NewDocument {
  return {
    profileId: "fiche", profileVersion: "1", provider: "ollama", author: "local",
    // Chaque page a son propre contenu : un octet de plus après la fin du PNG, ignoré à la lecture.
    pages: preparations.map((preparation, index) => ({
      name: `page-${index + 1}.png`, bytes: Buffer.concat([image, Buffer.from([index])]), mime: "image/png",
      ...(preparation && { preparation }),
    })),
    ...extra,
  };
}

function fake(answer: () => unknown = () => ({ nom: "Exemple" })) {
  const calls: ExtractRequest[] = [];
  const provider: Provider = {
    id: "ollama", local: true, defaultModel: "faux-modele",
    async extract(request) {
      calls.push(request);
      const data = answer();
      return { data, raw: JSON.stringify(data), model: "faux-modele", durationMs: 3 };
    },
  };
  return { provider, calls };
}
const runnerFor = (store: ReturnType<typeof openStore>, provider: Provider) =>
  createRunner(store, { profiles, getProvider: () => provider, pollMs: 10, log: () => {}, logError: () => {} });
const size = async (bytes: Buffer) => {
  const { width, height } = await sharp(bytes).metadata();
  return [width, height];
};

describe("validation d'une préparation", () => {
  test("rotation et cadre facultatifs, valeurs normalisées", () => {
    assert.deepEqual(parsePreparation({}), NONE);
    assert.deepEqual(parsePreparation(undefined), NONE);
    assert.deepEqual(parsePreparation({ rotation: 270 }), { rotation: 270, crop: null });
    assert.deepEqual(parsePreparation({ crop: null, rotation: 0 }), NONE);
    assert.deepEqual(parsePreparation({ crop: { x: 0.1, y: 0.2, width: 0.3, height: 0.4 } }),
      { rotation: 0, crop: { x: 0.1, y: 0.2, width: 0.3, height: 0.4 } });
    // Le cadre de l'image entière n'est pas un cadre.
    assert.deepEqual(parsePreparation({ rotation: 90, crop: { x: 0, y: 0, width: 1, height: 1 } }), { rotation: 90, crop: null });
    // Arrondi au millionième, sans jamais sortir de l'image.
    const rounded = parsePreparation({ crop: { x: 0.33333333333, y: 0, width: 0.66666666667, height: 1 } });
    assert.deepEqual(rounded.crop, { x: 0.333333, y: 0, width: 0.666667, height: 1 });
  });

  test("tout le reste est refusé", () => {
    const refused: unknown[] = [
      null, "90", 90, [], { rotation: 45 }, { rotation: "90" }, { rotation: 360 }, { rotation: -90 }, { angle: 90 },
      { crop: "tout" }, { crop: [] }, { crop: { x: 0, y: 0, width: 1 } }, { crop: { x: 0, y: 0, width: 1, height: 1, z: 0 } },
      { crop: { x: "0", y: 0, width: 1, height: 1 } }, { crop: { x: -0.1, y: 0, width: 0.5, height: 0.5 } },
      { crop: { x: 0.6, y: 0, width: 0.5, height: 0.5 } }, { crop: { x: 0, y: 0, width: 0, height: 0.5 } },
      { crop: { x: 0, y: 0, width: 0.5, height: Number.NaN } }, { crop: { x: 0, y: 0, width: 0.5, height: Infinity } },
      { rotation: 90, maxSize: 100 },
    ];
    for (const value of refused) {
      assert.throws(() => parsePreparation(value), (error) => error instanceof ImageError && error.code === "invalid", JSON.stringify(value));
    }
  });
});

describe("stockage", () => {
  test("la préparation d'une page est enregistrée et rendue avec le travail ; sans elle : ni rotation ni cadre", () => {
    const store = openStore(dataDir, { profiles });
    const turned: PagePreparation = { rotation: 90, crop: { x: 0.1, y: 0.2, width: 0.5, height: 0.6 } };
    const { jobIds } = store.submit(doc([turned, undefined]));
    assert.deepEqual(store.getJob(jobIds[0]!)!.preparation, turned);
    assert.deepEqual(store.getJob(jobIds[1]!)!.preparation, NONE);
    assert.deepEqual(store.listJobs().map((job) => job.preparation), [turned, NONE]);
    const added = store.addPages(1, [{ name: "plus.png", bytes: Buffer.concat([image, Buffer.from("x")]), mime: "image/png", preparation: RIGHT_HALF }])!;
    assert.deepEqual(store.getJob(added.jobIds[0]!)!.preparation, RIGHT_HALF);
    store.close();
    // Relue après réouverture.
    const reopened = openStore(dataDir, { profiles });
    assert.deepEqual(reopened.getJob(jobIds[0]!)!.preparation, turned);
    reopened.close();
  });

  test("modifier la préparation ne touche ni à l'original, ni à son empreinte, ni à l'état du travail", async () => {
    const store = openStore(dataDir, { profiles });
    const [id] = store.submit(doc([undefined])).jobIds;
    const original = store.readPageImage(id!)!;
    const files = () => readdirSync(join(dataDir, "store")).sort();
    const before = files();
    assert.equal(store.setPreparation(id!, RIGHT_HALF), true);
    assert.deepEqual(store.getJob(id!)!.preparation, RIGHT_HALF);
    assert.equal(store.getJob(id!)!.state, "pending");
    assert.deepEqual(store.readPageImage(id!), original);
    await store.readPreparedImage(id!);
    assert.deepEqual(files(), before, "le dossier des originaux ne reçoit rien");
    assert.deepEqual(before, [sha(original)]);
    assert.deepEqual(readFileSync(join(dataDir, "store", before[0]!)), original);
    assert.deepEqual(store.lookupPages([sha(original)]).map((known) => known.jobId), [id]);
    assert.equal(store.setPreparation(999, RIGHT_HALF), false, "travail inconnu");
    // Annuler la préparation rend l'original.
    store.setPreparation(id!, NONE);
    assert.deepEqual(await store.readPreparedImage(id!), original);
    store.close();
  });

  test("image préparée : calculée une fois, gardée dans prepared/, une entrée par préparation", async () => {
    let computed = 0;
    const store = openStore(dataDir, {
      profiles,
      prepareImage: async (bytes, preparation) => {
        computed++;
        return (await import("../src/images/index.ts")).prepare(bytes, preparation).then((result) => result.bytes);
      },
    });
    const [id] = store.submit(doc([RIGHT_HALF])).jobIds;
    const first = (await store.readPreparedImage(id!))!;
    assert.deepEqual(await size(first), [40, 40]);
    assert.ok(near(await pixel(first, 0.5, 0.25), QUADRANTS.topRight) && near(await pixel(first, 0.5, 0.75), QUADRANTS.bottomRight));
    const cached = readdirSync(join(dataDir, "prepared"));
    assert.equal(cached.length, 1);
    assert.ok(cached[0]!.startsWith(sha(store.readPageImage(id!)!)), "la clé commence par l'empreinte de l'original");
    assert.deepEqual(await store.readPreparedImage(id!), first);
    assert.equal(computed, 1, "le second appel lit le cache");

    store.setPreparation(id!, { rotation: 90, crop: null });
    assert.deepEqual(await size((await store.readPreparedImage(id!))!), [40, 80]);
    assert.equal(readdirSync(join(dataDir, "prepared")).length, 2);
    assert.equal(computed, 2);
    // Retour à la première préparation : toujours en cache.
    store.setPreparation(id!, RIGHT_HALF);
    assert.deepEqual(await store.readPreparedImage(id!), first);
    assert.equal(computed, 2);
    assert.equal(await store.readPreparedImage(999), null);
    store.close();
  });

  test("sans préparation, rien n'est calculé ni écrit", async () => {
    const store = openStore(dataDir, { profiles, prepareImage: async () => assert.fail("aucun calcul attendu") });
    const [id] = store.submit(doc([undefined])).jobIds;
    assert.deepEqual(await store.readPreparedImage(id!), store.readPageImage(id!));
    assert.equal(existsSync(join(dataDir, "prepared")), false);
    store.close();
  });

  test("une base de la version précédente reçoit les colonnes une seule fois, données gardées", () => {
    let store = openStore(dataDir, { profiles });
    const [id] = store.submit(doc([undefined])).jobIds;
    store.queue.claim();
    store.queue.complete(id!, { data: { nom: "Exemple" }, raw: "{}", provider: "ollama", model: "m", profileId: "fiche", profileVersion: "1", durationMs: 1 });
    store.close();
    // Retour à la version 2 : colonnes de préparation retirées.
    let db = new DatabaseSync(join(dataDir, "vision.sqlite"));
    db.exec("DROP TRIGGER extractions_no_update");
    for (const table of ["pages", "extractions"]) db.exec(`ALTER TABLE ${table} DROP COLUMN rotation; ALTER TABLE ${table} DROP COLUMN crop`);
    db.exec(`CREATE TRIGGER extractions_no_update BEFORE UPDATE ON extractions BEGIN SELECT RAISE(ABORT, 'proposition immuable'); END;
             PRAGMA user_version = 2`);
    db.close();

    for (let pass = 0; pass < 2; pass++) {
      store = openStore(dataDir, { profiles });
      const job = store.getJob(id!)!;
      assert.deepEqual(job.preparation, NONE);
      assert.deepEqual(job.extraction!.preparation, NONE);
      assert.deepEqual(job.extraction!.data, { nom: "Exemple" });
      store.close();
    }
    db = new DatabaseSync(join(dataDir, "vision.sqlite"));
    for (const table of ["pages", "extractions"]) {
      const columns = db.prepare(`PRAGMA table_info(${table})`).all().map((row) => row.name);
      assert.deepEqual(columns.filter((name) => name === "rotation" || name === "crop"), ["rotation", "crop"], table);
    }
    assert.equal((db.prepare("PRAGMA user_version").get() as { user_version: number }).user_version, 6);
    db.close();
  });

  test("une base déjà à jour dont la version a été perdue se rouvre sans erreur", () => {
    openStore(dataDir, { profiles }).close();
    const db = new DatabaseSync(join(dataDir, "vision.sqlite"));
    db.exec("PRAGMA user_version = 2");
    db.close();
    openStore(dataDir, { profiles }).close();
  });
});

describe("file", () => {
  test("l'image envoyée au fournisseur est l'image préparée ; l'extraction garde la préparation utilisée", async () => {
    const store = openStore(dataDir, { profiles });
    const { provider, calls } = fake();
    const turned: PagePreparation = { rotation: 90, crop: { x: 0, y: 0, width: 1, height: 0.5 } };
    const [first, second] = store.submit(doc([RIGHT_HALF, turned])).jobIds;
    await runnerFor(store, provider).drain();

    assert.deepEqual(await size(calls[0]!.image), [40, 40]);
    assert.ok(near(await pixel(calls[0]!.image, 0.5, 0.25), QUADRANTS.topRight));
    // Tournée d'un quart de tour : 40 × 80, dont on garde la moitié haute (bleu à gauche, rouge à droite).
    assert.deepEqual(await size(calls[1]!.image), [40, 40]);
    assert.ok(near(await pixel(calls[1]!.image, 0.25, 0.5), QUADRANTS.bottomLeft) && near(await pixel(calls[1]!.image, 0.75, 0.5), QUADRANTS.topLeft));
    assert.equal(calls[0]!.mime, "image/png");
    assert.deepEqual(store.getJob(first!)!.extraction!.preparation, RIGHT_HALF);
    assert.deepEqual(store.getJob(second!)!.extraction!.preparation, turned);
    store.close();
  });

  test("sans préparation, les octets d'origine partent tels quels, sans traitement d'image", async () => {
    const store = openStore(dataDir, { profiles, prepareImage: async () => assert.fail("aucun traitement attendu") });
    const { provider, calls } = fake();
    // Un contenu qui n'est pas une image : tout traitement échouerait.
    const bytes = Buffer.from("page fictive, pas une image");
    const [id] = store.submit({ ...doc([]), pages: [{ name: "a.png", bytes, mime: "image/png" }] }).jobIds;
    await runnerFor(store, provider).drain();
    assert.deepEqual(calls[0]!.image, bytes);
    assert.equal(store.getJob(id!)!.state, "done");
    assert.deepEqual(store.getJob(id!)!.extraction!.preparation, NONE);
    store.close();
  });

  test("cadre modifié après l'extraction : elle garde l'ancien, rien n'est relancé", async () => {
    const store = openStore(dataDir, { profiles });
    const { provider, calls } = fake();
    const [id] = store.submit(doc([RIGHT_HALF])).jobIds;
    const runner = runnerFor(store, provider);
    await runner.drain();
    const changed: PagePreparation = { rotation: 180, crop: null };
    store.setPreparation(id!, changed);
    await runner.drain();
    const job = store.getJob(id!)!;
    assert.equal(calls.length, 1);
    assert.equal(job.state, "done");
    assert.equal(job.attempts, 1);
    assert.deepEqual(job.preparation, changed);
    assert.deepEqual(job.extraction!.preparation, RIGHT_HALF);
    assert.equal(store.queueStatus().pending, 0);
    store.close();
  });

  test("sharp absent : le travail échoue avec une erreur explicite, le fournisseur n'est pas appelé", async () => {
    const message = "La préparation des images demande la bibliothèque sharp, qui n'est pas installée. Lancez : npm install sharp";
    const store = openStore(dataDir, { profiles, prepareImage: async () => { throw new ImageError("unavailable", message); } });
    const { provider, calls } = fake();
    const [prepared, plain] = store.submit(doc([RIGHT_HALF, undefined])).jobIds;
    await runnerFor(store, provider).drain();
    const job = store.getJob(prepared!)!;
    assert.equal(job.state, "error");
    assert.deepEqual(job.errors.map(({ code, message: text }) => [code, text]), [["image", message]]);
    // La page sans préparation n'a pas besoin de sharp.
    assert.equal(store.getJob(plain!)!.state, "done");
    assert.equal(calls.length, 1);
    store.close();
  });

  test("image illisible : erreur de travail nommée, sans chemin du serveur", async () => {
    const store = openStore(dataDir, { profiles });
    const { provider, calls } = fake();
    mkdirSync(dataDir, { recursive: true });
    const [id] = store.submit({ ...doc([]), pages: [{ name: "a.png", bytes: Buffer.from("pas une image"), mime: "image/png", preparation: RIGHT_HALF }] }).jobIds;
    await runnerFor(store, provider).drain();
    const [error] = store.getJob(id!)!.errors;
    assert.equal(error!.code, "image");
    assert.match(error!.message, /Image illisible/);
    assert.equal(error!.message.includes(dataDir), false);
    assert.equal(calls.length, 0);
    store.close();
  });
});
