/* Shared, framework-free daily journal model. No network or DOM access. */
(function (root) {
  const dateFormatters = new Map();
  const clone = value => JSON.parse(JSON.stringify(value));
  const validDay = value => typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value) && !isNaN(Date.parse(value));
  function timezone(value) {
    if (dateFormatters.has(value)) return value;
    try { new Intl.DateTimeFormat("en", { timeZone: value || "UTC" }).format(); return value || "UTC"; }
    catch { return "UTC"; }
  }
  function dayAt(now, zone) {
    zone = timezone(zone);
    if (!dateFormatters.has(zone)) dateFormatters.set(zone, new Intl.DateTimeFormat("en-US", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit" }));
    const parts = dateFormatters.get(zone).formatToParts(new Date(now));
    const get = type => parts.find(p => p.type === type).value;
    return `${get("year")}-${get("month")}-${get("day")}`;
  }
  function shift(day, amount) {
    const date = new Date(day + "T12:00:00Z"); date.setUTCDate(date.getUTCDate() + amount);
    return date.toISOString().slice(0, 10);
  }
  function monday(day) {
    return shift(day, -((new Date(day + "T12:00:00Z").getUTCDay() + 6) % 7));
  }
  function normalize(s) {
    const history = {};
    for (const [date, snap] of Object.entries(s.history || {})) {
      if (!validDay(date) || !snap || typeof snap !== "object") continue;
      history[date] = {
        me: Array.isArray(snap.me) ? clone(snap.me) : [], them: Array.isArray(snap.them) ? clone(snap.them) : [],
        names: clone(snap.names || s.names || { me: "Me", them: "Him / Her" }),
        frozenAt: Number(snap.frozenAt) || 0, timezone: timezone(snap.timezone || s.timezone)
      };
    }
    const ledger = {};
    for (const [id, entry] of Object.entries(s.ledger || {})) {
      if (!entry || !validDay(entry.day) || !["me", "them"].includes(entry.side) || typeof entry.item !== "string") continue;
      ledger[id] = { day: entry.day, side: entry.side, item: entry.item, delta: entry.delta === -1 ? -1 : 1, rev: Number(entry.rev) || 0 };
    }
    return {
      day: validDay(s.day) ? s.day : "", timezone: timezone(s.timezone), zoneRev: Number(s.zoneRev) || 0, dayMigrated: !!s.dayMigrated,
      history, ledger, prunedBefore: validDay(s.prunedBefore) ? s.prunedBefore : ""
    };
  }
  function items(s) {
    const out = [];
    for (const side of ["me", "them"]) for (const task of s[side] || []) {
      if (task.del) continue;
      out.push({ item: task.id, side, done: task.done, rev: task.rev || 0 });
      for (const sub of task.subs || []) out.push({ item: task.id + "/" + sub.id, side, done: sub.done, rev: task.rev || 0 });
    }
    return out;
  }
  function record(s, now = Date.now()) {
    if (!s.day) return;
    s.ledger ||= {};
    const completed = new Map(items(s).filter(i => i.done).map(i => [i.item, i]));
    // An item earns at most one active point; re-completion updates the same entry.
    // A reversal retains the original completion day for historical corrections.
    for (const [id, e] of Object.entries(s.ledger)) {
      if (e.day !== s.day || e.delta !== 1 || completed.has(e.item)) continue;
      s.ledger[id] = { ...e, delta: -1, rev: Math.max(now, e.rev + 1) };
    }
    for (const i of completed.values()) {
      const id = s.day + ":" + i.item;
      const old = s.ledger[id];
      if (!old || old.delta !== 1) s.ledger[id] = { day: s.day, side: i.side, item: i.item, delta: 1, rev: Math.max(now, (old?.rev || 0) + 1) };
    }
  }
  function points(s, start = "", end = "9999-12-31") {
    const totals = { me: 0, them: 0 };
    for (const entry of Object.values(s.ledger || {})) {
      if (entry.delta === 1 && entry.day >= start && entry.day <= end) totals[entry.side]++;
    }
    return totals;
  }
  function carry(tasks, source, target) {
    return (tasks || []).filter(t => !t.del && (t.repeat === "daily" || !t.done)).map(t => {
      const origin = t.origin || t.id;
      const next = { ...clone(t), id: "carry:" + origin + ":" + target, origin, carriedFrom: { day: source, id: t.id }, done: false, del: false };
      next.subs = (t.repeat === "daily" ? (t.subs || []) : (t.subs || []).filter(sub => !sub.done)).map(sub => ({ ...sub, done: false }));
      if (t.mode === "up" || t.mode === "down") { next.ms = 0; next.since = null; }
      return next;
    });
  }
  function rollover(s, now = Date.now(), deviceZone = "UTC") {
    const zone = !s.day && !s.zoneRev ? deviceZone : (s.timezone || deviceZone);
    const today = dayAt(now, zone);
    if (!s.day) {
      s.timezone = timezone(zone); s.day = today;
      s.history ||= {}; s.ledger ||= {}; s.zoneRev ||= now;
      record(s, now); return true;
    }
    if (today <= s.day) return false; // Never rewind history after clock/timezone changes.
    record(s, now);
    const oldDay = s.day;
    // Stop yesterday's running timers at its midnight, not when the app reopens.
    let low = Date.parse(oldDay + "T00:00:00Z") - 2 * 86400000, high = now;
    while (high - low > 1) {
      const mid = Math.floor((low + high) / 2);
      if (dayAt(mid, s.timezone) <= oldDay) low = mid; else high = mid;
    }
    const boundary = high;
    s.history ||= {};
    if (!s.history[oldDay]) {
      const freeze = tasks => (tasks || []).filter(t => !t.del).map(t => {
        const copy = clone(t);
        if (copy.since) { copy.ms = (copy.ms || 0) + Math.max(0, boundary - copy.since); copy.since = null; }
        if (copy.mode === "down") copy.ms = Math.min(copy.ms || 0, copy.dur);
        return copy;
      });
      s.history[oldDay] = { me: freeze(s.me), them: freeze(s.them), names: clone(s.names), timezone: s.timezone, frozenAt: now };
    }
    // Only create up to 90 empty gap markers, never silently discard actual history.
    let date = shift(oldDay, 1);
    if (date < shift(today, -90)) date = shift(today, -90);
    for (; date < today; date = shift(date, 1)) {
      s.history[date] ||= { me: [], them: [], names: clone(s.names), timezone: s.timezone, frozenAt: now };
    }
    s.me = carry(s.me, oldDay, today); s.them = carry(s.them, oldDay, today); s.day = today;
    return true;
  }
  function merge(a, b, mergeLists) {
    const A = normalize(a), B = normalize(b);
    const out = { ...(B.zoneRev > A.zoneRev ? B : A), history: {}, ledger: {} };
    out.prunedBefore = A.prunedBefore > B.prunedBefore ? A.prunedBefore : B.prunedBefore;
    for (const date of [...new Set([...Object.keys(A.history), ...Object.keys(B.history)])].sort()) {
      if (date < out.prunedBefore) continue;
      const x = A.history[date], y = B.history[date];
      // Provisional offline freezes converge to the earliest snapshot; never mutate its content.
      out.history[date] = !x ? y : !y ? x : x.frozenAt < y.frozenAt ? x : x.frozenAt > y.frozenAt ? y : JSON.stringify(x) < JSON.stringify(y) ? x : y;
    }
    for (const id of [...new Set([...Object.keys(A.ledger), ...Object.keys(B.ledger)])].sort()) {
      const x = A.ledger[id], y = B.ledger[id];
      out.ledger[id] = !x ? y : !y ? x : x.rev > y.rev ? x : x.rev < y.rev ? y : x.delta < y.delta ? x : y;
    }
    out.day = A.day > B.day ? A.day : B.day;
    const adapt = (s, date, side) => date && date < out.day ? carry(s[side], date, out.day) : s[side];
    out.me = mergeLists(adapt(a, A.day, "me"), adapt(b, B.day, "me"));
    out.them = mergeLists(adapt(a, A.day, "them"), adapt(b, B.day, "them"));
    return out;
  }
  root.Daily = { dayAt, shift, monday, normalize, record, points, rollover, merge, carry };
})(globalThis);
