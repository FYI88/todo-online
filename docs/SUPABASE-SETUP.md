# Supabase setup — keep the same Vercel website

Status: SQL and revision-checked adapter prepared and tested locally; no Supabase
adapter is deployed and no production data has moved.
Estimated hands-on dashboard setup: 10–15 minutes, plus project provisioning.

## Do now

1. Create a Supabase project in a region near the Vercel server region/users.
   Save the database password in your password manager. Do not paste it in chat.
2. Open SQL Editor → New query. Paste `supabase/001_encrypted_rooms.sql` and run it.
   Verification should show `rls_enabled = true`, no grants to `anon` or
   `authenticated`, and four table privileges for `service_role`.
3. In the project's connection/API settings, locate the Project URL and a
   server-only secret API key (or legacy `service_role` key). Never use a publishable
   or `anon` key for this backend. Do not paste the secret key in chat or commit it.
4. Add `SUPABASE_URL` and `SUPABASE_SECRET_KEY` in Vercel → Project → Settings →
   Environment Variables, Production. Keep the existing Blob variable for now.
   These variables are reserved for the upcoming adapter; adding them alone does
   not migrate data or change the running app. Do not add any `NEXT_PUBLIC_`/`VITE_`
   prefix. Supabase Storage buckets, Realtime, and Supabase Auth are not required
   for the initial encrypted room store.
5. Report only “table created and Vercel variables saved.” The code adapter and
   recovery verification must happen before the production switch.

Dashboard labels can change. The required values are the project's HTTPS API URL
and a secret server API key, not the database password or Postgres connection URL.

## Next implementation — not done yet

- Keep the browser's PBKDF2/AES-GCM encryption and the current room IDs/codes.
  Vercel talks to Supabase using server-side `fetch`; no new SDK is necessary.
- Reads select one row by room ID instead of listing every Blob version.
- Writes must use `revision` compare-and-swap: create only when absent; update
  only if the expected revision matches, incrementing it atomically. On conflict,
  re-read, decrypt and merge in the browser, then retry. Blind upsert is NOT enough:
  it can lose one person's simultaneous edits despite using Postgres.
- Do not automatically treat a missing Supabase row as a new empty room. First
  recover its existing encrypted Blob payload (when accessible), encrypted browser
  cache, or backup export. Require explicit recovery/creation confirmation.
- Verify two browsers, simultaneous edits, midnight rollover, cache recovery,
  backup restore, read/write permissions, and a wrong access code in preview.

## Data recovery and rollback

- A blocked Blob store cannot be made readable merely by changing database.
  Preserve old Blob data. An encrypted backup can be made on the original browser
  if it can still open its local cache. Do not clear browser site data.
- Initially import ciphertext unchanged, never task plaintext or access codes.
  Prove it decrypts with the existing code before declaring a room migrated.
- Old open browser tabs may still run old code. Require a refresh when the API
  changes; keep response shapes compatible and reject unsafe legacy writes
  rather than silently accepting unversioned overwrites.
- Before enabling Supabase writes, rollback can use the prior deployment. After
  accepting Supabase-only writes, do not flip back to an out-of-date Blob store:
  restore the latest encrypted database data first or put the app read-only.
- Do not delete the Blob store/table or revoke the old key until migration and
  backup recovery are proven. Destructive cleanup needs separate approval.

## Normal operations

Supabase still has quotas, availability, and plan-specific backup/pausing behavior.
Check the project's current plan in its dashboard; switching providers is not an
unlimited-storage guarantee. Keep encrypted exports and enable provider backups
appropriate to the plan. Monitor database size and errors, not individual tasks.

RLS prevents direct browser access but the Vercel API must also be protected:
the existing room ID currently acts as a bearer capability for reads/writes/deletes.
Encryption hides content; it does not prevent deletion by someone with that ID.
Before opening this beyond the two-person use case, add request authorization,
rate limiting and a separate write/delete capability.
