// Types de la correction manuelle d'un résultat de transformation, pour les tests.
export interface CorrectionField { name: string; value: string; line: boolean; main: boolean }
export function correctionFields(block: unknown, declared: unknown, result: unknown): CorrectionField[];
export function draftResult(fields: readonly { name: string; main?: boolean }[], values: Record<string, string>, result: unknown): { text: string; outputs?: Record<string, string> } & Record<string, unknown>;
export function createDrafts(): {
  open(key: string, fields: readonly { name: string; value: string }[]): Record<string, string>;
  values(key: string): Record<string, string>;
  set(key: string, name: string, value: string): void;
  dirty(key: string): boolean;
  anyDirty(): boolean;
  discard(key: string): void;
  dirtyKeys(): string[];
  prune(isLive: (key: string) => boolean): string[];
};
