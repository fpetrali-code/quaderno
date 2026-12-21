-- Quaderno: tabelle e regole di accesso.
-- Supabase > SQL Editor > New query: incolla tutto e premi Run. Si può rieseguire senza danni.

create table if not exists public.notebooks (
  id uuid primary key,
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  title text not null default '',
  folder text not null default '',
  paper text not null default 'blank',
  pdf boolean not null default false,
  pages jsonb not null default '[]',
  created timestamptz,
  deleted boolean not null default false,
  updated_at timestamptz not null default now()
);

create table if not exists public.pages (
  id uuid primary key,
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  nb uuid not null,
  bg text not null default 'blank',
  pp integer,
  w real not null,
  h real not null,
  items jsonb not null default '[]',
  deleted boolean not null default false,
  updated_at timestamptz not null default now()
);

create index if not exists notebooks_user_updated on public.notebooks (user_id, updated_at);
create index if not exists pages_user_updated on public.pages (user_id, updated_at);

-- L'ora di modifica la decide il server, così gli orologi dei dispositivi non contano.
create or replace function public.touch_updated_at() returns trigger language plpgsql as $$
begin
  new.updated_at = now();
  return new;
end $$;

drop trigger if exists notebooks_touch on public.notebooks;
create trigger notebooks_touch before insert or update on public.notebooks for each row execute function public.touch_updated_at();
drop trigger if exists pages_touch on public.pages;
create trigger pages_touch before insert or update on public.pages for each row execute function public.touch_updated_at();

-- Ognuno vede e modifica solo le proprie righe.
alter table public.notebooks enable row level security;
alter table public.pages enable row level security;

drop policy if exists "solo le proprie righe" on public.notebooks;
create policy "solo le proprie righe" on public.notebooks for all to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());

drop policy if exists "solo le proprie righe" on public.pages;
create policy "solo le proprie righe" on public.pages for all to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());

grant select, insert, update, delete on public.notebooks, public.pages to authenticated;

-- PDF importati: cartella privata, una sottocartella per utente (<id utente>/<id quaderno>.pdf).
insert into storage.buckets (id, name, public) values ('pdf', 'pdf', false) on conflict (id) do nothing;

drop policy if exists "pdf: solo i propri file" on storage.objects;
create policy "pdf: solo i propri file" on storage.objects for all to authenticated
  using (bucket_id = 'pdf' and (storage.foldername(name))[1] = auth.uid()::text)
  with check (bucket_id = 'pdf' and (storage.foldername(name))[1] = auth.uid()::text);
