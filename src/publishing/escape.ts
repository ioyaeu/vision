// Échappement des textes placés dans le HTML d'un article. Module pur, sans dépendance : le gabarit et le
// convertisseur Markdown s'en servent tous deux, et rien d'autre n'écrit de texte dans un article.

const ESCAPES: Record<string, string> = {
  "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#039;", "[": "&#91;", "]": "&#93;",
};

/**
 * Texte prêt à être placé dans le HTML d'un article : rien n'y est interprété, ni balise, ni entité, ni code
 * entre crochets, ni adresse web (« :// » devient « :&#47;&#47; » : l'affichage est le même, et le site n'y
 * reconnaît plus une adresse à embarquer).
 */
export const escapeText = (text: string): string => text.replace(/[&<>"'[\]]/g, (character) => ESCAPES[character]!).replaceAll("://", ":&#47;&#47;");

/** Un paragraphe par ligne non vide du texte. */
export const paragraphsOf = (text: string): string[] => text.split(/[\r\n]+/).map((line) => line.trim()).filter((line) => line !== "");
