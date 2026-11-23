/* Browser smoke test: drives the real page in headless Edge/Chrome via CDP.
   Covers: unlock, no-timer tasks, custom countdown, settings prefs,
   done-at-bottom ordering, delete + undo, and zero uncaught JS errors.
   Run: npm run smoke */
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const PORT = 8797, MOCK_PORT = 8799, CDP_PORT = 9333;
const BASE = "http://127.0.0.1:" + PORT;
const BROWSER_CANDIDATES = [
  process.env.BROWSER_PATH,
  "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
  "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
  "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe"
].filter(Boolean);

const sleep = ms => new Promise(r => setTimeout(r, ms));
let server = null, browser = null, ws = null;
const failures = [], passes = [];
let profile = "";

function check(name, ok, detail) {
  if (ok) passes.push(name);
  else failures.push(name + (detail ? " — " + detail : ""));
}
function killTree(pid) {
  if (!pid) return;
  if (process.platform === "win32") {
    spawnSync("taskkill", ["/PID", String(pid), "/T", "/F"], { stdio: "ignore" });
  } else {
    try { process.kill(-pid, "SIGKILL"); } catch (e) {}
  }
}
async function waitFor(fn, timeoutMs, label) {
  const end = Date.now() + timeoutMs;
  let last = null;
  while (Date.now() < end) {
    try {
      const v = await fn();
      if (v) return v;
    } catch (e) { last = e; }
    await sleep(150);
  }
  throw new Error("timeout waiting for " + label + (last ? ": " + last.message : ""));
}

async function main() {
  const browserPath = BROWSER_CANDIDATES.find(p => fs.existsSync(p));
  if (!browserPath) {
    console.log("SKIP: no Edge/Chrome found (set BROWSER_PATH to run the smoke test).");
    return;
  }

  /* ── dev server ── */
  server = spawn(process.execPath, ["dev-server.mjs"], {
    cwd: ROOT,
    env: { ...process.env, PORT: String(PORT), MOCK_PORT: String(MOCK_PORT) },
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true
  });
  await waitFor(() => new Promise((resolve, reject) => {
    server.stdout.on("data", d => { if (String(d).includes("http://localhost:")) resolve(true); });
    server.stderr.on("data", d => {
      if (String(d).includes("EADDRINUSE")) reject(new Error("port busy"));
    });
    server.once("exit", code => reject(new Error("dev server exited " + code)));
  }), 10000, "dev server");

  /* ── headless browser ── */
  profile = path.join(os.tmpdir(), "billet-todo-smoke-" + Date.now());
  fs.mkdirSync(profile, { recursive: true });
  browser = spawn(browserPath, [
    "--headless=new", "--disable-gpu", "--no-first-run", "--no-default-browser-check",
    "--disable-extensions", "--mute-audio",
    "--remote-debugging-port=" + CDP_PORT,
    "--user-data-dir=" + profile,
    "about:blank"
  ], { stdio: "ignore", windowsHide: true });

  await waitFor(async () => {
    const r = await fetch("http://127.0.0.1:" + CDP_PORT + "/json/version");
    return r.ok ? r.json() : null;
  }, 15000, "CDP");

  const targets = await (await fetch("http://127.0.0.1:" + CDP_PORT + "/json/list")).json();
  const page = targets.find(t => t.type === "page" && t.url === "about:blank") ||
    targets.find(t => t.type === "page");
  if (!page) throw new Error("no page target");

  ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.addEventListener("open", resolve, { once: true });
    ws.addEventListener("error", reject, { once: true });
  });

  let seq = 0;
  const pending = new Map();
  const jsErrors = [];
  ws.addEventListener("message", ev => {
    const raw = typeof ev.data === "string" ? ev.data : Buffer.from(ev.data).toString("utf8");
    const msg = JSON.parse(raw);
    if (msg.id && pending.has(msg.id)) {
      const p = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) p.reject(new Error(msg.error.message));
      else p.resolve(msg.result);
    } else if (msg.method === "Runtime.exceptionThrown") {
      const d = msg.params.exceptionDetails;
      jsErrors.push(d.exception ? (d.exception.description || d.exception.value) : d.text);
    }
  });
  function send(method, params) {
    return new Promise((resolve, reject) => {
      const id = ++seq;
      pending.set(id, { resolve, reject });
      ws.send(JSON.stringify({ id, method, params: params || {} }));
    });
  }
  async function evaluate(expression, awaitPromise) {
    const r = await send("Runtime.evaluate", {
      expression, awaitPromise: !!awaitPromise, returnByValue: true, userGesture: true
    });
    if (r.exceptionDetails) {
      throw new Error(r.exceptionDetails.exception
        ? r.exceptionDetails.exception.description
        : r.exceptionDetails.text);
    }
    return r.result.value;
  }

  await send("Runtime.enable");
  await send("Page.enable");
  await send("Emulation.setDeviceMetricsOverride", {
    width: 900, height: 1000, deviceScaleFactor: 1, mobile: false
  });
  await send("Page.navigate", { url: BASE + "/" });
  await waitFor(async () => (await evaluate("document.readyState")) === "complete" &&
    (await evaluate("typeof unlock")) === "function", 15000, "app script");

  /* ── scenario ── */
  const unlocked = await evaluate(`(async () => {
    await unlock("smoke-test-code-1234");
    await unlock("smoke-test-code-1234");
    return !document.getElementById("app").classList.contains("hidden");
  })()`, true);
  check("unlock opens the app", unlocked === true);

  const gear = await evaluate(`(() => {
    const b = document.getElementById("gearBtn");
    return !!b && b.getAttribute("aria-label") === "Settings";
  })()`);
  check("settings gear button exists", gear === true);

  const added = await evaluate(`(() => {
    localStorage.setItem(LS_NEWMODE, "off");
    addTask("Smoke no timer");
    const t = state.me.find(x => x.text === "Smoke no timer");
    const li = [...document.querySelectorAll("#list .task")].find(x => x.dataset.id === t.id);
    return {
      hasMode: "mode" in t, hasMs: "ms" in t, hasSince: "since" in t, hasDur: "dur" in t,
      pillOff: !!li.querySelector(".time.off")
    };
  })()`);
  check("new task can have no timer fields",
    !added.hasMode && !added.hasMs && !added.hasSince && !added.hasDur, JSON.stringify(added));
  check("no-timer pill is shown", added.pillOff === true);

  const sheet = await evaluate(`(() => {
    document.querySelector("#list .task .time").click();
    return {
      open: !document.getElementById("timerModal").classList.contains("hidden"),
      now: document.getElementById("tmNow").textContent
    };
  })()`);
  check("clicking the pill opens the timer sheet", sheet.open === true);
  check("sheet says no timer", /No timer/.test(sheet.now), sheet.now);

  const custom = await evaluate(`(() => {
    document.getElementById("tmCustomMin").value = "0";
    document.getElementById("tmCustomSec").value = "45";
    applyCustomCountdown();
    const t = state.me.find(x => x.text === "Smoke no timer");
    const li = [...document.querySelectorAll("#list .task")].find(x => x.dataset.id === t.id);
    return {
      mode: t.mode, dur: t.dur,
      countdownClass: li.classList.contains("countdown"),
      label: li.querySelector(".time").textContent,
      saved: localStorage.getItem(LS_LASTCUSTOM)
    };
  })()`);
  check("custom countdown applies mm:ss", custom.mode === "down" && custom.dur === 45000, JSON.stringify(custom));
  check("countdown pill and class update", custom.countdownClass && /^00:4[0-5]$/.test(custom.label), custom.label);
  check("last custom duration is remembered", custom.saved === "45000", custom.saved);

  const noTimerAgain = await evaluate(`(() => {
    const btn = [...document.querySelectorAll("#tmPresets .pbtn")].find(b => /No timer/.test(b.textContent));
    btn.click();
    const t = state.me.find(x => x.text === "Smoke no timer");
    return { hasMode: "mode" in t, hasMs: "ms" in t, hasDur: "dur" in t };
  })()`);
  check("timer can be removed again",
    !noTimerAgain.hasMode && !noTimerAgain.hasMs && !noTimerAgain.hasDur, JSON.stringify(noTimerAgain));
  await evaluate("closeTimer()");

  const prefs = await evaluate(`(() => {
    openSettings();
    const r = {
      auto: document.getElementById("autoTimerToggle").checked,
      show: document.getElementById("showTimersToggle").checked,
      bottom: document.getElementById("doneBottomToggle").checked
    };
    closeSettings();
    return r;
  })()`);
  check("settings reflect stored prefs",
    prefs.auto === false && prefs.show === true && prefs.bottom === false, JSON.stringify(prefs));

  const names = await evaluate(`(() => {
    document.getElementById("nameMeField").value = "Alex";
    document.getElementById("nameThemField").value = "Sam";
    saveListNames();
    return { names: state.names, title: document.getElementById("title").textContent };
  })()`);
  check("list names can be changed", names.names.me === "Alex" && names.names.them === "Sam", JSON.stringify(names));
  check("active list title uses its custom name", names.title === "Alex", names.title);
  const journal = await evaluate(`(() => {
    const labels = document.getElementById("labelMe").textContent === "Alex" && document.getElementById("labelThem").textContent === "Sam";
    const saved = JSON.parse(JSON.stringify(state));
    state.day = Daily.shift(Daily.dayAt(Date.now(), state.timezone), -1);
    const yesterday = state.day;
    renewDay(); render();
    const archived = !!state.history[yesterday];
    showDay(yesterday);
    const readOnly = !document.getElementById("historyView").classList.contains("hidden") && document.getElementById("todayView").classList.contains("hidden");
    toggleStats();
    const chart = !!document.querySelector("#pointsChart svg");
    state = saved; statsOpen = false; viewedDay = ""; render();
    return { labels, archived, readOnly, chart };
  })()`);
  check("chosen names appear on both list buttons", journal.labels, JSON.stringify(journal));
  check("midnight creates a read-only day and Stats chart", journal.archived && journal.readOnly && journal.chart, JSON.stringify(journal));

  const nameSync = await evaluate(`(async () => {
    const stale = await encryptState(session.key, {
      me: [], them: [], names: { me: "Me", them: "Him / Her" }, namesRev: 0
    });
    await pushBlob(session.room, stale);
    await pull();
    return {
      me: state.names.me, them: state.names.them,
      title: document.getElementById("title").textContent
    };
  })()`, true);
  check("stale remote data cannot undo a local rename",
    nameSync.me === "Alex" && nameSync.them === "Sam" && nameSync.title === "Alex",
    JSON.stringify(nameSync));

  const edit = await evaluate(`(() => {
    const t = state.me.find(x => x.text === "Smoke no timer");
    const li = [...document.querySelectorAll("#list .task")].find(x => x.dataset.id === t.id);
    li.querySelector(".txt").click();
    const input = li.querySelector(".task-edit");
    input.value = "Smoke edited";
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    return { text: t.text, inputGone: !document.querySelector("#list .task-edit") };
  })()`);
  check("task text edits with Enter", edit.text === "Smoke edited" && edit.inputGone, JSON.stringify(edit));

  const subs = await evaluate(`(() => {
    const t = state.me.find(x => x.text === "Smoke edited");
    addSubtask(t.id, "Buy milk");
    addSubtask(t.id, "Pay bill");
    const s1 = t.subs[0].id, s2 = t.subs[1].id;
    toggleSubtask(t, s1);
    const afterOne = { parentDone: t.done, doneCount: t.subs.filter(s => s.done).length };
    toggleSubtask(t, s2);
    const afterAll = { parentDone: t.done, doneCount: t.subs.filter(s => s.done).length };
    const domCount = document.querySelectorAll('.task-wrap[data-id="' + t.id + '"] .subtask').length;
    toggleDone(t);
    const afterParent = { parentDone: t.done, allUndone: t.subs.every(s => !s.done) };
    removeSubtask(t, s1);
    const removed = t.subs.length === 1;
    beginSubEdit(t, s2, document.querySelector('.subtask[data-sub="' + s2 + '"]'));
    const input = document.querySelector('.subtask[data-sub="' + s2 + '"] input');
    input.value = "Pay rent";
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    return { afterOne, afterAll, domCount, afterParent, removed, text: t.subs[0].text };
  })()`);
  check("subtasks render under their parent", subs.domCount === 2, JSON.stringify(subs));
  check("finishing all subtasks finishes the parent",
    subs.afterOne.parentDone === false && subs.afterOne.doneCount === 1 &&
    subs.afterAll.parentDone === true && subs.afterAll.doneCount === 2, JSON.stringify(subs));
  check("parent completion cascades to subtasks",
    subs.afterParent.parentDone === false && subs.afterParent.allUndone, JSON.stringify(subs));
  check("subtasks can be deleted and edited", subs.removed && subs.text === "Pay rent", JSON.stringify(subs));

  const ordering = await evaluate(`(() => {
    addTask("Smoke order target");
    const before = live("me").map(x => x.id);
    const t = state.me.find(x => x.text === "Smoke edited");
    moveTask(t, 1);
    const after = live("me").map(x => x.id);
    return { changed: before.join() !== after.join(), order: t.order };
  })()`);
  check("tasks can be reordered", ordering.changed && Number.isFinite(ordering.order), JSON.stringify(ordering));

  const filter = await evaluate(`(() => {
    currentFilter = "open"; renderFilters(); render();
    const openOnly = [...document.querySelectorAll("#list .task")].every(li => !li.classList.contains("done"));
    document.getElementById("taskSearch").value = "edited"; render();
    const searchOnly = document.querySelectorAll("#list .task").length === 1;
    document.getElementById("taskSearch").value = ""; currentFilter = "all"; renderFilters(); render();
    return { openOnly, searchOnly };
  })()`);
  check("search and filters narrow the list", filter.openOnly && filter.searchOnly, JSON.stringify(filter));

  const defaultTimer = await evaluate(`(() => {
    setDefaultTimer("300");
    addTask("Smoke default countdown");
    const t = state.me.find(x => x.text === "Smoke default countdown");
    return { mode: t.mode, dur: t.dur };
  })()`);
  check("new tasks can use a default countdown", defaultTimer.mode === "down" && defaultTimer.dur === 300000, JSON.stringify(defaultTimer));

  const repeat = await evaluate(`(() => {
    const t = state.me.find(x => x.text === "Smoke edited");
    const li = [...document.querySelectorAll("#list .task-wrap")].find(x => x.dataset.id === t.id);
    li.querySelector('[data-act="repeat"]').click();
    const on = t.repeat === "daily" && document.querySelector('.task-wrap[data-id="' + t.id + '"] [data-act="repeat"]').classList.contains("on");
    document.querySelector('.task-wrap[data-id="' + t.id + '"] [data-act="repeat"]').click();
    return { on, off: !t.repeat };
  })()`);
  check("tasks can be set to repeat daily and removed", repeat.on && repeat.off, JSON.stringify(repeat));

  const hidden = await evaluate(`(() => {
    confirmHideTimers();
    const all = [...state.me, ...state.them];
    const first = state.me.find(t => !t.done);
    openTimer(first);
    return {
      pref: timersShownOn(),
      pills: document.querySelectorAll("#list .time").length,
      timerFields: all.filter(t => "mode" in t || "ms" in t || "since" in t || "dur" in t).length,
      modalOpen: !document.getElementById("timerModal").classList.contains("hidden"),
      toggle: document.getElementById("showTimersToggle").checked,
      foot: document.getElementById("footHint").textContent
    };
  })()`);
  check("hide timers removes every timer node",
    hidden.pref === false && hidden.pills === 0, JSON.stringify(hidden));
  check("hide timers deletes timer fields from both lists",
    hidden.timerFields === 0, JSON.stringify(hidden));
  check("timer sheet is blocked while hidden", hidden.modalOpen === false, JSON.stringify(hidden));
  check("settings + footer reflect hidden timers",
    hidden.toggle === false && /hidden/i.test(hidden.foot), JSON.stringify(hidden));

  const hiddenAdd = await evaluate(`(() => {
    addTask("Smoke hidden");
    const t = state.me.find(x => x.text === "Smoke hidden");
    return {
      hasMode: "mode" in t, hasMs: "ms" in t, hasSince: "since" in t, hasDur: "dur" in t
    };
  })()`);
  check("new tasks stay timer-free while hidden",
    !hiddenAdd.hasMode && !hiddenAdd.hasMs && !hiddenAdd.hasSince && !hiddenAdd.hasDur,
    JSON.stringify(hiddenAdd));

  const shown = await evaluate(`(() => {
    setTimersShown(true);
    return {
      pref: timersShownOn(),
      tasks: document.querySelectorAll("#list .task").length,
      pills: document.querySelectorAll("#list .time").length
    };
  })()`);
  check("timers can be shown again",
    shown.pref === true && shown.tasks > 0 && shown.pills === shown.tasks, JSON.stringify(shown));

  const order = await evaluate(`(() => {
    addTask("Smoke open");
    addTask("Smoke done");
    const t = state.me.find(x => x.text === "Smoke done");
    toggleDone(t);
    localStorage.setItem(LS_DONEBOTTOM, "1");
    render();
    const flags = [...document.querySelectorAll("#list .task")].map(li => li.classList.contains("done"));
    return { flags, sink: flags.indexOf(true) === -1 || !flags.slice(flags.indexOf(true)).some(f => !f) };
  })()`);
  check("finished tasks sink to the bottom", order.flags.includes(true) && order.sink === true, JSON.stringify(order.flags));

  const undo = await evaluate(`(() => {
    const before = document.querySelectorAll("#list .task").length;
    document.querySelector("#list .task .del").click();
    const toast = document.getElementById("toast");
    const shown = !toast.classList.contains("hidden");
    const text = document.getElementById("toastTxt").textContent;
    undoDelete();
    return { before, after: document.querySelectorAll("#list .task").length, shown, text };
  })()`);
  check("delete shows an undo toast", undo.shown === true && /removed/.test(undo.text), JSON.stringify(undo));
  check("undo restores the task", undo.after === undo.before, JSON.stringify(undo));

  const remembered = await evaluate(`(() => {
    setSound(false); setDoneBottom(true); setDefaultTimer("900");
    state = normState(JSON.parse(JSON.stringify(state)));
    localStorage.removeItem(LS_SOUND); localStorage.removeItem(LS_DONEBOTTOM);
    localStorage.removeItem(LS_DEFAULTTIMER); localStorage.removeItem(LS_NEWMODE);
    openSettings();
    const ok = !document.getElementById("soundToggle").checked &&
      document.getElementById("doneBottomToggle").checked &&
      document.getElementById("defaultTimerSelect").value === "900";
    closeSettings(); return ok;
  })()`);
  check("settings survive encrypted-state serialization without device storage", remembered);
  const stars = await evaluate(`(() => {
    const button=document.querySelector('[data-act="repeat"]');
    button.click();
    const active=document.querySelector('[data-act="repeat"]');
    const ok=active.textContent==="★" && active.getAttribute("aria-pressed")==="true";
    active.click(); return ok && document.querySelector('[data-act="repeat"]').textContent==="☆";
  })()`);
  check("recurrence uses accessible filled and empty stars", stars);
  check("no uncaught JS errors", jsErrors.length === 0, jsErrors.join(" | "));

  /* optional visual check: SMOKE_SHOT=path/to/card.png npm run smoke */
  if (process.env.SMOKE_SHOT) {
    const ext = path.extname(process.env.SMOKE_SHOT) || ".png";
    const base = process.env.SMOKE_SHOT.slice(0, process.env.SMOKE_SHOT.length - ext.length);
    const save = async name => {
      const s = await send("Page.captureScreenshot", { format: "png" });
      fs.writeFileSync(name, Buffer.from(s.data, "base64"));
      console.log("shot  " + name);
    };
    await save(base + "-list" + ext);
    await evaluate("openSettings()");
    await save(base + "-settings" + ext);
    await evaluate(`(() => {
      const cb = document.getElementById("showTimersToggle");
      cb.checked = false;
      askHideTimers(cb);
    })()`);
    await save(base + "-settings-hide" + ext);
    await evaluate("cancelHideTimers(); closeSettings()");
    await evaluate(`openTimer(state.me.find(t => !t.done && !hasTimer(t)))`);
    await save(base + "-timer" + ext);
    await evaluate("closeTimer()");
    await evaluate("confirmHideTimers(); closeSettings()");
    await save(base + "-list-hidden" + ext);
    await evaluate("setTimersShown(true)");
    await evaluate("toggleStats()");
    await save(base + "-stats" + ext);
    await send("Emulation.setDeviceMetricsOverride", { width:375, height:667, deviceScaleFactor:1, mobile:true });
    await evaluate("openSettings()");
    await save(base + "-mobile-settings" + ext);
  }
}

try {
  await main();
} catch (e) {
  failures.push("smoke run crashed — " + (e && e.message ? e.message : e));
} finally {
  try { if (ws) ws.close(); } catch (e) {}
  killTree(browser && browser.pid);
  killTree(server && server.pid);
  await sleep(300);
  if (profile) { try { fs.rmSync(profile, { recursive: true, force: true }); } catch (e) {} }
  passes.forEach(p => console.log("PASS  " + p));
  failures.forEach(f => console.log("FAIL  " + f));
  console.log("\n" + passes.length + " passed, " + failures.length + " failed");
  process.exitCode = failures.length ? 1 : 0;
}
