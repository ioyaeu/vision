// Garde-fous de la base : aucun effacement « à l'aveugle », blocs désignés par leur page et leur segment,
// droits des fichiers créés, effacement sûr (données fictives).
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, test } from "node:test";

import { exportText } from "../src/assembly/export.ts";
import { openStore } from "../src/store/index.ts";
import type { Profile } from "../src/types.ts";

const profile: Profile = {
  id: "ordres", version: "1", prompt: "Lis.", settings: {},
  schema: {
    type: "array",
    items: {
      type: "object", additionalProperties: false, required: ["numero", "texte", "suite"],
      properties: { numero: { type: ["string", "null"] }, texte: { type: "string" }, suite: { type: "boolean" } },
    },
  },
  assembly: { textField: "texte", continuesField: "suite", keyFields: ["numero"] },
  transforms: [{ id: "capitales", label: { fr: "En capitales" }, prompt: "x" }],
};
const profiles = new Map([[profile.id, profile]]);
const sha = (content: string | Buffer) => createHash("sha256").update(content).digest("hex");
const PNG = (n: number) => Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, n]);
const KEY = "0123456789abcdef";

let root: string;
let dataDir: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "vision-garde-"));
  dataDir = join(root, "data");
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

type Opened = ReturnType<typeof openStore>;
const open = (logs: string[] = []) => openStore(dataDir, { profiles, logError: (message) => logs.push(message) });
type Segment = { numero: string | null; texte: string; suite: boolean };
const segment = (numero: string | null, texte: string, suite = false): Segment => ({ numero, texte, suite });

/** Un document dont chaque page est lue : `pages[i]` donne les segments de la page i. */
function setup(store: Opened, pages: Segment[][], first = 1) {
  const submitted = store.submit({
    profileId: "ordres", profileVersion: "1", provider: "faux", author: "essai",
    pages: pages.map((_, i) => ({ name: `page${i + 1}.png`, bytes: PNG(first + i), mime: "image/png" })),
  });
  for (const data of pages) {
    const task = store.queue.claim()!;
    store.queue.complete(task.attemptId, { data, raw: "[]", provider: "faux", model: "m", profileId: "ordres", profileVersion: "1", durationMs: 1 });
  }
  return submitted;
}
function transformAll(store: Opened, documentId: number): void {
  for (const block of store.blocks.list(documentId)!.blocks) {
    store.blocks.request(documentId, block.id, "capitales", { provider: "faux" });
    const task = store.queue.claimTransform()!;
    store.queue.completeTransform(task.id, {
      text: `RECONSTRUCTION DE << ${task.text} >>`, sourceSha256: task.sourceSha256, provider: "faux", model: "m", durationMs: 1, uncertain: false,
    });
  }
}
const shown = (store: Opened, documentId: number) => store.blocks.list(documentId)!.blocks.map((block) =>
  [block.text, block.transforms[0]!.state, block.transforms[0]!.result?.text ?? null]);
const files = (name: string) => (existsSync(join(dataDir, name)) ? readdirSync(join(dataDir, name)).sort() : []);

describe("ramassage au démarrage", () => {
  test("base absente puis recréée : les images présentes ne sont pas effacées, elles sont comptées", () => {
    let store = open();
    setup(store, [[segment("1", "ordre UN.")], [segment("2", "ordre DEUX.")]]);
    store.close();
    for (const file of ["vision.sqlite", "vision.sqlite-wal", "vision.sqlite-shm"]) rmSync(join(dataDir, file), { force: true });
    const before = files("store");
    assert.equal(before.length, 2);

    store = open();
    assert.deepEqual(store.sweepFiles(), { removed: 0, failed: 0 });
    assert.deepEqual(files("store"), before, "aucune image n'a disparu");
    assert.equal(store.unknownFiles(), 2, "les fichiers sans page sont seulement comptés");
    store.close();
  });

  test("base restaurée d'une copie plus ancienne : les images soumises depuis restent", () => {
    let store = open();
    setup(store, [[segment("1", "ordre UN.")]]);
    store.close();
    const copy = join(root, "copie.sqlite");
    copyFileSync(join(dataDir, "vision.sqlite"), copy);
    store = open();
    setup(store, [[segment("9", "soumis après la copie.")]], 99);
    store.close();
    for (const file of ["vision.sqlite-wal", "vision.sqlite-shm"]) rmSync(join(dataDir, file), { force: true });
    copyFileSync(copy, join(dataDir, "vision.sqlite"));

    store = open();
    assert.deepEqual(store.sweepFiles(), { removed: 0, failed: 0 });
    assert.deepEqual(files("store"), [sha(PNG(1)), sha(PNG(99))].sort());
    assert.equal(store.unknownFiles(), 1);
    store.close();
  });

  test("un effacement resté en échec est consigné, et lui seul est repris au démarrage",
    { skip: process.getuid?.() === 0 }, () => {
      const logs: string[] = [];
      let store = open(logs);
      const doomed = setup(store, [[segment("1", "ordre UN.")]]);
      setup(store, [[segment("2", "gardé.")]], 2);
      writeFileSync(join(dataDir, "store", sha("inconnu")), "image que la base ne connaît pas");
      chmodSync(join(dataDir, "store"), 0o500);
      try {
        assert.equal(store.deleteDocument(doomed.documentId).ok, true);
      } finally {
        chmodSync(join(dataDir, "store"), 0o700);
      }
      store.close();
      const db = new DatabaseSync(join(dataDir, "vision.sqlite"));
      assert.deepEqual(db.prepare("SELECT sha256 FROM pending_removals").all().map((row) => row.sha256), [sha(PNG(1))], "l'échec est consigné dans la base");
      db.close();

      store = open(logs);
      assert.deepEqual(store.sweepFiles(), { removed: 1, failed: 0 });
      assert.deepEqual(files("store"), [sha(PNG(2)), sha("inconnu")].sort(), "le fichier inconnu de la base n'est pas effacé");
      assert.equal(store.unknownFiles(), 1);
      store.close();
      const after = new DatabaseSync(join(dataDir, "vision.sqlite"));
      assert.deepEqual(after.prepare("SELECT sha256 FROM pending_removals").all(), []);
      after.close();
    });

  test("un effacement consigné n'est pas repris si une page référence de nouveau l'empreinte", () => {
    let store = open();
    setup(store, [[segment("1", "ordre UN.")]]);
    store.close();
    const db = new DatabaseSync(join(dataDir, "vision.sqlite"));
    db.prepare("INSERT INTO pending_removals (sha256, at) VALUES (?, '2026-01-01T00:00:00.000Z')").run(sha(PNG(1)));
    db.close();
    store = open();
    assert.deepEqual(store.sweepFiles(), { removed: 0, failed: 0 });
    assert.deepEqual(files("store"), [sha(PNG(1))]);
    store.close();
  });

  test("le cache des images préparées perd ses entrées sans original, et seulement elles", () => {
    const store = open();
    setup(store, [[segment("1", "ordre UN.")]]);
    mkdirSync(join(dataDir, "prepared"), { recursive: true });
    writeFileSync(join(dataDir, "prepared", `${sha(PNG(1))}.${KEY}`), "cache utile");
    writeFileSync(join(dataDir, "prepared", `${sha("disparue")}.${KEY}`), "cache sans original");
    assert.deepEqual(store.sweepFiles(), { removed: 1, failed: 0 });
    assert.deepEqual(files("prepared"), [`${sha(PNG(1))}.${KEY}`]);
    store.close();
  });
});

describe("identité des blocs", () => {
  const THREE = [[segment("1", "ordre UN.")], [segment("2", "ordre DEUX.")], [segment("3", "ordre TROIS.")]];

  test("l'identifiant d'un bloc porte le travail de sa page, pas son rang dans le document", () => {
    const store = open();
    const { documentId, jobIds } = setup(store, THREE);
    assert.deepEqual(store.blocks.list(documentId)!.blocks.map((block) => block.id), jobIds.map((id) => `j${id}-s1`));
    store.deletePage(jobIds[0]!);
    assert.deepEqual(store.blocks.list(documentId)!.blocks.map((block) => block.id), [`j${jobIds[1]}-s1`, `j${jobIds[2]}-s1`]);
    store.close();
  });

  test("page du milieu supprimée : aucun bloc n'hérite de sa reconstruction, l'export ne la sort plus", () => {
    const store = open();
    const { documentId, jobIds } = setup(store, THREE);
    transformAll(store, documentId);
    store.deletePage(jobIds[1]!);
    assert.deepEqual(shown(store, documentId), [
      ["ordre UN.", "done", "RECONSTRUCTION DE << ordre UN. >>"],
      ["ordre TROIS.", "done", "RECONSTRUCTION DE << ordre TROIS. >>"],
    ]);
    assert.doesNotMatch(exportText(store.blocks.list(documentId)!), /ordre DEUX/);
    store.close();
    const db = new DatabaseSync(join(dataDir, "vision.sqlite"));
    const rows = db.prepare("SELECT result FROM block_transforms").all() as { result: string }[];
    db.close();
    assert.ok(rows.every((row) => !/ordre DEUX/.test(row.result)), "le résultat de la page supprimée est effacé de la base");
  });

  test("première page supprimée : chaque bloc garde sa reconstruction, une relance écrit sur le bon bloc", () => {
    const store = open();
    const { documentId, jobIds } = setup(store, THREE);
    transformAll(store, documentId);
    store.deletePage(jobIds[0]!);
    assert.deepEqual(shown(store, documentId), [
      ["ordre DEUX.", "done", "RECONSTRUCTION DE << ordre DEUX. >>"],
      ["ordre TROIS.", "done", "RECONSTRUCTION DE << ordre TROIS. >>"],
    ]);
    assert.equal(store.blocks.request(documentId, `j${jobIds[1]}-s1`, "capitales", { provider: "faux" }), "queued");
    const task = store.queue.claimTransform()!;
    assert.equal(task.text, "ordre DEUX.");
    store.queue.completeTransform(task.id, { text: "NOUVEAU", sourceSha256: task.sourceSha256, provider: "faux", model: "m", durationMs: 1, uncertain: false });
    assert.deepEqual(shown(store, documentId), [
      ["ordre DEUX.", "done", "NOUVEAU"],
      ["ordre TROIS.", "done", "RECONSTRUCTION DE << ordre TROIS. >>"],
    ]);
    assert.equal(store.blocks.request(documentId, "p1-s1", "capitales", { provider: "faux" }), "missing", "l'ancien identifiant positionnel ne désigne plus rien");
    store.close();
  });

  test("relecture qui ajoute un segment en tête : la reconstruction suit son segment, le nouveau n'en hérite pas", () => {
    const store = open();
    const { documentId, jobIds } = setup(store, [[segment("1", "ordre UN.")]]);
    transformAll(store, documentId);
    assert.equal(store.addReview(jobIds[0]!, [segment("0", "segment ajouté."), segment("1", "ordre UN.")], "essai").ok, true);
    assert.deepEqual(shown(store, documentId), [
      ["segment ajouté.", "absent", null],
      ["ordre UN.", "done", "RECONSTRUCTION DE << ordre UN. >>"],
    ]);
    store.close();
  });

  test("relecture qui corrige le texte d'un bloc : sa reconstruction est dite périmée, sur le même bloc", () => {
    const store = open();
    const { documentId, jobIds } = setup(store, [[segment("1", "ordre UN."), segment(null, "sans en-tête.")]]);
    transformAll(store, documentId);
    assert.equal(store.addReview(jobIds[0]!, [segment("1", "ordre UN, corrigé."), segment(null, "sans en-tête, corrigé.")], "essai").ok, true);
    assert.deepEqual(shown(store, documentId), [
      ["ordre UN, corrigé.", "stale", "RECONSTRUCTION DE << ordre UN. >>"],
      // Sans en-tête, seul le texte identifie le segment : son résultat n'est attribué à aucun autre texte.
      ["sans en-tête, corrigé.", "absent", null],
    ]);
    assert.doesNotMatch(exportText(store.blocks.list(documentId)!), /sans en-tête\. >>/);
    store.close();
  });

  test("demande en attente puis segment ajouté en tête : c'est le segment demandé qui est transformé", () => {
    const store = open();
    const { documentId, jobIds } = setup(store, [[segment("1", "ordre UN.")]]);
    assert.equal(store.blocks.request(documentId, `j${jobIds[0]}-s1`, "capitales", { provider: "faux" }), "queued");
    assert.equal(store.addReview(jobIds[0]!, [segment("0", "segment ajouté."), segment("1", "ordre UN.")], "essai").ok, true);
    const task = store.queue.claimTransform()!;
    assert.deepEqual([task.text, task.blockId], ["ordre UN.", `j${jobIds[0]}-s2`]);
    store.close();
  });

  test("migration : une ligne positionnelle n'est reprise que si son texte source est encore celui du bloc", () => {
    let store = open();
    const { documentId, jobIds } = setup(store, [[segment("1", "ordre UN.")], [segment("2", "ordre DEUX.")]]);
    store.close();
    // Lignes telles que les écrivait la version 7 : désignées par le rang de la page.
    let db = new DatabaseSync(join(dataDir, "vision.sqlite"));
    db.exec("DROP TABLE block_transforms");
    db.exec(`CREATE TABLE block_transforms (id INTEGER PRIMARY KEY, document_id INTEGER NOT NULL REFERENCES documents(id),
      block_id TEXT NOT NULL, transform_id TEXT NOT NULL,
      state TEXT NOT NULL CHECK (state IN ('pending', 'running', 'done', 'error', 'cancelled')),
      provider TEXT NOT NULL, model TEXT, requested_at TEXT NOT NULL, started_at TEXT,
      error_code TEXT, error_message TEXT, error_at TEXT,
      result TEXT, result_sha256 TEXT, result_provider TEXT, result_model TEXT, result_duration_ms INTEGER, result_at TEXT,
      result_uncertain INTEGER NOT NULL DEFAULT 0, UNIQUE (document_id, block_id, transform_id));
      CREATE INDEX block_transforms_state ON block_transforms (state, requested_at, id);`);
    const insert = db.prepare(`INSERT INTO block_transforms (document_id, block_id, transform_id, state, provider, requested_at,
        result, result_sha256, result_provider, result_model, result_duration_ms, result_at)
      VALUES (?, ?, 'capitales', ?, 'faux', '2026-01-02T06:00:00.000Z', ?, ?, 'faux', 'm', 1, '2026-01-02T06:00:01.000Z')`);
    insert.run(documentId, "p1-s1", "done", "RECONSTRUCTION DE UN", sha("ordre UN."));
    // Résultat d'une page supprimée depuis, resté sous le rang 2 : son texte source n'est pas celui du bloc.
    insert.run(documentId, "p2-s1", "done", "RECONSTRUCTION D'UNE PAGE SUPPRIMÉE", sha("texte d'une page supprimée."));
    insert.run(documentId, "p3-s1", "pending", null, null);
    db.exec("PRAGMA user_version = 7");
    db.close();

    for (let pass = 0; pass < 2; pass++) { // idempotente
      store = open();
      assert.deepEqual(shown(store, documentId), [
        ["ordre UN.", "done", "RECONSTRUCTION DE UN"],
        ["ordre DEUX.", "absent", null],
      ]);
      assert.equal(store.queue.claimTransform(), null, "une demande dont le bloc n'est pas établi ne part pas");
      store.close();
    }
    db = new DatabaseSync(join(dataDir, "vision.sqlite"));
    const rows = db.prepare("SELECT block_id, block_key, state FROM block_transforms ORDER BY id").all() as { block_id: string; block_key: string; state: string }[];
    db.close();
    assert.equal(rows[0]!.block_id, `j${jobIds[0]}-s1`);
    assert.match(rows[1]!.block_key, /^orphan:/);
    assert.deepEqual([rows[2]!.state, /^orphan:/.test(rows[2]!.block_key)], ["cancelled", true]);
  });
});

describe("droits et effacement", () => {
  const mode = (...path: string[]) => statSync(join(dataDir, ...path)).mode & 0o777;

  test("base, images et cache sont créés lisibles du seul propriétaire, même avec un umask ouvert",
    { skip: process.platform === "win32" }, async () => {
      const previous = process.umask(0o022);
      try {
        const store = openStore(dataDir, { profiles, prepareImage: async (image) => image });
        const { jobIds } = setup(store, [[segment("1", "ordre UN.")]]);
        store.setPreparation(jobIds[0]!, { rotation: 90, crop: null });
        await store.readPreparedImage(jobIds[0]!);
        assert.equal(mode(), 0o700);
        assert.equal(mode("vision.sqlite"), 0o600);
        assert.equal(mode("store"), 0o700);
        assert.equal(mode("store", sha(PNG(1))), 0o600);
        assert.equal(mode("prepared"), 0o700);
        assert.equal(mode("prepared", readdirSync(join(dataDir, "prepared"))[0]!), 0o600);
        for (const side of ["vision.sqlite-wal", "vision.sqlite-shm"]) {
          if (existsSync(join(dataDir, side))) assert.equal(mode(side), 0o600);
        }
        store.close();
      } finally {
        process.umask(previous);
      }
    });

  test("la base est ouverte avec l'effacement sûr : une proposition supprimée ne reste pas dans le fichier", () => {
    const store = open();
    const secret = "TEXTE-CONFIDENTIEL-".repeat(40);
    const { documentId } = setup(store, [[segment("1", secret)]]);
    assert.equal(store.deleteDocument(documentId).ok, true);
    store.close(); // le journal est reversé dans la base
    const db = new DatabaseSync(join(dataDir, "vision.sqlite"));
    db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    db.close();
    for (const file of readdirSync(dataDir).filter((name) => name.startsWith("vision.sqlite"))) {
      assert.ok(!readFileSync(join(dataDir, file)).includes(Buffer.from("TEXTE-CONFIDENTIEL")), `${file} ne garde pas le texte supprimé`);
    }
  });
});
