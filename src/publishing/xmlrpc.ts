// XML-RPC minimal, pour une seule question posée à WordPress : la liste des sites d'un réseau
// (« wp.getUsersBlogs »). Module pur. La requête est construite avec échappement de chaque valeur ; la
// réponse est lue par un analyseur à la main, qui ne connaît que les éléments de XML-RPC : aucune
// déclaration de type de document ni d'entité n'est admise (rien n'est jamais résolu ni évalué), la taille
// et la profondeur sont plafonnées, et aucun texte venu du site n'est repris dans un message d'erreur.

/** Erreur de lecture ou refus du site ; `fault` : code donné par le site (403 : identifiants refusés, 405 : XML-RPC désactivé). */
export class XmlRpcError extends Error {
  fault?: number;
  constructor(message: string, fault?: number) {
    super(message);
    this.name = "XmlRpcError";
    if (fault !== undefined) this.fault = fault;
  }
}

const MAX_CHARS = 1024 * 1024;
const MAX_DEPTH = 12;
const MAX_NODES = 20_000;

const ESCAPES: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" };
/** Valeur placée dans la requête : ni balise ni entité ne peut en sortir ; les caractères que XML interdit sont retirés. */
export const escapeXml = (text: string): string =>
  text.replace(/[^\u0009\u000a\u000d\u0020-\ud7ff\ue000-\ufffd\u{10000}-\u{10ffff}]/gu, "").replace(/[&<>"']/g, (character) => ESCAPES[character]!);

/** Appel d'une méthode dont tous les paramètres sont des textes. */
export function buildCall(method: string, params: readonly string[]): string {
  if (!/^[A-Za-z][A-Za-z0-9_.]{0,63}$/.test(method)) throw new XmlRpcError("Nom de méthode refusé.");
  return `<?xml version="1.0" encoding="UTF-8"?><methodCall><methodName>${method}</methodName><params>${
    params.map((value) => `<param><value><string>${escapeXml(value)}</string></value></param>`).join("")}</params></methodCall>`;
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
// Seules les cinq entités de XML et les références numériques : toute autre est gardée telle quelle, jamais résolue.
const decode = (text: string): string => text.replace(/&(#x[0-9a-fA-F]{1,6}|#\d{1,7}|amp|lt|gt|quot|apos);/g, (whole, body: string) => {
  if (body[0] !== "#") return ENTITIES[body]!;
  const code = body[1] === "x" ? Number.parseInt(body.slice(2), 16) : Number.parseInt(body.slice(1), 10);
  return code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : whole;
});

interface Node { name: string; children: Node[]; text: string }

/** Arbre des éléments ; les attributs sont ignorés, les commentaires et instructions de traitement sautés. */
function parseTree(xml: string): Node {
  if (xml.length > MAX_CHARS) throw new XmlRpcError("Réponse XML-RPC trop volumineuse.");
  // Une déclaration de type ou d'entité est refusée d'emblée : c'est par elle que passent les entités externes.
  if (/<!DOCTYPE|<!ENTITY/i.test(xml)) throw new XmlRpcError("Réponse XML-RPC refusée : elle déclare un type de document ou une entité.");
  const root: Node = { name: "", children: [], text: "" };
  const stack: Node[] = [root];
  let nodes = 0;
  let index = 0;
  const bad = () => new XmlRpcError("Réponse XML-RPC illisible.");
  while (index < xml.length) {
    const open = xml.indexOf("<", index);
    const top = stack.at(-1)!;
    if (open === -1) {
      top.text += xml.slice(index);
      break;
    }
    top.text += xml.slice(index, open);
    if (xml.startsWith("<!--", open)) {
      const end = xml.indexOf("-->", open + 4);
      if (end === -1) throw bad();
      index = end + 3;
    } else if (xml.startsWith("<?", open)) {
      const end = xml.indexOf("?>", open + 2);
      if (end === -1) throw bad();
      index = end + 2;
    } else if (xml.startsWith("<![CDATA[", open)) {
      const end = xml.indexOf("]]>", open + 9);
      if (end === -1) throw bad();
      // Texte littéral : protégé pour que le décodage des entités, fait une fois à la lecture, le laisse intact.
      top.text += xml.slice(open + 9, end).replaceAll("&", "&amp;");
      index = end + 3;
    } else {
      const close = xml.indexOf(">", open);
      if (close === -1) throw bad();
      const tag = /^<(\/?)([A-Za-z][A-Za-z0-9_.]{0,31})(?:\s[^<>]*?)?(\/?)>$/.exec(xml.slice(open, close + 1));
      if (!tag) throw bad();
      const [, closing, name, empty] = tag;
      if (closing) {
        if (stack.length < 2 || top.name !== name) throw bad();
        stack.pop();
      } else {
        if (++nodes > MAX_NODES || stack.length > MAX_DEPTH * 3) throw new XmlRpcError("Réponse XML-RPC trop profonde ou trop longue.");
        const node: Node = { name: name!, children: [], text: "" };
        top.children.push(node);
        if (!empty) stack.push(node);
      }
      index = close + 1;
    }
  }
  if (stack.length !== 1 || root.children.length !== 1) throw bad();
  return root.children[0]!;
}

const child = (node: Node | undefined, name: string): Node | undefined => node?.children.find((candidate) => candidate.name === name);

/** Valeur XML-RPC : texte, entier, booléen, tableau ou structure ; tout autre type est rendu comme son texte. */
function readValue(value: Node | undefined, depth = 0): unknown {
  if (!value || value.name !== "value" || depth > MAX_DEPTH) throw new XmlRpcError("Réponse XML-RPC illisible.");
  const [typed] = value.children;
  if (!typed) return decode(value.text);
  if (typed.name === "array") return (child(typed, "data")?.children ?? []).filter((item) => item.name === "value").map((item) => readValue(item, depth + 1));
  if (typed.name === "struct") {
    // Objet sans prototype : un membre nommé « __proto__ » reste une donnée.
    const struct: Record<string, unknown> = Object.create(null);
    for (const member of typed.children.filter((item) => item.name === "member")) struct[decode(child(member, "name")?.text ?? "").trim()] = readValue(child(member, "value"), depth + 1);
    return struct;
  }
  const text = decode(typed.text);
  if (typed.name === "int" || typed.name === "i4" || typed.name === "i8") return /^\s*-?\d{1,15}\s*$/.test(text) ? Number(text) : Number.NaN;
  if (typed.name === "boolean") return text.trim() === "1";
  return text;
}

/** Valeur rendue par un appel ; lève XmlRpcError si la réponse est illisible ou si le site signale une faute. */
export function parseResponse(xml: string): unknown {
  const root = parseTree(xml);
  if (root.name !== "methodResponse") throw new XmlRpcError("Réponse XML-RPC illisible.");
  const fault = child(root, "fault");
  if (fault) {
    const detail = readValue(child(fault, "value"));
    const code = detail !== null && typeof detail === "object" ? (detail as Record<string, unknown>).faultCode : undefined;
    // Le texte de la faute vient du site : il n'est pas repris.
    throw new XmlRpcError("Le site a refusé l'appel XML-RPC.", typeof code === "number" && Number.isSafeInteger(code) ? code : undefined);
  }
  return readValue(child(child(child(root, "params"), "param"), "value"));
}
