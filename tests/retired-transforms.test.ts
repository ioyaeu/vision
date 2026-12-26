// Transformation retirée d'un profil : ses résultats déjà en base restent consultables, marqués comme
// d'une ancienne version, sans colonne pour un profil qui n'a jamais eu de transformation (données fictives).
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { exportJson, exportText } from "../src/assembly/export.ts";
import { openStore } from "../src/store/index.ts";
import type { Profile } from "../src/types.ts";

const withTransform: Profile = {
  id: "ordres", version: "1", prompt: "Lis.", settings: {},
  schema: { type: "array", items: { type: "object", properties: { numero: { type: ["string", "null"] }, texte: { type: "string" }, suite: { type: "boolean" } } } },
  assembly: { textField: "texte", continuesField: "suite", keyFields: ["numero"] },
  transforms: [{ id: "ancienne", label: { fr: "Orthographe ancienne" }, prompt: "x" }],
};
const { transforms: _dropped, ...without } = withTransform;

test("résultat d'une transformation que le profil ne déclare plus : montré comme retiré, ni relançable ni perdu", () => {
  const root = mkdtempSync(join(tmpdir(), "vision-retire-"));
  try {
    let store = openStore(root, { profiles: new Map([[withTransform.id, withTransform]]) });
    const { documentId, jobIds } = store.submit({ profileId: "ordres", profileVersion: "1", provider: "faux", author: "essai", pages: [{ name: "a.png", bytes: Buffer.from("a"), mime: "image/png" }] });
    const task = store.queue.claim()!;
    store.queue.complete(task.attemptId, { data: [{ numero: "1", texte: "Ordre un.", suite: false }], raw: "[]", provider: "faux", model: "m", profileId: "ordres", profileVersion: "1", durationMs: 1 });
    const blockId = `j${jobIds[0]}-s1`;
    store.blocks.request(documentId, blockId, "ancienne", { provider: "faux" });
    const transform = store.queue.claimTransform()!;
    store.queue.completeTransform(transform.id, { text: "ОРДРЪ", sourceSha256: transform.sourceSha256, provider: "faux", model: "m", durationMs: 1, uncertain: false });
    store.close();

    store = openStore(root, { profiles: new Map([[without.id, without as Profile]]) });
    const view = store.blocks.list(documentId)!;
    assert.deepEqual(view.transforms.map((item) => [item.id, item.retired]), [["ancienne", true]]);
    assert.deepEqual([view.blocks[0]!.transforms[0]!.state, view.blocks[0]!.transforms[0]!.result?.text], ["done", "ОРДРЪ"]);
    // Les exports ne reprennent plus ces résultats, sauf demande explicite.
    assert.equal(exportText(view).includes("ОРДРЪ"), false);
    assert.equal(JSON.stringify(exportJson(view)).includes("ОРДРЪ"), false);
    assert.match(exportText(view, { retired: true }), /ancienne version du profil[^\n]*\n(?:.*\n)*?ОРДРЪ/);
    assert.equal(JSON.stringify(exportJson(view, { retired: true })).includes("ОРДРЪ"), true);
    assert.equal(store.blocks.request(documentId, blockId, "ancienne", { provider: "faux" }), "missing", "une transformation retirée ne se relance pas");

    // Un document du même profil sans résultat gardé : aucune colonne de transformation.
    const other = store.submit({ profileId: "ordres", profileVersion: "1", provider: "faux", author: "essai", pages: [{ name: "b.png", bytes: Buffer.from("b"), mime: "image/png" }] });
    assert.deepEqual(store.blocks.list(other.documentId)!.transforms, []);
    // Supprimer ce résultat : il disparaît, et avec lui la transformation retirée.
    assert.equal(store.blocks.deleteResult(documentId, "j9-s9", "ancienne"), "missing");
    assert.equal(store.blocks.deleteResult(documentId, blockId, "inconnue"), "missing");
    assert.equal(store.blocks.deleteResult(documentId, blockId, "ancienne"), "deleted");
    assert.equal(store.blocks.deleteResult(documentId, blockId, "ancienne"), "missing");
    assert.deepEqual(store.blocks.list(documentId)!.transforms, []);
    store.close();
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
