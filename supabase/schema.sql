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

-- Aggiunte successive (allegati, registrazioni, PDF aggiunti a un quaderno): su un database
-- già creato basta rieseguire tutto il file.
alter table public.notebooks add column if not exists files jsonb not null default '[]';
alter table public.pages add column if not exists pf text;
-- colore della carta e fori ad anelli (null = carta bianca, senza fori)
alter table public.pages add column if not exists pc text;
alter table public.pages add column if not exists holes boolean;
-- testo letto dalla scrittura a mano, per la ricerca (null = da leggere)
alter table public.pages add column if not exists txt text;

-- Quaderni condivisi: il proprietario resta chi l'ha creato, gli invitati leggono e scrivono.
create table if not exists public.shares (
  nb uuid not null references public.notebooks (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  email text not null,
  created_at timestamptz not null default now(),
  primary key (nb, user_id)
);

-- Gira come proprietario delle tabelle, quindi senza RLS: niente ricorsione dentro le policy.
create or replace function public.can_access_nb(x text) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from notebooks n
    where n.id::text = x
      and (n.user_id = auth.uid() or exists (select 1 from shares s where s.nb = n.id and s.user_id = auth.uid()))
  );
$$;

-- Chi modifica un quaderno condiviso non ne diventa il proprietario.
create or replace function public.keep_owner() returns trigger language plpgsql as $$
begin
  new.user_id = old.user_id;
  return new;
end $$;
drop trigger if exists notebooks_owner on public.notebooks;
create trigger notebooks_owner before update on public.notebooks for each row execute function public.keep_owner();
drop trigger if exists pages_owner on public.pages;
create trigger pages_owner before update on public.pages for each row execute function public.keep_owner();

alter table public.notebooks enable row level security;
alter table public.pages enable row level security;
alter table public.shares enable row level security;

drop policy if exists "solo le proprie righe" on public.notebooks;
drop policy if exists "notebooks: lettura" on public.notebooks;
drop policy if exists "notebooks: nuovi" on public.notebooks;
drop policy if exists "notebooks: modifica" on public.notebooks;
create policy "notebooks: lettura" on public.notebooks for select to authenticated using (public.can_access_nb(id::text));
create policy "notebooks: nuovi" on public.notebooks for insert to authenticated with check (user_id = auth.uid());
create policy "notebooks: modifica" on public.notebooks for update to authenticated
  using (public.can_access_nb(id::text)) with check (public.can_access_nb(id::text));

drop policy if exists "solo le proprie righe" on public.pages;
drop policy if exists "pages: quaderni accessibili" on public.pages;
create policy "pages: quaderni accessibili" on public.pages for all to authenticated
  using (public.can_access_nb(nb::text)) with check (public.can_access_nb(nb::text));

-- Le condivisioni le vede (e le toglie) il proprietario del quaderno o l'invitato; si creano solo con share_notebook.
drop policy if exists "shares: proprietario o invitato" on public.shares;
create policy "shares: proprietario o invitato" on public.shares for select to authenticated
  using (user_id = auth.uid() or exists (select 1 from public.notebooks n where n.id = nb and n.user_id = auth.uid()));
drop policy if exists "shares: rimozione" on public.shares;
create policy "shares: rimozione" on public.shares for delete to authenticated
  using (user_id = auth.uid() or exists (select 1 from public.notebooks n where n.id = nb and n.user_id = auth.uid()));

grant select, insert, update, delete on public.notebooks, public.pages to authenticated;
grant select, delete on public.shares to authenticated;

create or replace function public.share_notebook(nb_id uuid, target_email text) returns void
language plpgsql security definer set search_path = public as $$
declare target uuid;
begin
  if not exists (select 1 from notebooks where id = nb_id and user_id = auth.uid()) then
    raise exception 'Solo chi ha creato il quaderno può condividerlo';
  end if;
  select id into target from auth.users where lower(email) = lower(trim(target_email));
  if target is null then
    raise exception 'Nessun account Quaderno con questa email: chiedi prima di registrarsi';
  end if;
  if target = auth.uid() then
    raise exception 'Questa è la tua email';
  end if;
  insert into shares (nb, user_id, email) values (nb_id, target, lower(trim(target_email))) on conflict do nothing;
  -- l'invitato scarica solo le righe cambiate dal suo ultimo aggiornamento: le "tocco" perché arrivino
  update notebooks set updated_at = now() where id = nb_id;
  update pages set updated_at = now() where nb = nb_id;
end $$;
revoke execute on function public.share_notebook(uuid, text) from public, anon;
grant execute on function public.share_notebook(uuid, text) to authenticated;

-- File (PDF, allegati, registrazioni): bucket privato "pdf".
--   <id proprietario>/<id quaderno>.pdf   PDF importato all'inizio
--   <id proprietario>/<id quaderno>/<id file>   allegati, audio, PDF aggiunti dopo
insert into storage.buckets (id, name, public) values ('pdf', 'pdf', false) on conflict (id) do nothing;

drop policy if exists "pdf: solo i propri file" on storage.objects;
drop policy if exists "file: quaderni accessibili" on storage.objects;
create policy "file: quaderni accessibili" on storage.objects for all to authenticated
  using (bucket_id = 'pdf' and ((storage.foldername(name))[1] = auth.uid()::text
    or public.can_access_nb(coalesce((storage.foldername(name))[2], split_part(storage.filename(name), '.', 1)))))
  with check (bucket_id = 'pdf' and ((storage.foldername(name))[1] = auth.uid()::text
    or public.can_access_nb(coalesce((storage.foldername(name))[2], split_part(storage.filename(name), '.', 1)))));

-- Avvisi tra i dispositivi dello stesso utente ("ho salvato"): ognuno usa solo il proprio canale privato.
drop policy if exists "canale personale: ascolto" on realtime.messages;
create policy "canale personale: ascolto" on realtime.messages for select to authenticated
  using (realtime.topic() = 'user:' || (select auth.uid())::text and extension = 'broadcast');
drop policy if exists "canale personale: invio" on realtime.messages;
create policy "canale personale: invio" on realtime.messages for insert to authenticated
  with check (realtime.topic() = 'user:' || (select auth.uid())::text and extension = 'broadcast');
