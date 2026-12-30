const assert = require('node:assert/strict');
const test = require('node:test');
const fixture = require('./fixture.cjs');

test('export round-trips through import on a fresh profile', async () => {
  const { send, url, work } = fixture();
  await send({ type: 'set_container', url, cookieStoreId: work });
  const resolved = await send({ type: 'resolve_note_tab', tabId: 2 });
  await send({ type: 'save_note', target: resolved, base: null, text: 'hello', remove: false, editor: 'popup' });

  const exported = await send({ type: 'export_history' });
  assert.equal(exported.schema, 1);
  assert.ok(exported.urlMap[url]);
  assert.equal(Object.keys(exported.notes).length, 1);

  const fresh = fixture();
  const result = await fresh.send({ type: 'import_history', payload: exported });
  assert.equal(result.urls.added, 1);
  assert.equal(result.notes.added, 1);
  assert.equal(fresh.state.urlMap[url].cookieStoreId, work);
  assert.equal(Object.values(fresh.state.notes)[0].text, 'hello');
});

test('import never overwrites a manual record with an older passive one, newer wins otherwise', async () => {
  const { send, state, url, work, regular } = fixture();
  await send({ type: 'set_container', url, cookieStoreId: work });
  const manualRecord = state.urlMap[url];

  const stalePayload = { schema: 1, urlMap: { [url]: { cookieStoreId: regular, containerName: 'Default', visitedAt: manualRecord.visitedAt - 1000 } }, notes: {} };
  let result = await send({ type: 'import_history', payload: stalePayload });
  assert.equal(result.urls.skipped, 1);
  assert.equal(state.urlMap[url].cookieStoreId, work);

  const newerManualPayload = { schema: 1, urlMap: { [url]: { cookieStoreId: regular, containerName: 'Default', visitedAt: manualRecord.visitedAt + 1000, manual: true } }, notes: {} };
  result = await send({ type: 'import_history', payload: newerManualPayload });
  assert.equal(result.urls.updated, 1);
  assert.equal(state.urlMap[url].cookieStoreId, regular);
});

test('import rejects malformed or future-schema payloads, and skips malformed entries within a valid one', async () => {
  const { send } = fixture();
  await assert.rejects(send({ type: 'import_history', payload: { schema: 99, urlMap: {}, notes: {} } }), /newer version/);
  await assert.rejects(send({ type: 'import_history', payload: null }), /not a Container History export/);
  await assert.rejects(send({ type: 'import_history', payload: { schema: 1, urlMap: 'nope', notes: {} } }), /not a Container History export/);

  const { send: send2, state } = fixture();
  const result = await send2({ type: 'import_history', payload: { schema: 1, urlMap: { 'https://x.example/': { cookieStoreId: 'c1' } }, notes: { 'bad-key': { text: 'x' } } } });
  assert.equal(result.urls.skipped, 1);
  assert.equal(result.notes.skipped, 1);
  assert.deepEqual(state.urlMap, {});
});
