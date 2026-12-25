// État du formulaire de relecture : valeurs en cours, proposition d'origine, fiches ajoutées et retirées.
import { emptyRecord, normalizeValue } from "./schema-form.js";

const isObject = (value) => typeof value === "object" && value !== null && !Array.isArray(value);
const same = (a, b) => JSON.stringify(normalizeValue(a)) === JSON.stringify(normalizeValue(b));

export class FormState {
  #form;
  #nextId = 1;
  #initial;
  #checkboxes;

  /**
   * @param form      description rendue par buildForm
   * @param proposal  données proposées par le modèle
   * @param current   données de départ (dernière relecture) ; à défaut, la proposition
   * @param pairs     appariement des fiches de départ aux fiches proposées, rendu par le service :
   *                  [rang dans `current`, rang dans `proposal`] ; à défaut, les fiches se suivent par rang
   */
  constructor(form, proposal, current = proposal, pairs = null) {
    this.#form = form;
    this.#checkboxes = new Set(form.fields.filter((field) => field.kind === "checkbox").map((field) => field.name));
    this.multiple = form.multiple;
    const proposed = this.#list(proposal);
    const start = this.#list(current);
    const usable = Array.isArray(pairs)
      ? pairs.filter((pair) => Array.isArray(pair) && Number.isInteger(pair[0]) && Number.isInteger(pair[1]) && pair[0] >= 0 && pair[0] < start.length && pair[1] >= 0 && pair[1] < proposed.length)
      : start.slice(0, proposed.length).map((_values, index) => [index, index]);
    const originOf = new Map(usable.map(([reviewed, origin]) => [reviewed, origin]));
    // Une fiche de départ sans paire a été ajoutée : elle n'a pas d'origine, rien à rétablir.
    this.records = start.map((values, index) => this.#record(originOf.has(index) ? proposed[originOf.get(index)] : null, values, originOf.get(index) ?? null));
    // Fiches proposées que la relecture de départ ne contient plus : chacune figure seule parmi les fiches retirées.
    const kept = new Set(originOf.values());
    this.removed = proposed.flatMap((origin, rank) => (kept.has(rank) ? [] : [this.#record(origin, origin, rank)]));
    if (!this.multiple && this.records.length === 0) this.records.push(this.#record(null, null));
    this.#initial = JSON.stringify(this.toData());
  }

  #list(data) {
    if (this.multiple) return Array.isArray(data) ? data.filter(isObject) : [];
    return isObject(data) ? [data] : [];
  }

  /** `rank` : rang de la fiche dans la proposition ; null pour une fiche ajoutée. */
  #record(origin, values, rank = null) {
    return {
      id: this.#nextId++,
      rank: origin === null ? null : rank ?? this.#nextId - 1,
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

  /**
   * Valeur d'origine d'un champ. Une case à cocher absente de la proposition (page lue avant que le
   * profil ait ce champ) vaut « décochée » : la rouvrir n'est pas une modification.
   */
  #originValue(record, name) {
    const value = record.origin?.[name];
    if (value === undefined && record.origin !== null && this.#checkboxes.has(name)) return false;
    return value;
  }

  /** Valeur proposée par le modèle ; null pour une fiche ajoutée. */
  original(id, name) {
    return normalizeValue(this.#originValue(this.#find(id), name));
  }

  isModified(id, name) {
    const record = this.#find(id);
    return !same(record.values[name], this.#originValue(record, name));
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
    // À sa place d'origine, autant que possible : avant la première fiche proposée après elle, sinon
    // après la dernière fiche proposée (les fiches ajoutées restent à la fin).
    const next = this.records.findIndex((item) => item.rank !== null && item.rank > record.rank);
    const last = this.records.findLastIndex((item) => item.rank !== null);
    this.records.splice(next === -1 ? last + 1 : next, 0, record);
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

  /**
   * Ce qui vient d'être enregistré devient le point de départ. `data` : les données envoyées, telles que
   * toData() les a rendues à l'envoi ; une saisie faite pendant l'envoi reste donc « non enregistrée ».
   */
  markSaved(data = this.toData()) {
    this.#initial = JSON.stringify(data);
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
