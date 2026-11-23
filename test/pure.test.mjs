/* Unit tests for the pure model + a syntax check of the inline app script.
   Run: npm test */
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const html = fs.readFileSync(path.join(root, "index.html"), "utf8");

function between(src, start, end) {
  const a = src.indexOf(start);
  const b = src.indexOf(end, a + start.length);
  assert.ok(a !== -1 && b !== -1, "markers " + start + " / " + end + " present");
  return src.slice(a + start.length, b);
}

const pure = between(html, "/*__PURE_START__*/", "/*__PURE_END__*/");
const ctx = vm.createContext({});
vm.runInContext(fs.readFileSync(path.join(root, "daily.js"), "utf8"), ctx);
vm.runInContext(pure, ctx, { filename: "pure-block.js" });

test("inline app script parses", () => {
  const m = html.match(/<script>([\s\S]*?)<\/script>/);
  assert.ok(m, "a <script> block exists");
  assert.doesNotThrow(() => new vm.Script(m[1], { filename: "index.html" }));
});

test("no timer means no timer fields at all", () => {
  const t = ctx.normTask({
    id: "a", text: "no timer", mode: "off", dur: 999999,
    ms: 9000, since: Date.now() - 5000
  });
  assert.equal(ctx.hasTimer(t), false);
  assert.equal("mode" in t, false);
  assert.equal("ms" in t, false);
  assert.equal("since" in t, false);
  assert.equal("dur" in t, false);
  assert.equal(ctx.elapsed(t), 0);
  assert.equal(ctx.remain(t), 0);
  assert.equal(ctx.isOver(t), false);
});

test("stripTimer removes every timer key", () => {
  const t = ctx.normTask({ text: "x", mode: "up", ms: 1000, since: Date.now() });
  assert.equal(ctx.hasTimer(t), true);
  ctx.stripTimer(t);
  assert.equal(ctx.hasTimer(t), false);
  assert.deepEqual(Object.keys(t).sort(), ["created", "del", "done", "id", "rev", "text"]);
});

test("unknown / missing mode is treated as no timer", () => {
  assert.equal(ctx.hasTimer(ctx.normTask({ text: "x" })), false);
  assert.equal(ctx.hasTimer(ctx.normTask({ text: "x", mode: "bogus" })), false);
});

test("subtasks are normalized and empty ones dropped", () => {
  const t = ctx.normTask({
    text: "x", subs: [
      { id: "s1", text: "first", done: true },
      { id: "s2", text: "  ", done: false },
      null
    ]
  });
  assert.equal(t.subs.length, 1);
  assert.equal(t.subs[0].id, "s1");
  assert.equal(t.subs[0].text, "first");
  assert.equal(t.subs[0].done, true);
});

test("stopwatch keeps its timer fields", () => {
  const t = ctx.normTask({ text: "x", mode: "up", ms: 1500 });
  assert.equal(t.mode, "up");
  assert.equal(t.ms, 1500);
  assert.equal(t.dur, 0);
  assert.equal(ctx.hasTimer(t), true);
});

test("countdown duration is clamped to 1s..24h", () => {
  assert.equal(ctx.normTask({ text: "x", mode: "down", dur: 500 }).dur, 1000);
  assert.equal(ctx.normTask({ text: "x", mode: "down", dur: 48 * 3600 * 1000 }).dur, 24 * 3600 * 1000);
  assert.equal(ctx.normTask({ text: "x", mode: "down" }).dur, 300000);
});

test("remain / isOver for a countdown", () => {
  const t = ctx.normTask({ text: "x", mode: "down", dur: 5000, ms: 1000 });
  assert.equal(ctx.remain(t), 4000);
  assert.equal(ctx.isOver(t), false);
  const done = ctx.normTask({ text: "x", mode: "down", dur: 1000, ms: 1000 });
  assert.equal(ctx.remain(done), 0);
  assert.equal(ctx.isOver(done), true);
});

test("elapsed counts banked time + running time", () => {
  const t = ctx.normTask({ text: "x", mode: "up", ms: 2000, since: Date.now() - 1000 });
  const e = ctx.elapsed(t);
  assert.ok(e >= 3000 && e < 3500, "elapsed ~3000, got " + e);
});

test("fmt renders mm:ss and h:mm:ss", () => {
  assert.equal(ctx.fmt(0), "00:00");
  assert.equal(ctx.fmt(65000), "01:05");
  assert.equal(ctx.fmt(3600000), "1:00:00");
  assert.equal(ctx.fmt(3661000), "1:01:01");
});

test("newer list names survive a pull from stale remote", () => {
  const local = {
    me: [], them: [], names: { me: "Alex", them: "Sam" }, namesRev: 200
  };
  const stale = {
    me: [], them: [], names: { me: "Me", them: "Him / Her" }, namesRev: 100
  };
  const merged = ctx.mergeState(local, stale);
  assert.equal(merged.names.me, "Alex");
  assert.equal(merged.names.them, "Sam");
  const mergedOtherWay = ctx.mergeState(stale, local);
  assert.equal(mergedOtherWay.names.me, "Alex");
  assert.equal(mergedOtherWay.names.them, "Sam");
});

test("names without a revision do not override a renamed list", () => {
  const local = {
    me: [], them: [], names: { me: "Alex", them: "Sam" }, namesRev: 100
  };
  const legacy = { me: [], them: [], names: { me: "Me", them: "Him / Her" } };
  const merged = ctx.mergeState(local, legacy);
  assert.equal(merged.names.me, "Alex");
  assert.equal(merged.names.them, "Sam");
});

test("merge keeps the highest revision", () => {
  const a = { me: [{ id: "1", text: "old", rev: 1, created: 1 }] };
  const b = { me: [{ id: "1", text: "new", rev: 2, created: 1 }] };
  assert.equal(ctx.mergeState(a, b).me[0].text, "new");
  assert.equal(ctx.mergeState(b, a).me[0].text, "new");
});

test("tombstones do not resurrect on merge", () => {
  const alive = { me: [{ id: "1", text: "x", rev: 1, created: 1 }] };
  const dead = { me: [{ id: "1", text: "x", rev: 2, created: 1, del: true }] };
  assert.equal(ctx.mergeState(alive, dead).me[0].del, true);
});

test("normList drops empty text and sorts by created", () => {
  const list = ctx.normList([
    { id: "b", text: "second", created: 2 },
    { id: "a", text: "", created: 1 },
    { id: "c", text: "first", created: 1 }
  ]);
  assert.equal(list.length, 2);
  assert.equal(list[0].text, "first");
  assert.equal(list[1].text, "second");
});

test("canon is stable regardless of key order", () => {
  const a = { me: [{ id: "1", text: "x", done: false, ms: 0 }], them: [] };
  const b = { them: [], me: [{ ms: 0, done: false, text: "x", id: "1" }] };
  assert.equal(ctx.canon(a), ctx.canon(b));
});

test("bump always moves a revision forward", () => {
  const future = { rev: Date.now() + 100000 };
  ctx.bump(future);
  assert.ok(future.rev > Date.now());
});
