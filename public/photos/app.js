import { api, photoRequest } from "./api.js";
import { createPicker } from "./picker.js";
import { batchProgress, photoHash, sendPhoto, uploadQueue } from "./upload.js";

const $ = (id) => document.getElementById(id);

const confirmDates = $("confirm-dates");
const shortDate = new Intl.DateTimeFormat("en-GB", { dateStyle: "medium", timeZone: "UTC" });
const fullDate = new Intl.DateTimeFormat("en-GB", { dateStyle: "long", timeZone: "UTC" });
let config;
let picker;
let files = [];
let albumTicket = null;
let uploading = false;
let signingOut = false;

async function start() {
  try {
    config = await api("/api/config");
    document.title = "Upload photos · " + config.name;
    if (!config.user) {
      const current = new URL(location.href);
      const login = new URL("/api/auth/login", current);
      login.searchParams.set("return_to", current.pathname + current.search);
      if (config.requires_reauthentication) login.searchParams.set("renew", "true");
      location.replace(login.href);
      return;
    }
    if (history.length > 1 && history.state?.preview && history.state.sub === config.user.sub) {
      await new Promise((resolve) => {
        window.addEventListener("popstate", resolve, { once: true });
        history.back();
      });
    }
    $("uploads-disabled").hidden = config.uploads_enabled;
    picker = createPicker(config, () => {
      confirmDates.checked = false;
      if (albumTicket) clearSelection();
      selectionChanged();
    });
    window.onpopstate = ({ state }) => {
      if (viewer.open) viewer.close();
      if (state?.preview && !previewEntry) return history.back();
      picker.restore(state, files.some((entry) => !entry.outcome));
      if (state?.preview && previewEntry && picker.selected) openPreview(previewEntry);
    };
    await picker.open(new URLSearchParams(location.search));
    updateControls();
    $("workspace").hidden = false;
  } catch {
    $("startup-error").hidden = false;
  } finally {
    $("loading").hidden = true;
  }
}

function updateProgress() {
  if (!uploading) return;
  const { percent, done } = batchProgress(files);
  $("progress-bar").value = percent;
  $("progress-label").textContent =
    percent === 100 && done < files.length ? "Verifying photos..." : `${done} of ${files.length} complete`;
}

function updateDateWarnings(checking) {
  const list = $("file-list");
  const focused = document.activeElement;
  const flagged = [];
  const remaining = [];
  const reviewing = !checking && !uploading && !albumTicket && picker.selected;
  for (const entry of files) {
    const mismatch = reviewing && picker.outsideEvent(entry.capture?.day);
    entry.row.classList.toggle("date-mismatch", mismatch);
    entry.remove.hidden = uploading || !!albumTicket;
    const overlay = entry.row.querySelector(".capture-date");
    if (mismatch) {
      const date = new Date(entry.capture.day);
      overlay.textContent = shortDate.format(date).replace("Sept", "Sep");
      entry.remove.ariaDescription = `Taken on ${fullDate.format(date)}, outside the event dates`;
    } else {
      const unknown = reviewing && entry.capture && !entry.capture.day;
      overlay.textContent = unknown ? "Date unknown" : "";
      entry.remove.ariaDescription = unknown ? "Capture date unknown" : null;
    }
    if (reviewing) (mismatch ? flagged : remaining).push(entry.row);
  }
  for (const [index, row] of [...flagged, ...remaining].entries()) {
    const next = list.children[index];
    if (row === next) continue;
    if (list.moveBefore) list.moveBefore(row, next);
    else list.insertBefore(row, next);
  }
  const count = flagged.length;
  const warning = $("date-warning");
  const subject = count === 1 ? "1 photo was" : count + " photos were";
  const text = count ? subject + " taken outside the event dates." : "";
  confirmDates.parentElement.hidden = !count;
  const appearing = count && !warning.textContent;
  if (warning.textContent !== text) warning.textContent = text;
  if (!appearing) return;
  if (list.contains(focused)) focused.focus({ preventScroll: true });
  else list.scrollTop = 0;
  if (list.contains(focused) || focused === $("upload")) focused.scrollIntoView({ block: "nearest" });
}

function updateControls() {
  $("add-photos").hidden = !picker.selected || picker.future;
  const complete = files.every((entry) => entry.outcome);
  const checking = checkingDates.size > 0;
  updateDateWarnings(checking);
  const locked = uploading || (!!albumTicket && !complete);
  const canChoose = config.uploads_enabled && !locked;
  $("change-destination").disabled = locked;
  window.onbeforeunload = uploading || !complete ? warnBeforeLeaving : null;

  const count = `${files.length} photo${files.length === 1 ? "" : "s"}`;
  if (!uploading && !albumTicket) $("photos-heading").textContent = files.length ? "Selected photos" : "Add photos";

  $("overall-progress").hidden = !uploading;
  $("clear").hidden = uploading || complete;
  $("clear").textContent = albumTicket ? "Start over" : "Clear";
  $("choose-label").textContent = files.length ? "Add more" : "Choose photos";
  $("dropzone").className = files.length ? "text-button" : "dropzone";
  $("files").disabled = !canChoose;
  $("dropzone").hidden = !canChoose;
  const canUpload = files.some((entry) => !entry.outcome && (!albumTicket || entry.capture !== null));
  $("upload").hidden = uploading || !config.uploads_enabled || !canUpload;
  const needsConfirmation = !confirmDates.parentElement.hidden && !confirmDates.checked;
  if (needsConfirmation && document.activeElement === $("upload")) confirmDates.focus();
  const unavailable = $("upload").hidden || signingOut || $("add-photos").hidden;
  $("skip-upload").hidden = unavailable;
  $("upload").disabled = unavailable || needsConfirmation;
  $("upload").ariaDisabled = checking ? "true" : null;
  const label = checking ? "Checking dates..." : "Upload " + count;
  $("upload").textContent = albumTicket ? "Retry" : label;
  $("sign-out").disabled = uploading || signingOut;
  const folder = picker.selected?.folder_url;
  $("album-link").hidden = !folder;
  if (folder) $("album-link").href = folder;

  updateProgress();
}

const viewer = $("photo-viewer");
const fullPhoto = $("full-photo");
let previewEntry;

function openPreview(entry) {
  if (fullPhoto.src) URL.revokeObjectURL(fullPhoto.src);
  previewEntry = entry;
  fullPhoto.alt = entry.file.name;
  fullPhoto.src = URL.createObjectURL(entry.file);
  viewer.showModal();
}

viewer.onclose = () => {
  if (viewer.open || !fullPhoto.src) return;
  if (history.state?.preview) history.back();
  URL.revokeObjectURL(fullPhoto.src);
  fullPhoto.removeAttribute("src");
  document.querySelector(".preview:focus")?.scrollIntoView({ block: "nearest" });
};
viewer.onclick = (event) => {
  if (event.target === viewer) viewer.close();
};

function showThumbnail(entry, preview) {
  const button = $("photo-preview").content.firstElementChild.cloneNode(true);
  button.setAttribute("aria-label", "Enlarge " + entry.file.name);
  const img = button.querySelector("img");
  const fallback = entry.row.querySelector(".thumb");
  img.onerror = () => button.replaceWith(fallback);
  entry.url = URL.createObjectURL(preview);
  img.src = entry.url;
  button.onclick = () => {
    if (history.state?.view === "locked") history.replaceState({ ...history.state, view: "batch" }, "");
    history.pushState({ ...history.state, preview: true }, "");
    openPreview(entry);
  };
  fallback.replaceWith(button);
}

function addRow(file, extension) {
  const row = $("photo-row").content.firstElementChild.cloneNode(true);
  const remove = row.querySelector(".remove");
  const entry = { file, row, remove, status: row.querySelector(".photo-status") };
  row.querySelector(".thumb").textContent = extension.slice(1).toUpperCase();
  row.title = file.name;
  remove.ariaLabel = "Remove " + file.name;
  remove.onclick = () => {
    const neighbour = row.nextElementSibling ?? row.previousElementSibling;
    removeRow(entry);
    files = files.filter((f) => f !== entry);
    selectionChanged();
    (neighbour?.querySelector(".remove") ?? $("files")).focus();
  };
  $("file-list").append(row);
  return entry;
}

function removeRow(entry) {
  if (previewEntry === entry) previewEntry = null;
  if (entry.url) URL.revokeObjectURL(entry.url);
  checkingDates.delete(entry);
  entry.row.remove();
}

function clearSelection() {
  if (uploading) return;
  confirmDates.checked = false;
  files.forEach(removeRow);
  files = [];
  $("upload-summary").textContent = "";
  albumTicket = null;
}

function selectionChanged() {
  $("feedback").textContent = "";
  checkDates();
  updateControls();
}

const checkingDates = new Set();
let thumbnails = Promise.resolve();

function addFiles(incoming) {
  if ($("files").disabled || !incoming.length) return;
  let skipped = 0;
  const reasons = new Set();
  for (const file of incoming) {
    const dot = file.name.lastIndexOf(".");
    const ext = file.name.slice(dot).toLowerCase();
    let reason;
    if (dot < 1 || !config.extensions.includes(ext)) reason = "Choose JPEG, PNG, HEIC or HEIF photos.";
    else if (!file.size) reason = "Check for empty files.";
    else if (file.size > config.max_file_bytes)
      reason = `Each photo must be at most ${config.max_file_bytes / 1048576} MiB.`;
    else if (!albumTicket && files.length >= config.max_files)
      reason = `You can select up to ${config.max_files} photo${config.max_files === 1 ? "" : "s"}.`;
    if (reason) {
      reasons.add(reason);
      skipped++;
      continue;
    }
    if (albumTicket) clearSelection();
    const entry = addRow(file, ext);
    files.push(entry);
    thumbnails = thumbnails.then(() => makeThumbnail(entry)).catch(console.error);
  }
  selectionChanged();
  if (skipped)
    $("feedback").textContent = `Skipped ${skipped} file${skipped === 1 ? "" : "s"}. ${[...reasons].join(" ")}`;
}

async function loadImageTools() {
  try {
    return await import("./image.js");
  } catch (cause) {
    throw new Error("Couldn't load the photo tools. Reload the page and select your photos again.", { cause });
  }
}

function checkDates() {
  for (const entry of files) {
    if (checkingDates.size === 2) break;
    if (entry.capture !== undefined || checkingDates.has(entry)) continue;
    checkingDates.add(entry);
    checkDate(entry);
  }
}

async function checkDate(entry) {
  try {
    const tools = await loadImageTools();
    const read = async () => {
      if (checkingDates.has(entry)) return tools.captureTimes(entry.file);
    };
    entry.capture = await read().catch(read);
  } catch {
    entry.capture = null;
  }
  if (!checkingDates.delete(entry)) return;
  if (confirmDates.checked && picker.outsideEvent(entry.capture?.day)) confirmDates.checked = false;
  checkDates();
  if (!checkingDates.size) updateControls();
}

async function makeThumbnail(entry) {
  if (!entry.row.isConnected) return;
  let tools;
  try {
    tools = await loadImageTools();
  } catch (error) {
    const feedback = $("feedback");
    if (entry.row.isConnected && feedback.textContent !== error.message) feedback.textContent = error.message;
    return;
  }
  const preview = await tools.photoPreview(entry.file).catch(() => null);
  if (preview && entry.row.isConnected) showThumbnail(entry, preview);
}

$("files").onchange = (e) => {
  addFiles(e.target.files);
  e.target.value = "";
};
$("clear").onclick = () => {
  clearSelection();
  selectionChanged();
  $("files").focus();
};
const dropzone = $("add-photos");
dropzone.ondragover = (event) => {
  event.preventDefault();
  dropzone.classList.add("dragging");
};
dropzone.ondragleave = () => dropzone.classList.remove("dragging");
dropzone.ondrop = (event) => {
  event.preventDefault();
  dropzone.classList.remove("dragging");
  addFiles(event.dataTransfer.files);
};

$("skip-content").onclick = (event) => {
  event.preventDefault();
  $("upload-heading").focus();
};
confirmDates.onchange = updateControls;
$("skip-upload").onclick = () => ($("upload").disabled ? confirmDates : $("upload")).focus();

$("upload").onclick = async () => {
  if (uploading || signingOut || $("upload").ariaDisabled === "true") return;
  if (albumTicket) {
    for (const entry of files) if (!entry.outcome) entry.progress = 0;
  }
  uploading = true;
  $("photos-heading").textContent = "Uploading photos";
  $("upload-summary").textContent = "";
  $("feedback").textContent = "";
  updateControls();

  let lock;
  function keepAwake() {
    if (document.hidden || !navigator.wakeLock || lock) return;
    lock = navigator.wakeLock.request("screen").then((sentinel) => {
      sentinel.addEventListener("release", () => { lock = null; }, { once: true });
      return sentinel;
    }).catch(() => { lock = null; });
  }
  document.addEventListener("visibilitychange", keepAwake);
  keepAwake();
  try {
    await uploadBatch();
  } catch (error) {
    if (albumTicket) uploadSummary("remaining");
    else if (error.status === 404 || error.status === 409) picker.invalidateAlbums(error.status);
    $("feedback").textContent = error.message;
  } finally {
    uploading = false;
    document.removeEventListener("visibilitychange", keepAwake);
    lock?.then((sentinel) => sentinel?.release());
    updateControls();
    if (document.activeElement === document.body) {
      if (!$("upload").hidden) $("upload").focus();
      else if ($("files").disabled) $("clear").focus();
      else $("files").focus();
    }
  }
};

const statusIcons = {
  uploading: "M4 9h.1 M9 9h.1 M14 9h.1",
  uploaded: "M3 9l4 4 8-8",
  duplicate: "M7 7h8v8H7z M11 4V3H3v8h1",
  failed: "M9 3v7 M9 14h.1",
};

function showStatus(entry, state, description = state) {
  const { status } = entry;
  status.hidden = false;
  status.dataset.state = state;
  status.ariaLabel = entry.file.name + ": " + description;
  status.querySelector("path").setAttribute("d", statusIcons[state]);
}

async function prepareBatch() {
  if (files.every((entry) => entry.capture === null)) {
    throw new Error("Couldn't check the photo dates. Try selecting the photos again or exporting them as JPEGs.");
  }
  await uploadQueue(files, 2, async (entry) => {
    try {
      entry.sha256 ??= await photoHash(entry.file);
    } catch (cause) {
      if (cause.name !== "NotFoundError" && cause.name !== "NotReadableError") throw cause;
      throw new Error(`Couldn't read ${entry.file.name}. Remove it before trying again.`, { cause });
    }
  });
  const unique = new Map();
  for (const entry of files) {
    const saved = unique.get(entry.sha256);
    if (!saved || (saved.capture === null && entry.capture !== null)) {
      entry.index = saved?.index ?? unique.size;
      unique.set(entry.sha256, entry);
    }
  }

  const selected = picker.selected;
  const query = selected.album ? "" : `?event_year=${selected.year}`;
  const result = await api("/api/uploads/batch" + query, {
    event_id: selected.id,
    existing: selected.existing,
    album: selected.album,
    count: unique.size,
  });
  picker.setFolder(result.folder_url);
  albumTicket = result.album;
  for (const entry of files) {
    if (unique.get(entry.sha256) === entry) continue;
    entry.outcome = "duplicate";
    showStatus(entry, entry.outcome);
  }
  updateControls();
  return result.access;
}

async function uploadBatch() {
  const { preparePhoto } = await loadImageTools();
  let paused = false;
  async function renewAccess() {
    try {
      const result = await api("/api/uploads/resume", { album: albumTicket });
      return result.access;
    } catch (error) {
      paused = true;
      throw error;
    }
  }

  let access = albumTicket ? renewAccess() : prepareBatch();
  await access;

  async function requestUpload(body) {
    const current = access;
    const token = await current;
    try {
      return await photoRequest("/api/uploads/start", body, token);
    } catch (error) {
      if (!error.accessExpired) throw error;
      // Multiple upload workers can receive the same expiry response.
      if (current === access) access = renewAccess();
      return photoRequest("/api/uploads/start", body, await access);
    }
  }

  const errors = new Set();
  await uploadQueue(files, 3, async (entry) => {
    if (entry.dateError) {
      errors.add(entry.dateError);
      return;
    }
    if (entry.outcome || paused) return;
    try {
      showStatus(entry, "uploading");
      const result = await uploadPhoto(entry, requestUpload, preparePhoto);
      if (!result.verified) throw new Error("Drive did not verify this file.");
      entry.outcome = result.duplicate ? "duplicate" : "uploaded";
      showStatus(entry, entry.outcome);
    } catch (error) {
      if (entry.capture === null) entry.dateError = error.message;
      showStatus(entry, "failed", error.message);
      if (error.status === 401 || error.status === 403) paused = true;
      if (!entry.receipt || [401, 403, 409, 422].includes(error.status)) errors.add(error.message);
    }
    updateProgress();
  });
  uploadSummary(paused ? "remaining" : "failed");
  $("feedback").textContent = [...errors].join(" ");
}

async function uploadPhoto(entry, requestUpload, preparePhoto) {
  const complete = () => photoRequest("/api/uploads/complete", { receipt: entry.receipt });
  if (entry.receipt) {
    // A lost response can leave a finished upload waiting for verification.
    try {
      return await complete();
    } catch (error) {
      if (error.status !== 409) throw error;
      entry.receipt = null;
    }
  }
  const copy = await preparePhoto(entry.file, entry.capture);
  const session = await requestUpload({
    album: albumTicket,
    size: copy.size,
    original_sha256: entry.sha256,
    sha256: await photoHash(copy),
    index: entry.index,
  });
  if (session.duplicate) return session;
  if (!session.receipt) throw new Error("Drive upload receipt missing. Please retry.");
  entry.receipt = session.receipt;
  await sendPhoto(session.url, copy, (fraction) => {
    entry.progress = fraction;
    updateProgress();
  });
  return complete();
}

function uploadSummary(incomplete) {
  const counts = { uploaded: 0, duplicate: 0, failed: 0 };
  for (const entry of files) counts[entry.outcome || "failed"]++;
  const { uploaded, duplicate, failed } = counts;
  const skipped = duplicate ? `${duplicate} duplicate${duplicate === 1 ? "" : "s"} skipped` : "";
  const count = failed || uploaded;
  const result = failed ? incomplete : "uploaded";
  $("photos-heading").textContent = count ? `${count} photo${count === 1 ? "" : "s"} ${result}` : skipped;
  const summary = [];
  if (failed && uploaded) summary.push(`${uploaded} uploaded`);
  if (count && skipped) summary.push(skipped);
  $("upload-summary").textContent = summary.join(" · ");
}

$("sign-out").onclick = async () => {
  if (files.some((entry) => !entry.outcome) && !confirm("Some photos haven't uploaded. Sign out anyway?")) return;
  $("sign-out-error").textContent = "";
  signingOut = true;
  updateControls();
  try {
    await api("/api/auth/logout", {});
    window.onbeforeunload = null;
    location.replace("/");
  } catch {
    $("sign-out-error").textContent = "Sign-out failed. Please try again.";
    signingOut = false;
    updateControls();
  }
};

function warnBeforeLeaving(event) {
  event.preventDefault();
  event.returnValue = "";
}

window.addEventListener("pageshow", (event) => {
  if (event.persisted) location.reload();
});

start();
