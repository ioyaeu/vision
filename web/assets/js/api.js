// Accès à l'API locale. Les adresses sont relatives à la page, pour fonctionner derrière un proxy.

export class ApiError extends Error {
  constructor(status, code, message, details) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

const BASE = new URL(".", document.baseURI);

function address(path, params) {
  const url = new URL(path, BASE);
  for (const [key, value] of Object.entries(params ?? {})) {
    if (value !== undefined && value !== null && value !== "") url.searchParams.set(key, String(value));
  }
  return url;
}

async function request(method, path, { params, body, signal } = {}) {
  let response;
  try {
    response = await fetch(address(path, params), {
      method,
      signal,
      headers: body === undefined ? { accept: "application/json" } : { accept: "application/json", "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
      cache: "no-store",
      credentials: "same-origin",
    });
  } catch (error) {
    if (error?.name === "AbortError") throw error;
    throw new ApiError(0, "network", "", undefined);
  }
  let payload;
  try {
    payload = await response.json();
  } catch {
    payload = undefined;
  }
  if (!response.ok) {
    const failure = payload?.error ?? {};
    throw new ApiError(response.status, typeof failure.code === "string" ? failure.code : `http_${response.status}`,
      typeof failure.message === "string" ? failure.message : "", failure.details);
  }
  return payload;
}

/** Réponse qui n'est pas du JSON (image) ; les erreurs, elles, sont en JSON comme ailleurs. */
async function blob(path, params) {
  let response;
  try {
    response = await fetch(address(path, params), { cache: "no-store", credentials: "same-origin" });
  } catch {
    throw new ApiError(0, "network", "", undefined);
  }
  if (response.ok) return response.blob();
  const failure = (await response.json().catch(() => undefined))?.error ?? {};
  throw new ApiError(response.status, typeof failure.code === "string" ? failure.code : `http_${response.status}`,
    typeof failure.message === "string" ? failure.message : "", failure.details);
}

const get = (path, params, signal) => request("GET", path, { params, signal });
const post = (path, body = {}, signal) => request("POST", path, { body, signal });
const put = (path, body) => request("PUT", path, { body });
const remove = (path, params) => request("DELETE", path, { params });
// Le service refuse de supprimer des relectures sans cette confirmation explicite.
const withReviews = (confirmed) => (confirmed ? { reviews: "delete" } : undefined);
const segment = (value) => encodeURIComponent(String(value));

export const api = {
  profiles: () => get("profiles").then((result) => result.profiles ?? []),
  providers: () => get("providers").then((result) => result.providers ?? []),
  jobs: (params, signal) => get("jobs", params, signal),
  job: (id, signal) => get(`jobs/${id}`, undefined, signal),
  next: (id) => get(`jobs/${id}/next`, { reviewed: "false" }),
  review: (id, data) => post(`jobs/${id}/reviews`, { data }),
  cancel: (id) => post(`jobs/${id}/cancel`),
  retry: (id) => post(`jobs/${id}/retry`),
  // Essais : relancer une page, un document ou une sélection de pages avec une autre cible, sans rien effacer.
  rerunJob: (id, target) => post(`jobs/${id}/attempts`, target),
  rerunDocument: (id, target) => post(`documents/${id}/attempts`, target),
  rerunJobs: (jobIds, target) => post("attempts", { ...target, jobIds }),
  /** Essai complet, avec sa proposition. */
  attempt: (id, attemptId) => get(`jobs/${id}/attempts/${attemptId}`),
  retain: (id, attemptId) => put(`jobs/${id}/retained`, { attemptId }),
  deleteAttempt: (id, attemptId) => remove(`jobs/${id}/attempts/${attemptId}`),
  cancelAttempt: (id, attemptId) => post(`jobs/${id}/attempts/${attemptId}/cancel`),
  retryAttempt: (id, attemptId) => post(`jobs/${id}/attempts/${attemptId}/retry`),
  /** Essais terminés et dernière relecture, champ par champ. */
  compare: (id) => get(`jobs/${id}/compare`),
  queue: (signal) => get("queue", undefined, signal),
  pause: () => post("queue/pause"),
  resume: () => post("queue/resume"),
  documents: (params) => get("documents", params),
  createDocument: (body) => post("documents", body),
  addPages: (id, pages) => post(`documents/${id}/pages`, { pages }),
  /** Document créé par une tentative de soumission (jeton envoyé à la création) ; 404 s'il n'y en a pas. */
  submission: (token) => get(`submissions/${segment(token)}`),
  // Blocs assemblés d'un document et transformations d'un bloc.
  blocks: (id, signal) => get(`documents/${id}/blocks`, undefined, signal),
  /** `body` : `{ replaceManual: true }` pour relancer un résultat corrigé à la main (la correction sera remplacée). */
  startTransform: (id, blockId, transformId, body) => post(`documents/${id}/blocks/${segment(blockId)}/transforms/${segment(transformId)}`, body),
  /** Correction manuelle d'un résultat, gardée à côté de lui : `outputs`, un texte par sortie. Rien ne part à un fournisseur. */
  saveCorrection: (id, blockId, transformId, outputs) => put(`documents/${id}/blocks/${segment(blockId)}/transforms/${segment(transformId)}/correction`, { outputs }),
  /** Retire la correction manuelle : le résultat du modèle est de nouveau lu. */
  removeCorrection: (id, blockId, transformId) => remove(`documents/${id}/blocks/${segment(blockId)}/transforms/${segment(transformId)}/correction`),
  /** Met en file les traductions manquantes ou périmées : `{ blockIds }` pour des blocs désignés, sinon tous les blocs complets (`includeUncertain` : les autres aussi). */
  translateBlocks: (id, body) => post(`documents/${id}/blocks/translations`, body),
  cancelTransform: (id, blockId, transformId) => post(`documents/${id}/blocks/${segment(blockId)}/transforms/${segment(transformId)}/cancel`),
  /** Efface le résultat gardé d'une transformation (déclarée ou retirée du profil). */
  deleteTransformResult: (id, blockId, transformId) => remove(`documents/${id}/blocks/${segment(blockId)}/transforms/${segment(transformId)}`),
  /** Adresse de l'export (« txt » ou « json »), à ouvrir ou à télécharger. */
  blocksExportUrl: (id, format) => address(`documents/${id}/blocks.${format}`).href,
  /** Document et `counts` : ce que sa suppression emporterait. */
  document: (id) => get(`documents/${id}`),
  // Suppressions définitives ; `deleteReviews` vrai : les relectures partent aussi.
  deleteDocument: (id, deleteReviews = false) => remove(`documents/${id}`, withReviews(deleteReviews)),
  deleteDocuments: (ids, deleteReviews = false) => request("POST", "documents/delete", { params: withReviews(deleteReviews), body: { ids } }),
  deleteJob: (id, deleteReviews = false) => remove(`jobs/${id}`, withReviews(deleteReviews)),
  // Glossaire d'un profil : son fichier et les entrées locales de l'utilisateur, fusionnés par le service.
  glossary: (profileId) => get(`profiles/${segment(profileId)}/glossary`),
  /** Traductions à jour que la modification périmerait ; rien n'est écrit. */
  glossaryImpact: (profileId, change) => post(`profiles/${segment(profileId)}/glossary/impact`, change),
  /** `change` : `{ action: "save", entry, replaces? }`, ou `{ action: "disable" | "enable", source }`. Rend le glossaire à jour. */
  saveGlossaryEntry: (profileId, change) => put(`profiles/${segment(profileId)}/glossary/entries`, change),
  /** Supprime l'entrée locale : une entrée du profil retrouve sa valeur. */
  removeGlossaryEntry: (profileId, source) => remove(`profiles/${segment(profileId)}/glossary/entries`, { source }),
  /** Essai de reconnaissance d'une phrase : calcul local du service, aucun modèle n'est appelé. */
  matchGlossary: (profileId, text) => post(`profiles/${segment(profileId)}/glossary/match`, { text }),
  /** Adresse du glossaire effectif au format du fichier du profil, à télécharger. */
  glossaryExportUrl: (profileId) => address(`profiles/${segment(profileId)}/glossary.json`).href,
  // Destinations de publication : le jeton n'est qu'envoyé, le service ne le rend jamais.
  destinations: () => get("destinations").then((result) => result.destinations ?? []),
  createDestination: (destination) => post("destinations", destination),
  /** `forget` vrai : si l'adresse change, les liens vers ses articles sont oubliés avec ce changement (rien n'est supprimé sur le site). */
  updateDestination: (id, destination, forget = false) => request("PUT", `destinations/${segment(id)}`, { body: destination, params: forget ? { publications: "forget" } : undefined }),
  // Sites du réseau proposés pour la correspondance par langue : rien n'est enregistré ni écrit sur le site.
  discoverSites: (access) => post("destinations/discover", access),
  discoverDestination: (id) => post(`destinations/${segment(id)}/discover`),
  /** `forget` vrai : les liens vers ses articles sont oubliés aussi (rien n'est supprimé sur le site). */
  deleteDestination: (id, forget = false) => remove(`destinations/${segment(id)}`, forget ? { publications: "forget" } : undefined),
  saveDestinationToken: (id, token) => put(`destinations/${segment(id)}/token`, { token }),
  deleteDestinationToken: (id) => remove(`destinations/${segment(id)}/token`),
  testDestination: (id) => post(`destinations/${segment(id)}/test`),
  // Publication des blocs d'un document. Lire l'état n'appelle jamais le site ; « refresh » le fait, sur demande.
  publication: (id, destination, signal) => get(`documents/${id}/publication`, { destination }, signal),
  refreshPublication: (id, destinationId) => post(`documents/${id}/publication/refresh`, { destinationId }),
  // Remet la date de leur bloc aux articles en ligne qui l'ont perdue ; rend { restored, skipped, overview }.
  restoreDates: (id, destinationId) => post(`documents/${id}/publication/dates`, { destinationId }),
  publicationPreview: (id, blockId, language) => get(`documents/${id}/blocks/${segment(blockId)}/publication/${segment(language)}/preview`),
  publishBlock: (id, blockId, body) => post(`documents/${id}/blocks/${segment(blockId)}/publish`, body),
  cancelPublish: (id, blockId) => post(`documents/${id}/blocks/${segment(blockId)}/publish/cancel`),
  publishDocument: (id, body) => post(`documents/${id}/publish`, body),
  attachArticle: (id, blockId, language, body) => post(`documents/${id}/blocks/${segment(blockId)}/publication/${segment(language)}/attach`, body),
  forgetArticle: (id, blockId, language) => remove(`documents/${id}/blocks/${segment(blockId)}/publication/${segment(language)}`),
  // Un lien s'oublie par sa propre clé : celui d'un bloc disparu ne se confond pas avec celui du bloc qui porte aujourd'hui son identifiant.
  forgetPublication: (id, recordId) => remove(`documents/${id}/publications/${segment(recordId)}`),
  lookup: (sha256) => post("pages/lookup", { sha256 }).then((result) => result.known ?? []),
  // Réglages : la clé n'est qu'envoyée, le service ne la rend jamais.
  settingsProviders: () => get("settings/providers").then((result) => result.providers ?? []),
  saveKey: (id, key) => put(`settings/providers/${segment(id)}/key`, { key }),
  deleteKey: (id) => remove(`settings/providers/${segment(id)}/key`),
  testProvider: (id) => post(`settings/providers/${segment(id)}/test`),
  /**
   * Modèles d'un fournisseur. La lecture ne rend que la liste gardée par le service et n'appelle jamais
   * le fournisseur ; sans liste gardée, ou sur demande (`refresh`), une écriture la fait rafraîchir.
   */
  async models(id, refresh = false) {
    if (!refresh) {
      const known = await get(`providers/${segment(id)}/models`);
      if (known?.fetchedAt) return known;
    }
    return post(`providers/${segment(id)}/models`);
  },
  presets: () => get("presets").then((result) => result.presets ?? []),
  createPreset: (preset) => post("presets", preset),
  updatePreset: (id, preset) => put(`presets/${segment(id)}`, preset),
  deletePreset: (id) => remove(`presets/${segment(id)}`),
  imageUrl: (id) => address(`jobs/${id}/image`).href,
  // Préparation d'une page : la modifier ne relance rien.
  setPreparation: (id, preparation) => put(`jobs/${id}/preparation`, preparation),
  /** Image telle qu'elle part au modèle (tournée, recadrée). */
  preparedImage: (id) => blob(`jobs/${id}/image`, { prepared: 1 }),
  /** `{ data, rotation }` ou `{ jobId, rotation }` : cadre proposé `{ box, confidence }`, ou `{ box: null }`. */
  detect: (body, signal) => post("images/detect", body, signal),
};
