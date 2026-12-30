"use strict";

// A prompt is only offered when a visible chat composer is present and the
// page does not appear to be a verification challenge. Observing stops once
// shown, or once the visible-time budget below runs out, whichever is first.
(() => {
  const marker = "container-history-reminder";
  if (document.getElementById(marker) || globalThis.containerHistoryWatching) return;
  globalThis.containerHistoryWatching = true;
  const storage = globalThis.browser?.storage;
  let host;
  function onSettingChanged(changes, area) {
    if (area === "local" && changes.remindersEnabled && !changes.remindersEnabled.newValue) dismiss();
  }
  function dismiss() {
    stopWatching();
    storage?.onChanged.removeListener(onSettingChanged);
    host?.remove();
    globalThis.containerHistoryWatching = false;
  }
  storage?.onChanged.addListener(onSettingChanged);
  const visible = element => !!element && element.getClientRects().length > 0 && getComputedStyle(element).visibility !== "hidden";
  const isChallenge = () => /verify (you are|you're) human|checking your browser|security verification|just a moment\.\.\.|attention required|enable javascript and cookies/i.test(document.title + " " + (document.body?.innerText || "").slice(0, 3000)) || [...document.querySelectorAll('iframe[src*="challenge"], iframe[src*="captcha"], iframe[src*="recaptcha"], iframe[src*="turnstile"], iframe[src*="hcaptcha"]')].some(visible);
  let observer;
  let checkTimer;

  // Firefox clamps background-tab timers but does not pause them, so a tab
  // opened via "open in background" (this extension's own feature) could
  // burn most of its budget unseen before the user ever switches to it —
  // including while the site sits behind a bot-verification interstitial,
  // which can easily take longer than a short fixed timeout to clear. The
  // budget below only counts down while the document is visible, so a
  // backgrounded or still-verifying tab keeps its full allowance until the
  // user is actually looking at a composer-ready page.
  const BUDGET_MS = 45000;
  let remaining = BUDGET_MS;
  let budgetTimer = null;
  let lastResume = Date.now();
  const stopBudget = () => { clearTimeout(budgetTimer); budgetTimer = null; };
  const pauseBudget = () => {
    if (!budgetTimer) return;
    remaining = Math.max(0, remaining - (Date.now() - lastResume));
    stopBudget();
  };
  function stopWatching() {
    observer?.disconnect();
    clearTimeout(checkTimer);
    stopBudget();
    document.removeEventListener("visibilitychange", onVisibilityChange);
  }
  const resumeBudget = () => {
    if (budgetTimer || remaining <= 0) return;
    lastResume = Date.now();
    budgetTimer = setTimeout(dismiss, remaining);
  };
  const onVisibilityChange = () => {
    if (document.hidden) pauseBudget();
    else {
      resumeBudget();
      maybeShow();
    }
  };
  document.addEventListener("visibilitychange", onVisibilityChange);
  if (document.hidden) pauseBudget(); else resumeBudget();

  const maybeShow = () => {
    checkTimer = null;
    if (document.hidden || !document.body || host || !globalThis.containerHistoryWatching) return;
    if (![...document.querySelectorAll('textarea, [contenteditable="true"], [role="textbox"]')].some(visible)) return;
    if (isChallenge()) return;
    stopWatching();
    host = document.createElement("div");
    host.id = marker;
    host.style.cssText = "position:fixed;right:16px;bottom:16px;z-index:2147483647";
    const root = host.attachShadow({ mode: "closed" });
    const style = document.createElement("style");
    style.textContent = `:host{font:13px system-ui;color:#f4f3ff} .card{width:280px;padding:14px;background:#1c1c2a;border:1px solid #49445f;border-radius:12px;box-shadow:0 10px 36px #0007} p{margin:0 0 10px;line-height:1.4} textarea{display:block;box-sizing:border-box;width:100%;min-height:70px;margin:8px 0;padding:7px;background:#10101c;color:white;border:1px solid #5b5573;border-radius:6px;font:inherit} textarea[hidden]{display:none} button{font:inherit;cursor:pointer;color:#eee;background:#343049;border:0;border-radius:6px;padding:6px 9px;margin:3px 4px 0 0} .primary{background:#7061d8} .status{color:#ffd2ad;font-size:12px}`;
    const card = document.createElement("div");
    card.className = "card";
    for (const type of ["keydown", "keyup", "input", "paste"]) {
      card.addEventListener(type, event => event.stopPropagation());
    }
    const text = document.createElement("p"); text.textContent = "Want to leave a note for this tab?"; card.append(text);
    const field = document.createElement("textarea"); field.placeholder = "What are you working on?"; field.setAttribute("aria-label", "Tab note"); field.hidden = true; card.append(field);
    const status = document.createElement("p"); status.className = "status"; status.setAttribute("role", "status"); card.append(status);
    const button = (label, action, primary = false) => { const el = document.createElement("button"); el.type = "button"; el.textContent = label; if (primary) el.className = "primary"; el.addEventListener("click", action); card.append(el); return el; };
    const add = button("Add note", async () => {
      if (field.hidden) { field.hidden = false; add.textContent = "Save note"; field.focus(); return; }
      if (!field.value.trim()) { status.textContent = "Write a note first."; return; }
      add.disabled = field.disabled = cancel.disabled = off.disabled = true;
      try {
        const reply = await browser.runtime.sendMessage({ type: "save_tab_reminder_note", text: field.value });
        if (!reply?.ok) throw new Error("No response from the extension. Retry.");
        dismiss();
      } catch (error) {
        status.textContent = `Could not save: ${error.message || error}`;
        add.disabled = field.disabled = cancel.disabled = off.disabled = false;
      }
    }, true);
    const cancel = button("Dismiss", dismiss);
    const off = button("Turn off", async () => {
      try { await browser.storage.local.set({ remindersEnabled: false, lastReminderError: null }); dismiss(); }
      catch (error) { status.textContent = `Could not turn off: ${error.message || error}`; }
    });
    root.append(style, card); document.body.append(host);
  };
  observer = new MutationObserver(() => {
    if (!document.hidden && !checkTimer) checkTimer = setTimeout(maybeShow, 200);
  });
  function start() {
    if (!globalThis.containerHistoryWatching) return;
    observer.observe(document.documentElement, { childList: true, subtree: true, attributes: true,
      attributeFilter: ["hidden", "style", "class", "contenteditable"] });
    maybeShow();
  }
  if (!storage) start();
  else storage.local.get("remindersEnabled")
    .then(settings => settings.remindersEnabled ? start() : dismiss())
    .catch(dismiss);
})();
