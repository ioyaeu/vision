// Différence champ par champ entre la proposition du modèle et une relecture.
import { isObject } from "../shared/guards.ts";
import { isDeepStrictEqual } from "node:util";

export interface FieldDiff { path: string; extracted: unknown; reviewed: unknown }

// Un champ absent d'un côté vaut null.
export function diffData(extracted: unknown, reviewed: unknown, path = ""): FieldDiff[] {
  if (Array.isArray(extracted) && Array.isArray(reviewed)) {
    const length = Math.max(extracted.length, reviewed.length);
    return Array.from({ length }, (_, i) => diffData(extracted[i], reviewed[i], `${path}[${i}]`)).flat();
  }
  if (isObject(extracted) && isObject(reviewed)) {
    const keys = new Set([...Object.keys(extracted), ...Object.keys(reviewed)]);
    return [...keys].flatMap((key) => diffData(extracted[key], reviewed[key], path ? `${path}.${key}` : key));
  }
  const before = extracted ?? null;
  const after = reviewed ?? null;
  return isDeepStrictEqual(before, after) ? [] : [{ path, extracted: before, reviewed: after }];
}
