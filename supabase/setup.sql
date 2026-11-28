-- Forge: scene table (see CLAUDE.md). Paste into Supabase → SQL Editor → Run.
create table if not exists public.scene (
  id int primary key,
  data jsonb not null default '{"shapes":[]}'
);

insert into public.scene (id) values (1)
on conflict (id) do nothing;

-- Realtime: broadcast changes on scene to subscribed viewers.
alter publication supabase_realtime add table public.scene;

-- Row level security: anyone may read (viewer uses the anon key);
-- all writes go through the API with the service role key, which bypasses RLS.
alter table public.scene enable row level security;
create policy "scene is readable by anyone" on public.scene
  for select using (true);

-- Table privileges: newer Supabase projects don't grant these automatically.
grant select on public.scene to anon, authenticated;
grant select, insert, update, delete on public.scene to service_role;
