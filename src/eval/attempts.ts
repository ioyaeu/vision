// Comparaison des essais d'une page, champ par champ et personne par personne, entre eux et à la
// dernière relecture. Les règles (appariement des personnes, état d'une valeur) sont celles de l'évaluation.
import { isObject } from "../shared/guards.ts";
import type { JsonSchema } from "../types.ts";
import { fieldStatus, matchPersons, nameFieldsOf, personShape, personsOf } from "./compare.ts";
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
