// État du formulaire de relecture : marques de modification, rétablissement, fiches.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { FormState } from "../web/assets/js/lib/form-state.js";
import { buildForm } from "../web/assets/js/lib/schema-form.js";

const FORM = buildForm({
  type: "array",
  items: {
    type: "object",
    properties: {
      titre: { type: ["string", "null"] },
      couleur: { enum: ["bleu", "rouge", null] },
      pages: { type: ["integer", "null"] },
    },
  },
});
const OBJECT_FORM = buildForm({ type: "object", properties: { nom: { type: "string" }, note: { type: ["string", "null"] } } });

// Données fictives.
const proposal = () => [
  { titre: "Cahier A", couleur: "bleu", pages: 12 },
  { titre: "Cahier B", couleur: null, pages: null },
];

describe("marques de modification", () => {
  test("rien n'est marqué au départ", () => {
    const state = new FormState(FORM, proposal());
    assert.equal(state.records.length, 2);
    assert.equal(state.modifiedCount(), 0);
    assert.equal(state.isDirty(), false);
    assert.deepEqual(state.toData(), proposal());
  });

  test("un champ modifié est marqué et garde sa proposition", () => {
    const state = new FormState(FORM, proposal());
    const [first] = state.records;
    state.set(first.id, "titre", "Cahier C");
    assert.equal(state.isModified(first.id, "titre"), true);
    assert.equal(state.isModified(first.id, "couleur"), false);
    assert.equal(state.original(first.id, "titre"), "Cahier A");
    assert.equal(state.get(first.id, "titre"), "Cahier C");
    assert.equal(state.modifiedCount(), 1);
    assert.equal(state.isDirty(), true);
  });

  test("revenir à la valeur proposée retire la marque", () => {
    const state = new FormState(FORM, proposal());
    const [first] = state.records;
    state.set(first.id, "titre", "x");
    state.set(first.id, "titre", "Cahier A");
    assert.equal(state.isModified(first.id, "titre"), false);
    assert.equal(state.isDirty(), false);
  });

  test("une valeur vidée est marquée ; vide et null sont équivalents", () => {
    const state = new FormState(FORM, proposal());
    const [first, second] = state.records;
    state.set(first.id, "titre", "   ");
    assert.equal(state.isModified(first.id, "titre"), true);
    assert.equal(state.toData()[0].titre, null);
    state.set(second.id, "couleur", "");
    assert.equal(state.isModified(second.id, "couleur"), false);
  });

  test("rétablir remet la proposition", () => {
    const state = new FormState(FORM, proposal());
    const [first] = state.records;
    state.set(first.id, "pages", 99);
    assert.equal(state.reset(first.id, "pages"), 12);
    assert.equal(state.isModified(first.id, "pages"), false);
    assert.deepEqual(state.toData(), proposal());
  });

  test("la proposition n'est jamais altérée", () => {
    const source = proposal();
    const state = new FormState(FORM, source);
    state.set(state.records[0].id, "titre", "autre");
    state.removeRecord(state.records[1].id);
    assert.deepEqual(source, proposal());
  });
});

describe("relecture existante", () => {
  test("l'état part de la relecture et montre l'écart avec la proposition", () => {
    const reviewed = [{ titre: "Cahier A", couleur: "rouge", pages: 12 }, { titre: "Cahier B", couleur: null, pages: null }];
    const state = new FormState(FORM, proposal(), reviewed);
    const [first] = state.records;
    assert.equal(state.get(first.id, "couleur"), "rouge");
    assert.equal(state.isModified(first.id, "couleur"), true);
    assert.equal(state.original(first.id, "couleur"), "bleu");
    assert.equal(state.modifiedCount(), 1);
    assert.equal(state.isDirty(), false, "rien de neuf depuis la relecture");
    state.reset(first.id, "couleur");
    assert.equal(state.isDirty(), true);
  });

  test("une fiche retirée par la relecture reste proposée au rétablissement", () => {
    const state = new FormState(FORM, proposal(), [proposal()[0]]);
    assert.equal(state.records.length, 1);
    assert.equal(state.removed.length, 1);
    assert.equal(state.removed[0].origin?.titre, "Cahier B");
  });
});

describe("fiches", () => {
  test("ajouter une fiche : champs vides, marqués dès qu'ils sont remplis", () => {
    const state = new FormState(FORM, proposal());
    const added = state.addRecord();
    assert.equal(added.origin, null);
    assert.equal(state.records.length, 3);
    assert.equal(state.isModified(added.id, "titre"), false);
    state.set(added.id, "titre", "Cahier D");
    assert.equal(state.isModified(added.id, "titre"), true);
    assert.equal(state.original(added.id, "titre"), null);
    assert.deepEqual(state.toData()[2], { titre: "Cahier D", couleur: null, pages: null });
    assert.equal(state.isDirty(), true);
  });

  test("retirer puis rétablir une fiche proposée", () => {
    const state = new FormState(FORM, proposal());
    const [first, second] = state.records;
    state.removeRecord(first.id);
    assert.deepEqual(state.toData(), [proposal()[1]]);
    assert.equal(state.removed.length, 1);
    assert.equal(state.original(second.id, "titre"), "Cahier B", "la fiche restante garde sa proposition");
    assert.equal(state.isModified(second.id, "titre"), false);
    assert.equal(state.isDirty(), true);
    state.restoreRecord(first.id);
    assert.deepEqual(state.toData(), proposal());
    assert.equal(state.removed.length, 0);
    assert.equal(state.isDirty(), false);
  });

  test("retirer une fiche ajoutée ne laisse rien à rétablir", () => {
    const state = new FormState(FORM, proposal());
    state.removeRecord(state.addRecord().id);
    assert.equal(state.removed.length, 0);
    assert.equal(state.records.length, 2);
  });

  test("proposition qui n'est pas une liste : aucune fiche", () => {
    const state = new FormState(FORM, null);
    assert.deepEqual(state.toData(), []);
  });

  test("racine objet : une fiche, ni ajout ni retrait", () => {
    const state = new FormState(OBJECT_FORM, { nom: "Registre", note: null });
    assert.equal(state.multiple, false);
    assert.equal(state.records.length, 1);
    const [only] = state.records;
    state.set(only.id, "note", "abîmé");
    assert.deepEqual(state.toData(), { nom: "Registre", note: "abîmé" });
    assert.throws(() => state.addRecord());
    assert.throws(() => state.removeRecord(only.id));
  });

  test("une clé hors schéma est conservée", () => {
    const state = new FormState(OBJECT_FORM, { nom: "Registre", note: null, extra: 1 });
    assert.equal((state.toData() as Record<string, unknown>).extra, 1);
  });

  test("après un enregistrement sur place, plus rien n'est à enregistrer tant que rien ne change", () => {
    const form = buildForm({ type: "object", properties: { nom: { type: ["string", "null"] } } }, {}, "fr");
    const state = new FormState(form, { nom: "Proposé" });
    const [record] = state.records;
    state.set(record!.id, "nom", "Corrigé");
    assert.equal(state.isDirty(), true);
    state.markSaved();
    assert.equal(state.isDirty(), false);
    assert.equal(state.isModified(record!.id, "nom"), true, "l'écart à la proposition du modèle reste marqué");
    state.set(record!.id, "nom", "Corrigé encore");
    assert.equal(state.isDirty(), true);
    state.set(record!.id, "nom", "Corrigé");
    assert.equal(state.isDirty(), false);
  });

  test("case à cocher : la marque de modification et l'enregistrement sur place la suivent", () => {
    const form = buildForm({
      type: "array",
      items: { type: "object", required: ["texte", "suite"], properties: { texte: { type: "string" }, suite: { type: "boolean" } } },
    }, {}, "fr");
    assert.equal(form.fields.find((field) => field.name === "suite")!.kind, "checkbox");
    const state = new FormState(form, [{ texte: "Suite du texte", suite: false }]);
    const [record] = state.records;
    assert.equal(state.isDirty(), false);
    state.set(record!.id, "suite", true);
    assert.equal(state.isModified(record!.id, "suite"), true);
    assert.equal(state.modifiedCount(), 1);
    assert.equal(state.isDirty(), true);
    state.markSaved();
    assert.equal(state.isDirty(), false);
    assert.equal(state.isModified(record!.id, "suite"), true, "l'écart à la proposition reste marqué");
    assert.deepEqual(state.toData(), [{ texte: "Suite du texte", suite: true }]);
    state.set(record!.id, "suite", false);
    assert.equal(state.isModified(record!.id, "suite"), false);
    assert.equal(state.isDirty(), true, "décochée depuis l'enregistrement");
    assert.equal(state.reset(record!.id, "suite"), false);
    // Une fiche ajoutée part décochée, et non vide.
    assert.equal(state.addRecord().values.suite, false);
  });
});
