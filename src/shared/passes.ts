// Double passe : le nom composé « lecteur+interprète[+image] » et ses trois réglages, dans les deux sens.
// « + » ne figure dans aucun nom de modèle : le nom composé reste la forme enregistrée d'un travail.
export interface Passes { reader: string; interpreter: string; withImage: boolean }

/** null si le nom n'est pas celui d'une double passe. */
export function splitModel(model: string | undefined | null): Passes | null {
  if (typeof model !== "string") return null;
  const [reader, interpreter, mode, ...rest] = model.split("+");
  if (!reader || !interpreter || (mode !== undefined && mode !== "image") || rest.length > 0) return null;
  return { reader, interpreter, withImage: mode === "image" };
}

export function joinModel({ reader, interpreter, withImage }: Passes): string {
  return `${reader}+${interpreter}${withImage ? "+image" : ""}`;
}
