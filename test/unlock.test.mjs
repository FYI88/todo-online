import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";

const html = fs.readFileSync(new URL("../index.html", import.meta.url), "utf8");
function unlockHarness({ cached = null, responses = [null] } = {}) {
  let reads = 0;
  const ctx = vm.createContext({
    normCode: s => s, setLockBusy() {}, lockMsg: text => { ctx.message = text; },
    deriveKeys: async code => ({ code, room: "room", key: "key" }),
    readCache: () => cached, fetchBlob: async () => responses[Math.min(reads++, responses.length - 1)],
    decryptState: async (key, blob) => JSON.parse(blob), normState: s => ({ me: [], them: [], ...s }),
    mergeState: (a, b) => b, pendingNewCode: null, databaseRecovery: false, state: { me: [], them: [] },
    sessionStorage: { setItem() {} }, SS_CODE: "code", timersShownOn: () => true,
    live: () => [], isOver: () => false, alerted: new Set(),
    $: () => ({ classList: { add() {}, remove() {} }, focus() {} }),
    render() {}, startPolling() {}, pull() {}, saveCache() {}, renewDay() {},
    encryptState: async (key, state) => JSON.stringify(state),
    pushBlob: async (room, blob) => { ctx.saved = JSON.parse(blob); },
    setTimeout: fn => { fn(); }, window: { innerWidth: 320 }
  });
  vm.runInContext(html.slice(html.indexOf("async function fetchBlobRetry("), html.indexOf("async function pushBlob(")) +
    html.slice(html.indexOf("async function unlock("), html.indexOf("function lockNow(")), ctx);
  return ctx;
}

test("unlock retries a temporarily missing room before declaring it absent", async () => {
  const saved = JSON.stringify({ me: [{ text: "saved task" }], them: [] });
  const ctx = unlockHarness({ responses: [null, saved] });
  await ctx.unlock("test-code-123");
  assert.equal(ctx.state.me[0]?.text, "saved task", ctx.message);
});

test("unlock restores cache when storage returns no room", async () => {
  const ctx = unlockHarness({ cached: JSON.stringify({ me: [{ text: "cached task" }], them: [] }) });
  await ctx.unlock("test-code-123");
  assert.equal(ctx.state.me[0]?.text, "cached task", ctx.message);
});

test("creating a new empty list persists it for other devices", async () => {
  const ctx = unlockHarness();
  await ctx.unlock("test-code-123");
  assert.equal(ctx.saved, undefined);
  await ctx.unlock("test-code-123");
  assert.equal(ctx.saved.me.length, 0);
  assert.equal(ctx.session.code, "test-code-123");
});

test("a new code never inherits tasks from the previous session", async () => {
  const ctx = unlockHarness();
  ctx.state = { me: [{ text: "previous session" }], them: [] };
  await ctx.unlock("test-code-123");
  await ctx.unlock("test-code-123");
  assert.equal(ctx.saved.me.length, 0);
});

const apiSource = fs.readFileSync(new URL("../api/state.js", import.meta.url), "utf8");
async function readRoom({ fail = false } = {}) {
  const cursors = [];
  const ctx = vm.createContext({
    process: { env: { BLOB_READ_WRITE_TOKEN: "test-only" } }, URL,
    blobSdk: { list: async options => {
      cursors.push(options.cursor);
      return options.cursor ? { blobs: [{ url: "new", uploadedAt: "2026-02-01" }], hasMore: false }
        : { blobs: [{ url: "old", uploadedAt: "2026-01-01" }], hasMore: true, cursor: "page2" };
    } },
    fetch: async url => ({ ok: !fail, status: fail ? 503 : 200, text: async () => url })
  });
  vm.runInContext(apiSource.replaceAll('await import("@vercel/blob")', 'blobSdk').replace("export default async function handler", "async function handler"), ctx);
  let status, data;
  await ctx.handler({ method: "GET", url: "/api/state?room=" + "a".repeat(32) }, {
    set statusCode(value) { status = value; }, setHeader() {}, end(body) { data = JSON.parse(body); }
  });
  return { status, data, cursors };
}
test("storage reads the newest room version across all pages", async () => {
  const result = await readRoom();
  assert.equal(result.data.blob, "new");
  assert.equal(result.cursors.length, 2);
});
test("storage fetch failure is an error, never a missing room", async () => {
  const result = await readRoom({ fail: true });
  assert.equal(result.status, 502);
  assert.equal(result.data.error, "store-unreachable");
});
