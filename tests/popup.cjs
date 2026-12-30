/** Exercise popup events with the real background protocol, using an in-memory DOM. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const crypto = require('node:crypto');
const fixture = require('./fixture.cjs');

const source = name => fs.readFileSync(path.join(__dirname, '..', name), 'utf8');
class Element {
  constructor(tag) {
    this.tag = tag;
    this.value = '';
    this.children = [];
    this.style = { setProperty() {} };
    this.classList = { add() {}, remove() {} };
    this.dataset = {};
    this.listeners = {};
    this.textContent = '';
  }
  setAttribute(name, value) { this[name] = value; }
  addEventListener(type, fn) { this.listeners[type] = fn; }
  removeEventListener(type) { delete this.listeners[type]; }
  emit(type, fields) { return this.listeners[type]?.({ target: this, stopPropagation() {}, preventDefault() {}, ...fields }); }
  focus() {}
  append(...elements) { this.children.push(...elements); }
  appendChild(element) { this.append(element); }
  prepend(element) { this.children.unshift(element); }
  replaceChildren(...elements) { this.children = elements; }
  get options() { return this.children.flatMap(child => child.tag === 'optgroup' ? child.children : [child]); }
  showModal() { this.open = true; }
  close() { this.open = false; this.emit('close'); }
}
function documentFixture() {
  const elements = new Map();
  for (const [, tag, id] of source('popup.html').matchAll(/<(\w+) [^>]*?\bid="([^"]+)"/g)) {
    assert.ok(!elements.has(id), 'duplicate ID ' + id);
    elements.set(id, new Element(tag));
  }
  const doc = new Element('document');
  doc.getElementById = id => {
    assert.ok(elements.has(id), 'missing ' + id);
    return elements.get(id);
  };
  doc.createElement = tag => new Element(tag);
  doc.createElementNS = (_, tag) => new Element(tag);
  doc.createDocumentFragment = () => new Element('fragment');
  doc.createTextNode = text => ({ textContent: text });
  for (const id of ['date-filter', 'notes-filter', 'site-filter']) doc.getElementById(id).value = 'all';
  return doc;
}

function popup(f = fixture()) {
  const document = documentFixture();
  const context = vm.createContext({ browser: f.api, document, URL, crypto, console, setTimeout, clearTimeout,
    Option: class extends Element {
      constructor(label, value) { super('option'); this.textContent = label; this.value = value; }
    },
  });
  const run = script => vm.runInContext(script, context);
  run(source('popup.js'));
  run('initNotes(); initTutorial()');
  const get = document.getElementById;
  const note = name => get('notes-' + name);
  const edit = text => { note('text').value = text; note('text').emit('input'); };
  const select = value => {
    assert.ok(note('target').options.some(option => option.value === value), 'missing option ' + value);
    note('target').value = value;
    return note('target').emit('change');
  };
  return { ...f, get, note, edit, select, run, open: () => note('open').emit('click'), close: () => note('close').emit('click') };
}

test('regular active tab wins over the first container and the other active window', async () => {
  const { open, note, edit, state, regular, close, sessions, select } = popup();
  await open();
  assert.equal(note('target').value, 'tab:2');
  assert.deepEqual(note('target').options.map(o => o.value), ['tab:2', 'tab:1', 'tab:3']);
  assert.match(note('context').textContent, /Only this tab/);
  edit('keep for this tab');
  const saving = note('save').emit('click');
  assert.equal(note('target').disabled, true);
  assert.equal(note('text').disabled, true);
  await saving;
  assert.equal(note('status').textContent, 'Saved');
  const saved = state.notes['tab:' + sessions.get(2)];
  assert.equal(saved.containerId, regular);
  assert.equal(saved.kind, 'tab');
  close();
  await open();
  assert.equal(note('target').options.length, 3, 'no duplicate saved tab');
  assert.equal(note('text').value, 'keep for this tab');
  await select('tab:1');
  assert.equal(note('text').value, '');
});

test('named container is explicit, never chosen automatically, and row actions open the correct note', async () => {
  const { open, close, note, tabs, select, work, edit, run } = popup();
  tabs[1].active = false;
  tabs[2].active = true;
  await open();
  assert.equal(note('target').value, 'tab:3');
  await select('container:' + work);
  assert.match(note('context').textContent, /Shared by all pages in Research/);
  edit('shared');
  await note('save').emit('click');
  close();
  tabs[1].active = true;
  tabs[2].active = false;
  await run('openNotes("container:firefox-container-1")');
  assert.equal(note('text').value, 'shared');
});

test('unsupported and private pages do not silently select a different destination', async () => {
  const { open, close, note, tabs, get } = popup();
  tabs[1].url = 'about:newtab';
  await open();
  assert.equal(note('target').value, '');
  assert.equal(note('text').disabled, true);
  assert.equal(note('save').disabled, true);
  close();
  tabs[1].incognito = true;
  await open();
  assert.ok(!note('dialog').open);
  assert.match(get('notice').textContent, /private/);
});

test('unsaved edits survive target changes, popup destruction and a tab closing', async () => {
  const f = fixture();
  const p = popup(f);
  await p.open();
  p.edit('recover this');
  await p.select('tab:1');
  assert.equal(p.note('text').value, '');
  await p.select('tab:2');
  assert.equal(p.note('text').value, 'recover this');
  assert.equal(f.state.notes, undefined);
  const second = popup(f);
  await second.open();
  assert.equal(second.note('text').value, 'recover this');
  second.close();
  f.tabs.splice(1, 1);
  await f.api.tabs.onRemoved.emit(2);
  await second.open();
  const key = 'tab:' + f.sessions.get(2);
  await second.select('saved:' + key);
  assert.equal(second.note('text').value, 'recover this');
  await second.note('save').emit('click');
  assert.equal(f.state.notes[key].text, 'recover this');
});

test('empty save never deletes, discard and delete each take confirmation', async () => {
  const { open, note, edit, state } = popup();
  await open();
  edit('saved');
  await note('save').emit('click');
  edit('');
  assert.ok(note('save').disabled);
  assert.ok(note('delete').hidden);
  await note('discard').emit('click');
  assert.equal(note('text').value, '');
  await note('discard').emit('click');
  assert.equal(note('text').value, 'saved');
  await note('delete').emit('click');
  assert.equal(Object.keys(state.notes).length, 1);
  await note('delete').emit('click');
  assert.equal(note('text').value, '');
  assert.deepEqual(state.notes, {});
});

test('concurrent reminder conflicts retain both versions until review', async () => {
  const { api, tabs, send, open, select, edit, note, state } = popup();
  await api.storage.local.set({ remindersEnabled: true });
  await open();
  await select('tab:3');
  edit('my edit');
  await send({ type: 'save_tab_reminder_note', text: 'reminder' }, { tab: tabs[2] });
  await note('save').emit('click');
  assert.equal(note('latest').value, 'reminder');
  assert.equal(note('text').value, 'my edit');
  assert.ok(note('save').disabled);
  note('review').emit('click');
  edit('both');
  await note('save').emit('click');
  assert.equal(Object.values(state.notes)[0].text, 'both');
});

test('history only marks named containers, matches notes by URL and store and omits the old filter', async () => {
  const { run, api, tabs, get, note, open, edit, close } = popup();
  await api.tabs.onUpdated.emit(2, { status: 'complete' }, tabs[1]);
  await api.tabs.onUpdated.emit(3, { status: 'complete' }, tabs[2]);
  await run('loadContainers()');
  await run('loadHistory("")');
  const labels = get('filter-panel').children.map(row => row.children[1].textContent);
  assert.deepEqual(labels, ['All history', 'Research', 'No container']);
  assert.equal(run('visibleRows.filter(row => row.children.some(el => el.className?.startsWith("h-row-badge"))).length'), 1);
  await open();
  edit('local');
  await note('save').emit('click');
  close();
  get('notes-filter').value = 'with';
  run('renderList()');
  assert.equal(run('visibleRows.length'), 1);
  await run('visibleRows[0].children.find(el => el.className === "note-link").emit("click")');
  assert.equal(note('text').value, 'local');
  close();
  await api.tabs.onUpdated.emit(1, { status: 'complete' }, tabs[0]);
  await run('loadHistory("")');
  assert.equal(run('visibleRows.length'), 0);
});

test('tutorial starts only on request, moves both ways and closes without changing settings', () => {
  const { get, state } = popup();
  const click = name => get('tutorial-' + name).emit('click');
  assert.ok(!get('tutorial-dialog').open);
  click('open');
  assert.ok(get('tutorial-dialog').open);
  click('next');
  click('back');
  assert.match(get('tutorial-progress').textContent, /1 of 4/);
  for (let i = 0; i < 4; i++) click('next');
  assert.ok(!get('tutorial-dialog').open);
  assert.deepEqual(state, {});
});

function reminderFixture() {
  const f = fixture();
  const document = new Element('document');
  const composer = { getClientRects: () => [1] };
  document.title = 'Chat';
  document.body = new Element('body');
  document.body.innerText = '';
  document.getElementById = id => document.body.children.find(el => el.id === id);
  document.createElement = tag => {
    const node = new Element(tag);
    node.attachShadow = () => node.root = new Element('root');
    node.remove = () => { document.body.children = document.body.children.filter(el => el !== node); };
    return node;
  };
  document.querySelectorAll = selector => selector.startsWith('textarea') ? [composer] : [];
  const context = vm.createContext({ document, browser: f.api, setTimeout, clearTimeout,
    getComputedStyle: () => ({ visibility: 'visible' }),
    MutationObserver: class { observe() {} disconnect() {} },
  });
  const flush = () => new Promise(resolve => setImmediate(resolve));
  async function inject() {
    vm.runInContext(source('reminder.js'), context);
    await flush();
  }
  return { ...f, document, inject };
}

test('reminders wait for visibility and disappear when disabled in another window', async () => {
  const { api, document, inject } = reminderFixture();
  document.hidden = true;
  await api.storage.local.set({ remindersEnabled: true });
  await inject();
  await inject();
  assert.equal(document.body.children.length, 0);
  document.hidden = false;
  document.emit('visibilitychange');
  assert.equal(document.body.children.length, 1);
  await api.storage.local.set({ remindersEnabled: false });
  assert.equal(document.body.children.length, 0);
});

test('disabled reminders and verification pages stay quiet', async () => {
  const { api, document, inject } = reminderFixture();
  await inject();
  assert.equal(document.body.children.length, 0);
  await api.storage.local.set({ remindersEnabled: true });
  document.title = 'Security verification';
  await inject();
  assert.equal(document.body.children.length, 0);
  await api.storage.local.set({ remindersEnabled: false });
});

test('a failed reminder keeps its text and can be saved on retry', async () => {
  const { api, tabs, send, document, inject, state } = reminderFixture();
  await api.storage.local.set({ remindersEnabled: true });
  await inject();
  const card = document.body.children[0].root.children[1];
  const [, field, status, add] = card.children;
  await add.emit('click');
  field.value = 'draft';
  api.runtime.sendMessage = async () => { throw new Error('quota'); };
  await add.emit('click');
  assert.match(status.textContent, /quota/);
  assert.equal(field.value, 'draft');
  assert.equal(field.disabled, false);
  api.runtime.sendMessage = msg => send(msg, { tab: tabs[2] });
  await add.emit('click');
  assert.equal(document.body.children.length, 0);
  assert.equal(Object.values(state.notes)[0].text, 'draft');
});

test('legacy Default and removed-container notes are accessible without leaking onto ordinary rows', async () => {
  const { open, select, note, state, regular, get, run, api, tabs } = popup();
  state.notes = {
    ['container:' + regular]: { kind: 'container', containerId: regular, updatedAt: 123, text: 'legacy' },
    'container:removed': { kind: 'container', containerId: 'removed', updatedAt: 234, text: 'old work' },
  };
  await api.tabs.onUpdated.emit(2, { status: 'complete' }, tabs[1]);
  await run('loadHistory("")');
  await open();
  assert.equal(note('text').value, '');
  await select('saved:container:' + regular);
  assert.equal(note('text').value, 'legacy');
  await select('saved:container:removed');
  assert.equal(note('text').value, 'old work');
  get('notes-filter').value = 'with';
  run('renderList()');
  assert.equal(run('visibleRows.length'), 0);
});

test('regular and unknown rows have no shared note action, a named row does', async () => {
  const { api, tabs, run, get } = popup();
  await api.tabs.onUpdated.emit(2, { status: 'complete' }, tabs[1]);
  await api.tabs.onUpdated.emit(3, { status: 'complete' }, tabs[2]);
  await run('loadContainers()');
  await run('loadHistory("")');
  for (const [index, expected] of [[0, false], [1, true], [2, false]]) {
    get('row-menu').replaceChildren();
    run(`rowMenuState = { item: allItems[${index}] }; renderMenuMain(document.getElementById("row-menu"))`);
    assert.equal(get('row-menu').children.some(row => row.children[0]?.textContent === 'Container notes'), expected);
  }
});

test('Ctrl+Enter sends one save even if the shortcut is repeated during a slow write', async () => {
  const { api, open, note, edit, state } = popup();
  let writes = 0;
  const set = api.storage.local.set;
  api.storage.local.set = fields => { writes++; return set(fields); };
  await open();
  edit('from keyboard');
  for (let i = 0; i < 2; i++) note('text').emit('keydown', { key: 'Enter', ctrlKey: true });
  for (let i = 0; i < 12 && note('text').disabled; i++) await new Promise(resolve => setImmediate(resolve));
  assert.equal(writes, 1);
  assert.equal(Object.values(state.notes)[0].text, 'from keyboard');
  assert.equal(note('text').disabled, false);
});

test('a row with both a tab note and shared note offers the choice before editing', async () => {
  const { api, tabs, state, work, get, run, note } = popup();
  const url = tabs[2].url;
  state.notes = {
    ['container:' + work]: { kind: 'container', containerId: work, updatedAt: 123, text: 'shared' },
    'tab:closed': { kind: 'tab', url, title: 'Closed', containerId: work, updatedAt: 234, text: 'specific' },
  };
  await api.tabs.onUpdated.emit(3, { status: 'complete' }, tabs[2]);
  await run('loadNotes()');
  await run('loadHistory("")');
  run('rowMenuState = { item: allItems[1], view: "notes", x: 0, y: 0 }; positionMenu = () => {}; renderRowMenu()');
  const menu = get('row-menu');
  assert.equal(menu.children.length, 2);
  await menu.children[0].emit('click');
  assert.equal(note('text').value, 'specific');
});
