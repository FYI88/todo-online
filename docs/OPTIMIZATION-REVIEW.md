# App optimization review

## Fixed in this working tree

- `daily.js`: deleted recurring tasks no longer resurrect at rollover. Recurring
  completions remain unchanged in archived days; only tomorrow's copy resets.
  Two regression tests reproduced both bugs before the fix.
- `daily.js`: reuse one date formatter per timezone instead of constructing new
  Intl formatters on every timer tick and midnight boundary-search iteration.
- `index.html`: remove the automatic backdating-on-login migration. It was not
  scoped to the user's original room/date and could shift unrelated current work
  into Yesterday. Existing snapshots are not rewritten; erroneous past data needs
  a separate explicit restore/correction, not another automatic migration.
- `dev-server.mjs`: only serve public app assets, not arbitrary project files
  such as `.vercel/` credentials, source tests, or configuration.
- Earlier uncommitted storage-error messaging changes are preserved, not reverted.

## Next, ranked

1. **Replace Blob file history with one encrypted Supabase row per room.** Biggest
   operational simplification; prepare schema now, cut over only after recovery.
   Keep old storage temporarily for migration. Eventually remove the Blob SDK,
   listing/pagination code, and unnecessary listing retries after verification.
2. **Add revision-conditional writes.** Current read/merge/write is not atomic;
   a plain SQL upsert alone won't prevent simultaneous overwrite. Also guard async
   reads/writes against lock/code changes so an old session cannot affect a new one.
3. **Strengthen daily merge rules.** Earliest offline snapshots can discard the
   other person's late edits. Current points are mutable per-item credit records,
   not an append-only audit ledger. Do not advertise strict immutable, globally
   first snapshots or tamper-proof competition without addressing these limits.
4. **Reduce full-state work.** Every poll normalizes/clones full history repeatedly;
   charts scan the full ledger for each plotted day. After measuring real data,
   use server revisions for unchanged reads and compute day totals in one pass.
   Daily history can eventually use separate encrypted rows if payload size warrants it.
5. **Consolidate duplicated UI state.** `autoTimerToggle` and the default-timer
   select can disagree; keep one default-timer control. Extract network/session
   code from the large inline script only as these changes need a clean test seam.
   Keep the framework-free UI; a React rewrite adds no needed capability here.

## Corrections to the previous advice

- A generic `Your store is blocked` response confirms a provider block, NOT its
  exact billing/abuse cause. The dashboard/support must establish the reason.
- Supabase is simpler for this workload, but cannot guarantee no downtime, quotas,
  billing restrictions, or data recovery. Keep backups and check the active plan.
- The previous minimal three-column table omitted write-conflict handling and
  access restrictions. The prepared schema includes a revision, RLS and explicit
  server-only grants. The corresponding adapter/protocol is still required.

No production migration, credentials, schema execution, or deletion was performed.
