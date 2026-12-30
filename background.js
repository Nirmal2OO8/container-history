"use strict";

// Storage key for the url->container map persisted across sessions. Schema is
// unchanged from 1.1.0 so upgrades never lose recorded data: { [url]: {
// cookieStoreId, containerName, color, icon, visitedAt, manual? } }.
const STORAGE_KEY = "urlMap";
const META_KEY = "meta";
const MAX_ENTRIES = 10000;
const DEFAULT_COOKIE_STORE_ID = "firefox-default";

// ─── Storage helpers ────────────────────────────────────────────────────────

async function getUrlMap() {
  const result = await browser.storage.local.get(STORAGE_KEY);
  return result[STORAGE_KEY] || {};
}

async function saveUrlMap(map) {
  await browser.storage.local.set({ [STORAGE_KEY]: map, lastRecordingError: null });
}

async function getMeta() {
  const result = await browser.storage.local.get(META_KEY);
  return result[META_KEY] || {};
}

// ─── Export / import ────────────────────────────────────────────────────────

// Bumped only if a future release changes the shape of the exported fields
// below in a way that would need translation on import.
const EXPORT_SCHEMA_VERSION = 1;

/**
 * Snapshots the data a user would reasonably call "their history": the
 * container map and saved notes, plus the install date for context. Settings
 * (reminders on/off) and live permission grants are deliberately left out:
 * they're device-specific and re-asked for on the other end rather than
 * silently applied.
 */
async function exportHistory() {
  const [map, meta, notesResult] = await Promise.all([
    currentUrlMap(),
    getMeta(),
    browser.storage.local.get("notes"),
  ]);
  return {
    schema: EXPORT_SCHEMA_VERSION,
    exportedAt: Date.now(),
    exportedFrom: browser.runtime.getManifest?.().version ?? null,
    installedAt: meta.installedAt ?? null,
    urlMap: map,
    notes: notesResult.notes || {},
  };
}

function isPlainObject(value) {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

/** Narrow validation: reject anything that isn't shaped like our own export, without trusting its contents further than that. */
function validateImportPayload(payload) {
  if (!isPlainObject(payload)) throw new Error("This file is not a Container History export.");
  if (typeof payload.schema !== "number" || payload.schema > EXPORT_SCHEMA_VERSION) {
    throw new Error("This export was made by a newer version of Container History. Update the extension and try again.");
  }
  if (!isPlainObject(payload.urlMap) || !isPlainObject(payload.notes ?? {})) {
    throw new Error("This file is not a Container History export.");
  }
  let urlCount = 0;
  for (const [url, record] of Object.entries(payload.urlMap)) {
    if (typeof url !== "string" || !isPlainObject(record)) continue;
    if (typeof record.cookieStoreId !== "string" || typeof record.visitedAt !== "number") continue;
    urlCount++;
  }
  return urlCount;
}

/**
 * Merges an imported snapshot into local storage instead of replacing it, so
 * importing on a profile that already has history combines the two rather
 * than discarding one side. Per URL and per note, the newer `visitedAt` /
 * `updatedAt` wins; a manually-assigned record is never overwritten by a
 * passively-recorded visit from the import. Malformed individual entries are
 * skipped rather than failing the whole import.
 */
async function importHistory(payload) {
  validateImportPayload(payload);

  let added = 0, updated = 0, skipped = 0;
  await updateMap(async map => {
    for (const [url, record] of Object.entries(payload.urlMap)) {
      if (typeof url !== "string" || !isPlainObject(record) ||
          typeof record.cookieStoreId !== "string" || typeof record.visitedAt !== "number") {
        skipped++;
        continue;
      }
      const existing = map[url];
      if (existing && existing.manual && !record.manual) { skipped++; continue; }
      if (existing && (existing.visitedAt ?? 0) >= record.visitedAt && !(record.manual && !existing.manual)) {
        skipped++;
        continue;
      }
      map[url] = {
        cookieStoreId: record.cookieStoreId,
        containerName: typeof record.containerName === "string" ? record.containerName : record.cookieStoreId,
        color: record.color ?? null,
        icon: record.icon ?? null,
        visitedAt: record.visitedAt,
        ...(record.manual === true ? { manual: true } : {}),
      };
      if (existing) updated++; else added++;
    }
  });

  let notesAdded = 0, notesUpdated = 0, notesSkipped = 0;
  await queueNoteOperation(async () => {
    const notes = await getNotes();
    for (const [key, note] of Object.entries(payload.notes || {})) {
      if (typeof key !== "string" || !isPlainObject(note) || typeof note.text !== "string" ||
          !/^(tab|container):.+/.test(key)) { notesSkipped++; continue; }
      const existing = notes[key];
      const updatedAt = typeof note.updatedAt === "number" ? note.updatedAt : 0;
      if (existing && (existing.updatedAt ?? 0) >= updatedAt) { notesSkipped++; continue; }
      notes[key] = { kind: note.kind === "container" ? "container" : "tab", title: typeof note.title === "string" ? note.title : key,
        url: typeof note.url === "string" ? note.url : undefined, containerId: typeof note.containerId === "string" ? note.containerId : undefined,
        text: note.text, updatedAt };
      if (existing) notesUpdated++; else notesAdded++;
    }
    await browser.storage.local.set({ notes });
  });

  return { urls: { added, updated, skipped }, notes: { added: notesAdded, updated: notesUpdated, skipped: notesSkipped } };
}

/**
 * Strips only the URL fragment; preserves the query string because ?page=2
 * and ?page=3 are distinct pages that may have been opened in different
 * containers.
 */
function normaliseUrl(rawUrl) {
  try {
    const u = new URL(rawUrl);
    u.hash = "";
    return u.toString();
  } catch {
    return rawUrl;
  }
}

/**
 * Discards the oldest non-manual entries when the map exceeds MAX_ENTRIES.
 * Manually-assigned records are exempt: they're explicit user intent, not
 * passive recording, and there are never enough of them to matter for size.
 */
function evictOldest(map) {
  const entries = Object.entries(map);
  if (entries.length <= MAX_ENTRIES) return map;

  const manual = entries.filter(([, v]) => v.manual);
  const evictable = entries.filter(([, v]) => !v.manual);
  evictable.sort((a, b) => a[1].visitedAt - b[1].visitedAt);

  const keep = Math.max(MAX_ENTRIES - manual.length, 0);
  return Object.fromEntries([...(keep ? evictable.slice(-keep) : []), ...manual]);
}

// Serialize read-modify-write operations, including visits and manual edits.
let mapWrites = Promise.resolve();
function updateMap(update) {
  const operation = mapWrites.then(async () => {
    const map = await getUrlMap();
    await update(map);
    await saveUrlMap(evictOldest(map));
  });
  mapWrites = operation.catch(() => {});
  return operation;
}

// ─── Container identity cache ───────────────────────────────────────────────

// cookieStoreId -> { name, color, icon }
let containerCache = {};
let cacheReady = false;
let identityRequest = 0;
let containerError = null;

async function refreshContainerCache() {
  const request = ++identityRequest;
  try {
    const identities = await browser.contextualIdentities.query({});
    if (request !== identityRequest) return;
    const next = {};
    for (const id of identities) {
      next[id.cookieStoreId] = { name: id.name, color: id.color, colorCode: id.colorCode, icon: id.icon, iconUrl: id.iconUrl };
    }
    next[DEFAULT_COOKIE_STORE_ID] = { name: "No container", color: "toolbar", icon: "circle" };
    containerCache = next;
    containerError = null;
  } catch (error) {
    if (request !== identityRequest) return;
    console.error("Could not load container identities", error);
    containerError = String(error);
    // contextualIdentities is unavailable when containers are disabled in about:config.
    containerCache = { [DEFAULT_COOKIE_STORE_ID]: { name: "No container", color: "toolbar", icon: "circle" } };
  } finally {
    if (request === identityRequest) cacheReady = true;
  }
}

/**
 * Returns the cached container info, waiting for the first cache fill if
 * needed. Avoids the race where a tab visit fires before refreshContainerCache()
 * resolves on browser startup.
 */
async function getContainerInfo(cookieStoreId) {
  if (!cacheReady) await refreshContainerCache();
  return containerCache[cookieStoreId] ?? { name: cookieStoreId, color: "toolbar", icon: "circle" };
}

browser.contextualIdentities.onCreated.addListener(refreshContainerCache);
browser.contextualIdentities.onUpdated.addListener(refreshContainerCache);
browser.contextualIdentities.onRemoved.addListener(refreshContainerCache);

// Kick off the initial fill; don't await here, getContainerInfo handles the race.
refreshContainerCache();

// ─── Record visits ──────────────────────────────────────────────────────────

const pendingVisits = new Map();
let visitTimer;

function reportRecordingError(error) {
  console.error("Could not update container history", error);
  return browser.storage.local.set({ lastRecordingError: String(error) }).catch(console.error);
}

let writingVisits;
async function flushVisits() {
  clearTimeout(visitTimer);
  visitTimer = null;
  while (writingVisits) await writingVisits;
  if (!pendingVisits.size) return mapWrites;
  const visits = new Map(pendingVisits);
  writingVisits = updateMap(async map => {
    if (!cacheReady) await refreshContainerCache();
    for (const [url, visit] of visits) {
      if (map[url]?.manual || pendingVisits.get(url) !== visit) continue;
      const identity = containerCache[visit.cookieStoreId];
      map[url] = {
        ...visit, containerName: identity?.name ?? "Saved container",
        color: identity?.color ?? null, icon: identity?.icon ?? null,
      };
    }
  }).then(() => {
    // Retain failed writes for retry without resurrecting forgotten or newer visits.
    for (const [url, visit] of visits) {
      if (pendingVisits.get(url) === visit) pendingVisits.delete(url);
    }
  }).finally(() => { writingVisits = null; });
  await writingVisits;
}

// Take the snapshot in event order, before any async identity or storage lookup.
// A URL change may be the only event for a single-page navigation.
browser.tabs.onUpdated.addListener((tabId, change, tab) => {
  if (!change.url && change.status !== "complete") return;
  const url = change.url || tab.url;
  if (tab.incognito || !tab.cookieStoreId || !/^(https?|file|ftp):/i.test(url)) return;
  pendingVisits.set(normaliseUrl(url), { cookieStoreId: tab.cookieStoreId, visitedAt: Date.now() });
  if (!visitTimer) visitTimer = setTimeout(() => flushVisits().catch(reportRecordingError), 500);
});

function removeVisits({ allHistory, urls }) {
  const keys = urls.map(normaliseUrl);
  if (allHistory) pendingVisits.clear();
  else for (const key of keys) pendingVisits.delete(key);
  return updateMap(map => {
    for (const key of allHistory ? Object.keys(map) : keys) delete map[key];
  });
}

browser.history.onVisitRemoved.addListener(change => removeVisits(change).catch(reportRecordingError));

async function currentUrlMap() {
  try {
    await flushVisits();
  } catch (error) {
    await reportRecordingError(error);
    throw new Error("Could not read the latest visit. Retry before opening this page.");
  }
  return getUrlMap();
}

const AI_HOSTS = ["claude.ai", "chatgpt.com", "chat.openai.com", "gemini.google.com", "perplexity.ai", "copilot.microsoft.com"];

// Tabs whose AI site finished loading while in the background (for example,
// opened via this extension's own "open in background tab" action). Injection
// is deferred until the tab is actually active: showing the prompt - and
// running reminder.js's MutationObserver - in a tab nobody is looking at
// wastes CPU and the user could miss the prompt entirely before it times out.
const pendingReminderTabs = new Set();
let remindersEnabled;
browser.storage.local.get("remindersEnabled").then(settings => {
  remindersEnabled ??= settings.remindersEnabled === true;
}).catch(error => console.error("Could not load reminder settings", error));

function isReminderSite(rawUrl) {
  if (!rawUrl?.startsWith("https://")) return false;
  const { hostname } = new URL(rawUrl);
  return AI_HOSTS.some(host => hostname === host ||
    (["claude.ai", "chatgpt.com", "perplexity.ai"].includes(host) && hostname.endsWith(`.${host}`)));
}

async function injectReminder(tabId) {
  try {
    if (!(await browser.storage.local.get("remindersEnabled")).remindersEnabled) return;
    const tab = await browser.tabs.get(tabId);
    if (tab.incognito || !isReminderSite(tab.url)) return;
    if (!tab.active) {
      pendingReminderTabs.add(tabId);
      return;
    }
    await browser.tabs.executeScript(tabId, { file: "reminder.js", runAt: "document_idle" });
  } catch (error) {
    console.error("Could not show note reminder", error);
    await browser.storage.local.set({ lastReminderError: String(error) }).catch(console.error);
  }
}

browser.tabs.onUpdated.addListener((tabId, change, tab) => {
  if (change.url || change.status === "loading") pendingReminderTabs.delete(tabId);
  if (remindersEnabled === false || change.status !== "complete" || tab.incognito || !isReminderSite(tab.url)) return;
  if (tab.active) return injectReminder(tabId);
  pendingReminderTabs.add(tabId);
});

browser.storage.onChanged.addListener((changes, area) => {
  if (area !== "local" || !changes.remindersEnabled) return;
  remindersEnabled = changes.remindersEnabled.newValue === true;
  if (!remindersEnabled) pendingReminderTabs.clear();
});

browser.tabs.onActivated.addListener(({ tabId }) => {
  if (!pendingReminderTabs.delete(tabId)) return;
  return injectReminder(tabId);
});

// Without this, a background tab that's closed before ever being switched to
// would sit in the set forever.
browser.tabs.onRemoved.addListener(tabId => pendingReminderTabs.delete(tabId));

// ─── Install bookkeeping ─────────────────────────────────────────────────────

// Recorded once, used by the popup footer to explain why history before this
// date has no container data. Fires on both "install" and "update" so a user
// upgrading from a version that predates this field still gets one, taken as
// the date they first ran a version that records it.
browser.runtime.onInstalled.addListener(async () => {
  const meta = await getMeta();
  if (meta.installedAt) return;
  await browser.storage.local.set({ [META_KEY]: { ...meta, installedAt: Date.now() } });
});

// ─── Context menu ────────────────────────────────────────────────────────────

// Guarded with removeAll() so a background-page restart (or, if this is ever
// ported to MV3's event page, a service-worker wake) can't register the item
// twice.
browser.contextMenus.removeAll().then(() => {
  browser.contextMenus.create({
    id: "open-in-original-container",
    title: "Open in Original Container",
    contexts: ["link"],
  });
});

browser.contextMenus.onClicked.addListener(async (info, tab) => {
  if (tab?.incognito || info.menuItemId !== "open-in-original-container" || !info.linkUrl) return;
  await openInContainer(info.linkUrl);
});

// ─── Core open logic ─────────────────────────────────────────────────────────

/**
 * Opens rawUrl in a new tab. Uses forceCookieStoreId when given (the user
 * picked a different container at click time); otherwise uses the container
 * it was last visited in. A missing named container requires
 * an explicit choice to avoid opening the page in another account.
 */
async function openInContainer(rawUrl, forceCookieStoreId, background = false) {
  const url = normaliseUrl(rawUrl);
  const map = await currentUrlMap();
  const entry = map[url];

  const cookieStoreId = forceCookieStoreId ?? entry?.cookieStoreId ?? null;
  const containerName = forceCookieStoreId
    ? (await getContainerInfo(forceCookieStoreId)).name
    : entry?.containerName ?? null;

  if (cookieStoreId && cookieStoreId !== DEFAULT_COOKIE_STORE_ID && !containerCache[cookieStoreId]) {
    await refreshContainerCache();
    if (!containerCache[cookieStoreId]) {
      throw new Error("The remembered container is no longer available. Choose another container explicitly.");
    }
  }

  const props = { url: rawUrl, active: !background };
  if (cookieStoreId && cookieStoreId !== DEFAULT_COOKIE_STORE_ID) props.cookieStoreId = cookieStoreId;
  const tab = await browser.tabs.create(props);
  return { container: containerName, tabId: tab.id };
}

// The popup can disappear without a close event. Keep drafts in memory for
// this background session. Only Save writes note text to the profile.
const drafts = new Map();
const tabOwners = new Map();
const TAB_NOTE_ID = "containerHistoryNoteId";
let noteWrites = Promise.resolve();

function queueNoteOperation(operation) {
  const request = noteWrites.then(operation);
  noteWrites = request.then(() => {}, () => {});
  return request;
}

function isWebTab(tab) {
  return tab && !tab.incognito && Number.isInteger(tab.id) &&
    !!tab.cookieStoreId && /^https?:\/\//i.test(tab.url);
}

// Firefox copies session values *after* onCreated for duplicate tabs. Remember
// the opener's key while it still exists, even if it closes during the load.
// A restored tab without that opener keeps its own session key.
const openerNoteIds = new Map();
browser.tabs.onCreated.addListener(tab => {
  if (tab.incognito || !Number.isInteger(tab.openerTabId)) return;
  const openerId = browser.sessions.getTabValue(tab.openerTabId, TAB_NOTE_ID)
    .catch(() => null); // The opener may have closed before the lookup.
  openerNoteIds.set(tab.id, openerId);
});

browser.tabs.onUpdated.addListener((tabId, change, tab) => {
  if (change.status !== "complete" || tab.incognito || !openerNoteIds.has(tabId)) return;
  return queueNoteOperation(async () => {
    if (!await openerNoteIds.get(tabId)) {
      openerNoteIds.delete(tabId);
      return;
    }
    await sessionId(tabId, false);
    openerNoteIds.delete(tabId);
  }).catch(error => {
    if (openerNoteIds.has(tabId)) console.error("Could not separate the duplicate tab note", error);
  });
});

browser.tabs.onRemoved.addListener(tabId => {
  openerNoteIds.delete(tabId);
  for (const [id, owner] of tabOwners) {
    if (owner === tabId) tabOwners.delete(id);
  }
});

// Duplicate tabs can inherit a session value. Only one live tab owns a note.
async function sessionId(tabId, create) {
  let id = await browser.sessions.getTabValue(tabId, TAB_NOTE_ID);
  const copied = id && openerNoteIds.has(tabId) && id === await openerNoteIds.get(tabId);
  if (copied || (id && tabOwners.has(id) && tabOwners.get(id) !== tabId)) {
    id = null;
    create = true;
  }
  if (!id && create) {
    id = crypto.randomUUID();
    await browser.sessions.setTabValue(tabId, TAB_NOTE_ID, id);
  }
  if (id) tabOwners.set(id, tabId);
  return id;
}

async function resolveNoteTab(tabId) {
  const tab = await browser.tabs.get(tabId);
  if (!isWebTab(tab)) throw new Error("Choose a non-private web tab.");
  const id = await sessionId(tabId, true);
  return { key: `tab:${id}`, kind: "tab", tabId, title: tab.title || tab.url, url: tab.url, containerId: tab.cookieStoreId };
}

async function getNotes() {
  const { notes = {} } = await browser.storage.local.get("notes");
  if (!notes || typeof notes !== "object" || Array.isArray(notes)) {
    throw new Error("Cannot read the saved notes. No changes were made.");
  }
  return notes;
}

async function noteCatalog() {
  const [notes, tabs] = await Promise.all([getNotes(), browser.tabs.query({}), refreshContainerCache()]);
  const webTabs = tabs.filter(isWebTab);
  const hasTabNotes = [...Object.keys(notes), ...drafts.keys()].some(key => key.startsWith("tab:"));
  const entries = await Promise.all(webTabs.map(async tab => {
    try {
      const id = hasTabNotes ? await sessionId(tab.id, false) : null;
      return { id: tab.id, title: tab.title, url: tab.url, windowId: tab.windowId,
        index: tab.index, containerId: tab.cookieStoreId, key: id ? `tab:${id}` : null };
    } catch (error) {
      // A closing tab should not prevent access to notes in the other tabs.
      return { id: tab.id, windowId: tab.windowId, index: tab.index, title: tab.title, url: tab.url,
        containerId: tab.cookieStoreId, key: null, error: "Could not read the tab session. Reopen Notes." };
    }
  }));
  return { notes, tabs: entries, drafts: Object.fromEntries(drafts),
    containers: containerError ? {} : containerCache };
}

function setDraft({ target, text, base, editor }) {
  const key = target?.key;
  if (!/^(tab|container):.+/.test(key) || typeof editor !== "string" ||
      (text !== null && typeof text !== "string")) throw new Error("Invalid draft.");
  const draft = drafts.get(key);
  if (draft && draft.editor !== editor) throw new Error("Another editor has a draft here. Save or discard it there first.");
  if (text === null) drafts.delete(key);
  else drafts.set(key, { target, text, base, editor });
  return { ok: true };
}

async function writeNote(notes, key, metadata, text) {
  const updatedAt = Math.max(Date.now(), (notes[key]?.updatedAt || 0) + 1);
  notes[key] = { ...metadata, text, updatedAt };
  await browser.storage.local.set({ notes });
}

async function saveNote({ target, base, text, remove, editor }) {
  const notes = await getNotes();
  const key = target?.key;
  if (!/^(tab|container):.+/.test(key) || typeof editor !== "string" || typeof text !== "string") throw new Error("Invalid note request.");
  const previous = notes[key];
  if ((previous?.updatedAt ?? null) !== base) return { conflict: true, notes };
  if (remove === true) {
    if (!previous) throw new Error("This note no longer exists.");
    delete notes[key];
    await browser.storage.local.set({ notes });
  } else {
    if (!text.trim()) throw new Error("Write a note first. Use Delete to remove a saved note.");
    let metadata;
    if (target.kind === "tab" && target.tabId != null) {
      const current = await resolveNoteTab(target.tabId);
      if (current.key !== key || current.url !== target.url || current.containerId !== target.containerId) {
        throw new Error("The tab changed. Your draft is still here. Reopen Notes to check the destination.");
      }
      metadata = { kind: "tab", title: current.title, url: current.url, containerId: current.containerId };
    } else if (target.kind === "container" && key === `container:${target.containerId}` &&
               target.containerId !== DEFAULT_COOKIE_STORE_ID && !target.archived) {
      await refreshContainerCache();
      const identity = containerCache[target.containerId];
      if (!identity || containerError) throw new Error("Container unavailable. Reopen Notes to check the destination.");
      metadata = { kind: "container", containerId: target.containerId, title: identity.name };
    } else if (previous && target.archived && previous.kind === target.kind) {
      metadata = previous;
    } else if (target.archived && drafts.get(key)?.editor === editor) {
      const draft = drafts.get(key).target;
      if (draft.kind === "tab" && key.startsWith("tab:")) {
        metadata = { kind: "tab", title: draft.title, url: draft.url, containerId: draft.containerId };
      } else if (draft.kind === "container" && key === `container:${draft.containerId}` && draft.containerId !== DEFAULT_COOKIE_STORE_ID) {
        metadata = { kind: "container", containerId: draft.containerId, title: draft.title };
      } else {
        throw new Error("Cannot recover this draft. Copy the text to a new note.");
      }
    } else {
      throw new Error("Choose an available note destination.");
    }
    await writeNote(notes, key, metadata, text);
  }
  if (drafts.get(key)?.editor === editor) drafts.delete(key);
  return { notes };
}

async function saveReminder(msg, sender) {
  const tab = sender.tab;
  if (!isWebTab(tab) || !isReminderSite(tab.url) || (sender.frameId ?? 0) !== 0 ||
      typeof msg.text !== "string" || !msg.text.trim()) throw new Error("Invalid tab note.");
  return queueNoteOperation(async () => {
    if (!(await browser.storage.local.get("remindersEnabled")).remindersEnabled) {
      throw new Error("Reminders are turned off.");
    }
    const { key, title, url, containerId } = await resolveNoteTab(tab.id);
    if (url !== tab.url || containerId !== tab.cookieStoreId || !isReminderSite(url)) {
      throw new Error("This page has changed. Open Notes to continue.");
    }
    const notes = await getNotes();
    const text = [notes[key]?.text, msg.text.trim()].filter(Boolean).join("\n\n");
    await writeNote(notes, key, { kind: "tab", title, url, containerId }, text);
    return { ok: true };
  });
}

// ─── Message API ─────────────────────────────────────────────────────────────

browser.runtime.onMessage.addListener(async (msg, sender) => {
  if (msg.type === "save_tab_reminder_note") return saveReminder(msg, sender);
  if (sender.url !== browser.runtime.getURL("popup.html") || sender.tab?.incognito) {
    throw new Error("Invalid extension request");
  }
  switch (msg.type) {
    case "open_in_container":
      return openInContainer(msg.url, msg.cookieStoreId, msg.background === true);

    case "get_history_with_containers": {
      if (!cacheReady) await refreshContainerCache();

      const historyItems = await browser.history.search({
          text: msg.text ?? "",
          maxResults: msg.maxResults ?? 300,
          startTime: msg.startTime ?? 0,
          endTime: msg.endTime ?? Date.now(),
        });

      const map = await currentUrlMap();
      return historyItems.map((item) => {
        const record = map[normaliseUrl(item.url)];
        return {
          id: item.id,
          url: item.url,
          title: item.title || item.url,
          lastVisitTime: item.lastVisitTime,
          visitCount: item.visitCount,
          container: record
            ? {
                cookieStoreId: record.cookieStoreId,
                name: containerCache[record.cookieStoreId]?.name ?? record.containerName,
                color: containerCache[record.cookieStoreId]?.color ?? record.color,
                colorCode: containerCache[record.cookieStoreId]?.colorCode,
                icon: containerCache[record.cookieStoreId]?.icon ?? record.icon,
                iconUrl: containerCache[record.cookieStoreId]?.iconUrl,
                manual: record.manual === true,
              }
            : null,
        };
      });
    }

    case "get_containers":
      await refreshContainerCache();
      return containerCache;

    case "get_container_error":
      return containerError;

    case "get_meta":
      return getMeta();

    case "export_history":
      return exportHistory();

    case "import_history":
      return importHistory(msg.payload);

    case "note_catalog":
      return queueNoteOperation(noteCatalog);
    case "resolve_note_tab":
      return queueNoteOperation(() => resolveNoteTab(msg.tabId));
    case "save_note":
      return queueNoteOperation(() => saveNote(msg));
    case "note_draft":
      return setDraft(msg);

    case "forget_container": {
      const url = normaliseUrl(msg.url);
      pendingVisits.delete(url);
      await updateMap(map => { delete map[url]; });
      return { ok: true };
    }

    case "set_container": {
      const url = normaliseUrl(msg.url);
      await refreshContainerCache();
      const container = containerCache[msg.cookieStoreId];
      if (!container || (containerError && msg.cookieStoreId !== DEFAULT_COOKIE_STORE_ID)) {
        throw new Error("This container is unavailable. Reopen the popup.");
      }
      pendingVisits.delete(url);
      await updateMap(map => { map[url] = {
        cookieStoreId: msg.cookieStoreId,
        containerName: container.name,
        color: container.color ?? null,
        icon: container.icon ?? null,
        visitedAt: Date.now(),
        manual: true,
      }; });
      return { ok: true };
    }

    case "delete_history_item": {
      try {
        await browser.history.deleteUrl({ url: msg.url });
        return { ok: true };
      } catch (err) {
        return { ok: false, error: String(err) };
      }
    }

    default:
      return null;
  }
});
