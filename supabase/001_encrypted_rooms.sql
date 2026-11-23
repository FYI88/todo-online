-- Run once in Supabase SQL Editor. This does not touch Vercel Blob.
begin;

create table if not exists public.todo_rooms (
  room_id text primary key check (room_id ~ '^[a-f0-9]{32}$'),
  encrypted_blob text not null
    check (octet_length(encrypted_blob) between 8 and 3000000)
    check (encrypted_blob ~ '^v1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$'),
  revision bigint not null default 1 check (revision > 0),
  updated_at timestamptz not null default now()
);

alter table public.todo_rooms enable row level security;
-- Only the trusted server may access ciphertext. No anonymous policies.
revoke all on public.todo_rooms from anon, authenticated;
grant select, insert, update, delete on public.todo_rooms to service_role;

commit;

-- Verification (run as the SQL Editor's postgres user):
select relrowsecurity as rls_enabled
from pg_class where oid = 'public.todo_rooms'::regclass;
select grantee, privilege_type
from information_schema.role_table_grants
where table_schema = 'public' and table_name = 'todo_rooms'
  and grantee in ('anon', 'authenticated', 'service_role');
