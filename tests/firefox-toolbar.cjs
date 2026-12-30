/* Exercise the packaged extension in an isolated Firefox profile. Inputs: FIREFOX_BINARY, GECKODRIVER_BINARY, EXTENSION_ZIP; optional SCREENSHOT_DIR and PREVIOUS_ZIP (a build from an earlier release). */
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const http = require('node:http');
const path = require('node:path');
const { Builder, By, until } = require('selenium-webdriver');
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
  await driver.manage().window().setRect({ width: 1260, height: 930 });
  try {
    const addonId = await driver.installAddon(process.env.PREVIOUS_ZIP || process.env.EXTENSION_ZIP, true);
    await driver.setContext(firefox.Context.CHROME);
    const mapping = JSON.parse(await driver.executeScript('return Services.prefs.getStringPref("extensions.webextensions.uuids")'));
    await driver.setContext(firefox.Context.CONTENT);
    const popupUrl = `moz-extension://${mapping[addonId]}/popup.html`;
    await driver.get(popupUrl);
    // Keep this controller tab in the background. Firefox opens the real action
    // over a separate foreground tab. Selenium cannot switch into a XUL panel
    // as an iframe, so inspect its live document via extension.getViews().
    const widget = addonId.toLowerCase().replace(/[^a-z0-9_-]/g, '_') + '-browser-action';
    const panelSelector = 'browser.webextension-popup-browser:not(.webextension-preload-browser)';
    const chrome = async fn => {
      await driver.setContext(firefox.Context.CHROME);
      try { return await fn(); } finally { await driver.setContext(firefox.Context.CONTENT); }
    };
    await chrome(() => driver.executeScript(function(id) {
      CustomizableUI.addWidgetToArea(id, CustomizableUI.AREA_NAVBAR);
    }, widget));

    async function extension(command, ...args) {
      const reply = await driver.executeAsyncScript(
        'const done=arguments[arguments.length-1];' +
        'const args=Array.from(arguments).slice(0,-1);' +
        '(async()=>{return ' + command + '})().then(value=>done({value}),error=>done({error:String(error)}))',
        ...args);
      if (reply.error) throw new Error(reply.error);
      return reply.value;
    }
    function popup(script, ...args) {
      return driver.executeScript(
        'const w=browser.extension.getViews({type:"popup"})[0]; if(!w) return null;' +
        'const d=w.document, el=id=>d.getElementById(id), args=arguments;' + script, ...args);
    }
    const waitFor = (expression, label) => driver.wait(() => popup('return ' + expression), 6000, label);
    const click = id => popup('const node=el(args[0]); if (!node || node.disabled || node.hidden) throw new Error(args[0]+" unavailable"); node.click()', id);
    const text = () => popup('return el("notes-text").value');
    const target = () => popup('return el("notes-target").value');
    const choices = () => popup('return Array.from(el("notes-target").options, option=>option.value)');
    const status = () => popup('return el("notes-status").textContent');
    const records = () => extension('(await browser.storage.local.get("notes")).notes || {}');
    const openTab = cookieStoreId => extension('browser.tabs.create({active:true,url:args[0],cookieStoreId:args[1]})', fixtureUrl, cookieStoreId);
    const selectTab = id => extension('browser.tabs.update(args[0], {active:true})', id);
    const tabKey = async id => 'tab:' + await extension('browser.sessions.getTabValue(args[0],"containerHistoryNoteId")',id);

    async function capture(name) {
      if (!process.env.SCREENSHOT_DIR) return;
      await fs.mkdir(process.env.SCREENSHOT_DIR, { recursive: true });
      const base64 = await chrome(() => driver.executeAsyncScript(function(selector, done) {
        (async () => {
          const panel = document.querySelector(selector);
          const rect = panel.getBoundingClientRect();
          const snap = await panel.browsingContext.currentWindowGlobal.drawSnapshot(
            new DOMRect(0, 0, rect.width, rect.height), 1, 'white');
          const canvas = document.createElementNS('http://www.w3.org/1999/xhtml', 'canvas');
          canvas.width = snap.width;
          canvas.height = snap.height;
          canvas.getContext('2d').drawImage(snap, 0, 0);
          snap.close();
          return canvas.toDataURL().split(',')[1];
        })().then(done, error => done({ error: String(error) }));
      }, panelSelector));
      if (base64.error) throw new Error(base64.error);
      await fs.writeFile(path.join(process.env.SCREENSHOT_DIR, name + '.png'), base64, 'base64');
    }
    async function openPopup(tab) {
      await driver.wait(async () => {
        const active = await extension('(await browser.tabs.query({currentWindow:true,active:true}))[0]');
        return active.id === tab.id && active.status === 'complete';
      }, 8000, 'active page did not finish loading');
      await chrome(async () => {
        const button = await driver.findElement(By.css('#' + widget + ' .webextension-browser-action'));
        await button.click();
        await driver.wait(until.elementLocated(By.css(panelSelector)), 5000);
      });
      await waitFor('el("result-count")?.textContent && !el("notice").textContent', 'popup did not load');
      assert.equal(await popup('return w.innerWidth'), 460, 'desktop popup width');
      assert.doesNotMatch(await popup('return d.body.innerText'), /untracked/i);
    }
    async function openNotes(tab) {
      await openPopup(tab);
      await click('notes-open');
      await waitFor('el("notes-dialog").open && !el("notes-text").disabled', 'editor did not open');
      assert.equal(await target(), 'tab:' + tab.id);
      assert.equal(await popup('return d.activeElement.id'), 'notes-text');
      const shared = (await choices()).filter(key => key.startsWith('container:'));
      assert.deepEqual(shared, tab.cookieStoreId === 'firefox-default' ? [] : ['container:' + tab.cookieStoreId]);
      assert.equal(await popup('return d.querySelector("#notes-dialog").scrollWidth <= d.querySelector("#notes-dialog").clientWidth'), true);
    }
    async function closePopup() {
      await popup('w.close()');
      await driver.wait(async () => await popup('return true') === null, 5000, 'popup remained open');
    }
    async function edit(value) {
      const typed = await popup('const field=el("notes-text"); field.focus(); field.select(); return d.execCommand("insertText",false,args[0])', value);
      assert.ok(typed);
      assert.equal(await text(), value);
      assert.equal(await popup('return el("notes-save").disabled'), false, await status());
    }
    async function choose(key) {
      assert.ok((await choices()).includes(key), 'missing ' + key);
      await popup('el("notes-target").value=args[0]; el("notes-target").dispatchEvent(new w.Event("change",{bubbles:true}))', key);
      await waitFor('!el("notes-target").disabled && !el("notes-text").disabled', 'target switch');
      assert.equal(await target(), key);
    }
    async function save() {
      await click('notes-save');
      await waitFor('!el("notes-text").disabled', 'save did not finish');
      assert.equal(await status(), 'Saved');
    }
    if (process.env.PREVIOUS_ZIP) {
      const legacy = await extension('browser.contextualIdentities.create({name:"Legacy",color:"blue",icon:"fingerprint"})');
      const oldTab = await openTab('firefox-default');
      const oldId = await extension('crypto.randomUUID()');
      await extension('browser.sessions.setTabValue(args[0],"containerHistoryNoteId",args[1])', oldTab.id, oldId);
      const oldNotes = {
        'container:firefox-default': { kind: 'container', containerId: 'firefox-default', text: 'Previous default note', updatedAt: 123 },
        ['container:' + legacy.cookieStoreId]: { kind: 'container', containerId: legacy.cookieStoreId, text: 'Old shared note', updatedAt: 124 },
        ['tab:' + oldId]: { kind: 'tab', containerId: 'firefox-default', url: fixtureUrl, title: 'Test page', text: 'Old regular note', updatedAt: 125 },
      };
      for (const [key, record] of Object.entries(oldNotes)) {
        await extension('browser.runtime.sendMessage({type:"save_note",key:args[0],record:args[1]})', key, record);
      }
      assert.deepEqual(await records(), oldNotes);
      assert.equal(await driver.installAddon(process.env.EXTENSION_ZIP, true), addonId);
      // An update closes open extension pages, so reconnect from a fresh controller tab.
      await driver.switchTo().window((await driver.getAllWindowHandles())[0]);
      await driver.switchTo().newWindow('tab');
      await driver.get(popupUrl);
      await chrome(() => driver.executeScript('CustomizableUI.addWidgetToArea(arguments[0], CustomizableUI.AREA_NAVBAR)',widget));
      assert.deepEqual(await records(), oldNotes);
      await selectTab(oldTab.id);
      await openNotes(oldTab);
      assert.equal(await text(), 'Old regular note');
      await choose('saved:container:firefox-default');
      assert.equal(await text(), 'Previous default note');
      await choose('saved:container:' + legacy.cookieStoreId);
      assert.equal(await text(), 'Old shared note');
      await closePopup();
      console.log('Upgrade preserved all three legacy notes and the original tab association');
      return;
    }
    const named = await extension('browser.contextualIdentities.create({name:"Research Lab",color:"blue",icon:"fingerprint"})');
    const regular = await openTab('firefox-default');
    await openNotes(regular);
    assert.equal(await text(), '');
    assert.doesNotMatch(await popup('return el("notes-context").textContent'), /container/i);
    await edit('Regular tab only');
    await save();
    const regularKey = await tabKey(regular.id);
    assert.equal((await records())[regularKey].containerId, 'firefox-default');
    assert.equal((await records())[regularKey].kind, 'tab');
    await capture('regular');
    await closePopup();
    console.log('[1/12] Regular tab selected and saved in the toolbar popup');

    await openNotes(regular);
    assert.equal(await text(), 'Regular tab only');
    await edit('Regular draft');
    await closePopup();
    await openNotes(regular);
    assert.equal(await text(), 'Regular draft');
    assert.equal((await records())[regularKey].text, 'Regular tab only');
    await click('notes-discard');
    await click('notes-discard');
    await waitFor('el("notes-status").textContent==="Draft discarded"', 'discard');
    assert.equal(await text(), 'Regular tab only');
    await closePopup();
    console.log('[2/12] Popup dismissal, draft recovery and confirmed discard');

    const research = await openTab(named.cookieStoreId);
    await openNotes(research);
    assert.equal(await text(), '');
    await edit('Research tab only');
    await save();
    const researchKey = await tabKey(research.id);
    assert.notEqual(regularKey, researchKey);
    assert.equal((await records())[researchKey].containerId, named.cookieStoreId);
    await capture('research');
    const sharedKey = 'container:' + named.cookieStoreId;
    await choose(sharedKey);
    assert.equal(await text(), '');
    await edit('Shared research note');
    await save();
    const notes = await records();
    assert.equal(notes[regularKey].text, 'Regular tab only');
    assert.equal(notes[researchKey].text, 'Research tab only');
    assert.equal(notes[sharedKey].text, 'Shared research note');
    assert.equal(Object.keys(notes).length, 3);
    await capture('shared');
    await closePopup();
    console.log('[3/12] Same URL in regular and named tabs, plus separate shared note');

    await selectTab(regular.id);
    await openNotes(regular);
    assert.equal(await text(), 'Regular tab only');
    await choose('tab:' + research.id);
    assert.equal(await text(), 'Research tab only');
    await choose('tab:' + regular.id);
    assert.equal(await text(), 'Regular tab only');
    await closePopup();
    console.log('[4/12] Returning to the regular tab and switching note targets');

    const other = await openTab(named.cookieStoreId);
    await openNotes(other);
    assert.equal(await text(), '');
    await choose(sharedKey);
    assert.equal(await text(), 'Shared research note');
    await choose('tab:' + other.id);
    await edit('Another tab');
    await save();
    await closePopup();
    console.log('[5/12] Two tabs in one container share only the container note');

    const clone = await extension('browser.tabs.duplicate(args[0],{active:true})',research.id);
    await openNotes(clone);
    assert.notEqual(await tabKey(clone.id), researchKey);
    assert.equal(await text(), '');
    await closePopup();
    console.log('[6/12] Duplicated tabs do not inherit another tab’s note');

    await extension('browser.tabs.remove(args[0])',research.id);
    await selectTab(regular.id);
    await openNotes(regular);
    await choose('saved:' + researchKey);
    assert.equal(await text(), 'Research tab only');
    await edit('Edited after closing');
    await save();
    await closePopup();
    await openNotes(regular);
    await choose('saved:' + researchKey);
    assert.equal(await text(), 'Edited after closing');
    await click('notes-delete');
    assert.ok((await records())[researchKey]);
    await click('notes-delete');
    await waitFor('el("notes-status").textContent==="Note deleted"', 'delete');
    assert.equal((await records())[researchKey], undefined);
    assert.equal((await records())[sharedKey].text, 'Shared research note');
    assert.equal((await records())[regularKey].text, 'Regular tab only');
    await closePopup();
    console.log('[7/12] Closed-tab recovery, editing and confirmed deletion');

    await openPopup(regular);
    await click('tutorial-open');
    for (let n = 1; n <= 4; n++) {
      assert.match(await popup('return el("tutorial-progress").textContent'), new RegExp(n + ' of 4'));
      await click('tutorial-next');
    }
    assert.equal(await popup('return el("tutorial-dialog").open'), false);
    await closePopup();
    console.log('[8/12] Optional tutorial opens and finishes in the toolbar');

    const duplicate = await extension('browser.tabs.duplicate(args[0],{active:true})',regular.id);
    await extension('browser.tabs.remove(args[0])', regular.id);
    await openNotes(duplicate);
    assert.equal(await text(), '', 'closing the source before opening Notes must not transfer its note');
    assert.notEqual(await tabKey(duplicate.id), regularKey);
    await choose('saved:' + regularKey);
    assert.equal(await text(), 'Regular tab only');
    await closePopup();
    console.log('[9/12] Original closed immediately after duplication');

    const restored = await extension('browser.sessions.restore()');
    await openNotes(restored.tab);
    assert.equal(await tabKey(restored.tab.id), regularKey);
    assert.equal(await text(), 'Regular tab only');
    await closePopup();
    console.log('[10/12] Restored Firefox tab retains its saved note');

    const blank = await extension('browser.tabs.create({active:true,url:"about:blank"})');
    await openPopup(blank);
    await click('notes-open');
    await waitFor('el("notes-dialog").open', 'blank tab');
    assert.equal(await target(), '');
    assert.equal(await popup('return el("notes-text").disabled && el("notes-save").disabled'), true);
    await closePopup();
    console.log('[11/12] A blank page cannot save into an unrelated tab or container');
    await selectTab(restored.tab.id);
    await openNotes(restored.tab);
    await edit('Draft before navigating');
    await extension('browser.tabs.update(args[0], {url:args[1]})', restored.tab.id, fixtureUrl + 'next');
    await driver.wait(async () => await extension('(await browser.tabs.get(args[0])).url', restored.tab.id) === fixtureUrl + 'next');
    if (await target()) {
      await click('notes-save');
      await waitFor('!el("notes-text").disabled', 'save after navigation');
      assert.match(await status(), /tab changed/);
      await closePopup();
    }
    assert.equal((await records())[regularKey].text, 'Regular tab only');
    await openNotes(restored.tab);
    assert.equal(await text(), 'Draft before navigating');
    assert.match(await popup('return el("notes-context").textContent'), /moved/);
    await save();
    assert.equal((await records())[regularKey].url, fixtureUrl + 'next');
    await closePopup();
    console.log('[12/12] Navigation preserves the draft and requires a fresh destination check');
  } finally { await driver.quit(); server.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
