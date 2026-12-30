/** Run with Playwright and CHROMIUM_PATH or a Playwright Chromium installation.
 * Uses the Firefox fixture for browser APIs and the actual popup for DOM behavior.
 */
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { chromium } = require('playwright');
const fixture = require('./fixture.cjs');

(async () => {
  const { api, tabs, state, send } = fixture();
  for (const tab of [tabs[1], tabs[2]]) await api.tabs.onUpdated.emit(tab.id, { status: 'complete' }, tab);
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH, headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 460, height: 600 } });
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.exposeFunction('sendToBackground', send);
    await page.exposeFunction('queryTabs', api.tabs.query);
    await page.exposeFunction('readStorage', api.storage.local.get);
    await page.exposeFunction('writeStorage', api.storage.local.set);
    await page.addInitScript(() => {
      window.browser = {
        runtime: { sendMessage: window.sendToBackground },
        storage: { local: { get: window.readStorage, set: window.writeStorage } },
        tabs: { query: window.queryTabs },
        permissions: { request: async () => true },
      };
    });
    await page.goto(pathToFileURL(path.resolve(__dirname, '../popup.html')).href);
    const el = id => page.locator('#' + id);
    const rows = page.locator('.h-row');
    await rows.nth(2).waitFor();
    assert.equal(await rows.count(), 3);
    await el('filter-btn').click();
    assert.equal(await page.locator('#filter-panel .container-icon').count(), 1);
    await page.getByRole('option', { name: /Research/ }).click();
    assert.equal(await rows.count(), 1);
    await el('clear-filters').click();
    await el('search').fill('research');
    await rows.nth(1).waitFor({ state: 'detached' });
    assert.match(await rows.innerText(), /Claude/);
    await el('search').fill('');
    await rows.nth(2).waitFor();
    await el('site-filter').selectOption('ai');
    assert.equal(await rows.count(), 1);
    await el('notes-open').click();
    await el('notes-dialog').waitFor();
    assert.equal(await el('notes-target').inputValue(), 'tab:2');
    assert.equal(await page.locator('#notes-target option[value^="container:"]').count(), 0);
    await el('notes-text').fill('Resume the outline');
    await el('notes-text').press('Control+Enter');
    await page.getByText('Saved', { exact: true }).waitFor();
    await el('notes-close').click();
    await el('notes-filter').selectOption('with');
    assert.equal(await rows.count(), 0, 'AI filter cannot change the active tab');
    await el('site-filter').selectOption('all');
    assert.equal(await rows.count(), 1);
    await page.locator('.note-link').click();
    await el('notes-text').waitFor();
    await page.waitForFunction(() => document.getElementById('notes-text').value === 'Resume the outline');
    await el('notes-text').fill('Draft survives dismissal');
    await page.keyboard.press('Escape');
    await el('notes-dialog').waitFor({ state: 'hidden' });
    await el('notes-open').click();
    await page.waitForFunction(() => document.getElementById('notes-text').value === 'Draft survives dismissal');
    await el('notes-close').click();
    await el('tutorial-open').click();
    for (let i = 0; i < 4; i++) await el('tutorial-next').click();
    assert.equal(await el('tutorial-dialog').isVisible(), false);
    await el('settings-open').click();
    await el('reminder-setting').check();
    await el('settings-close').click();
    assert.equal(state.remindersEnabled, true);
    assert.deepEqual(errors, []);
    console.log('Popup smoke test passed');
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
