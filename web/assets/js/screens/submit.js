// Soumission d'un dossier d'images : reconnaissance par empreinte, vignettes à la demande, préparation
// des pages (rotation, cadre) avant l'envoi, envoi par lots.
import { append, badge, clear, h } from "../dom.js";
import { planBatches, splitBatch } from "../lib/batches.js";
import { applyCrop, applyRotation, countPrepared, isFull, keptShare, toPreparation, isIdentity } from "../lib/crop.js";
import { folderName, selectImages } from "../lib/files.js";
import { formatBytes, formatDateTime, formatPercent } from "../lib/format.js";
import { sha256Hex, toBase64 } from "../lib/hash.js";
import { errorMessage } from "../lib/messages.js";
import {
  applyAll, applyRange, countSelected, defaultSelected, invert, isSendable, knownKind, knownSummary, selectByKnown,
} from "../lib/selection.js";
import { createModelPicker } from "../model-picker.js";
import { createPreparationDialog } from "../preparation-dialog.js";

const LOOKUP_CHUNK = 1000;
const NAME_MAX = 200;
const STATUS_BADGE = { ready: "neutral", skipped: "neutral", queued: "accent", sent: "success", failed: "danger" };
// Page déjà traitée : pastille avec libellé et bordure de la vignette, jamais la couleur seule.
const KNOWN_BADGE = { reviewed: "success", extracted: "warning", running: "accent", error: "danger" };

/** Lit toutes les entrées d'un dossier déposé (l'API les rend par paquets). */
function readEntries(directory) {
  const reader = directory.createReader();
  return new Promise((resolve, reject) => {
    const all = [];
    const step = () => reader.readEntries((entries) => {
      if (entries.length === 0) resolve(all);
      else {
        all.push(...entries);
        step();
      }
    }, reject);
    step();
  });
}
const entryFile = (entry) => new Promise((resolve, reject) => entry.file(resolve, reject));

/** Fichiers d'un dépôt : ceux déposés, et le premier niveau des dossiers déposés. */
async function droppedFiles(dataTransfer) {
  const entries = [...dataTransfer.items].map((item) => item.webkitGetAsEntry?.()).filter(Boolean);
  if (entries.length === 0) return [...dataTransfer.files].map((file) => wrap(file));
  const found = [];
  for (const entry of entries) {
    if (entry.isFile) found.push(wrap(await entryFile(entry)));
    else if (entry.isDirectory) {
      for (const child of await readEntries(entry)) {
        if (child.isFile) found.push(wrap(await entryFile(child), `${entry.name}/${child.name}`));
      }
    }
  }
  return found;
}
const wrap = (file, relativePath = file.webkitRelativePath) => ({ file, name: file.name, type: file.type, size: file.size, relativePath });

export function mount(root, ctx) {
  const { t, api } = ctx;
  const locale = ctx.locale;
  let destroyed = false;
  let token = 0;
  let profiles = [];
  let providers = [];
  let pages = [];
  let phase = "idle"; // idle | hashing | ready | detecting | sending | interrupted | done
  let documentId = null;
  let existing = null; // document reconnu : { id, name, count }
  let target = "new"; // new | existing
  let knownDocuments = new Set();
  let creationUncertain = false;
  let stopRequested = false;
  let lastError = "";
  let lookupFailed = false;
  let hashed = 0;
  let nameTouched = false;
  let anchor = null; // dernière vignette cochée ou décochée : origine d'une plage (Maj+clic)
  let detection = null; // détection sur tout le dossier en cours : { controller, done, total }
  let detectionResult = "";

  ctx.setTitle(t("submit.title"));

  // --- Réglages ---
  const profileSelect = h("select", { id: "submit-profile", class: "select", onchange: () => applyProfile() });
  // Montage, fournisseur, mode et modèles : sélecteur commun, alimenté par l'API.
  const picker = createModelPicker(ctx, { idPrefix: "submit" });
  const nameInput = h("input", {
    id: "submit-name", class: "input", type: "text", maxlength: String(NAME_MAX), autocomplete: "off", dir: "auto",
    oninput: () => {
      nameTouched = true;
    },
  });
  const referenceInput = h("input", { id: "submit-reference", class: "input", type: "text", maxlength: String(NAME_MAX), autocomplete: "off", dir: "auto", "aria-describedby": "submit-reference-hint" });
  const settingsNote = h("p", { class: "notice notice--info", hidden: true, text: t("submit.existing.settings") });

  const field = (id, label, control, ...extra) =>
    h("div", { class: "field" }, h("div", { class: "field__head" }, h("label", { for: id, class: "field__label", text: label })), control, extra);
  const settings = h("section", { class: "card settings", "aria-labelledby": "submit-settings-title" },
    h("h2", { id: "submit-settings-title", class: "card__title", text: t("submit.settings") }),
    h("div", { class: "settings__grid" },
      field("submit-profile", t("submit.profile"), profileSelect),
      field("submit-name", t("submit.name"), nameInput),
      field("submit-reference", t("submit.reference"), referenceInput, h("p", { class: "field__help", id: "submit-reference-hint", text: t("submit.reference.hint") }))),
    picker.element, settingsNote);

  // --- Choix des images ---
  const folderInput = h("input", { type: "file", id: "submit-folder", class: "file-input", webkitdirectory: true, multiple: true, onchange: (event) => picked(event.target) });
  const filesInput = h("input", { type: "file", id: "submit-files", class: "file-input", accept: "image/png,image/jpeg,image/webp", multiple: true, onchange: (event) => picked(event.target) });
  const dropzone = h("div", { class: "dropzone" },
    h("p", { class: "dropzone__text", text: t("submit.drop") }),
    h("div", { class: "dropzone__actions" },
      folderInput, h("label", { for: "submit-folder", class: "btn btn--primary", text: t("submit.chooseFolder") }),
      filesInput, h("label", { for: "submit-files", class: "btn", text: t("submit.chooseFiles") })),
    h("p", { class: "field__help", text: t("submit.formats") }));
  for (const type of ["dragenter", "dragover"]) {
    dropzone.addEventListener(type, (event) => {
      event.preventDefault();
      if (!busy()) dropzone.classList.add("is-over");
    });
  }
  dropzone.addEventListener("dragleave", () => dropzone.classList.remove("is-over"));
  dropzone.addEventListener("drop", async (event) => {
    event.preventDefault();
    dropzone.classList.remove("is-over");
    if (busy()) return;
    try {
      choose(await droppedFiles(event.dataTransfer));
    } catch {
      ctx.toast(t("submit.unreadable"), "error");
    }
  });

  const summary = h("p", { class: "submit__summary", "aria-live": "polite" });
  const hashProgress = h("progress", { class: "progress-bar", hidden: true, "aria-label": t("submit.hashing.label") });
  const recognition = h("div", { class: "submit__recognition" });
  const grid = h("ul", { class: "tiles", "aria-label": t("submit.pages") });

  // --- Sélection des pages à envoyer ---
  const command = (label, next) => h("button", { type: "button", class: "btn btn--small", text: label, onclick: () => {
    if (busy()) return;
    setSelection(next(pages.map((page) => page.selected), pages.map(canSelect)));
  } });
  const selectionCount = h("p", { class: "selection__count", "aria-live": "polite" });
  const selectionCommands = [
    command(t("submit.selection.all"), (selected, changeable) => applyAll(selected, changeable, true)),
    command(t("submit.selection.none"), (selected, changeable) => applyAll(selected, changeable, false)),
    command(t("submit.selection.invert"), (selected, changeable) => invert(selected, changeable)),
  ];
  const knownText = h("p", { class: "selection__known-text" });
  const knownCommands = [
    command(t("submit.known.newOnly"), (_selected, changeable) => selectByKnown(pages, changeable, false)),
    command(t("submit.known.alsoKnown"), (_selected, changeable) => selectByKnown(pages, changeable, true)),
  ];
  const knownBar = h("div", { class: "selection__known", hidden: true }, knownText, h("div", { class: "selection__actions" }, knownCommands));
  const selectionBar = h("div", { class: "selection", role: "group", "aria-label": t("submit.selection"), hidden: true },
    h("div", { class: "selection__row" }, selectionCount, h("div", { class: "selection__actions" }, selectionCommands)),
    h("p", { class: "field__help", text: t("submit.selection.hint") }), knownBar);

  // --- Préparation des pages : rotation et cadre, page par page ou pour tout le dossier ---
  const prepareText = h("p", { class: "selection__count" });
  const detectAllButton = h("button", { type: "button", class: "btn btn--small", text: t("submit.prepare.detectAll"), onclick: () => detectAll() });
  const detectCancel = h("button", { type: "button", class: "btn btn--small", text: t("submit.prepare.cancel"), hidden: true, onclick: () => detection?.controller.abort() });
  const detectProgress = h("progress", { class: "progress-bar", hidden: true, "aria-label": t("submit.prepare.progress.label") });
  const detectStatus = h("p", { class: "prepare__status", role: "status", "aria-live": "polite" });
  const prepareBar = h("div", { class: "selection prepare", role: "group", "aria-label": t("submit.prepare"), hidden: true },
    h("div", { class: "selection__row" }, prepareText, h("div", { class: "selection__actions" }, detectAllButton, detectCancel)),
    detectProgress, detectStatus,
    h("p", { class: "field__help", text: t("submit.prepare.hint") }));

  const images = h("section", { class: "card", "aria-labelledby": "submit-images-title" },
    h("h2", { id: "submit-images-title", class: "card__title", text: t("submit.images") }),
    dropzone, summary, hashProgress, recognition, selectionBar, prepareBar, grid);

  // --- Envoi ---
  const sendButton = h("button", { type: "button", class: "btn btn--primary", disabled: true, onclick: () => send() });
  const stopButton = h("button", { type: "button", class: "btn", hidden: true, text: t("submit.stop"), onclick: () => {
    stopRequested = true;
    stopButton.disabled = true;
  } });
  const sendProgress = h("progress", { class: "progress-bar", hidden: true, "aria-label": t("submit.sending.label") });
  const sendStatus = h("p", { class: "sendbar__status", "aria-live": "polite" });
  const sendAlert = h("div", { class: "notice notice--error", role: "alert", hidden: true });
  const result = h("div", { class: "notice notice--success", hidden: true, tabindex: "-1" });
  const sendbar = h("section", { class: "card sendbar", "aria-label": t("submit.send.label") },
    sendAlert, result, sendProgress, h("div", { class: "sendbar__row" }, sendStatus, stopButton, sendButton));

  const heading = h("h1", { class: "page-title", tabindex: "-1", text: t("submit.title") });
  const loadError = h("p", { class: "notice notice--error", role: "alert", hidden: true });
  root.append(h("div", { class: "page submit" }, heading, loadError, settings, images, sendbar));

  const busy = () => phase === "hashing" || phase === "sending" || phase === "detecting";
  /** Une page se prépare tant qu'elle n'est pas partie. */
  const canPrepare = (page) => page.status === "ready" && !busy();

  const encodeFile = async (file) => toBase64(new Uint8Array(await file.arrayBuffer()));
  const detectPage = async (page, rotation, signal) => api.detect({ data: await encodeFile(page.file), rotation }, signal);

  const dialog = createPreparationDialog({
    t, locale,
    pages: () => pages,
    canEdit: canPrepare,
    detect: (page, rotation) => detectPage(page, rotation),
    onChange: (page) => {
      renderTile(page);
      renderPrepare();
    },
    onApply: (kind, source) => {
      const editable = pages.map(canPrepare);
      const next = kind === "crop" ? applyCrop(pages, source.crop, editable) : applyRotation(pages, source.rotation, editable);
      pages.forEach((page, index) => {
        if (!editable[index]) return;
        page.rotation = next[index].rotation;
        page.crop = next[index].crop;
        renderTile(page);
      });
      renderPrepare();
      return editable.filter(Boolean).length;
    },
  });
  root.append(dialog.element);

  // Vignettes créées à l'approche de la zone visible, libérées en s'en éloignant.
  const observer = new IntersectionObserver((entries) => {
    for (const entry of entries) {
      const page = pages[Number(entry.target.dataset.index)];
      if (!page) continue;
      if (entry.isIntersecting && !page.url) {
        page.url = URL.createObjectURL(page.file);
        page.refs.image.src = page.url;
        page.refs.image.hidden = false;
      } else if (!entry.isIntersecting && page.url) {
        releaseThumb(page);
      }
    }
  }, { rootMargin: "600px 0px" });

  function releaseThumb(page) {
    if (!page.url) return;
    page.refs.image.hidden = true;
    page.refs.image.removeAttribute("src");
    URL.revokeObjectURL(page.url);
    page.url = null;
  }

  // --- Profil : son fournisseur et son modèle deviennent le choix détaillé du sélecteur ---
  function applyProfile() {
    const profile = profiles.find((item) => item.id === profileSelect.value);
    const provider = profile?.settings?.provider ?? providers.find((item) => item.default)?.id ?? providers[0]?.id;
    if (provider) picker.applyTarget({ provider, ...(profile?.settings?.model && { model: profile.settings.model }) });
  }

  async function loadSettings() {
    try {
      [profiles, providers] = await Promise.all([ctx.profiles(), ctx.providers(), picker.ready]);
    } catch (error) {
      if (destroyed) return;
      loadError.textContent = errorMessage(t, error);
      loadError.hidden = false;
      return;
    }
    if (destroyed) return;
    for (const profile of profiles) profileSelect.append(h("option", { value: profile.id, text: `${profile.id} (${profile.version})` }));
    applyProfile();
    refresh();
  }

  // --- Sélection ---
  function picked(input) {
    const files = [...input.files].map((file) => wrap(file));
    input.value = "";
    if (!busy()) choose(files);
  }

  function choose(files) {
    const kept = selectImages(files);
    reset();
    if (kept.length === 0) {
      summary.textContent = t("submit.none");
      refresh();
      return;
    }
    const folder = folderName(files);
    if (!nameTouched || nameInput.value.trim() === "") {
      nameInput.value = folder.slice(0, NAME_MAX);
      nameTouched = false;
    }
    pages = kept.map((item, index) => ({
      index, file: item.file, name: item.name, size: item.size, sha: null, known: null, selected: true,
      status: "ready", jobId: null, error: "", url: null, refs: null, rotation: 0, crop: null,
    }));
    for (const page of pages) {
      page.refs = tile(page);
      grid.append(page.refs.element);
      observer.observe(page.refs.element);
    }
    hash();
  }

  function reset() {
    token += 1;
    observer.disconnect();
    dialog.close();
    detection?.controller.abort();
    detection = null;
    detectionResult = "";
    for (const page of pages) releaseThumb(page);
    pages = [];
    anchor = null;
    clear(grid);
    clear(recognition);
    documentId = null;
    existing = null;
    target = "new";
    knownDocuments = new Set();
    creationUncertain = false;
    lookupFailed = false;
    hashed = 0;
    lastError = "";
    phase = "idle";
    result.hidden = true;
    sendAlert.hidden = true;
  }

  const sendOptions = () => ({ target, existingId: existing?.id ?? null });
  /** Une page se coche tant qu'elle peut encore partir. */
  const canSelect = (page) => isSendable(page, sendOptions());
  /** Pages à envoyer : les pages cochées, dans l'ordre des noms. */
  const included = (page) => page.selected && canSelect(page);

  function setSelection(next) {
    pages.forEach((page, index) => {
      page.selected = next[index];
    });
    refresh();
  }

  /** Coche ou décoche une vignette ; avec Maj, toute la plage depuis la dernière vignette touchée. */
  function toggle(page, value, shift) {
    if (busy() || !canSelect(page)) return;
    const selected = pages.map((item) => item.selected);
    const next = shift && anchor !== null
      ? applyRange(selected, pages.map(canSelect), anchor, page.index, value)
      : selected.with(page.index, value);
    anchor = page.index;
    setSelection(next);
  }

  function tile(page) {
    const image = h("img", { class: "tile__image", alt: "", hidden: true, decoding: "async", draggable: "false" });
    const status = h("div", { class: "tile__status" });
    const detail = h("div", { class: "tile__detail" });
    const boxId = `page-select-${page.index}`;
    // Case réelle, libellée par le nom du fichier : Espace la coche ou la décoche.
    const box = h("input", { type: "checkbox", id: boxId, checked: true });
    box.addEventListener("click", (event) => toggle(page, box.checked, event.shiftKey));
    // La vignette ouvre la page en grand pour la tourner et la recadrer (clic, Entrée ou Espace).
    const thumb = h("button", { type: "button", class: "tile__thumb", "aria-label": t("submit.prepare.open", { page: page.name }), title: t("submit.prepare.open.title") }, image);
    thumb.addEventListener("click", () => {
      if (canPrepare(page)) dialog.open(page.index, thumb);
    });
    const prepared = h("div", { class: "tile__status tile__prepared" });
    const element = h("li", { class: "tile", dataset: { index: String(page.index) } },
      thumb,
      h("div", { class: "tile__body" },
        h("div", { class: "check tile__check" }, box,
          h("label", { for: boxId, class: "tile__name", text: page.name, title: page.name, dir: "auto" })),
        h("p", { class: "tile__size", text: formatBytes(page.size, locale) }),
        status, prepared, detail));
    return { element, image, status, detail, box, thumb, prepared };
  }

  function renderTile(page) {
    const { element, status, detail, box, thumb, prepared, image } = page.refs;
    clear(status);
    clear(detail);
    clear(prepared);
    thumb.disabled = !canPrepare(page);
    // Rotation visible sur la vignette, et toujours dite par une pastille ; le cadre, par la part gardée.
    for (const turn of [90, 180, 270]) image.classList.toggle(`tile__image--r${turn}`, page.rotation === turn);
    if (!isFull(page.crop)) prepared.append(badge("accent", t("submit.prepare.cropped", { share: formatPercent(keptShare(page.crop), locale) })));
    if (page.rotation !== 0) prepared.append(badge("accent", t("submit.prepare.rotated", { degrees: page.rotation })));
    element.classList.toggle("is-prepared", prepared.children.length > 0);
    const selectable = canSelect(page);
    const sending = included(page);
    box.checked = sending;
    box.disabled = busy() || !selectable;
    element.classList.toggle("is-selected", sending);

    const pending = page.status === "ready";
    const kind = pending ? knownKind(page.known) : null;
    for (const name of Object.keys(KNOWN_BADGE)) element.classList.toggle(`tile--${name}`, kind === name);
    if (kind) status.append(badge(KNOWN_BADGE[kind], t(`submit.known.${kind}`)));
    let state = page.status;
    if (pending) state = !sending ? "skipped" : phase === "sending" ? "queued" : "ready";
    status.append(badge(STATUS_BADGE[state] ?? "neutral", t(`submit.page.${state}`)));

    if (page.status === "failed") detail.append(h("p", { class: "tile__error", text: page.error }));
    if (page.status === "sent" && page.jobId) {
      detail.append(h("a", { class: "link", href: `#/travaux/${page.jobId}`, target: "_blank", rel: "noopener", text: t("submit.page.open") }));
    }
    if (kind) {
      const known = page.known;
      // Document, date et modèle de l'extraction existante, puis le lien vers son travail.
      detail.append(h("p", { class: "tile__known", dir: "auto" },
        [known.documentName, formatDateTime(known.createdAt, locale), known.usedModel].filter(Boolean).join(" · ")));
      detail.append(h("a", {
        class: "link", href: `#/travaux/${known.jobId}`, target: "_blank", rel: "noopener", text: t("submit.known.open"),
        "aria-label": t("submit.known.open.label", { page: page.name }),
      }));
      if (!selectable) detail.append(h("p", { class: "tile__known", text: t("submit.known.sameDocument") }));
    }
  }

  // --- Empreintes et reconnaissance ---
  async function hash() {
    const mine = ++token;
    phase = "hashing";
    hashProgress.max = pages.length;
    hashProgress.value = 0;
    hashProgress.hidden = false;
    refresh();
    try {
      for (const page of pages) {
        page.sha = await sha256Hex(await page.file.arrayBuffer());
        if (destroyed || mine !== token) return;
        hashed += 1;
        hashProgress.value = hashed;
        summary.textContent = t("submit.hashing", { done: hashed, total: pages.length });
      }
    } catch {
      if (destroyed || mine !== token) return;
      ctx.toast(t("submit.unreadable"), "error");
    }
    try {
      const hashes = [...new Set(pages.map((page) => page.sha).filter(Boolean))];
      const known = new Map();
      for (let offset = 0; offset < hashes.length; offset += LOOKUP_CHUNK) {
        for (const entry of await api.lookup(hashes.slice(offset, offset + LOOKUP_CHUNK))) known.set(entry.sha256, entry);
        if (destroyed || mine !== token) return;
      }
      for (const page of pages) page.known = known.get(page.sha) ?? null;
      // Les pages déjà traitées sont décochées par défaut.
      for (const page of pages) page.selected = defaultSelected(page);
    } catch {
      if (destroyed || mine !== token) return;
      lookupFailed = true;
    }
    // Document qui contient déjà le plus de pages de ce dossier.
    const counts = new Map();
    for (const page of pages) {
      if (!page.known) continue;
      knownDocuments.add(page.known.documentId);
      const entry = counts.get(page.known.documentId) ?? { id: page.known.documentId, name: page.known.documentName ?? "", count: 0 };
      entry.count += 1;
      counts.set(entry.id, entry);
    }
    existing = [...counts.values()].sort((a, b) => b.count - a.count || b.id - a.id)[0] ?? null;
    target = existing ? "existing" : "new";
    hashProgress.hidden = true;
    phase = "ready";
    refresh();
  }

  function renderRecognition() {
    clear(recognition);
    if (lookupFailed) recognition.append(h("p", { class: "notice notice--warning", text: t("submit.lookupFailed") }));
    const knownCount = pages.filter((page) => page.known).length;
    if (!existing || knownCount === 0) return;
    const name = existing.name || t("queue.document", { id: existing.id });
    const missing = pages.filter((page) => !page.known).length;
    const choice = (value, label) => {
      const id = `target-${value}`;
      return h("div", { class: "check" },
        h("input", { type: "radio", name: "target", id, value, checked: target === value, disabled: busy() || phase === "done" || documentId !== null, onchange: () => {
          target = value;
          refresh();
        } }),
        h("label", { for: id, text: label }));
    };
    recognition.append(h("div", { class: "notice notice--info" },
      h("p", { class: "notice__title", dir: "auto", text: t("submit.existing", { name, known: knownCount, total: pages.length }) }),
      h("fieldset", { class: "choices" }, h("legend", { class: "visually-hidden", text: t("submit.target") }),
        choice("existing", t("submit.target.existing", { count: missing })),
        choice("new", t("submit.target.new"))),
      h("a", { class: "link", href: `#/travaux?q=${encodeURIComponent(name)}`, target: "_blank", rel: "noopener", text: t("submit.existing.open") })));
  }

  // --- Préparation de tout le dossier ---
  function renderPrepare() {
    const editable = pages.filter((page) => page.status === "ready");
    const counts = countPrepared(editable);
    prepareBar.hidden = pages.length === 0 || phase === "hashing";
    prepareText.textContent = t("submit.prepare.summary", { cropped: counts.cropped, rotated: counts.rotated, total: pages.length });
    detectAllButton.disabled = busy() || phase === "done" || editable.length === 0;
    detectCancel.hidden = phase !== "detecting";
    detectProgress.hidden = phase !== "detecting";
    if (detection) {
      detectProgress.max = detection.total;
      detectProgress.value = detection.done;
      detectStatus.textContent = t("submit.prepare.progress", { done: detection.done, total: detection.total });
    } else {
      detectStatus.textContent = detectionResult;
    }
  }

  /** Propose un cadre pour chaque page encore à envoyer ; une page sans cadre sûr reste entière. */
  async function detectAll() {
    if (busy()) return;
    const mine = token;
    const before = phase;
    const targets = pages.filter((page) => page.status === "ready");
    const run = (detection = { controller: new AbortController(), done: 0, total: targets.length });
    let found = 0;
    let failure = "";
    phase = "detecting";
    detectionResult = "";
    refresh();
    detectCancel.focus();
    for (const page of targets) {
      if (run.controller.signal.aborted) break;
      try {
        const result = await detectPage(page, page.rotation, run.controller.signal);
        if (destroyed || mine !== token) return;
        if (result?.box) {
          page.crop = result.box;
          found += 1;
        } else {
          page.crop = null;
        }
      } catch (error) {
        if (destroyed || mine !== token) return;
        if (run.controller.signal.aborted) break;
        // Image trop grosse ou illisible : cette page reste entière, les autres continuent.
        if (![413, 415, 422].includes(error.status)) {
          failure = errorMessage(t, error);
          break;
        }
        page.crop = null;
      }
      run.done += 1;
      renderTile(page);
      renderPrepare();
    }
    const cancelled = run.controller.signal.aborted;
    detection = null;
    phase = before;
    const counts = { found, whole: run.done - found, done: run.done, total: run.total };
    detectionResult = failure ? t("submit.prepare.failed", { ...counts, reason: failure })
      : t(cancelled ? "submit.prepare.cancelled" : "submit.prepare.result", counts);
    refresh();
    detectAllButton.focus();
  }

  function refresh(tiles = true) {
    const pending = pages.filter(included);
    const sent = pages.filter((page) => page.status === "sent").length;
    const size = pages.reduce((sum, page) => sum + page.size, 0);
    if (phase !== "hashing" && pages.length > 0) {
      summary.textContent = t("submit.summary", { count: pages.length, size: formatBytes(size, locale) });
    } else if (pages.length === 0 && phase === "idle" && summary.textContent !== t("submit.none")) {
      summary.textContent = "";
    }
    if (tiles) {
      renderRecognition();
      for (const page of pages) renderTile(page);
    }
    renderPrepare();
    if (dialog.isOpen) dialog.refresh();
    const counts = countSelected(pages, sendOptions());
    const knownCounts = knownSummary(pages);
    selectionBar.hidden = pages.length === 0 || phase === "hashing";
    selectionCount.textContent = t("submit.selection.count", { count: counts.selected, total: counts.total });
    knownBar.hidden = knownCounts.known === 0;
    knownText.textContent = t("submit.known.summary", { count: knownCounts.known, total: knownCounts.total, reviewed: knownCounts.reviewed });
    for (const button of [...selectionCommands, ...knownCommands]) button.disabled = busy() || phase === "done";
    const locked = busy() || documentId !== null;
    profileSelect.disabled = locked || target === "existing";
    picker.setDisabled(locked || target === "existing");
    for (const control of [nameInput, referenceInput]) control.disabled = locked || target === "existing";
    settingsNote.hidden = target !== "existing";
    folderInput.disabled = filesInput.disabled = busy();
    dropzone.classList.toggle("is-disabled", busy());

    sendButton.textContent = phase === "interrupted" ? t("submit.resume", { count: pending.length }) : t("submit.send", { count: pending.length, total: counts.total });
    sendButton.disabled = busy() || pending.length === 0 || profiles.length === 0 || !["ready", "interrupted", "done"].includes(phase);
    stopButton.hidden = phase !== "sending";
    sendProgress.hidden = !(phase === "sending" || phase === "interrupted");
    sendAlert.hidden = phase !== "interrupted" || lastError === "";
    if (!sendAlert.hidden) sendAlert.textContent = lastError;
    if (phase === "sending" || phase === "interrupted") {
      sendProgress.max = sent + pending.length;
      sendProgress.value = sent;
      sendStatus.textContent = t(phase === "sending" ? "submit.sending" : "submit.interrupted", { done: sent, total: sent + pending.length });
    } else if (phase === "ready" && pending.length === 0 && pages.length > 0) {
      sendStatus.textContent = t("submit.nothingToSend");
    } else {
      sendStatus.textContent = "";
    }
  }

  // --- Envoi par lots ---
  /** La préparation part avec la page : le service garde l'original et prépare l'image avant le modèle. */
  async function encode(page) {
    const preparation = toPreparation(page.rotation, page.crop);
    return { name: page.name, data: await encodeFile(page.file), ...(!isIdentity(preparation) && { preparation }) };
  }

  /** Après une coupure pendant la création : retrouve le document si le service l'avait bien créé. */
  async function recoverDocument(batch) {
    try {
      const known = await api.lookup(batch.map((page) => page.sha).filter(Boolean));
      const fresh = known.filter((entry) => !knownDocuments.has(entry.documentId));
      if (fresh.length === 0) return;
      documentId = Math.max(...fresh.map((entry) => entry.documentId));
      for (const page of batch) {
        const entry = fresh.find((item) => item.sha256 === page.sha && item.documentId === documentId);
        if (entry) {
          page.status = "sent";
          page.jobId = entry.jobId;
        }
      }
    } catch {
      // Reconnaissance indisponible : l'envoi reprend en créant le document.
    }
  }

  async function send() {
    if (busy()) return;
    const mine = token;
    if (target === "existing" && documentId === null) documentId = existing.id;
    dialog.close();
    phase = "sending";
    stopRequested = false;
    stopButton.disabled = false;
    lastError = "";
    result.hidden = true;
    refresh();

    if (creationUncertain && documentId === null) {
      await recoverDocument(pages.filter(included).slice(0, 50));
      creationUncertain = false;
      if (destroyed || mine !== token) return;
    }
    const queue = planBatches(pages.filter(included));
    const profile = profileSelect.value;
    // Montage choisi : exactement ses réglages ; sinon le choix détaillé.
    const choice = picker.value() ?? {};
    // Le service refuse les caractères de contrôle dans le nom et la référence.
    const name = nameInput.value.replace(/\p{Cc}/gu, " ").trim();
    const reference = referenceInput.value.replace(/\p{Cc}/gu, " ").trim();

    while (queue.length > 0) {
      if (stopRequested) {
        phase = "interrupted";
        lastError = t("submit.stopped");
        refresh();
        return;
      }
      const batch = queue[0];
      const creating = documentId === null;
      try {
        const payload = [];
        for (const page of batch) payload.push(await encode(page));
        let answer;
        if (creating) {
          answer = await api.createDocument({
            profile, ...choice, pages: payload,
            ...(name !== "" && { name }), ...(reference !== "" && { reference }),
          });
          documentId = answer.documentId;
        } else {
          answer = await api.addPages(documentId, payload);
        }
        if (destroyed || mine !== token) return;
        batch.forEach((page, index) => {
          page.status = "sent";
          page.jobId = answer.jobIds?.[index] ?? null;
        });
        queue.shift();
      } catch (error) {
        if (destroyed || mine !== token) return;
        // Requête ou image trop grosse, format refusé : on isole la page en cause et on continue.
        if (error.status === 413 || error.status === 415) {
          if (batch.length > 1) queue.splice(0, 1, ...splitBatch(batch));
          else {
            batch[0].status = "failed";
            batch[0].error = errorMessage(t, error);
            queue.shift();
          }
          continue;
        }
        if (creating && error.code === "network") creationUncertain = true;
        phase = "interrupted";
        lastError = errorMessage(t, error);
        refresh();
        sendButton.focus();
        return;
      }
      refresh();
    }
    finish();
  }

  function finish() {
    phase = "done";
    const sent = pages.filter((page) => page.status === "sent");
    const failed = pages.filter((page) => page.status === "failed").length;
    refresh();
    if (sent.length === 0 && failed === 0) return;
    const name = nameInput.value.trim() || existing?.name || "";
    append(clear(result), [
      h("p", { class: "notice__title", text: t("submit.done", { count: sent.length }) }),
      failed > 0 ? h("p", { text: t("submit.done.failed", { count: failed }) }) : null,
      h("div", { class: "notice__actions" },
        h("a", { class: "btn btn--primary", href: name ? `#/travaux?q=${encodeURIComponent(name)}` : "#/travaux", text: t("submit.done.queue") }),
        sent[0]?.jobId ? h("a", { class: "btn", href: `#/travaux/${sent[0].jobId}`, text: t("submit.done.first") }) : null)]);
    result.hidden = false;
    result.focus();
  }

  loadSettings();
  refresh();

  return {
    canLeave: () => phase !== "sending",
    destroy() {
      destroyed = true;
      token += 1;
      observer.disconnect();
      detection?.controller.abort();
      dialog.destroy();
      picker.destroy();
      for (const page of pages) releaseThumb(page);
    },
  };
}
