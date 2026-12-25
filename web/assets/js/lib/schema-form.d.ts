/** « checkbox » : booléen requis et sans null ; « boolean » : booléen qui peut rester vide. */
export type FieldKind = "text" | "textarea" | "select" | "number" | "boolean" | "checkbox" | "json";
export interface FormField {
  name: string;
  kind: FieldKind;
  label: string;
  help: string;
  options: unknown[];
  nullable: boolean;
  required: boolean;
  integer: boolean;
}
export interface FormModel { multiple: boolean; fields: FormField[] }
export type Labels = Record<string, Record<string, { label?: string; help?: string }>>;
export function buildForm(schema: unknown, labels?: Labels, locale?: string): FormModel;
export function emptyRecord(form: FormModel): Record<string, unknown>;
export function normalizeValue(value: unknown): unknown;
