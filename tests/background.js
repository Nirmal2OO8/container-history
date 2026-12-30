/** Run with node --test tests/background.js to exercise history and note storage. */
const assert = require('node:assert/strict');
const test = require('node:test');
const fixture = require('./fixture.cjs');

const resolve = (send, tabId) => send({ type: 'resolve_note_tab', tabId });
const save = (send, target, text, base = null, remove = false) =>
  send({ type: 'save_note', target, base, text, remove, editor: 'popup' });

test('immediate read and reopen include pending loads and URL-only changes', async () => {
  const { api, tabs, send, regular, url, work, opened } = fixture();
  const visit = api.tabs.onUpdated.emit;
  await visit(2, { status: 'complete' }, tabs[1]);
  const rows = await send({ type: 'get_history_with_containers' });
  assert.equal(rows[0].container.cookieStoreId, regular);
  assert.equal(rows[2].container, null);
  await visit(1, { url: url + '#section' }, tabs[0]);
  await send({ type: 'open_in_container', url });
  assert.equal(opened[0].cookieStoreId, work);
  await send({ type: 'open_in_container', url: url + '?a=2' });
  assert.equal(opened[1].cookieStoreId, undefined);
});

test('manual choices survive concurrent writes and visits, forgetting wins over a pending visit', async () => {
  const { api, tabs, state, send, url, work } = fixture();
  await Promise.all([url, url + '?x'].map(url => send({ type: 'set_container', url, cookieStoreId: work })));
  await api.tabs.onUpdated.emit(2, { status: 'complete' }, tabs[1]);
  await api.tabs.onUpdated.emit(3, { status: 'complete' }, tabs[2]);
  await new Promise(resolve => setTimeout(resolve, 560));
  assert.equal(Object.keys(state.urlMap).length, 3);
  assert.equal(state.urlMap[url].cookieStoreId, work);
  await api.tabs.onUpdated.emit(2, { status: 'complete' }, tabs[1]);
  await send({ type: 'forget_container', url });
  await send({ type: 'get_history_with_containers' });
  assert.equal(state.urlMap[url], undefined);
});

test('history removal clears both pending and persisted associations, preserving notes', async () => {
  const { api, tabs, state, send, url, work } = fixture();
  await send({ type: 'set_container', url, cookieStoreId: work });
  await save(send, await resolve(send, 2), 'keep');
  await send({ type: 'delete_history_item', url });
  assert.equal(state.urlMap[url], undefined);
  await api.tabs.onUpdated.emit(3, { status: 'complete' }, tabs[2]);
  await api.history.onVisitRemoved.emit({ allHistory: true, urls: [] });
  await send({ type: 'get_history_with_containers' });
  assert.deepEqual(state.urlMap, {});
  assert.equal(Object.values(state.notes)[0].text, 'keep');
});

test('history errors propagate, missing containers never fall back silently', async () => {
  const { api, identities, send, url, work, opened } = fixture();
  await send({ type: 'set_container', url, cookieStoreId: work });
  identities.pop();
  await api.contextualIdentities.onRemoved.emit();
  await assert.rejects(send({ type: 'open_in_container', url }), /no longer available/);
  assert.equal(opened.length, 0);
  api.history.search = async () => { throw new Error('history unavailable'); };
  await assert.rejects(send({ type: 'get_history_with_containers' }), /history unavailable/);
});

test('private tabs, internal pages and content scripts cannot edit popup notes', async () => {
  const { api, tabs, send, state } = fixture();
  tabs[0].url = 'about:config';
  for (const tab of [tabs[0], tabs[3]]) {
    await api.tabs.onUpdated.emit(tab.id, { status: 'complete' }, tab);
    await assert.rejects(resolve(send, tab.id), /non-private/);
  }
  await send({ type: 'get_history_with_containers' });
  assert.equal(state.urlMap, undefined);
  const catalog = await send({ type: 'note_catalog' });
  assert.deepEqual(catalog.tabs.map(entry => entry.id), [2, 3]);
  await assert.rejects(send({ type: 'save_note' }, { tab: tabs[2], url: tabs[2].url }), /Invalid extension/);
  await assert.rejects(send({ type: 'note_catalog' }, { tab: tabs[2] }), /Invalid extension/);
});

test('concurrent creation, duplicate sessions, and same-URL tabs keep separate identities', async () => {
  const { send, state, sessions } = fixture();
  const [a, b] = await Promise.all([resolve(send, 2), resolve(send, 2)]);
  assert.equal(a.key, b.key);
  sessions.set(1, sessions.get(2));
  const other = await resolve(send, 1);
  assert.notEqual(a.key, other.key);
  await Promise.all([save(send, a, '  preserve\n'), save(send, other, 'other')]);
  assert.equal(state.notes[a.key].text, '  preserve\n');
  assert.equal(state.notes[other.key].text, 'other');
  await assert.rejects(save(send, a, '  ', state.notes[a.key].updatedAt), /Delete/);
  assert.equal(state.notes[a.key].text, '  preserve\n');
});

test('a regular tab is never a new shared note, legacy Default is still accessible', async () => {
  const { send, state, regular, work } = fixture();
  const target = { key: 'container:' + regular, kind: 'container', containerId: regular };
  await assert.rejects(save(send, target, 'forbidden'), /destination/);
  state.notes = { [target.key]: { ...target, text: 'old', updatedAt: 123 } };
  await save(send, { ...target, archived: true }, 'edited', 123);
  assert.equal(state.notes[target.key].text, 'edited');
  const named = { ...target, key: 'container:' + work, containerId: work };
  await save(send, named, 'shared');
  assert.equal(state.notes[named.key].title, 'Research');
});

test('a failed write or a changed tab preserves the draft and allows retry', async () => {
  const { api, send, tabs, state, url } = fixture();
  const target = await resolve(send, 2);
  await send({ type: 'note_draft', target, text: 'draft', editor: 'popup', base: null });
  tabs[1].url += '?other';
  await assert.rejects(save(send, target, 'draft'), /tab changed/);
  tabs[1].url = url;
  const set = api.storage.local.set;
  api.storage.local.set = async () => { throw new Error('quota'); };
  await assert.rejects(save(send, target, 'draft'), /quota/);
  assert.equal(state.notes, undefined);
  assert.equal((await send({ type: 'note_catalog' })).drafts[target.key].text, 'draft');
  api.storage.local.set = set;
  await save(send, target, 'draft');
  assert.deepEqual((await send({ type: 'note_catalog' })).drafts, {});
});

test('reminders append atomically and stale editors cannot overwrite or delete newer text', async () => {
  const { api, send, tabs, state } = fixture();
  const sender = { tab: tabs[2] };
  const append = text => send({ type: 'save_tab_reminder_note', text }, sender);
  await assert.rejects(append('disabled'), /turned off/);
  await api.storage.local.set({ remindersEnabled: true });
  await Promise.all([append('first'), append('second')]);
  const target = await resolve(send, 3);
  assert.equal(state.notes[target.key].text, 'first\n\nsecond');
  const base = state.notes[target.key].updatedAt;
  await append('third');
  for (const remove of [false, true]) assert.ok((await save(send, target, 'old', base, remove)).conflict);
  assert.equal(state.notes[target.key].text, 'first\n\nsecond\n\nthird');
  await save(send, target, '', state.notes[target.key].updatedAt, true);
  assert.deepEqual(state.notes, {});
});

test('deferred reminders recheck activation, URL, close and setting', async () => {
  const { api, tabs, injections } = fixture();
  const tab = tabs[2];
  const load = () => api.tabs.onUpdated.emit(tab.id, { status: 'complete' }, tab);
  const activate = () => { tab.active = true; return api.tabs.onActivated.emit({ tabId: tab.id }); };
  await api.storage.local.set({ remindersEnabled: true });
  await load();
  assert.equal(injections.length, 0);
  await activate();
  await activate();
  assert.deepEqual(injections, [3]);
  await load();
  assert.deepEqual(injections, [3, 3]);
  for (const reason of ['close', 'off', 'navigate']) {
    tab.active = false;
    await api.storage.local.set({ remindersEnabled: true });
    await load();
    if (reason === 'close') await api.tabs.onRemoved.emit(3);
    if (reason === 'off') await api.storage.local.set({ remindersEnabled: false });
    if (reason === 'navigate') tab.url = 'https://example.com/';
    await activate();
    assert.equal(injections.length, 2, reason);
  }
});

test('failed history batches retry without resurrecting forgotten or newer visits', async () => {
  const errors = [];
  const { api, tabs, send, state, work, url } = fixture({ error: (...args) => errors.push(args) });
  const set = api.storage.local.set;
  api.storage.local.set = fields => {
    if ('urlMap' in fields) return Promise.reject(new Error('disk full'));
    return set(fields);
  };
  await api.tabs.onUpdated.emit(2, { status: 'complete' }, tabs[1]);
  await api.tabs.onUpdated.emit(3, { status: 'complete' }, tabs[2]);
  const old = 'https://example.com/old';
  await api.tabs.onUpdated.emit(2, { url: old }, tabs[1]);
  await assert.rejects(send({ type: 'get_history_with_containers' }), /Retry/);
  assert.match(state.lastRecordingError, /disk full/);
  assert.equal(errors.length, 1);
  api.storage.local.set = set;
  await api.tabs.onUpdated.emit(1, { status: 'complete' }, tabs[0]);
  await send({ type: 'forget_container', url: old });
  await send({ type: 'get_history_with_containers' });
  assert.equal(state.urlMap[url].cookieStoreId, work);
  assert.equal(state.urlMap[tabs[2].url].cookieStoreId, work);
  assert.equal(state.urlMap[old], undefined);
  assert.equal(state.lastRecordingError, null);
});

test('recorded tab notes can be edited and explicitly deleted after closing the tab', async () => {
  const { api, tabs, send, state } = fixture();
  const target = await resolve(send, 2);
  await save(send, target, 'first');
  const previous = state.notes[target.key];
  tabs.splice(1, 1);
  await api.tabs.onRemoved.emit(2);
  const archived = { kind: 'tab', key: target.key, archived: true };
  await save(send, archived, 'second', previous.updatedAt);
  const next = state.notes[target.key];
  assert.equal(next.url, previous.url);
  assert.equal(next.text, 'second');
  await save(send, archived, '', next.updatedAt, true);
  assert.deepEqual(state.notes, {});
});

test('duplicating and immediately closing the source preserves the original for session restore', async () => {
  const { api, send, tabs, sessions } = fixture();
  const original = await resolve(send, 2);
  const copy = { ...tabs[1], id: 5, openerTabId: 2 };
  tabs.push(copy);
  await api.tabs.onCreated.emit(copy);
  sessions.set(5, sessions.get(2));
  await api.tabs.onRemoved.emit(2);
  await api.tabs.onUpdated.emit(5, { status: 'complete' }, copy);
  assert.notEqual((await resolve(send, 5)).key, original.key);
  const restored = { ...tabs[1], id: 6 };
  tabs.push(restored);
  sessions.set(6, sessions.get(2));
  await api.tabs.onCreated.emit(restored);
  assert.equal((await resolve(send, 6)).key, original.key);
});
