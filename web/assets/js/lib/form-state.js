// État du formulaire de relecture : valeurs en cours, proposition d'origine, fiches ajoutées et retirées.
import { emptyRecord, normalizeValue } from "./schema-form.js";

const isObject = (value) => typeof value === "object" && value !== null && !Array.isArray(value);
const same = (a, b) => JSON.stringify(normalizeValue(a)) === JSON.stringify(normalizeValue(b));

export class FormState {
  #form;
  #nextId = 1;
  #initial;

  /**
   * @param form      description rendue par buildForm
   * @param proposal  données proposées par le modèle
   * @param current   données de départ (dernière relecture) ; à défaut, la proposition
   */
  constructor(form, proposal, current = proposal) {
    this.#form = form;
    this.multiple = form.multiple;
    const proposed = this.#list(proposal);
    const start = this.#list(current);
    this.records = start.map((values, index) => this.#record(proposed[index] ?? null, values));
    // Fiches proposées que la relecture de départ ne contient plus.
    this.removed = proposed.slice(start.length).map((origin) => this.#record(origin, origin));
    if (!this.multiple && this.records.length === 0) this.records.push(this.#record(null, null));
    this.#initial = JSON.stringify(this.toData());
  }

  #list(data) {
    if (this.multiple) return Array.isArray(data) ? data.filter(isObject) : [];
    return isObject(data) ? [data] : [];
  }

  #record(origin, values) {
    return {
      id: this.#nextId++,
      origin: origin === null ? null : structuredClone(origin),
      values: { ...emptyRecord(this.#form), ...structuredClone(values ?? {}) },
    };
  }

  #find(id) {
    const record = this.records.find((item) => item.id === id);
    if (!record) throw new Error(`Fiche inconnue : ${id}`);
    return record;
  }

  get(id, name) {
    return this.#find(id).values[name] ?? null;
  }

  set(id, name, value) {
    this.#find(id).values[name] = value;
  }

  /** Valeur proposée par le modèle ; null pour une fiche ajoutée. */
  original(id, name) {
    return normalizeValue(this.#find(id).origin?.[name]);
  }

  isModified(id, name) {
    const record = this.#find(id);
    return !same(record.values[name], record.origin?.[name]);
  }

  /** Remet la proposition du modèle et la rend. */
  reset(id, name) {
    const value = this.original(id, name);
    this.#find(id).values[name] = value;
    return value;
  }

  addRecord() {
    if (!this.multiple) throw new Error("Ce profil décrit une seule fiche.");
    const record = this.#record(null, null);
    this.records.push(record);
    return record;
  }

  removeRecord(id) {
    if (!this.multiple) throw new Error("Ce profil décrit une seule fiche.");
    const record = this.#find(id);
    this.records = this.records.filter((item) => item !== record);
    if (record.origin !== null) this.removed.push(record);
  }

  /** Remet une fiche proposée qui avait été retirée, avec les valeurs du modèle. */
  restoreRecord(id) {
    const record = this.removed.find((item) => item.id === id);
    if (!record) throw new Error(`Fiche inconnue : ${id}`);
    this.removed = this.removed.filter((item) => item !== record);
    record.values = { ...emptyRecord(this.#form), ...structuredClone(record.origin) };
    // À sa place d'origine, autant que possible : avant la première fiche plus récente.
    const index = this.records.findIndex((item) => item.id > record.id);
    this.records.splice(index === -1 ? this.records.length : index, 0, record);
    return record;
  }

  /** Nombre de champs qui diffèrent de la proposition. */
  modifiedCount() {
    let count = 0;
    for (const record of this.records) {
      for (const field of this.#form.fields) if (this.isModified(record.id, field.name)) count += 1;
    }
    return count;
  }

  /** Les valeurs en cours viennent d'être enregistrées : elles deviennent le point de départ. */
  markSaved() {
    this.#initial = JSON.stringify(this.toData());
  }

  /** Vrai si quelque chose a changé depuis l'ouverture de l'écran ou le dernier enregistrement. */
  isDirty() {
    return JSON.stringify(this.toData()) !== this.#initial;
  }

  toData() {
    const rows = this.records.map((record) =>
      Object.fromEntries(Object.entries(record.values).map(([name, value]) => [name, normalizeValue(value)])));
    return this.multiple ? rows : rows[0];
  }
}
