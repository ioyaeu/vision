// Liste unique des codes d'erreur des fournisseurs ; le type en est dérivé dans types.ts.
export const PROVIDER_ERROR_CODES = [
  "unreachable", "model_missing", "missing_key", "auth", "quota", "overloaded",
  "degenerate", "timeout", "invalid_output", "aborted", "provider",
] as const;
