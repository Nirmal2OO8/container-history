"use strict";

// Firefox container colour name -> CSS suffix used for .accent-* and .badge-* classes.
const COLOR_SUFFIX = {
  blue: "blue", turquoise: "turquoise", green: "green", yellow: "yellow",
  orange: "orange", red: "red", pink: "pink", purple: "purple", toolbar: "toolbar",
};

// Resolved colour values matching popup.css, used for dropdown dots and letter avatars.
const COLOR_HEX = {
  blue: "#5b9cf6", turquoise: "#00c5a0", green: "#52c462", yellow: "#f5c230",
  orange: "#f5882c", red: "#f55252", pink: "#e855e8", purple: "#9b55f5",
  toolbar: "#6e7898",
};

// Optional donation addresses. Both blank by default — fill in your own
// before publishing if you want the Support dialog to show them; it degrades
// to a plain note instead of showing an empty or placeholder address.
const SUPPORT_BTC_ADDRESS = "";
const SUPPORT_XMR_ADDRESS = "";

const DEFAULT_COOKIE_STORE_ID = "firefox-default";
const PAGE_SIZE = 120;
const REMINDER_ORIGINS = ["https://*.claude.ai/*", "https://*.chatgpt.com/*", "https://chat.openai.com/*", "https://gemini.google.com/*", "https://*.perplexity.ai/*", "https://copilot.microsoft.com/*"];

// ─── Module state ───────────────────────────────────────────────────────────

let allItems = [];           // enriched history items loaded so far for the current search
let containers = {};         // cookieStoreId -> { name, color, icon }
let activeContainerId = "";  // "" = All, else a cookieStoreId
let sortMode = "recent";     // "recent" | "frequent" | "alpha"
let lastSearchText = "";
let oldestLoadedTime = null; // lastVisitTime of the oldest item loaded, drives "load more"
let hasMore = false;
let loadedIds = new Set();   // history item ids already in allItems, dedupes across "load more" pages

let visibleRows = [];        // li elements currently rendered, in display order
let kbdIndex = -1;           // index into visibleRows for keyboard navigation

let rowMenuState = null;     // { url, item, view, x, y, confirmDelete }
let searchGeneration = 0;
let searchByContainer = false;
let notes = {};
let notedContainers = new Set();
let notedTabs = new Map();

function notePage(url, containerId) {
  return JSON.stringify([containerId, url?.split("#")[0]]);
}

function indexNotes() {
  notedContainers = new Set();
  notedTabs = new Map();
  for (const [key, note] of Object.entries(notes)) {
    if (!note?.text || !note.containerId) continue;
    if (note.kind === "container" && note.containerId !== DEFAULT_COOKIE_STORE_ID) {
      notedContainers.add(note.containerId);
    } else if (note.kind === "tab" && note.url) {
      const page = notePage(note.url, note.containerId);
      if (!notedTabs.has(page)) notedTabs.set(page, []);
      notedTabs.get(page).push(key);
    }
  }
}

function matchingNotes(item) {
  const id = item.container?.cookieStoreId;
  if (!id) return [];
  const keys = notedTabs.get(notePage(item.url, id)) || [];
  return notedContainers.has(id) ? [...keys, `container:${id}`] : keys;
}

const filters = {
  date: item => {
    const periods = { day: 86400000, week: 7 * 86400000, month: 30 * 86400000 };
    const period = periods[document.getElementById("date-filter").value];
    return !period || item.lastVisitTime >= Date.now() - period;
  },
  site: item => {
    if (document.getElementById("site-filter").value === "all") return true;
    const host = domainOf(item.url).toLowerCase();
    return ["claude.ai", "chatgpt.com", "chat.openai.com", "gemini.google.com", "perplexity.ai", "copilot.microsoft.com"].some(domain => host === domain || host.endsWith(`.${domain}`));
  },
  notes: item => document.getElementById("notes-filter").value === "all" || matchingNotes(item).length > 0,
};

// ─── Init ───────────────────────────────────────────────────────────────────

document.addEventListener("DOMContentLoaded", () => {
  document.getElementById("search").addEventListener("input", debounce(onSearch, 220));
  document.getElementById("retry-btn").addEventListener("click", () => loadHistory(lastSearchText, { reset: true }));
  document.getElementById("load-more-btn").addEventListener("click", loadMore);
  document.getElementById("sort-select").addEventListener("change", (e) => {
    sortMode = e.target.value;
    renderList();
  });
  document.getElementById("filter-btn").addEventListener("click", toggleFilterPanel);
  document.getElementById("filter-panel").addEventListener("keydown", onFilterKeyDown);
  document.getElementById("clear-filters").addEventListener("click", clearFilters);
  for (const id of ["date-filter", "site-filter", "notes-filter"]) document.getElementById(id).addEventListener("change", renderList);
  initNotes();
  initTutorial();
  document.getElementById("settings-open").addEventListener("click", () => document.getElementById("settings-dialog").showModal());
  document.getElementById("settings-close").addEventListener("click", () => document.getElementById("settings-dialog").close());
  document.getElementById("support-open").addEventListener("click", openSupport);
  document.getElementById("support-close").addEventListener("click", () => document.getElementById("support-dialog").close());
  document.getElementById("reminder-setting").addEventListener("change", setReminderSetting);
  document.getElementById("export-open").addEventListener("click", exportHistoryToFile);
  document.getElementById("import-open").addEventListener("click", () => document.getElementById("import-file-input").click());
  document.getElementById("import-file-input").addEventListener("change", onImportFileChosen);
  document.getElementById("import-cancel").addEventListener("click", () => { pendingImport = null; document.getElementById("import-confirm-dialog").close(); });
  document.getElementById("import-confirm").addEventListener("click", confirmImport);
  browser.storage.local.get(["remindersEnabled", "lastReminderError"]).then(data => {
    document.getElementById("reminder-setting").checked = data.remindersEnabled === true;
    if (data.remindersEnabled && data.lastReminderError) notify(`An AI reminder could not be shown: ${data.lastReminderError}`);
  }).catch(error => notify(`Could not load reminder settings: ${error.message || error}`));

  document.addEventListener("click", onDocumentClick, true);
  document.addEventListener("keydown", onKeyDown);

  loadMeta();
  Promise.all([loadContainers(), loadNotes()]).then(() => loadHistory("", { reset: true }));
});

async function loadNotes() {
  try { notes = (await browser.storage.local.get("notes")).notes || {}; indexNotes(); }
  catch (error) { notify(`Could not load notes: ${error.message || error}`); }
}

const noteUI = {};
let catalog;
let selectedNote;
let editorBusy = false;
let confirmAction = "";
let editorSession = 0;

function initNotes() {
  for (const id of ["dialog", "open", "target", "text", "context", "status", "save", "close",
    "delete", "discard", "conflict", "latest", "review"]) {
    noteUI[id] = document.getElementById(`notes-${id}`);
  }
  noteUI.open.addEventListener("click", () => openNotes());
  noteUI.target.addEventListener("change", selectNoteTarget);
  noteUI.text.addEventListener("input", updateDraft);
  noteUI.text.addEventListener("keydown", event => {
    if ((event.ctrlKey || event.metaKey) && event.key === "Enter" && !event.isComposing) {
      event.preventDefault();
      if (!noteUI.save.disabled) saveNote();
    }
  });
  noteUI.save.addEventListener("click", () => saveNote());
  noteUI.delete.addEventListener("click", () => confirmNoteAction("delete"));
  noteUI.discard.addEventListener("click", () => confirmNoteAction("discard"));
  noteUI.close.addEventListener("click", () => noteUI.dialog.close());
  noteUI.dialog.addEventListener("cancel", event => {
    if (editorBusy) event.preventDefault();
  });
  noteUI.dialog.addEventListener("close", () => {
    editorSession++;
    selectedNote = null;
    catalog = null;
    noteUI.text.value = "";
    noteUI.latest.value = "";
    noteUI.target.replaceChildren();
  });
  noteUI.review.addEventListener("click", () => {
    selectedNote.base = notes[selectedNote.key]?.updatedAt ?? null;
    updateDraft();
    noteUI.text.focus();
  });
}

function noteStatus(message, error = false) {
  noteUI.status.textContent = message;
  noteUI.status.dataset.error = String(error);
}

function syncEditor() {
  const saved = notes[selectedNote?.key];
  const dirty = selectedNote && noteUI.text.value !== (saved?.text ?? "");
  const conflict = selectedNote && selectedNote.base !== (saved?.updatedAt ?? null);
  noteUI.conflict.hidden = !conflict;
  if (conflict) noteUI.latest.value = saved?.text ?? "(Deleted in another window)";
  noteUI.target.disabled = editorBusy || !noteUI.target.options.length;
  noteUI.review.disabled = editorBusy;
  noteUI.text.disabled = editorBusy || !selectedNote;
  noteUI.close.disabled = editorBusy;
  noteUI.save.disabled = editorBusy || !dirty || !!conflict || !noteUI.text.value.trim();
  noteUI.discard.hidden = !dirty && !conflict;
  noteUI.discard.disabled = editorBusy;
  noteUI.delete.hidden = !saved || !!dirty || !!conflict;
  noteUI.delete.disabled = editorBusy;
  noteUI.delete.textContent = confirmAction === "delete" ? "Confirm delete" : "Delete";
  noteUI.discard.textContent = confirmAction === "discard" ? "Confirm discard" : "Discard draft";
}

function contextName(id) {
  if (id === DEFAULT_COOKIE_STORE_ID) return "";
  return catalog.containers[id]?.name || "Unavailable container";
}

function buildTargets(preferred) {
  const select = noteUI.target;
  select.replaceChildren();
  const values = new Map();
  const groups = new Map();
  function add(group, value, label, key) {
    if (!groups.has(group)) {
      const section = document.createElement("optgroup");
      section.label = group;
      groups.set(group, section);
      select.append(section);
    }
    const option = new Option(label, value);
    groups.get(group).append(option);
    if (key) values.set(key, value);
  }

  const current = catalog.tabs.find(tab => tab.id === catalog.activeId);
  const tabs = current ? [current, ...catalog.tabs.filter(tab => tab !== current)] : catalog.tabs;
  for (const tab of tabs) {
    const active = tab === current;
    const status = catalog.drafts[tab.key] ? "Draft" : notes[tab.key] ? "Note" : "";
    const label = [active ? "This tab" : `Tab ${tab.index + 1}`, status, contextName(tab.containerId), tab.title || tab.url]
      .filter(Boolean).join(" · ");
    const group = active ? "Current page" : tab.windowId === catalog.windowId ? "Other tabs" : `Window ${tab.windowId}`;
    add(group, `tab:${tab.id}`, label, tab.key);
  }
  // Creating a shared note is only offered for the current named container
  // or when the user explicitly picked Container notes on a history row.
  const allowed = new Set([current?.containerId, catalog.explicitContainerId]);
  for (const id of allowed) {
    if (!id || id === DEFAULT_COOKIE_STORE_ID || !catalog.containers[id]) continue;
    const key = `container:${id}`;
    add("Shared notes", key, `Container · ${contextName(id)}`, key);
  }
  const keys = new Set([...Object.keys(catalog.drafts), ...Object.keys(notes)]);
  for (const key of keys) {
    if (values.has(key)) continue;
    const note = notes[key] ?? catalog.drafts[key]?.target;
    if (!note || !["tab", "container"].includes(note.kind)) continue;
    const group = catalog.drafts[key] ? "Drafts" : "Saved notes";
    if (note.kind === "container") {
      const id = note.containerId;
      const label = id === DEFAULT_COOKIE_STORE_ID ? "Previous default note" :
        catalog.containers[id]?.name || note.title || `Removed container (${id})`;
      add(group, `saved:${key}`, id === DEFAULT_COOKIE_STORE_ID ? label : `Container · ${label}`, key);
    } else {
      const date = note.updatedAt ? new Date(note.updatedAt).toLocaleString() : "";
      const label = [contextName(note.containerId), note.title || note.url, date].filter(Boolean).join(" · ");
      add(group, `saved:${key}`, label, key);
    }
  }
  const initial = preferred ? values.get(preferred) : current && `tab:${current.id}`;
  if (!initial) {
    const prompt = new Option("Choose a note or an open web tab", "");
    prompt.disabled = true;
    select.prepend(prompt);
  }
  select.value = initial || "";
}

async function openNotes(preferred) {
  if (editorBusy || noteUI.dialog.open) return;
  editorBusy = true;
  noteUI.open.disabled = true;
  try {
    const [active] = await browser.tabs.query({ active: true, currentWindow: true });
    if (active?.incognito || browser.extension?.inIncognitoContext) {
      throw new Error("Notes are unavailable in private windows.");
    }
    catalog = await browser.runtime.sendMessage({ type: "note_catalog" });
    catalog.activeId = active?.id;
    if (preferred?.startsWith("container:")) catalog.explicitContainerId = preferred.slice(10);
    catalog.windowId = active?.windowId;
    notes = catalog.notes;
    indexNotes();
    buildTargets(preferred);
    noteUI.dialog.showModal();
    await selectNoteTarget();
    if (selectedNote) noteUI.text.focus();
    renderList();
  } catch (error) {
    notify(`Could not open notes: ${error.message || error}`);
  } finally {
    editorBusy = false;
    noteUI.open.disabled = false;
  }
}

async function selectNoteTarget() {
  const value = noteUI.target.value;
  selectedNote = null;
  confirmAction = "";
  editorBusy = true;
  noteUI.text.value = "";
  noteUI.context.textContent = "";
  noteStatus("");
  syncEditor();
  try {
    if (!value) {
      noteUI.context.textContent = noteUI.target.options.length > 1
        ? "Choose an open web tab or a saved note. This page can’t take notes."
        : "Open a regular web page to start your first note.";
      if (noteUI.target.options.length === 1) noteUI.target.replaceChildren();
      return;
    }
    let target;
    if (value.startsWith("tab:")) {
      const tabId = Number(value.slice(4));
      const tab = catalog.tabs.find(entry => entry.id === tabId);
      if (tab.error) throw new Error(tab.error);
      target = await browser.runtime.sendMessage({ type: "resolve_note_tab", tabId });
      if (target.url !== tab.url || target.containerId !== tab.containerId) throw new Error("Tab changed. Reopen Notes.");
      tab.key = target.key;
    } else if (value.startsWith("container:")) {
      target = { key: value, kind: "container", containerId: value.slice(10), title: contextName(value.slice(10)) };
    } else {
      const key = value.slice(6);
      const note = notes[key] ?? catalog.drafts[key]?.target;
      if (!note) throw new Error("This note changed. Reopen Notes.");
      target = { key, kind: note.kind, containerId: note.containerId, url: note.url, title: note.title, archived: true };
    }
    const saved = notes[target.key];
    const draft = catalog.drafts[target.key];
    const base = draft ? draft.base : saved?.updatedAt ?? null;
    selectedNote = { ...target, base, editor: draft?.editor || crypto.randomUUID() };
    noteUI.text.value = draft?.text ?? saved?.text ?? "";
    if (target.kind === "tab") {
      const url = draft?.target.url || saved?.url;
      const changed = url && url !== target.url;
      noteUI.context.textContent = changed
        ? `This tab moved from ${domainOf(url)}. Saving links the note to ${target.url}.`
        : `${target.archived ? "Saved tab" : "Only this tab"} · ${target.url}`;
    } else {
      const archived = !catalog.containers[target.containerId] || target.containerId === DEFAULT_COOKIE_STORE_ID;
      noteUI.context.textContent = archived ? "Archived note · Stored on this device" :
        `Shared by all pages in ${contextName(target.containerId)}.`;
    }
    if (base !== (saved?.updatedAt ?? null)) noteStatus("The saved note changed. Review both versions.", true);
    else noteStatus(draft ? "Draft restored · Save to keep it" : "Stored on this device");
  } catch (error) {
    noteStatus(`Could not select note: ${error.message || error}`, true);
  } finally {
    editorBusy = false;
    syncEditor();
  }
}

function updateDraft() {
  if (!selectedNote || editorBusy) return;
  confirmAction = "";
  const { base, editor, ...target } = selectedNote;
  const saved = notes[target.key];
  const text = noteUI.text.value === (saved?.text ?? "") ? null : noteUI.text.value;
  const draft = { target, base, editor, text };
  const hadDraft = !!catalog.drafts[target.key];
  if (text === null) delete catalog.drafts[target.key];
  else catalog.drafts[target.key] = draft;
  if (target.tabId != null && hadDraft !== (text !== null)) buildTargets(target.key);
  const session = editorSession;
  browser.runtime.sendMessage({ type: "note_draft", ...draft }).catch(error => {
    if (session === editorSession && selectedNote?.key === target.key && !editorBusy) {
      noteStatus(`Draft unavailable: ${error.message || error}`, true);
    }
  });
  syncEditor();
  if (!noteUI.conflict.hidden) noteStatus("Review the latest version before saving.", true);
  else if (text === null) noteStatus(saved ? "Saved" : "");
  else noteStatus(text.trim() ? "Draft · Save to keep it after restart" : "Empty draft · Discard to restore the saved text");
}

async function confirmNoteAction(action) {
  if (editorBusy || !selectedNote) return;
  if (confirmAction !== action) {
    confirmAction = action;
    noteStatus(action === "delete" ? "Delete this saved note?" : "Discard your unsaved changes?");
    syncEditor();
    return;
  }
  if (action === "delete") return saveNote(true);
  editorBusy = true;
  syncEditor();
  const { key, editor } = selectedNote;
  try {
    await browser.runtime.sendMessage({ type: "note_draft", target: selectedNote, text: null, editor });
    delete catalog.drafts[key];
    if (selectedNote.archived && !notes[key]) buildTargets();
    else if (selectedNote.kind === "tab") buildTargets(key);
    await selectNoteTarget();
    noteStatus("Draft discarded");
  } catch (error) {
    noteStatus(`Could not discard draft: ${error.message || error}`, true);
  } finally {
    editorBusy = false;
    syncEditor();
  }
}

async function saveNote(remove = false) {
  if (!selectedNote || editorBusy || (!remove && noteUI.save.disabled)) return;
  const { key, base, editor } = selectedNote;
  const restoreFocus = document.activeElement === noteUI.text;
  editorBusy = true;
  confirmAction = "";
  syncEditor();
  noteStatus(remove ? "Deleting…" : "Saving…");
  try {
    const reply = await browser.runtime.sendMessage({
      type: "save_note", target: selectedNote, text: noteUI.text.value, remove, base, editor,
    });
    if (!reply?.notes) throw new Error("No response from the extension. Retry.");
    notes = reply.notes;
    indexNotes();
    renderList();
    if (reply.conflict) {
      noteStatus("The saved note changed. Review both versions.", true);
      return;
    }
    delete catalog.drafts[key];
    if (remove && selectedNote.archived) {
      buildTargets();
      await selectNoteTarget();
    } else {
      selectedNote.base = notes[key]?.updatedAt ?? null;
      if (remove) noteUI.text.value = "";
      if (selectedNote.kind === "tab") {
        buildTargets(key);
        noteUI.context.textContent = `${selectedNote.archived ? "Saved tab" : "Only this tab"} · ${selectedNote.url}`;
      }
    }
    noteStatus(remove ? "Note deleted" : "Saved");
  } catch (error) {
    noteStatus(`Could not ${remove ? "delete" : "save"} note: ${error.message || error}`, true);
  } finally {
    editorBusy = false;
    syncEditor();
    if (restoreFocus && !noteUI.text.disabled) noteUI.text.focus();
  }
}

function initTutorial() {
  const steps = [
    ["Find a page", "Search by site, title or container. Use the filters together to narrow the results.", "Choose “No container” for regular tabs. Pages without a saved record stay in “All history”."],
    ["Reopen a page", "Click a page to use its remembered container. If there’s no record, it opens in a regular tab.", "Use ⋯ to pick a different container once or set a remembered choice for future visits."],
    ["Write a note", "Open Notes on a web page. This tab is selected automatically. Choose Save note or press Ctrl+Enter to keep it.", "For a shared note, choose Container notes from a named container’s ⋯ menu. Tab notes stay available after you close the tab."],
    ["Find your notes", "Choose Has notes or click Note on a history row. Open Notes to find saved notes and drafts.", "Drafts last for this session. AI note reminders are optional and off by default. You can enable them in Settings."],
  ];
  const dialog = document.getElementById("tutorial-dialog");
  const back = document.getElementById("tutorial-back");
  const next = document.getElementById("tutorial-next");
  let step;
  function show(index) {
    step = index;
    document.getElementById("tutorial-progress").textContent = `Tutorial · ${step + 1} of ${steps.length}`;
    const [title, description, tip] = steps[step];
    document.getElementById("tutorial-title").textContent = title;
    document.getElementById("tutorial-description").textContent = description;
    document.getElementById("tutorial-tip").textContent = tip;
    back.disabled = step === 0;
    next.textContent = step === steps.length - 1 ? "Done" : "Next";
  }
  document.getElementById("tutorial-open").addEventListener("click", () => {
    show(0);
    dialog.showModal();
    next.focus();
  });
  document.getElementById("tutorial-close").addEventListener("click", () => dialog.close());
  back.addEventListener("click", () => show(step - 1));
  next.addEventListener("click", () => step === steps.length - 1 ? dialog.close() : show(step + 1));
}

function openSupport() {
  const wrap = document.getElementById("support-addresses");
  wrap.replaceChildren();
  const addresses = [["BTC", SUPPORT_BTC_ADDRESS], ["XMR", SUPPORT_XMR_ADDRESS]].filter(([, address]) => address);

  if (addresses.length === 0) {
    const note = document.createElement("p");
    note.className = "settings-hint";
    note.textContent = "No donation address is set up yet.";
    wrap.appendChild(note);
  } else {
    for (const [label, address] of addresses) {
      const row = document.createElement("div");
      row.className = "support-row";
      const tag = document.createElement("span");
      tag.className = "support-label";
      tag.textContent = label;
      const value = document.createElement("span");
      value.className = "support-address";
      value.textContent = address;
      value.title = address;
      const copyBtn = document.createElement("button");
      copyBtn.type = "button";
      copyBtn.className = "heading-btn";
      copyBtn.textContent = "Copy";
      copyBtn.addEventListener("click", () => copyText(address, `${label} address`));
      row.append(tag, value, copyBtn);
      wrap.appendChild(row);
    }
  }
  document.getElementById("support-dialog").showModal();
}

async function setReminderSetting(event) {
  const enabled = event.target.checked;
  event.target.disabled = true;
  try {
    if (enabled && !await browser.permissions.request({ origins: REMINDER_ORIGINS })) {
      event.target.checked = false;
      notify("AI note reminders need site access to appear.");
      return;
    }
    await browser.storage.local.set({ remindersEnabled: enabled, lastReminderError: null });
  } catch (error) {
    event.target.checked = !enabled;
    notify(`Could not change reminder setting: ${error.message || error}`);
  } finally {
    event.target.disabled = false;
  }
}

// ─── Export / import ─────────────────────────────────────────────────────────

let pendingImport = null; // { payload, fileName } awaiting confirmation in import-confirm-dialog

function backupStatus(message, isError = false) {
  const el = document.getElementById("backup-status");
  el.textContent = message;
  el.dataset.error = isError ? "true" : "false";
}

function downloadJson(filename, data) {
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  try {
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    a.click();
  } finally {
    // Revoke on a delay: some platforms start the download asynchronously
    // and revoking immediately can cancel it before it starts.
    setTimeout(() => URL.revokeObjectURL(url), 30000);
  }
}

async function exportHistoryToFile() {
  const button = document.getElementById("export-open");
  button.disabled = true;
  try {
    const data = await browser.runtime.sendMessage({ type: "export_history" });
    const date = new Date().toISOString().slice(0, 10);
    downloadJson(`container-history-export-${date}.json`, data);
    const count = Object.keys(data.urlMap).length;
    backupStatus(`Exported ${count} ${count === 1 ? "entry" : "entries"} and ${Object.keys(data.notes).length} note(s).`);
  } catch (error) {
    backupStatus(`Could not export history: ${error.message || error}`, true);
  } finally {
    button.disabled = false;
  }
}

async function onImportFileChosen(event) {
  const file = event.target.files?.[0];
  event.target.value = ""; // allow re-choosing the same file later
  if (!file) return;
  try {
    const text = await file.text();
    let payload;
    try {
      payload = JSON.parse(text);
    } catch {
      throw new Error("This file is not valid JSON.");
    }
    if (!payload || typeof payload !== "object" || typeof payload.urlMap !== "object") {
      throw new Error("This file is not a Container History export.");
    }
    pendingImport = { payload, fileName: file.name };
    const urlCount = Object.keys(payload.urlMap || {}).length;
    const noteCount = Object.keys(payload.notes || {}).length;
    const from = payload.exportedFrom ? ` (exported from version ${payload.exportedFrom})` : "";
    document.getElementById("import-confirm-body").textContent =
      `"${file.name}" has ${urlCount} history ${urlCount === 1 ? "entry" : "entries"} and ${noteCount} note(s)${from}. ` +
      `These will be merged into your current history: for any URL or note present in both, whichever was changed more recently is kept.`;
    document.getElementById("import-confirm-dialog").showModal();
  } catch (error) {
    backupStatus(`Could not read file: ${error.message || error}`, true);
  }
}

async function confirmImport() {
  if (!pendingImport) return;
  const button = document.getElementById("import-confirm");
  button.disabled = true;
  try {
    const result = await browser.runtime.sendMessage({ type: "import_history", payload: pendingImport.payload });
    document.getElementById("import-confirm-dialog").close();
    backupStatus(`Imported: ${result.urls.added} added, ${result.urls.updated} updated, ${result.urls.skipped} skipped. ` +
      `Notes: ${result.notes.added} added, ${result.notes.updated} updated, ${result.notes.skipped} skipped.`);
    await Promise.all([loadNotes(), loadMeta()]);
    await loadHistory(lastSearchText, { reset: true });
  } catch (error) {
    backupStatus(`Could not import history: ${error.message || error}`, true);
  } finally {
    pendingImport = null;
    button.disabled = false;
  }
}

async function loadMeta() {
  let meta;
  try {
    meta = await browser.runtime.sendMessage({ type: "get_meta" });
    const { lastRecordingError } = await browser.storage.local.get("lastRecordingError");
    if (lastRecordingError) notify(`A visit could not be recorded: ${lastRecordingError}`);
  } catch (error) {
    notify(`Could not load recording status: ${error.message || error}`);
    return;
  }
  const el = document.getElementById("recording-since");
  if (meta?.installedAt) {
    const date = new Date(meta.installedAt).toLocaleDateString(undefined, {
      year: "numeric", month: "short", day: "numeric",
    });
    el.textContent = `Recording container history since ${date}`;
  } else {
    el.textContent = "Container history is recorded from first install onward";
  }
}

async function loadContainers() {
  try {
    containers = (await browser.runtime.sendMessage({ type: "get_containers" })) || {};
    const error = await browser.runtime.sendMessage({ type: "get_container_error" });
    if (error) notify(`Could not load container identities: ${error}`);
  } catch (error) {
    notify(`Could not load container identities: ${error.message || error}`);
    containers = {};
  }
  renderFilterPanel();
  updateFilterButton();
}

// ─── Data loading ───────────────────────────────────────────────────────────

async function loadHistory(searchText, { reset } = {}) {
  lastSearchText = searchText;
  const generation = ++searchGeneration;
  const query = searchText.toLocaleLowerCase();
  searchByContainer = !!query && Object.values(containers).some(info => info.name.toLocaleLowerCase().includes(query));
  setLoading(true);
  showError(false);

  try {
    const results = await browser.runtime.sendMessage({
      type: "get_history_with_containers",
      text: searchByContainer ? "" : searchText,
      maxResults: PAGE_SIZE,
      startTime: 0,
      endTime: Date.now(),
    });
    if (generation !== searchGeneration) return;
    if (!Array.isArray(results)) throw new Error("Unexpected history response");
    allItems = results;
    loadedIds = new Set(allItems.map((it) => it.id));
    updateLoadMoreState(allItems);
    renderFilterPanel();
    renderList();
  } catch (error) {
    if (generation !== searchGeneration) return;
    allItems = [];
    loadedIds = new Set();
    showError(true);
    notify(`Could not load history: ${error.message || error}`);
  } finally {
    if (generation === searchGeneration) setLoading(false);
  }
}

async function loadMore() {
  if (!hasMore || oldestLoadedTime == null) return;
  const generation = searchGeneration;
  const btn = document.getElementById("load-more-btn");
  btn.disabled = true;
  btn.textContent = "Loading…";

  try {
    const results = await browser.runtime.sendMessage({
      type: "get_history_with_containers",
      text: searchByContainer ? "" : lastSearchText,
      maxResults: PAGE_SIZE,
      startTime: 0,
      // Inclusive of the oldest item already loaded: several items can
      // share the exact same lastVisitTime (burst imports, ms rounding),
      // and an exclusive bound here would silently drop whichever of them
      // landed outside the previous page. Dedupe by id below instead.
      endTime: oldestLoadedTime,
    });
    if (generation !== searchGeneration) return;
    if (!Array.isArray(results)) throw new Error("Unexpected history response");
    const rawBatch = results;
    const batch = rawBatch.filter((it) => !loadedIds.has(it.id));
    for (const it of batch) loadedIds.add(it.id);
    allItems = allItems.concat(batch);
    // A full raw page (pre-dedupe) means the boundary may still hide older
    // items; an undersized one means history is exhausted.
    hasMore = rawBatch.length === PAGE_SIZE && batch.length > 0;
    if (rawBatch.length === PAGE_SIZE && batch.length === 0) notify("Some older history may be unavailable because many entries have the same timestamp.");
    updateLoadMoreState(batch, { recomputeHasMore: false });
    renderFilterPanel();
    renderList();
  } catch (error) {
    notify(`Could not load more history: ${error.message || error}`);
  } finally {
    btn.disabled = false;
    btn.textContent = "Load more";
    document.getElementById("load-more-wrap").hidden = !hasMore;
  }
}

function updateLoadMoreState(latestBatch, { recomputeHasMore = true } = {}) {
  if (recomputeHasMore) hasMore = latestBatch.length === PAGE_SIZE;
  if (allItems.length > 0) {
    oldestLoadedTime = allItems.reduce(
      (min, it) => (it.lastVisitTime < min ? it.lastVisitTime : min),
      allItems[0].lastVisitTime,
    );
  } else {
    oldestLoadedTime = null;
  }
  document.getElementById("load-more-wrap").hidden = !hasMore;
}

// ─── Filtering, sorting, grouping ───────────────────────────────────────────

function getFiltered() {
  return allItems.filter((item) => {
    const query = lastSearchText.toLocaleLowerCase();
    if (searchByContainer && ![item.title, item.url, item.container?.name].some(value => value?.toLocaleLowerCase().includes(query))) return false;
    if (!Object.values(filters).every(filter => filter(item))) return false;
    if (!activeContainerId) return true;
    return item.container?.cookieStoreId === activeContainerId;
  });
}

function getSorted(items) {
  const copy = items.slice();
  if (sortMode === "frequent") {
    copy.sort((a, b) => b.visitCount - a.visitCount || b.lastVisitTime - a.lastVisitTime);
  } else if (sortMode === "alpha") {
    copy.sort((a, b) => domainOf(a.url).localeCompare(domainOf(b.url)) || b.lastVisitTime - a.lastVisitTime);
  } else {
    copy.sort((a, b) => b.lastVisitTime - a.lastVisitTime);
  }
  return copy;
}

/**
 * Buckets items into Today / Yesterday / This Week / This Month / Older.
 * Only meaningful when sorted by recency, so callers only use this in that mode.
 */
function groupByDate(items) {
  const now = new Date();
  const startOfDay = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const today = startOfDay(now);
  const yesterday = today - 86400000;
  const weekAgo = today - 7 * 86400000;
  const monthAgo = today - 30 * 86400000;

  const buckets = [
    { label: "Today", items: [] },
    { label: "Yesterday", items: [] },
    { label: "This week", items: [] },
    { label: "This month", items: [] },
    { label: "Older", items: [] },
  ];

  for (const item of items) {
    const t = item.lastVisitTime;
    if (t >= today) buckets[0].items.push(item);
    else if (t >= yesterday) buckets[1].items.push(item);
    else if (t >= weekAgo) buckets[2].items.push(item);
    else if (t >= monthAgo) buckets[3].items.push(item);
    else buckets[4].items.push(item);
  }
  return buckets.filter((b) => b.items.length > 0);
}

function domainOf(url) {
  try { return new URL(url).hostname.replace(/^www\./, ""); } catch { return url; }
}

// ─── Rendering ───────────────────────────────────────────────────────────────

function renderList() {
  const list = document.getElementById("history-list");
  const emptyState = document.getElementById("empty-state");
  const filtered = getSorted(getFiltered());
  document.getElementById("clear-filters").hidden = !activeContainerId && ["date-filter", "site-filter", "notes-filter"].every(id => document.getElementById(id).value === "all");

  document.getElementById("result-count").textContent =
    filtered.length === allItems.length ? `${filtered.length} shown` : `${filtered.length} of ${allItems.length}`;

  if (filtered.length === 0) {
    list.replaceChildren();
    visibleRows = [];
    kbdIndex = -1;
    emptyState.hidden = false;
    return;
  }
  emptyState.hidden = true;

  const hideBadge = activeContainerId !== "";
  const frag = document.createDocumentFragment();
  const rows = [];

  // Date grouping only makes sense when sorted by recency; for frequency or
  // alphabetical sort it would scatter semantically-grouped items apart from
  // their visible order, so those render as a flat list instead.
  if (sortMode === "recent") {
    for (const group of groupByDate(filtered)) {
      const heading = document.createElement("li");
      heading.className = "date-heading";
      heading.textContent = group.label;
      frag.appendChild(heading);
      for (const item of group.items) {
        const row = buildRow(item, hideBadge);
        frag.appendChild(row);
        rows.push(row);
      }
    }
  } else {
    for (const item of filtered) {
      const row = buildRow(item, hideBadge);
      frag.appendChild(row);
      rows.push(row);
    }
  }

  // Build off-DOM, then swap in one shot: avoids layout thrash from
  // appending hundreds of rows one at a time.
  list.replaceChildren(frag);
  visibleRows = rows;
  kbdIndex = -1;
}

function buildRow(item, hideBadge) {
  const hasContainer = !!item.container && item.container.cookieStoreId !== DEFAULT_COOKIE_STORE_ID;
  const colorName = item.container?.color ?? null;
  const suffix = hasContainer ? (COLOR_SUFFIX[colorName] ?? "toolbar") : "neutral";
  const containerName = item.container?.name;
  const domain = domainOf(item.url);

  const li = document.createElement("li");
  li.className = "h-row";
  li.title = item.url + (hasContainer ? "" : item.container ? "\nNo container" : "\nNo saved container record");
  li.dataset.url = item.url;

  const accent = document.createElement("div");
  accent.className = `h-row-accent accent-${suffix}`;
  if (item.container?.colorCode) accent.style.backgroundColor = item.container.colorCode;
  li.appendChild(accent);

  const faviconWrap = document.createElement("div");
  faviconWrap.className = "h-row-favicon";
  const img = document.createElement("img");
  img.width = 16;
  img.height = 16;
  img.alt = "";
  img.src = `page-icon:${item.url}`;
  img.onerror = () => {
    img.onerror = null;
    img.src = letterAvatarSvg(domain, hasContainer ? (COLOR_HEX[colorName] ?? COLOR_HEX.toolbar) : "#3a3a4e");
  };
  faviconWrap.appendChild(img);
  li.appendChild(faviconWrap);

  const body = document.createElement("div");
  body.className = "h-row-body";

  const title = document.createElement("span");
  title.className = "h-row-title";
  title.textContent = item.title || domain;
  body.appendChild(title);

  const meta = document.createElement("span");
  meta.className = "h-row-meta";
  const visits = item.visitCount === 1 ? "1 visit" : `${item.visitCount} visits`;
  meta.textContent = `${domain} · ${timeAgo(item.lastVisitTime)} · ${visits}`;
  body.appendChild(meta);

  li.appendChild(body);

  const keys = matchingNotes(item);
  if (keys.length) {
    const button = document.createElement("button");
    button.className = "note-link";
    button.textContent = keys.length === 1 ? "Note" : `${keys.length} notes`;
    button.title = "View notes for this page or its container";
    button.addEventListener("click", event => {
      event.stopPropagation();
      if (keys.length === 1) return openNotes(keys[0]);
      const rect = button.getBoundingClientRect();
      closeFilterPanel();
      rowMenuState = { item, view: "notes", x: rect.right, y: rect.bottom };
      renderRowMenu();
    });
    li.appendChild(button);
  }

  if (!hideBadge && hasContainer) {
    const badge = document.createElement("span");
    badge.className = `h-row-badge badge-${suffix}`;
    if (item.container?.colorCode) badge.style.setProperty("--container-color", item.container.colorCode);
    badge.textContent = containerName;
    li.appendChild(badge);
  }

  const copyBtn = document.createElement("button");
  copyBtn.className = "h-row-copy";
  copyBtn.type = "button";
  copyBtn.title = "Copy URL";
  copyBtn.setAttribute("aria-label", "Copy URL");
  copyBtn.appendChild(copyIconSvg());
  copyBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    copyUrl(item.url);
  });
  li.appendChild(copyBtn);

  const menuBtn = document.createElement("button");
  menuBtn.className = "h-row-menu";
  menuBtn.type = "button";
  menuBtn.title = "More actions";
  menuBtn.setAttribute("aria-label", `More actions for ${item.title || domain}`);
  menuBtn.setAttribute("aria-haspopup", "menu");
  menuBtn.textContent = "⋯";
  menuBtn.addEventListener("click", event => {
    event.stopPropagation();
    const rect = menuBtn.getBoundingClientRect();
    openRowMenu(item, rect.right, rect.bottom);
  });
  li.appendChild(menuBtn);

  li.addEventListener("click", (e) => {
    if (e.button !== 0) return; // left click only; middle click is handled by auxclick
    openItem(item.url, { background: e.ctrlKey || e.metaKey, row: li });
  });
  li.addEventListener("auxclick", (e) => {
    if (e.button !== 1 || e.target.closest("button")) return; // middle click: open in background, keep popup open
    e.preventDefault();
    openItem(item.url, { background: true, row: li });
  });
  li.addEventListener("contextmenu", (e) => {
    e.preventDefault();
    openRowMenu(item, e.clientX, e.clientY);
  });

  return li;
}

// ─── Opening tabs ────────────────────────────────────────────────────────────

/**
 * Opens url via the background script. The popup deliberately stays open:
 * this is a browsing panel, not a one-shot launcher, and closing on every
 * click made multi-item browsing impossible. A brief highlight on the row
 * is the only feedback; the user closes the popup themselves (Escape, or
 * clicking elsewhere) when they're done.
 */
async function openItem(url, { background = false, cookieStoreId, row } = {}) {
  if (row) {
    row.classList.add("opening");
    setTimeout(() => row.classList.remove("opening"), 260);
  }
  try {
    await browser.runtime.sendMessage({ type: "open_in_container", url, cookieStoreId, background });
  } catch (error) {
    notify(`Could not open tab: ${error.message || error}`);
  }
}

// ─── Filter dropdown ─────────────────────────────────────────────────────────

function computeCounts(items) {
  const counts = { total: items.length, byContainer: {} };
  for (const item of items) {
    if (item.container) {
      const id = item.container.cookieStoreId;
      counts.byContainer[id] = (counts.byContainer[id] || 0) + 1;
    }
  }
  return counts;
}

function renderFilterPanel() {
  const panel = document.getElementById("filter-panel");
  panel.replaceChildren();
  const counts = computeCounts(allItems);

  panel.appendChild(makeFilterOption("", "All history", null, counts.total));
  for (const [cookieStoreId, info] of Object.entries(containers)) {
    if (cookieStoreId === DEFAULT_COOKIE_STORE_ID) continue;
    panel.appendChild(makeFilterOption(cookieStoreId, info.name, info.color, counts.byContainer[cookieStoreId] || 0, info));
  }
  if (containers[DEFAULT_COOKIE_STORE_ID]) {
    panel.appendChild(makeFilterOption(
      DEFAULT_COOKIE_STORE_ID, "No container", containers[DEFAULT_COOKIE_STORE_ID].color,
      counts.byContainer[DEFAULT_COOKIE_STORE_ID] || 0,
    ));
  }
}

function makeFilterOption(id, label, colorName, count, info = null) {
  const btn = document.createElement("button");
  btn.className = `dropdown-item${id === activeContainerId ? " active" : ""}`;
  btn.setAttribute("role", "option");
  btn.setAttribute("aria-selected", String(id === activeContainerId));

  const dot = document.createElement("span");
  dot.className = "ctrl-dot";
  dot.style.background = info?.colorCode || (colorName ? (COLOR_HEX[colorName] ?? COLOR_HEX.toolbar) : COLOR_HEX.toolbar);
  if (info?.iconUrl) { dot.classList.add("container-icon"); dot.style.maskImage = `url("${info.iconUrl}")`; }
  btn.appendChild(dot);

  const name = document.createElement("span");
  name.className = "dd-name";
  name.textContent = label;
  btn.appendChild(name);

  const countEl = document.createElement("span");
  countEl.className = "dd-count";
  countEl.textContent = String(count);
  btn.appendChild(countEl);

  btn.addEventListener("click", () => {
    activeContainerId = id;
    updateFilterButton();
    renderFilterPanel();
    renderList();
    closeFilterPanel();
    document.getElementById("filter-btn").focus();
  });
  return btn;
}

function updateFilterButton() {
  const label = document.getElementById("filter-btn-label");
  const dot = document.getElementById("filter-btn-dot");
  if (!activeContainerId) {
    label.textContent = "All history";
    dot.style.background = COLOR_HEX.toolbar;
    dot.style.border = "none";
  } else {
    dot.style.border = "none";
    const info = containers[activeContainerId];
    label.textContent = info?.name ?? "Container";
    dot.style.background = info?.colorCode || (info ? (COLOR_HEX[info.color] ?? COLOR_HEX.toolbar) : COLOR_HEX.toolbar);
  }
}

function toggleFilterPanel(e) {
  e.stopPropagation();
  const panel = document.getElementById("filter-panel");
  const btn = document.getElementById("filter-btn");
  const willOpen = panel.hidden;
  closeRowMenu();
  panel.hidden = !willOpen;
  btn.setAttribute("aria-expanded", String(willOpen));
  if (willOpen) panel.querySelector(".active")?.focus();
}

function closeFilterPanel() {
  document.getElementById("filter-panel").hidden = true;
  document.getElementById("filter-btn").setAttribute("aria-expanded", "false");
}

function onFilterKeyDown(event) {
  if (event.key === "Escape") {
    event.preventDefault();
    event.stopPropagation();
    closeFilterPanel();
    document.getElementById("filter-btn").focus();
    return;
  }
  if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
  const options = [...document.querySelectorAll("#filter-panel [role='option']")];
  const current = options.indexOf(document.activeElement);
  let next = current;
  if (event.key === "Home") next = 0;
  else if (event.key === "End") next = options.length - 1;
  else next = (current + (event.key === "ArrowDown" ? 1 : -1) + options.length) % options.length;
  event.preventDefault();
  options[next]?.focus();
}

function clearFilters() {
  activeContainerId = "";
  for (const id of ["date-filter", "site-filter", "notes-filter"]) document.getElementById(id).value = "all";
  updateFilterButton();
  renderFilterPanel();
  renderList();
}

// ─── Row context menu ────────────────────────────────────────────────────────

function openRowMenu(item, x, y) {
  closeFilterPanel();
  rowMenuState = { item, url: item.url, view: "main", x, y, confirmDelete: false };
  renderRowMenu();
}

function closeRowMenu() {
  rowMenuState = null;
  document.getElementById("row-menu").hidden = true;
}

function renderRowMenu() {
  const menu = document.getElementById("row-menu");
  if (!rowMenuState) { menu.hidden = true; return; }

  menu.replaceChildren();
  if (rowMenuState.view === "main") renderMenuMain(menu);
  else if (rowMenuState.view === "notes") {
    const { item } = rowMenuState;
    for (const key of matchingNotes(item)) {
      const note = notes[key];
      const label = note.kind === "container" ? `Container · ${item.container.name}` :
        `Tab · ${note.title || domainOf(note.url)} · ${new Date(note.updatedAt).toLocaleString()}`;
      menu.appendChild(menuAction(label, () => {
        closeRowMenu();
        return openNotes(key);
      }));
    }
  } else renderMenuContainerPicker(menu);

  menu.hidden = false;
  positionMenu(menu, rowMenuState.x, rowMenuState.y);
}

function renderMenuMain(menu) {
  const { item } = rowMenuState;

  menu.appendChild(menuAction("Open", () => { openItem(item.url); closeRowMenu(); }));
  menu.appendChild(menuAction("Open in background tab", () => { openItem(item.url, { background: true }); closeRowMenu(); }));
  menu.appendChild(menuAction("Open in a different container", () => { rowMenuState.view = "openin"; renderRowMenu(); }, true));
  menu.appendChild(menuAction("Set remembered container", () => { rowMenuState.view = "setcontainer"; renderRowMenu(); }, true));
  if (item.container && item.container.cookieStoreId !== DEFAULT_COOKIE_STORE_ID && containers[item.container.cookieStoreId]) {
    menu.appendChild(menuAction("Container notes", () => {
      closeRowMenu();
      openNotes(`container:${item.container.cookieStoreId}`);
    }));
  }
  menu.appendChild(menuSeparator());
  menu.appendChild(menuAction("Copy URL", () => { copyUrl(item.url); closeRowMenu(); }));
  if (item.container) {
    menu.appendChild(menuAction("Forget container record", () => forgetContainer(item)));
  }
  menu.appendChild(menuSeparator());

  const deleteLabel = rowMenuState.confirmDelete ? "Click again to confirm delete" : "Delete from history";
  const deleteBtn = menuAction(deleteLabel, () => {
    if (!rowMenuState.confirmDelete) {
      rowMenuState.confirmDelete = true;
      renderRowMenu();
      return;
    }
    deleteHistoryItem(item);
  });
  deleteBtn.classList.add("danger");
  menu.appendChild(deleteBtn);
}

function renderMenuContainerPicker(menu) {
  const { item, view } = rowMenuState;
  const isOpenIn = view === "openin";

  menu.appendChild(menuAction("← Back", () => { rowMenuState.view = "main"; rowMenuState.confirmDelete = false; renderRowMenu(); }, false, "back"));
  menu.appendChild(menuSeparator());

  const entries = Object.entries(containers);
  for (const [cookieStoreId, info] of entries) {
    const dot = document.createElement("span");
    dot.className = "ctrl-dot";
    dot.style.background = info.colorCode || COLOR_HEX[info.color] || COLOR_HEX.toolbar;
    if (info.iconUrl) { dot.classList.add("container-icon"); dot.style.maskImage = `url("${info.iconUrl}")`; }

    const btn = document.createElement("button");
    btn.className = "rm-item";
    btn.appendChild(dot);
    btn.appendChild(document.createTextNode(info.name));
    btn.addEventListener("click", () => {
      if (isOpenIn) {
        openItem(item.url, { cookieStoreId });
        closeRowMenu();
      } else {
        setContainer(item, cookieStoreId);
      }
    });
    menu.appendChild(btn);
  }
}

function menuAction(label, onClick, hasChevron = false, extraClass = "") {
  const btn = document.createElement("button");
  btn.className = `rm-item${extraClass ? ` ${extraClass}` : ""}`;
  btn.appendChild(document.createTextNode(label));
  if (hasChevron) {
    const chev = document.createElement("span");
    chev.className = "rm-chev";
    chev.textContent = "›";
    btn.appendChild(chev);
  }
  btn.addEventListener("click", onClick);
  return btn;
}

function menuSeparator() {
  const sep = document.createElement("div");
  sep.className = "rm-sep";
  return sep;
}

function positionMenu(menu, x, y) {
  const margin = 8;
  const menuWidth = menu.offsetWidth || 220;
  const menuHeight = menu.offsetHeight || 200;
  const maxX = window.innerWidth - menuWidth - margin;
  const maxY = window.innerHeight - menuHeight - margin;
  menu.style.left = `${Math.max(margin, Math.min(x, maxX))}px`;
  menu.style.top = `${Math.max(margin, Math.min(y, maxY))}px`;
}

function updateRelatedRows(url, container) {
  const page = url.split("#")[0];
  for (const row of allItems) {
    if (row.url.split("#")[0] === page) row.container = container;
  }
}

async function forgetContainer(item) {
  try {
    await browser.runtime.sendMessage({ type: "forget_container", url: item.url });
  } catch (error) {
    notify(`Could not forget container: ${error.message || error}`);
    closeRowMenu();
    return;
  }
  updateRelatedRows(item.url, null);
  closeRowMenu();
  renderFilterPanel();
  renderList();
}

async function setContainer(item, cookieStoreId) {
  try {
    await browser.runtime.sendMessage({ type: "set_container", url: item.url, cookieStoreId });
  } catch (error) {
    notify(`Could not save container: ${error.message || error}`);
    closeRowMenu();
    return;
  }
  const info = containers[cookieStoreId];
  updateRelatedRows(item.url, {
    cookieStoreId,
    name: info?.name ?? cookieStoreId,
    color: info?.color ?? null,
    colorCode: info?.colorCode,
    icon: info?.icon,
    iconUrl: info?.iconUrl,
    manual: true,
  });
  closeRowMenu();
  renderFilterPanel();
  renderList();
}

async function deleteHistoryItem(item) {
  try {
    const result = await browser.runtime.sendMessage({ type: "delete_history_item", url: item.url });
    if (!result?.ok) throw new Error(result?.error || "Delete failed");
  } catch (error) {
    notify(`Could not delete history: ${error.message || error}`);
    closeRowMenu();
    return;
  }
  updateRelatedRows(item.url, null);
  allItems = allItems.filter((it) => it.url !== item.url);
  closeRowMenu();
  renderFilterPanel();
  renderList();
}

function copyText(text, label = "text") {
  if (!navigator.clipboard) { notify("Clipboard access is unavailable."); return; }
  navigator.clipboard.writeText(text).catch(error => notify(`Could not copy ${label}: ${error.message || error}`));
}

function copyUrl(url) {
  copyText(url, "URL");
}

// ─── Global click / keyboard handling ────────────────────────────────────────

function onDocumentClick(e) {
  const filterPanel = document.getElementById("filter-panel");
  if (!filterPanel.hidden && !e.target.closest("#filter-panel") && !e.target.closest("#filter-btn")) {
    closeFilterPanel();
  }
  if (rowMenuState && !e.target.closest("#row-menu")) {
    closeRowMenu();
  }
}

function onKeyDown(e) {
  if (document.querySelector("dialog[open]")) return;
  if (e.key === "Escape") {
    if (rowMenuState) { closeRowMenu(); return; }
    if (!document.getElementById("filter-panel").hidden) { closeFilterPanel(); return; }
    window.close();
    return;
  }

  if (rowMenuState) return; // menu has its own click targets; don't also drive the list
  if (e.target.closest("select, button, textarea, [contenteditable='true']")) return;

  if (e.key === "ArrowDown") {
    e.preventDefault();
    moveSelection(1);
  } else if (e.key === "ArrowUp") {
    e.preventDefault();
    moveSelection(-1);
  } else if (e.key === "Enter") {
    if (kbdIndex < 0 || !visibleRows[kbdIndex]) return;
    e.preventDefault();
    const url = visibleRows[kbdIndex].dataset.url;
    openItem(url, { background: e.ctrlKey || e.metaKey || e.shiftKey, row: visibleRows[kbdIndex] });
  }
}

function moveSelection(delta) {
  if (visibleRows.length === 0) return;
  if (kbdIndex >= 0) visibleRows[kbdIndex].classList.remove("kbd-active");
  kbdIndex = Math.max(0, Math.min(visibleRows.length - 1, kbdIndex + delta));
  const row = visibleRows[kbdIndex];
  row.classList.add("kbd-active");
  row.scrollIntoView({ block: "nearest" });
}

// ─── UI state helpers ────────────────────────────────────────────────────────

function setLoading(on) {
  document.getElementById("loading-overlay").hidden = !on;
}

function showError(on) {
  document.getElementById("error-state").hidden = !on;
  if (on) document.getElementById("history-list").replaceChildren();
}

function notify(message) {
  const notice = document.getElementById("notice");
  notice.textContent = message;
  notice.hidden = false;
}

function onSearch(e) {
  loadHistory(e.target.value.trim(), { reset: true });
}

// ─── Utilities ───────────────────────────────────────────────────────────────

/**
 * Returns a tiny inline SVG data URI: a rounded square with the first letter
 * of the domain. Used as a favicon fallback with no external requests.
 */
function letterAvatarSvg(domain, bgColor) {
  const letter = (domain.replace(/^www\./, "")[0] ?? "?").toUpperCase();
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16">` +
    `<rect width="16" height="16" rx="3" fill="${bgColor}"/>` +
    `<text x="8" y="12" font-size="10" font-family="system-ui,sans-serif" ` +
    `text-anchor="middle" fill="rgba(255,255,255,0.92)">${letter}</text></svg>`;
  return `data:image/svg+xml,${encodeURIComponent(svg)}`;
}

const SVG_NS = "http://www.w3.org/2000/svg";

function svgEl(tag, attrs) {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  return el;
}

/** Builds the copy icon as real SVG nodes (no innerHTML/markup string, static content only). */
function copyIconSvg() {
  const svg = svgEl("svg", {
    viewBox: "0 0 16 16", width: "12", height: "12", fill: "none",
    stroke: "currentColor", "stroke-width": "1.3",
    "stroke-linecap": "round", "stroke-linejoin": "round",
  });
  svg.appendChild(svgEl("rect", { x: "5.5", y: "5.5", width: "8", height: "8", rx: "1.3" }));
  svg.appendChild(svgEl("path", { d: "M3 10V3.5A1.5 1.5 0 0 1 4.5 2H10" }));
  return svg;
}

function timeAgo(ts) {
  if (!ts) return "";
  const s = Math.floor((Date.now() - ts) / 1000);
  if (s < 60)   return `${s}s ago`;
  const m = Math.floor(s / 60);
  if (m < 60)   return `${m}m ago`;
  const h = Math.floor(m / 60);
  if (h < 24)   return `${h}h ago`;
  const d = Math.floor(h / 24);
  if (d < 30)   return `${d}d ago`;
  return new Date(ts).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

function debounce(fn, ms) {
  let timer;
  return (...args) => { clearTimeout(timer); timer = setTimeout(() => fn(...args), ms); };
}
