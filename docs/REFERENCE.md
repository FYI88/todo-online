# Billet Todo

Two-list todo (ME / HIM-HER) with a **stopwatch or countdown per task**, styled like the
QCM «Billet de Tanger». Hosted on Vercel, gated by a secret code, **end-to-end encrypted**.

- Live: https://billet-todo.vercel.app
- Local dev: `npm run dev` → http://localhost:8787 (in-memory store, not production)

## Using it

1. Open the URL, type a code (8+ chars). Generated codes look like `tanger-mint-otter-42`.
2. Second device: same URL + same code = same lists.
3. Timer pill on each task opens a sheet:
   - `⏱ Stopwatch` — counts up, `●` blinks while running;
   - `✕ No timer` — strips the timer keys from that task's synced data (the pill becomes a dashed `+`);
   - presets `1 / 5 / 10 / 25 / 45 / 60 min`, or any custom `mm` + `ss` (1 second – 24 hours);
   - `PAUSE` / `RESUME` / `RESET`; the last custom duration is remembered.
4. A countdown that reaches 00:00 freezes, turns red, pulses, beeps (WebAudio, 880 Hz ×3)
   and puts `⏰ <task>` in the tab title. Sound can be turned off in `SETTINGS`.
5. `SETTINGS` — the gear in the tab row, or the footer link — holds:
   - **Change access code**;
   - a **sound test** button next to the beep toggle;
   - **Show timers on tasks** — when off, no timer pill is rendered, the timer sheet will
     not open, the 1-second timer loop stops, and **every timer key is deleted from both
     lists** (after a confirmation). This is destructive, not a visual hide; it is stored
     per device, while the deletion syncs to every device;
   - **Start a stopwatch automatically** for new tasks (off = new tasks start with no timer);
   - **Keep finished tasks at the bottom**;
   - `LOCK NOW` for this device.

Small extras: deleting (single or `Clear done`) shows a 6-second **UNDO** toast;
`Esc` closes sheets, `n` focuses the add field, `1` / `2` switch lists.

6. The list also supports:
   - search plus `ALL / OPEN / DONE` filters;
   - click or double-click task text to edit it (`Enter` saves, `Escape` cancels);
   - `↑ / ↓` task ordering, synced between devices;
   - custom names for both lists in Settings;
   - a default new-task timer: none, stopwatch, or 5 / 15 / 25 minutes;
   - encrypted JSON export/import backups. Import merges with the current list and requires
     the same access code.
7. **Subtasks / steps:** click `+` on a task to add steps. Steps appear nested under the task
   with an `x/y` counter that can collapse or expand them. Click a step to edit it; use the
   small check/✕ controls to complete or delete it. Completion cascades both ways: finishing
   all steps finishes the parent, and changing the parent finishes or reopens every step.
   Steps are stored inside the encrypted task and sync with it.

## How the code gate works

1. You type a code. The browser derives two things from it:
   - `room = SHA-256("bt-room:" + code)` truncated to 128 bits — sent to the server;
   - `key = PBKDF2(code, 210,000 iterations, salt = "bt-salt:" + room)` — never leaves the page.
2. The list is encrypted with AES-GCM-256 before every upload.
3. The server (`/api/state`) only ever stores `v1.<iv>.<ciphertext>`.
4. Without the code you cannot find the room (128-bit hash), and even with the room you
   cannot decrypt the blob. A wrong code produces an AES auth failure, not a partial read.

So the URL itself can be public: no code → nothing to see. `robots.txt` + `noindex` keep it
out of search engines.

## Rotating the code

`SETTINGS → new code → CHANGE CODE → YES, CHANGE`:

1. both lists are encrypted under the new code and written to the new room;
2. the new blob is read back and decrypted to prove it is readable (retried a few times,
   because Blob listings are eventually consistent);
3. `DELETE /api/state?room=<old>` removes every stored version of the old room;
4. this browser switches session + cache to the new code.

Every other device must enter the new code. **A device that still has the old code open
will push the old data back into the (recreated) old room on its next sync** — lock or
reload it first if the code leaked.

## What the server sees

| Item | Visible to Vercel? |
| --- | --- |
| Task text, lists, timers | No (ciphertext only) |
| Room id | Yes (`rooms/<hash>/…`) |
| Code / passphrase | Never |
| Number and size of writes | Yes (metadata) |

The room id is derived from the code, so a weak code is the only real weakness. Use the
generated 4-word + 2-digit code, or anything with 12+ random characters.

## Stack

- `index.html` — the whole app (no build step, no framework).
- `api/state.js` — Node serverless function, dumb ciphertext KV.
  - `GET ?room=` → `{ blob }`, `POST { room, blob }`, `DELETE ?room=` (wipes the room);
  - uses **Vercel Blob** when `BLOB_READ_WRITE_TOKEN` is set (production);
  - falls back to **Upstash/Vercel KV** REST when `KV_REST_API_URL` + token exist (local dev mock).
- `dev-server.mjs` — local server + in-memory Upstash mock (`/get/`, `/set/`, `/del/`).

Blob layout: `rooms/<room>/<timestamp>-<random>.txt`. Reads take the newest file for the room,
which makes concurrent writes safe-ish: both devices merge by per-task revision and re-push.

## Sync model

- Task: `{ id, text, done, del, rev, created }` — timer keys are **absent** for a task with
  no timer. A timer adds `mode`, `ms`, `since`, `dur`.
- `mode: "up"` = stopwatch (`ms` banked + `since` if running); `mode: "down"` = countdown of
  `dur`, freezing at `ms = dur, since = null` when it hits zero. There is no `"off"` value:
  the sheet's `No timer` deletes the keys, and the global show/hide does the same for both
  lists. Legacy `mode: "off"` is migrated on read.
- Per-task `rev` wins on merge; `del: true` is a tombstone so deletions never come back.
- Poll every 5s while visible, plus a push ~700ms after each local change. While timers are
  hidden, every pull re-strips any timer keys another device may have written.

## Daily journal and competition

Settings → Daily journal → Day corrections offers **End today now** (archive the
active date and start its next day) and **This was yesterday** (backdate both current
lists and their points, archive yesterday, carry unfinished work into today).
Both require a current encrypted export and confirmation, refuse to overwrite saved
days, and retain a synced correction log. These controls are shared-code access,
not a separate secured admin role. Use after both devices finish syncing.

- The shared timezone defaults to the first device's timezone and is editable in Settings.
- On opening the app or crossing midnight while open, yesterday is archived read-only.
  Incomplete tasks are copied into Today with deterministic IDs and a `carriedFrom` link;
  only unfinished subtasks carry forward, and timers reset paused. Running archived timers
  stop at midnight, including daylight-saving transitions.
- Today / Yesterday / date picker open saved days. Missed days get empty markers (up to
  90), while actual saved history is never silently removed.
- Each completed task or subtask earns one point, including completion cascades. Reopening
  or deleting reverses that item's credit. Archived records remain read-only. Existing
  completions get credited to the day this version is first opened; earlier dates cannot
  be reconstructed reliably from legacy data.
- Stats compares both sides over 7/30 days with grouped bars or cumulative lines, today's
  winner/tie, Monday-based weekly standings, and all-time totals. Renaming a side does not
  reassign its points.
- Export the current encrypted history before explicitly pruning snapshots older than
  90 days. A sync watermark prevents pruned snapshots from returning; the points ledger
  is retained. Export confirmation means download initiated, not proof you saved the file.
- Offline rollover is provisional. Two devices use the same carried-task IDs and converge
  on the earliest frozen snapshot. Strict globally-first immutable snapshots would require
  transactional server storage; the existing Blob API cannot promise that offline.
- A task's `↻` control makes it recur daily. Recurring tasks are copied into each new day
  even when completed; remove the repeat marker to stop future copies. Their subtasks reset
  each day, while each day's completion remains in the points ledger.

The repeat control is now a star: ☆ means no daily recurrence; ★ means repeat daily.
Turning it off is remembered across day copies and stale-device sync. Unfinished
non-recurring tasks still carry forward until finished. Sound, timer visibility,
default timer and finished-task ordering save in the encrypted room with per-setting
revisions, with local preferences used only as defaults for older rooms.
- Journal ciphertext is capped at 3 MB by the API. Retaining unlimited points/history can
  eventually reach that cap; no data is auto-deleted to conceal it.

## Tests

```bash
npm test    # pure model tests + inline-script syntax check (no browser)
npm run smoke   # real page in headless Edge/Chrome: unlock, timers, settings, undo
```

The smoke test is self-contained: it starts `dev-server.mjs` on ports 8797/8799 in front of
the in-memory store, drives the page over the DevTools protocol, and cleans up after itself.
Set `BROWSER_PATH` if Edge/Chrome is somewhere unusual; set `SMOKE_SHOT=shot.png` to also
save screenshots of the list, settings and timer sheets.

## Deploy / change something

```bash
cd todo-online
vercel deploy --prod --yes
```

Storage is already connected (`BLOB_READ_WRITE_TOKEN` is a project env var). To use another
store: `vercel blob store add <name>` then connect it to the project.

## Notes / limits

- No password reset: the code is the key. Lose it → the data is gone (the ciphertext stays,
  unreadable).
- Anyone holding the code reads and writes the same list. That is the point.
- Old ciphertext versions accumulate in Blob storage (a few KB per edit); pruning is manual
  (rotation deletes a whole room, which is the easy cleanup path).
- The app is public at the URL; Vercel Authentication is deliberately OFF so the second
  person does not need a Vercel account.
- Sound needs one user gesture on mobile before the browser allows audio; the first tap
  anywhere in the app is enough.
