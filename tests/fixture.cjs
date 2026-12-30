/** Run the shipped background script against isolated Firefox events and storage. */
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const crypto = require('node:crypto');

function event() {
  const listeners = new Set();
  return {
    addListener: listener => listeners.add(listener),
    removeListener: listener => listeners.delete(listener),
    emit: (...args) => Promise.all(Array.from(listeners, listener => listener(...args))),
  };
}

function fixture(logger = console) {
  const regular = 'firefox-default';
  const work = 'firefox-container-1';
  const identities = [{ cookieStoreId: work, name: 'Research', color: 'blue', colorCode: '#37adff',
    iconUrl: 'resource://usercontext-content/fingerprint.svg' }];
  const url = 'https://example.com/one';
  const tabs = [
    { id: 1, index: 0, windowId: 2, cookieStoreId: work, active: true, url, title: 'Other window' },
    { id: 2, index: 0, windowId: 1, cookieStoreId: regular, active: true, url, title: 'Current page' },
    { id: 3, index: 1, windowId: 1, cookieStoreId: work, active: false, url: 'https://claude.ai/chat/a', title: 'Claude work' },
    { id: 4, index: 0, windowId: 3, cookieStoreId: 'firefox-private', active: true, incognito: true, url, title: 'Private' },
  ];
  const history = [url, tabs[2].url, 'https://example.com/old'].map((url, i) => ({
    id: String(i), url, title: ['Current page', 'Claude work', 'Old page'][i], lastVisitTime: Date.now(), visitCount: 1,
  }));
  const state = {};
  const sessions = new Map();
  const injections = [];
  const opened = [];
  const popup = { url: 'moz-extension://test/popup.html' };
  const api = {
    storage: {
      onChanged: event(),
      local: {
        async get(keys) {
          await new Promise(resolve => setImmediate(resolve));
          return structuredClone(Object.fromEntries([].concat(keys).map(key => [key, state[key]])));
        },
        async set(fields) {
          await new Promise(resolve => setImmediate(resolve));
          const changes = Object.fromEntries(Object.entries(fields).map(([key, newValue]) =>
            [key, { oldValue: state[key], newValue }]));
          Object.assign(state, structuredClone(fields));
          await api.storage.onChanged.emit(changes, 'local');
        },
      },
    },
    contextualIdentities: { query: async () => identities, onCreated: event(), onUpdated: event(), onRemoved: event() },
    permissions: { request: async () => true },
    tabs: {
      onCreated: event(), onUpdated: event(), onActivated: event(), onRemoved: event(),
      query: async query => tabs.filter(tab => (!query.active || tab.active) && (!query.currentWindow || tab.windowId === 1)),
      get: async id => {
        const tab = tabs.find(tab => tab.id === id);
        if (!tab) throw new Error('Tab closed');
        return structuredClone(tab);
      },
      create: async props => { opened.push(props); return { ...props, id: 10 }; },
      executeScript: async id => { injections.push(id); },
    },
    runtime: { onInstalled: event(), onMessage: event(), getURL: file => `moz-extension://test/${file}`,
      getManifest: () => ({ version: '1.1.0' }), sendMessage: msg => send(msg) },
    contextMenus: { removeAll: async () => {}, create: () => {}, onClicked: event() },
    history: {
      onVisitRemoved: event(),
      search: async ({ text }) => history.filter(item => `${item.title} ${item.url}`.toLowerCase().includes(text.toLowerCase())),
      deleteUrl: async ({ url }) => api.history.onVisitRemoved.emit({ allHistory: false, urls: [url] }),
    },
    sessions: {
      getTabValue: async id => sessions.get(id),
      setTabValue: async (id, name, value) => { sessions.set(id, value); },
    },
  };
  async function send(msg, sender = popup) {
    const [reply] = await api.runtime.onMessage.emit(structuredClone(msg), structuredClone(sender));
    return structuredClone(reply);
  }
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../background.js'), 'utf8'),
    { browser: api, URL, setTimeout, clearTimeout, console: logger, crypto });
  return { api, tabs, state, history, identities, sessions, injections, opened, send, regular, work, url };
}
module.exports = fixture;
