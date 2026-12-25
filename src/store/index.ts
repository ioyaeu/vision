// Stockage et file d'attente (contrats : src/types.ts).
export { openStore } from "./store.ts";
export type { LocalStore, Queue, Task } from "./store.ts";
export { createRunner, DEFAULT_TIMEOUT_MS } from "./runner.ts";
export type { RunnerDeps } from "./runner.ts";
export { diffData } from "./diff.ts";
export type { FieldDiff } from "./diff.ts";
