import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate as flush } from 'node:timers/promises';
import { compile } from './ets.mjs';

globalThis.Trace = () => {};
globalThis.ObservedV2 = target => target;
test.after(() => { delete globalThis.Trace; delete globalThis.ObservedV2; });

const directory = '/sandbox/files';
const draft = Object.freeze({ revision: 7, proxies: 48, groups: 30, rules: 0, previous: false,
  selected: 3, ids: [3] });
const loadStore = compile('profile/ProfileStore');
const loadInventory = compile('profile/ProxyInventory');
const loadLibrary = compile('pages/ProfileLibrary');
const loadBrowser = compile('pages/ProxyBrowser');
const store = {}, inventory = {}, pages = {}, page = {};
loadStore(store, () => ({ default: { profile: async () => '' } }));
loadInventory(inventory, key => key === './ProfileStore' ? store : { default: { profile: async () => '' } });
loadLibrary(pages, () => store);
loadBrowser(page, key => key === '../profile/ProxyInventory' ? inventory : pages);
const { Nodes, Groups, Members } = inventory.InventorySection;

function setup(initial = draft) {
  const calls = [], reads = [];
  inventory.readInventory = (...args) => {
    calls.push(args);
    const read = Promise.withResolvers();
    reads.push(read);
    return read.promise;
  };
  const library = new pages.ProfileLibrary(directory);
  library.draft = initial;
  return { library, calls, reads, newBrowser: () => new page.ProxyBrowser() };
}

function assertRead(call, section, offset, detail, snapshot = draft) {
  assert.equal(call.length, 5);
  assert.equal(call[0], directory);
  assert.equal(call[1], snapshot);
  assert.deepEqual(call.slice(2), [section, offset, detail]);
  assert.equal(call[4], detail);
}

test('single flight coalesces 20 switches into the latest detail and page', async () => {
  assert.deepEqual(inventory.InventorySection, { Nodes: 'nodes', Groups: 'groups', Members: 'members' });
  const { library, calls, reads, newBrowser } = setup();
  const browser = newBrowser();
  const running = browser.show(library, Nodes, 0);
  assertRead(calls[0], Nodes, 0);
  let detail;
  for (let i = 0; i < 20; i++) {
    const section = i === 19 ? Members : i % 2 ? Nodes : Groups;
    detail = section === Members ? { id: i + 1, count: i + 20 } : undefined;
    browser.show(library, section, i === 19 ? 24 : (i % 3) * 12, detail);
  }
  assert.equal(browser.loading, true);
  assert.equal(browser.detail, detail);
  assert.deepEqual([browser.section, browser.offset], [Members, 24]);
  assert.equal(calls.length, 1);
  reads[0].resolve([{ kind: 'ss', members: -1 }]);
  await flush();
  assert.equal(calls.length, 2);
  assertRead(calls[1], Members, 24, detail);
  assert.deepEqual(browser.rows, []);
  const rows = [{ kind: 'select', members: 12 }];
  reads[1].resolve(rows);
  await running;
  assert.equal(browser.rows, rows);
  assert.equal(browser.loading, false);
  assert.equal(calls.length, 2);
});

test('detail-to-group, stale failure, close and a new instance compose safely', async () => {
  const { library, calls, reads, newBrowser } = setup();
  const browser = newBrowser();
  const detail = { id: 8, count: 44 };
  const running = browser.show(library, Members, 0, detail);
  assertRead(calls[0], Members, 0, detail);
  browser.show(library, Groups, 12);
  assert.deepEqual([browser.section, browser.offset, browser.detail], [Groups, 12, undefined]);
  reads[0].reject(new Error('corrupt'));
  await flush();
  assert.equal(calls.length, 2);
  assertRead(calls[1], Groups, 12, undefined);
  assert.deepEqual([library.error, library.draft], ['', draft]);
  browser.close();
  await browser.show(library, Nodes, 0);
  reads[1].reject(new Error('storage'));
  await running;
  assert.deepEqual([browser.rows, browser.loading], [[], false]);
  assert.deepEqual([library.error, library.draft], ['', draft]);
  assert.equal(calls.length, 2);
  const next = newBrowser();
  const reopened = next.show(library, Nodes, 0);
  assertRead(calls[2], Nodes, 0);
  const rows = [{ kind: 'ss', members: -1 }];
  reads[2].resolve(rows);
  await reopened;
  assert.equal(next.rows, rows);
  const failed = next.show(library, Groups, 12);
  reads[3].reject(new Error('corrupt'));
  await failed;
  assert.deepEqual([library.error, library.draft], ['corrupt', undefined]);
  assert.deepEqual([next.rows, next.loading], [[], false]);
});

test('pending and replaced snapshots suppress stale replies and allow a fresh read', async () => {
  const { library, calls, reads, newBrowser } = setup();
  const browser = newBrowser();
  library.pending = true;
  await browser.show(library, Members, 12, { id: 1, count: 5 });
  assert.deepEqual([calls.length, browser.loading], [0, false]);
  library.pending = false;
  let running = browser.show(library, Nodes, 0);
  library.pending = true;
  reads[0].resolve([{ kind: 'ss', members: -1 }]);
  await running;
  assert.deepEqual([browser.rows, browser.loading], [[], false]);
  assert.deepEqual([library.error, library.draft], ['', draft]);
  library.pending = false;
  running = browser.show(library, Groups, 12);
  const replacement = { ...draft, revision: 8 };
  library.draft = replacement;
  reads[1].reject(new Error('storage'));
  await running;
  assert.deepEqual([library.error, library.draft], ['', replacement]);
  assert.deepEqual([browser.rows, browser.loading], [[], false]);
  const detail = { id: 5, count: 9 };
  const fresh = browser.show(library, Members, 0, detail);
  assertRead(calls[2], Members, 0, detail, replacement);
  const rows = [{ kind: 'smart', members: 5 }];
  reads[2].resolve(rows);
  await fresh;
  assert.equal(browser.rows, rows);
  assert.equal(browser.loading, false);
});