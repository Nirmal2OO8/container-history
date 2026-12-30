/** Headless DOM smoke test using jsdom, as a substitute for tests/smoke.js
 * (which needs Playwright + a downloaded Chromium not available in this
 * environment). Loads the real popup.html/css/js against the Firefox
 * fixture's simulated background, and exercises the new settings/backup UI. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');
const fixture = require('./fixture.cjs');

(async () => {
  const { api, tabs, send } = fixture();
  for (const tab of [tabs[1], tabs[2]]) await api.tabs.onUpdated.emit(tab.id, { status: 'complete' }, tab);

  const html = fs.readFileSync(path.join(__dirname, '../popup.html'), 'utf8');
  const dom = new JSDOM(html, {
    url: 'file://' + path.join(__dirname, '../popup.html'),
    runScripts: 'outside-only',
    pretendToBeVisual: true,
  });
  const { window } = dom;

  // dialog.showModal/close aren't implemented in jsdom; stub them so popup.js doesn't throw.
  window.HTMLDialogElement.prototype.showModal = function () { this.setAttribute('open', ''); };
  window.HTMLDialogElement.prototype.close = function () { this.removeAttribute('open'); };
  // URL.createObjectURL/revokeObjectURL aren't implemented in jsdom either.
  window.URL.createObjectURL = () => 'blob:mock';
  window.URL.revokeObjectURL = () => {};

  const downloads = [];
  const realClick = window.HTMLAnchorElement.prototype.click;
  window.HTMLAnchorElement.prototype.click = function () {
    if (this.download) downloads.push({ filename: this.download, href: this.href });
    else realClick.call(this);
  };

  window.browser = {
    runtime: { sendMessage: msg => send(msg) },
    storage: { local: { get: api.storage.local.get, set: api.storage.local.set } },
    permissions: { request: async () => true },
  };

  const errors = [];
  window.addEventListener('error', e => errors.push(e.error || e.message));

  const popupJs = fs.readFileSync(path.join(__dirname, '../popup.js'), 'utf8');
  window.eval(popupJs);
  window.document.dispatchEvent(new window.Event('DOMContentLoaded'));

  const el = id => window.document.getElementById(id);

  async function waitFor(check, description, timeoutMs = 2000) {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      if (check()) return;
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    throw new Error(`Timed out waiting for: ${description}`);
  }

  // History rendered.
  await waitFor(() => window.document.querySelectorAll('.h-row').length === 3, '3 history rows to render');
  const rows = window.document.querySelectorAll('.h-row');
  assert.equal(rows.length, 3, 'expected 3 history rows to render');

  // Settings dialog opens and shows the new Backup row.
  el('settings-open').click();
  assert.equal(el('settings-dialog').hasAttribute('open'), true);
  assert.ok(el('export-open'), 'export button missing');
  assert.ok(el('import-open'), 'import button missing');
  assert.ok(el('import-file-input'), 'import file input missing');

  // Export downloads a JSON file with the current state.
  el('export-open').click();
  await waitFor(() => downloads.length === 1, 'export download to fire');
  assert.equal(downloads.length, 1, 'expected exactly one export download');
  assert.match(downloads[0].filename, /^container-history-export-\d{4}-\d{2}-\d{2}\.json$/);
  assert.match(el('backup-status').textContent, /Exported \d+ entr/);

  // Simulate choosing an import file: build a File, assign to the hidden input via DataTransfer.
  const exported = await send({ type: 'export_history' });
  const payload = { ...exported, urlMap: { ...exported.urlMap, 'https://new-site.example/': { cookieStoreId: 'firefox-container-1', containerName: 'Research', visitedAt: Date.now(), color: 'blue', icon: null } } };
  const file = new window.File([JSON.stringify(payload)], 'backup.json', { type: 'application/json' });
  const input = el('import-file-input');
  Object.defineProperty(input, 'files', { value: [file], configurable: true });
  input.dispatchEvent(new window.Event('change', { bubbles: true }));
  await waitFor(() => el('import-confirm-dialog').hasAttribute('open'), 'import confirmation dialog to open');
  assert.match(el('import-confirm-body').textContent, /backup\.json/);

  el('import-confirm').click();
  await waitFor(() => !el('import-confirm-dialog').hasAttribute('open'), 'import dialog to close after confirming');
  await waitFor(() => /Imported: \d+ added/.test(el('backup-status').textContent), 'backup status to report import result');

  if (errors.length) {
    console.error('Uncaught window errors during smoke test:', errors);
    process.exitCode = 1;
  } else {
    console.log('jsdom smoke test passed: history renders, settings/backup UI wired, export + import round-trip through the real DOM.');
  }
})().catch(error => {
  console.error('jsdom smoke test failed:', error);
  process.exitCode = 1;
});
