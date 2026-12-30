/* Exercise the packaged extension in an isolated Firefox profile. Inputs: FIREFOX_BINARY, GECKODRIVER_BINARY, EXTENSION_ZIP; optional SCREENSHOT_PATH. */
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const http = require('node:http');
const path = require('node:path');
const { Builder, By, Key, until } = require('selenium-webdriver');
const { Select } = require('selenium-webdriver/lib/select');
const firefox = require('selenium-webdriver/firefox');

// Sandboxed CI environments may deny interface enumeration even when loopback works.
const os = require('node:os');
try { os.networkInterfaces(); } catch { os.networkInterfaces = () => ({ lo: [{ address: '127.0.0.1', netmask: '255.0.0.0', family: 'IPv4', internal: true, cidr: '127.0.0.1/8' }] }); }

(async () => {
  for (const key of ['FIREFOX_BINARY', 'GECKODRIVER_BINARY', 'EXTENSION_ZIP']) if (!process.env[key]) throw new Error(`${key} is required`);
  const options = new firefox.Options().setBinary(process.env.FIREFOX_BINARY).addArguments('-headless');
  if (process.env.DARK_MODE === '1') options.setPreference('ui.systemUsesDarkTheme', 1);
  const service = new firefox.ServiceBuilder(process.env.GECKODRIVER_BINARY).addArguments('--allow-system-access');
  const server = http.createServer((request, response) => {
    response.writeHead(200, { 'Content-Type': 'text/html' });
    const title = request.url === '/challenge' ? 'Security verification' : 'Test page';
    response.end(`<!doctype html><title>${title}</title><textarea></textarea>`);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const fixtureUrl = `http://127.0.0.1:${server.address().port}/`;
  const driver = await new Builder().forBrowser('firefox').setFirefoxOptions(options).setFirefoxService(service).build();
  await driver.manage().window().setRect({ width: 460, height: 740 });
  const byId = id => driver.findElement(By.id(id));
  const rows = () => driver.findElements(By.css('.h-row'));
  try {
    const addonId = await driver.installAddon(process.env.EXTENSION_ZIP, true);
    await driver.setContext(firefox.Context.CHROME);
    const mapping = JSON.parse(await driver.executeScript('return Services.prefs.getStringPref("extensions.webextensions.uuids")'));
    await driver.setContext(firefox.Context.CONTENT);
    const popupUrl = `moz-extension://${mapping[addonId]}/popup.html`;
    await driver.get(popupUrl);
    const seed = await driver.executeAsyncScript(function(done) {
      (async () => {
        const identity = await browser.contextualIdentities.create({ name: 'Research Lab', color: 'blue', icon: 'fingerprint' });
        const entries = [
          { url: 'https://example.com/research-firefox-test', title: 'Reference article' },
          { url: 'https://example.org/firefox-history-test', title: 'Other article' },
          { url: 'https://example.net/planning-firefox-test', title: 'Project planning notes' },
          { url: 'https://example.com/design-firefox-test', title: 'Design system reference' },
          { url: 'https://example.org/ideas-firefox-test', title: 'Ideas to revisit' },
          { url: 'https://example.net/research-firefox-test', title: 'A useful research guide' },
        ];
        for (const item of entries) await browser.history.addUrl(item);
        await browser.runtime.sendMessage({ type: 'set_container', url: entries[0].url, cookieStoreId: identity.cookieStoreId });
        const existing = await browser.contextualIdentities.query({});
        for (const [index, name] of [[2, 'Work'], [3, 'Personal'], [5, 'Work']]) {
          const container = existing.find(item => item.name === name);
          if (container) await browser.runtime.sendMessage({ type: 'set_container', url: entries[index].url, cookieStoreId: container.cookieStoreId });
        }
        return identity;
      })().then(done, error => done({ error: String(error) }));
    });
    assert.ok(seed.cookieStoreId, JSON.stringify(seed));
    await driver.navigate().refresh();
    await driver.wait(async () => (await rows()).length === 6, 10000, 'history rows did not load');
    if (process.env.SCREENSHOT_PATH) await fs.writeFile(process.env.SCREENSHOT_PATH, await (await driver.findElement(By.id('app'))).takeScreenshot(), 'base64');

    await (await byId('filter-btn')).click();
    if (process.env.PICKER_SCREENSHOT_PATH) await fs.writeFile(process.env.PICKER_SCREENSHOT_PATH, await (await driver.findElement(By.id('app'))).takeScreenshot(), 'base64');
    await (await driver.switchTo().activeElement()).sendKeys(Key.ARROW_DOWN);
    assert.equal(await (await driver.switchTo().activeElement()).getAttribute('role'), 'option', 'container picker keyboard focus');
    assert.doesNotMatch(await (await driver.switchTo().activeElement()).getText(), /^All history/, 'arrow moves to next container');
    const option = await driver.findElement(By.xpath("//*[@id='filter-panel']//*[@role='option' and contains(.,'Research Lab')]"));
    assert.equal(await option.getAttribute('aria-selected'), 'false');
    const icon = await option.findElement(By.css('.container-icon'));
    assert.match(await icon.getCssValue('mask-image'), /resource:\/\/usercontext-content\/fingerprint\.svg/);
    await option.click();
    assert.equal((await rows()).length, 1, 'container filter');
    assert.equal(await (await byId('clear-filters')).isDisplayed(), true);
    await (await byId('clear-filters')).click();
    assert.equal((await rows()).length, 6, 'clear filters');

    await (await byId('search')).sendKeys('Research Lab');
    await driver.wait(async () => (await rows()).length === 1, 10000, 'container search');
    assert.match(await (await rows())[0].getText(), /Reference article/);
    await (await byId('search')).sendKeys(Key.chord(Key.CONTROL, 'a'), Key.BACK_SPACE);
    await driver.wait(async () => (await rows()).length === 6, 10000, 'clearing search');

    const siteFilter = await byId('site-filter');
    await siteFilter.sendKeys(Key.ARROW_DOWN);
    assert.equal(await siteFilter.getAttribute('value'), 'ai', 'keyboard control of select');
    await new Select(siteFilter).selectByValue('all');
    await (await byId('tutorial-open')).click();
    for (let i = 0; i < 4; i++) await (await byId('tutorial-next')).click();
    assert.equal(await (await byId('tutorial-dialog')).isDisplayed(), false);
    await (await byId('notes-open')).click();
    await driver.wait(until.elementIsVisible(await byId('notes-dialog')), 5000);
    assert.equal(await (await byId('notes-text')).isEnabled(), false, 'extension page has no auto-selected container');
    await (await byId('notes-close')).click();
    const row = await driver.findElement(By.xpath("//li[contains(@class,'h-row') and contains(.,'Reference article')]"));
    await row.findElement(By.css('.h-row-menu')).click();
    await driver.findElement(By.xpath("//*[@id='row-menu']//*[contains(.,'Container notes')]")).click();
    await driver.wait(until.elementIsVisible(await byId('notes-dialog')), 5000);
    await driver.wait(async () => !(await (await byId('notes-text')).getAttribute('disabled')), 5000);
    await (await byId('notes-text')).sendKeys('Resume the outline');
    await (await byId('notes-save')).click();
    await driver.wait(async () => (await (await byId('notes-status')).getText()) === 'Saved', 5000, 'note saved');
    await (await byId('notes-close')).click();
    await new Select(await byId('notes-filter')).selectByValue('with');
    assert.equal((await rows()).length, 1, 'notes filter');
    await (await driver.findElement(By.css('.h-row-menu'))).click();
    assert.equal(await driver.findElement(By.xpath("//*[@id='row-menu']//*[contains(.,'Container notes')]")).isDisplayed(), true, 'visible row menu');
    await driver.findElement(By.xpath("//*[@id='row-menu']//*[contains(.,'Container notes')]")).click();
    await driver.wait(async () => (await (await byId('notes-text')).getAttribute('value')) === 'Resume the outline', 5000, 'saved note reopened');
    await (await byId('notes-close')).click();
    await (await byId('settings-open')).click();
    assert.equal(await (await byId('reminder-setting')).isSelected(), false, 'reminders default off');
    await (await byId('reminder-setting')).click();
    await driver.setContext(firefox.Context.CHROME);
    await driver.wait(async () => await driver.executeScript("return !!document.querySelector('#addon-webext-permissions-notification .popup-notification-primary-button')"), 5000, 'site access prompt');
    await driver.executeScript("document.querySelector('#addon-webext-permissions-notification .popup-notification-primary-button').click()");
    await driver.setContext(firefox.Context.CONTENT);
    await driver.wait(async () => await driver.executeAsyncScript(function(done) { browser.storage.local.get('remindersEnabled').then(data => done(data.remindersEnabled === true)); }), 5000, 'reminders enabled');
    await (await byId('reminder-setting')).click();
    await driver.wait(async () => await driver.executeAsyncScript(function(done) { browser.storage.local.get('remindersEnabled').then(data => done(data.remindersEnabled === false)); }), 5000, 'reminders disabled');
    await (await byId('settings-close')).click();
    await driver.navigate().refresh();
    await (await byId('notes-open')).click();
    await driver.wait(until.elementIsVisible(await byId('notes-dialog')), 5000);
    await new Select(await byId('notes-target')).selectByValue('saved:container:' + seed.cookieStoreId);
    await driver.wait(async () => (await (await byId('notes-text')).getAttribute('value')) === 'Resume the outline', 5000, 'note persisted');
    await (await byId('notes-close')).click();

    const opened = await driver.executeAsyncScript(function(containerId, url, done) {
      browser.runtime.sendMessage({ type: 'open_in_container', url, cookieStoreId: containerId, background: true })
        .then(result => browser.tabs.get(result.tabId)).then(tab => done({ id: tab.id, cookieStoreId: tab.cookieStoreId }), error => done({ error: String(error) }));
    }, seed.cookieStoreId, fixtureUrl);
    const tabId = opened.id;
    assert.equal(typeof tabId, 'number', JSON.stringify(tabId));
    assert.equal(opened.cookieStoreId, seed.cookieStoreId, 'open in the selected container');
    await driver.wait(async () => await driver.executeAsyncScript(function(id, url, done) { browser.tabs.get(id).then(tab => done(tab.url === url)); }, tabId, fixtureUrl), 5000);
    await driver.wait(async () => await driver.executeAsyncScript(function(url, id, done) { browser.storage.local.get('urlMap').then(data => done(data.urlMap?.[url]?.cookieStoreId === id)); }, fixtureUrl, seed.cookieStoreId), 5000, 'container visit recorded');
    await (await byId('notes-open')).click();
    await driver.wait(until.elementLocated(By.css(`#notes-target option[value="tab:${tabId}"]`)), 5000);
    await driver.wait(async () => (await (await byId('notes-target')).isEnabled()), 5000);
    await new Select(await byId('notes-target')).selectByValue(`tab:${tabId}`);
    await driver.wait(async () => !(await (await byId('notes-text')).getAttribute('disabled')), 5000);
    await (await byId('notes-text')).sendKeys('Resume this specific tab');
    await (await byId('notes-save')).click();
    await driver.wait(async () => (await (await byId('notes-status')).getText()) === 'Saved', 5000, 'tab note saved');
    await (await byId('notes-close')).click();
    await driver.executeAsyncScript(function(id, done) { browser.tabs.remove(id).then(done, error => done(String(error))); }, tabId);
    await (await byId('notes-open')).click();
    const saved = await driver.wait(until.elementLocated(By.css('#notes-target option[value^="saved:tab:"]')), 5000);
    await new Select(await byId('notes-target')).selectByValue(await saved.getAttribute('value'));
    await driver.wait(async () => (await (await byId('notes-text')).getAttribute('value')) === 'Resume this specific tab', 5000, 'closed tab note reopened');
    await (await byId('notes-close')).click();
    const reminder = await fs.readFile(path.join(__dirname, '..', 'reminder.js'), 'utf8');
    await driver.get(`${fixtureUrl}challenge`);
    await driver.executeScript(reminder);
    assert.equal((await driver.findElements(By.id('container-history-reminder'))).length, 0, 'challenge suppresses reminder');
    await driver.get(fixtureUrl);
    await driver.executeScript(reminder);
    await driver.wait(until.elementLocated(By.id('container-history-reminder')), 5000, 'reminder on ready page');
    if (process.env.REMINDER_SCREENSHOT_PATH) await fs.writeFile(process.env.REMINDER_SCREENSHOT_PATH, await driver.takeScreenshot(), 'base64');
    console.log('Firefox integration test passed: installation, containers, search, filters, keyboard, container and tab notes, permissions, and reminder rendering on synthetic pages.');
  } finally { await driver.quit(); server.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
