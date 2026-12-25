// Comparaison d'une proposition à la fiche relue. Ne produit que des comptes.
import { isObject } from "../shared/guards.ts";
import type { JsonSchema } from "../types.ts";
import type { Person } from "./jsonl.ts";

export interface PersonShape { fields: string[]; nameFields: string[]; listKey?: string }
export interface PersonCounts {
  reference: number;
  proposed: number;
  matched: number;
  approximate: number; // appariées à une lettre près
  missing: number;
  extra: number;
}
export interface FieldCounts {
  compared: number;
  agree: number;
  formDiffs: number;
  disagree: number;
  bothEmpty: number;
  missingValue: number; // vide dans la proposition, rempli dans la référence
  extraValue: number;   // rempli dans la proposition, vide dans la référence
}
export interface PageComparison { persons: PersonCounts; fields: Record<string, FieldCounts> }

type Node = Record<string, unknown>;

const FULL_NAME = ["surname_firstname", "full_name", "name"];
const NAME_PARTS = ["last_name", "surname", "first_name", "firstname"];

export function nameFieldsOf(fields: string[]): string[] {
  const full = FULL_NAME.find((field) => fields.includes(field));
  return full ? [full] : NAME_PARTS.filter((field) => fields.includes(field));
}

// Accepte un tableau de personnes, un objet qui enveloppe ce tableau, ou une personne seule.
export function personShape(schema: JsonSchema): PersonShape {
  const resolve = (node: unknown): Node => {
    if (!isObject(node)) return {};
    const match = typeof node.$ref === "string" ? /^#\/(\$defs|definitions)\/(.+)$/.exec(node.$ref) : null;
    if (!match) return node;
    const definitions = schema[match[1]!];
    return resolve(isObject(definitions) ? definitions[match[2]!] : undefined);
  };
  const propertiesOf = (node: Node): Node => (isObject(node.properties) ? node.properties : {});

  let root = resolve(schema);
  let listKey: string | undefined;
  if (root.items) {
    root = resolve(root.items);
  } else {
    // Une enveloppe n'a que la liste : sinon les autres champs seraient ignorés.
    const [first, ...others] = Object.entries(propertiesOf(root));
    if (first && others.length === 0) {
      const items = resolve(resolve(first[1]).items);
      if (isObject(items.properties)) {
        root = items;
        listKey = first[0];
      }
    }
  }
  const fields = Object.keys(propertiesOf(root));
  if (fields.length === 0) throw new Error("schéma sans champ comparable");
  return { fields, nameFields: nameFieldsOf(fields), ...(listKey ? { listKey } : {}) };
}

export function personsOf(data: unknown, shape: PersonShape): Person[] {
  const list = shape.listKey && isObject(data) ? data[shape.listKey] : data;
  return (Array.isArray(list) ? list : [list]).filter(isObject);
}

// Clé d'appariement : casse, accents, ponctuation et ordre des mots ignorés.
export function nameKey(person: Person, shape: PersonShape): string {
  return shape.nameFields
    .map((field) => (typeof person[field] === "string" ? person[field] : ""))
    .join(" ")
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean)
    .sort()
    .join(" ");
}

// En dessous, une lettre change trop souvent de personne (« Ian » et « Jan »).
const MIN_WORD_LENGTH = 4;

// Une lettre remplacée, ajoutée ou retirée, ou deux voisines inversées.
function oneEditApart(a: string, b: string): boolean {
  const [short, long] = a.length <= b.length ? [a, b] : [b, a];
  if (long.length - short.length > 1) return false;
  let i = 0;
  while (i < short.length && short[i] === long[i]) i++;
  if (short.length < long.length) return short.slice(i) === long.slice(i + 1);
  if (short.slice(i + 1) === long.slice(i + 1)) return true;
  return short[i] === long[i + 1] && short[i + 1] === long[i] && short.slice(i + 2) === long.slice(i + 2);
}

// Deux clés dont un seul mot diffère, et d'une seule lettre.
function closeNames(a: string, b: string): boolean {
  const wordsA = a.split(" ");
  const wordsB = b.split(" ");
  if (wordsA.length !== wordsB.length) return false;
  const rest = [...wordsB];
  const unmatched = wordsA.filter((word) => {
    const at = rest.indexOf(word);
    if (at >= 0) rest.splice(at, 1);
    return at < 0;
  });
  const [left] = unmatched;
  const [right] = rest;
  if (unmatched.length !== 1 || left === undefined || right === undefined) return false;
  return Math.min(left.length, right.length) >= MIN_WORD_LENGTH && oneEditApart(left, right);
}

const isEmpty = (value: unknown) =>
  value === undefined || value === null || (typeof value === "string" && value.trim() === "");

function serialize(value: unknown, leaf: (scalar: unknown) => unknown): string {
  return JSON.stringify(value, (_key, item: unknown) => {
    if (isObject(item)) return Object.fromEntries(Object.entries(item).sort(([a], [b]) => (a < b ? -1 : 1)));
    return Array.isArray(item) ? item : leaf(item);
  });
}

const strict = (scalar: unknown) => (typeof scalar === "string" ? scalar.normalize("NFC") : scalar);
const loose = (scalar: unknown) =>
  scalar === null ? null : String(scalar).normalize("NFC").trim().replace(/\s+/g, " ").toLowerCase();
const unaccented = (text: string) => text.normalize("NFD").replace(/\p{M}/gu, "").normalize("NFC");

export const emptyCounts = (): FieldCounts =>
  ({ compared: 0, agree: 0, formDiffs: 0, disagree: 0, bothEmpty: 0, missingValue: 0, extraValue: 0 });

// La référence écrit parfois en toutes lettres ce que le profil code : écart de forme.
const ALIASES: Record<string, Record<string, string>> = {
  gender: { femme: "f", "féminin": "f", homme: "h", masculin: "h" },
};

/**
 * État d'une valeur proposée face à la référence. `form` : mêmes valeurs à la casse, aux espaces et à
 * l'écriture codée près ; avec `foldAccents`, aux accents près aussi (l'évaluation ne le fait pas).
 */
export type FieldStatus = "same" | "form" | "different" | "missing" | "extra" | "both_empty";

export function fieldStatus(field: string, reference: unknown, proposal: unknown, options: { foldAccents?: boolean } = {}): FieldStatus {
  const aliases = ALIASES[field] ?? {};
  const canonical = (scalar: unknown) => {
    const text = loose(scalar);
    if (text === null) return null;
    const coded = aliases[text] ?? text;
    return options.foldAccents ? unaccented(coded) : coded;
  };
  const noReference = isEmpty(reference);
  const noProposal = isEmpty(proposal);
  if (noReference && noProposal) return "both_empty";
  if (noReference) return "extra";
  if (noProposal) return "missing";
  if (serialize(reference, strict) === serialize(proposal, strict)) return "same";
  return serialize(reference, canonical) === serialize(proposal, canonical) ? "form" : "different";
}

function compareValue(counts: FieldCounts, field: string, reference: unknown, proposal: unknown): void {
  const status = fieldStatus(field, reference, proposal);
  counts.compared++;
  if (status === "both_empty") counts.bothEmpty++;
  if (status === "extra") counts.extraValue++;
  if (status === "missing") counts.missingValue++;
  if (status === "form") counts.formDiffs++;
  if (status === "same" || status === "form" || status === "both_empty") counts.agree++;
  else counts.disagree++;
}

export interface PersonMatch {
  /** Rangs appariés : [dans la référence, dans la proposition]. */
  pairs: [reference: number, proposal: number][];
  approximate: number;
}

// Les personnes sont appariées par nom identique, puis, parmi les restantes, à une
// lettre près ; les homonymes et les sans-nom, dans l'ordre.
export function matchPersons(reference: Person[], proposal: Person[], shape: PersonShape): PersonMatch {
  const free = proposal.map((person, index) => ({ index, key: nameKey(person, shape), taken: false }));
  const pairs: [number, number][] = [];
  const take = (expected: number, accepts: (key: string) => boolean): boolean => {
    const found = free.find((candidate) => !candidate.taken && accepts(candidate.key));
    if (!found) return false;
    found.taken = true;
    pairs.push([expected, found.index]);
    return true;
  };
  const left = reference.map((_person, index) => index).filter((index) => {
    const wanted = nameKey(reference[index]!, shape);
    return !take(index, (key) => key === wanted);
  });
  // Les plus contraintes d'abord : aucune ne prend le seul candidat d'une autre.
  const choices = (wanted: string) => free.filter((c) => !c.taken && closeNames(wanted, c.key)).length;
  const constrained = left
    .map((index) => ({ index, wanted: nameKey(reference[index]!, shape) }))
    .sort((a, b) => choices(a.wanted) - choices(b.wanted));
  let approximate = 0;
  for (const { index, wanted } of constrained) {
    if (take(index, (key) => closeNames(wanted, key))) approximate++;
  }
  return { pairs, approximate };
}

// Les champs de la référence absents du profil sont ignorés.
export function comparePage(reference: Person[], proposal: Person[], shape: PersonShape): PageComparison {
  const { pairs, approximate } = matchPersons(reference, proposal, shape);
  const fields = Object.fromEntries(shape.fields.map((field) => [field, emptyCounts()]));
  for (const [expected, found] of pairs) {
    for (const field of shape.fields) compareValue(fields[field]!, field, reference[expected]![field], proposal[found]![field]);
  }
  return {
    persons: {
      reference: reference.length,
      proposed: proposal.length,
      matched: pairs.length,
      approximate,
      missing: reference.length - pairs.length,
      extra: proposal.length - pairs.length,
    },
    fields,
  };
}
