// Environnement des programmes de lecture lancés par le service (Apple Vision, Screen AI).
/**
 * Environnement d'un programme de lecture lancé par le service : le strict nécessaire (dossier
 * personnel, chemin des programmes, dossier temporaire) et les variables données. Ni les clés d'API
 * (VISION_…_API_KEY) ni la clé maître (VISION_SECRET_KEY) du service ne lui sont transmises.
 */
export function childEnv(extra: Record<string, string> = {}, source: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const kept: Record<string, string> = {};
  for (const name of ["HOME", "PATH", "TMPDIR"]) {
    const value = source[name];
    if (value !== undefined) kept[name] = value;
  }
  return { ...kept, ...extra };
}
