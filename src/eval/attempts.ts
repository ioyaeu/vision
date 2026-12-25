// Comparaison des essais d'une page, champ par champ et personne par personne, entre eux et à la
// dernière relecture. Les règles (appariement des personnes, état d'une valeur) sont celles de l'évaluation.
import { isObject } from "../shared/guards.ts";
import type { JsonSchema } from "../types.ts";
import { fieldStatus, matchPersons, nameFieldsOf, nameKey, personShape, personsOf } from "./compare.ts";
import type { FieldStatus, PersonShape } from "./compare.ts";
import type { Person } from "./jsonl.ts";

export interface AttemptCell {
  /** Faux : l'essai n'a pas proposé cette personne. */
  present: boolean;
  values: Record<string, unknown>;
  /** Seulement quand la page a une relecture. */
  statuses?: Record<string, FieldStatus>;
}
export interface ComparedPerson {
  /** Valeurs de la dernière relecture ; null : personne absente de la relecture, ou page non relue. */
  review: Record<string, unknown> | null;
  /** Par identifiant d'essai. */
  attempts: Record<string, AttemptCell>;
}
export interface AttemptComparison { fields: string[]; persons: ComparedPerson[] }

/** Schéma sans champ décrit : les champs sont ceux que portent les données, dans l'ordre de rencontre. */
function shapeFor(schema: JsonSchema, datas: unknown[]): PersonShape {
  try {
    return personShape(schema);
  } catch {
    const list = (data: unknown) => (Array.isArray(data) ? data : [data]).filter(isObject);
    const fields = [...new Set(datas.flatMap((data) => list(data).flatMap((person) => Object.keys(person))))];
    return { fields, nameFields: nameFieldsOf(fields) };
  }
}

/**
 * `review` absente : page non relue, les valeurs sont rendues sans état. Les personnes sont alignées
 * sur la relecture, puis sur les essais dans l'ordre : une personne proposée et inconnue ouvre une ligne.
 */
export function compareAttempts(schema: JsonSchema, attempts: { id: number; data: unknown }[], review?: unknown): AttemptComparison {
  const reviewed = review !== undefined;
  const shape = shapeFor(schema, [...(reviewed ? [review] : []), ...attempts.map((attempt) => attempt.data)]);
  const valuesOf = (person: Person | undefined) =>
    Object.fromEntries(shape.fields.map((field) => [field, person?.[field] ?? null]));

  const reference = reviewed ? personsOf(review, shape) : [];
  // Une ligne par personne : son repère pour l'appariement, et ce que chaque essai en dit.
  const rows = reference.map((person) => ({ anchor: person, reviewed: true, found: new Map<number, Person>() }));
  for (const attempt of attempts) {
    const proposed = personsOf(attempt.data, shape);
    const { pairs } = matchPersons(rows.map((row) => row.anchor), proposed, shape);
    const taken = new Set<number>();
    for (const [row, index] of pairs) {
      rows[row]!.found.set(attempt.id, proposed[index]!);
      taken.add(index);
    }
    proposed.forEach((person, index) => {
      if (!taken.has(index)) rows.push({ anchor: person, reviewed: false, found: new Map([[attempt.id, person]]) });
    });
  }

  const persons = rows.map((row): ComparedPerson => {
    const expected = row.reviewed ? row.anchor : undefined;
    return {
      review: expected ? valuesOf(expected) : null,
      attempts: Object.fromEntries(attempts.map((attempt) => {
        const person = row.found.get(attempt.id);
        const cell: AttemptCell = { present: person !== undefined, values: valuesOf(person) };
        if (reviewed) {
          cell.statuses = Object.fromEntries(shape.fields.map((field) =>
            [field, fieldStatus(field, expected?.[field], person?.[field], { foldAccents: true })]));
        }
        return [String(attempt.id), cell];
      })),
    };
  });
  return { fields: shape.fields, persons };
}

/** Fiches d'une donnée telles que le formulaire de relecture les compte : les objets de la liste, ou l'objet seul. */
const recordsOf = (data: unknown): Person[] => (Array.isArray(data) ? data.filter(isObject) : isObject(data) ? [data] : []);

/**
 * Appariement des fiches d'une relecture aux fiches de la proposition dont elle part, pour rouvrir le
 * formulaire : `pairs` donne [rang dans la relecture, rang dans la proposition]. Dans l'ordre : fiches
 * restées identiques ; puis les règles de la comparaison (même clé de nom, puis nom à une lettre près) ;
 * puis ce qui reste, par rang. Une fiche relue sans paire a été ajoutée ; une fiche proposée sans paire
 * a été retirée.
 */
export function matchReview(schema: JsonSchema, proposal: unknown, review: unknown): { pairs: [review: number, proposal: number][] } {
  const proposed = recordsOf(proposal);
  const reviewed = recordsOf(review);
  const shape = shapeFor(schema, [review, proposal]);
  const pairs: [number, number][] = [];
  let freeReviewed = reviewed.map((_record, index) => index);
  let freeProposed = proposed.map((_record, index) => index);
  const take = (found: [number, number][]) => {
    pairs.push(...found);
    freeReviewed = freeReviewed.filter((index) => !found.some(([taken]) => taken === index));
    freeProposed = freeProposed.filter((index) => !found.some(([, taken]) => taken === index));
  };

  // 1. Fiches que la relecture n'a pas touchées.
  const same: [number, number][] = [];
  const used = new Set<number>();
  for (const index of freeReviewed) {
    const twin = freeProposed.find((candidate) => !used.has(candidate)
      && shape.fields.every((field) => ["same", "both_empty"].includes(fieldStatus(field, reviewed[index]![field], proposed[candidate]![field]))));
    if (twin === undefined) continue;
    used.add(twin);
    same.push([index, twin]);
  }
  take(same);
  // 2. Par le nom, quand le profil en a un : identique, puis à une lettre près.
  if (shape.nameFields.length > 0) {
    const named = (indexes: number[], records: Person[]) => indexes.filter((index) => nameKey(records[index]!, shape) !== "");
    const left = named(freeReviewed, reviewed);
    const right = named(freeProposed, proposed);
    const { pairs: byName } = matchPersons(left.map((index) => reviewed[index]!), right.map((index) => proposed[index]!), shape);
    take(byName.map(([a, b]) => [left[a]!, right[b]!] as [number, number]));
  }
  // 3. Le reste, par rang.
  take(freeReviewed.slice(0, freeProposed.length).map((index, rank) => [index, freeProposed[rank]!] as [number, number]));
  return { pairs: pairs.sort((a, b) => a[0] - b[0]) };
}
