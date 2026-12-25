import type { FormModel } from "./schema-form.js";
export interface FormRecord { id: number; rank: number | null; origin: Record<string, unknown> | null; values: Record<string, unknown> }
export class FormState {
  constructor(form: FormModel, proposal: unknown, current?: unknown, pairs?: readonly (readonly [number, number])[] | null);
  readonly multiple: boolean;
  records: FormRecord[];
  removed: FormRecord[];
  get(id: number, name: string): unknown;
  set(id: number, name: string, value: unknown): void;
  original(id: number, name: string): unknown;
  isModified(id: number, name: string): boolean;
  reset(id: number, name: string): unknown;
  addRecord(): FormRecord;
  removeRecord(id: number): void;
  restoreRecord(id: number): FormRecord;
  modifiedCount(): number;
  markSaved(data?: unknown): void;
  isDirty(): boolean;
  toData(): any;
}
