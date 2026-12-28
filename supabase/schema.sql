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
-- Chi riceve un quaderno deve accettarlo: prima non gli arriva niente.
alter table public.shares add column if not exists accepted boolean not null default false;

create or replace function public.can_access_nb(x text) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from notebooks n
    where n.id::text = x
      and (n.user_id = auth.uid() or exists (select 1 from shares s where s.nb = n.id and s.user_id = auth.uid() and s.accepted))
  );
$$;

-- Chi modifica un quaderno condiviso non ne diventa il proprietario, non lo elimina e non lo cambia di cartella.
create or replace function public.keep_owner() returns trigger language plpgsql as $$
begin
  new.user_id = old.user_id;
  if old.user_id <> auth.uid() then
    new.deleted = old.deleted;
    new.folder = old.folder;
  end if;
  return new;
end $$;
-- Una pagina resta nel suo quaderno e appartiene a chi possiede il quaderno, anche se la aggiunge un invitato.
create or replace function public.keep_page() returns trigger language plpgsql as $$
begin
  if tg_op = 'UPDATE' then
    new.nb = old.nb;
    new.user_id = old.user_id;
  else
    new.user_id = coalesce((select n.user_id from public.notebooks n where n.id = new.nb), auth.uid());
  end if;
  return new;
end $$;
drop trigger if exists notebooks_owner on public.notebooks;
create trigger notebooks_owner before update on public.notebooks for each row execute function public.keep_owner();
drop trigger if exists pages_owner on public.pages;
create trigger pages_owner before insert or update on public.pages for each row execute function public.keep_page();

-- Forma dei dati: una riga malformata bloccherebbe l'app di chi la riceve.
alter table public.notebooks drop constraint if exists notebooks_forma;
alter table public.notebooks add constraint notebooks_forma check (
  jsonb_typeof(pages) = 'array' and jsonb_typeof(files) = 'array' and length(title) <= 1000 and length(folder) <= 1000
  and octet_length(pages::text) + octet_length(files::text) < 2000000);
alter table public.pages drop constraint if exists pages_forma;
alter table public.pages add constraint pages_forma check (
  jsonb_typeof(items) = 'array' and coalesce(pc, '') ~ '^(#[0-9a-fA-F]{6})?$' and w between 1 and 20000 and h between 1 and 20000);

-- Spazio per account: 50 MB di note e 200 MB di file, se in "quotas" non c'è una riga con altri valori.
-- La tabella si modifica solo da qui (SQL Editor o Table Editor), nessun utente la vede.
create table if not exists public.quotas (
  user_id uuid primary key references auth.users (id) on delete cascade,
  notes_mb integer not null,
  files_mb integer not null
);
alter table public.quotas enable row level security;
revoke all on public.quotas from anon, authenticated;

create or replace function public.check_quota() returns trigger
language plpgsql security definer set search_path = public as $$
declare u uuid;
begin
  -- chi è oltre il limite può sempre alleggerire o eliminare
  if tg_op = 'UPDATE' then
    if (select sum(pg_column_size(n.*)) from new_rows n) <= (select sum(pg_column_size(o.*)) from old_rows o) + 1000 then
      return null;
    end if;
  end if;
  for u in select distinct user_id from new_rows loop
    if (select coalesce(sum(pg_column_size(items) + coalesce(pg_column_size(txt), 0) + 200), 0) from pages where user_id = u)
      + (select coalesce(sum(pg_column_size(pages) + pg_column_size(files) + 200), 0) from notebooks where user_id = u)
      > coalesce((select notes_mb from quotas where user_id = u), 50) * 1048576::bigint then
      raise exception 'spazio per le note esaurito';
    end if;
  end loop;
  return null;
end $$;
drop trigger if exists notebooks_quota_new on public.notebooks;
create trigger notebooks_quota_new after insert on public.notebooks referencing new table as new_rows for each statement execute function public.check_quota();
drop trigger if exists notebooks_quota_edit on public.notebooks;
create trigger notebooks_quota_edit after update on public.notebooks referencing old table as old_rows new table as new_rows for each statement execute function public.check_quota();
drop trigger if exists pages_quota_new on public.pages;
create trigger pages_quota_new after insert on public.pages referencing new table as new_rows for each statement execute function public.check_quota();
drop trigger if exists pages_quota_edit on public.pages;
create trigger pages_quota_edit after update on public.pages referencing old table as old_rows new table as new_rows for each statement execute function public.check_quota();

alter table public.notebooks enable row level security;
alter table public.pages enable row level security;
alter table public.shares enable row level security;

drop policy if exists "solo le proprie righe" on public.notebooks;
drop policy if exists "notebooks: lettura" on public.notebooks;
drop policy if exists "notebooks: nuovi" on public.notebooks;
drop policy if exists "notebooks: modifica" on public.notebooks;
-- user_id si confronta sulla riga stessa: durante l'inserimento can_access_nb non vede ancora il quaderno nuovo,
-- e l'app, che rilegge quello che salva, se lo vedrebbe rifiutare.
create policy "notebooks: lettura" on public.notebooks for select to authenticated
  using (user_id = (select auth.uid()) or public.can_access_nb(id::text));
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

-- L'app segna le righe come eliminate, non le cancella mai davvero.
grant select, insert, update on public.notebooks, public.pages to authenticated;
revoke delete, truncate on public.notebooks, public.pages from anon, authenticated;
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
  if (select count(*) from shares s join notebooks n on n.id = s.nb where n.user_id = auth.uid() and s.created_at > now() - interval '1 day') >= 20 then
    raise exception 'Hai già mandato 20 inviti oggi: riprova domani';
  end if;
  insert into shares (nb, user_id, email) values (nb_id, target, lower(trim(target_email))) on conflict do nothing;
end $$;
revoke execute on function public.share_notebook(uuid, text) from public, anon;
grant execute on function public.share_notebook(uuid, text) to authenticated;

create or replace function public.my_invites() returns table (nb uuid, title text, sender text)
language sql stable security definer set search_path = public as $$
  select n.id, left(n.title, 100), u.email::text
  from shares s join notebooks n on n.id = s.nb join auth.users u on u.id = n.user_id
  where s.user_id = auth.uid() and not s.accepted and not n.deleted
  order by s.created_at limit 20;
$$;
revoke execute on function public.my_invites() from public, anon;
grant execute on function public.my_invites() to authenticated;

create or replace function public.accept_invite(nb_id uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  update shares set accepted = true where nb = nb_id and user_id = auth.uid();
  if not found then
    raise exception 'Invito non più valido';
  end if;
  -- l'invitato scarica solo le righe cambiate dal suo ultimo aggiornamento: le "tocco" perché arrivino
  update notebooks set updated_at = now() where id = nb_id;
  update pages set updated_at = now() where nb = nb_id;
end $$;
revoke execute on function public.accept_invite(uuid) from public, anon;
grant execute on function public.accept_invite(uuid) to authenticated;

-- File (PDF, allegati, registrazioni): bucket privato "pdf".
--   <id proprietario>/<id quaderno>.pdf   PDF importato all'inizio
--   <id proprietario>/<id quaderno>/<id file>   allegati, audio, PDF aggiunti dopo
insert into storage.buckets (id, name, public, file_size_limit) values ('pdf', 'pdf', false, 52428800)
  on conflict (id) do update set public = false, file_size_limit = 52428800;

create or replace function public.files_left(uid text) returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((select sum((o.metadata->>'size')::bigint) from storage.objects o where o.bucket_id = 'pdf' and (storage.foldername(o.name))[1] = uid), 0)
    < coalesce((select q.files_mb from quotas q where q.user_id::text = uid), 200) * 1048576::bigint;
$$;
revoke execute on function public.files_left(text) from public, anon;
grant execute on function public.files_left(text) to authenticated;

-- Spazio usato da chi chiama e suo massimo, per le Impostazioni dell'app.
-- shortcut: 500 e 1024 MB sono il piano gratuito intero, diviso tra tutti gli account; alzali se passi a pagamento.
create or replace function public.my_usage() returns table (notes_mb numeric, notes_max integer, files_mb numeric, files_max integer)
language sql stable security definer set search_path = public as $$
  select round(((select coalesce(sum(pg_column_size(n.*)), 0) from notebooks n where n.user_id = auth.uid())
      + (select coalesce(sum(pg_column_size(p.*)), 0) from pages p where p.user_id = auth.uid())) / 1048576.0, 1),
    least(coalesce((select q.notes_mb from quotas q where q.user_id = auth.uid()), 50), 500),
    round((select coalesce(sum((o.metadata->>'size')::bigint), 0) from storage.objects o
      where o.bucket_id = 'pdf' and (storage.foldername(o.name))[1] = auth.uid()::text) / 1048576.0, 1),
    least(coalesce((select q.files_mb from quotas q where q.user_id = auth.uid()), 200), 1024);
$$;
revoke execute on function public.my_usage() from public, anon;
grant execute on function public.my_usage() to authenticated;

drop policy if exists "pdf: solo i propri file" on storage.objects;
drop policy if exists "file: quaderni accessibili" on storage.objects;
drop policy if exists "file: lettura" on storage.objects;
create policy "file: lettura" on storage.objects for select to authenticated
  using (bucket_id = 'pdf' and ((storage.foldername(name))[1] = auth.uid()::text
    or public.can_access_nb(coalesce((storage.foldername(name))[2], split_part(storage.filename(name), '.', 1)))));
-- Un invitato aggiunge file solo nella cartella del proprietario del quaderno; sostituirli o cancellarli può solo il proprietario.
drop policy if exists "file: nuovi" on storage.objects;
create policy "file: nuovi" on storage.objects for insert to authenticated
  with check (bucket_id = 'pdf' and public.files_left((storage.foldername(name))[1]) and ((storage.foldername(name))[1] = auth.uid()::text
    or exists (select 1 from public.notebooks n where n.user_id::text = (storage.foldername(objects.name))[1]
      and n.id::text = (storage.foldername(objects.name))[2] and public.can_access_nb(n.id::text))));
drop policy if exists "file: modifica" on storage.objects;
create policy "file: modifica" on storage.objects for update to authenticated
  using (bucket_id = 'pdf' and (storage.foldername(name))[1] = auth.uid()::text)
  with check (bucket_id = 'pdf' and (storage.foldername(name))[1] = auth.uid()::text and public.files_left(auth.uid()::text));
drop policy if exists "file: cancellazione" on storage.objects;
create policy "file: cancellazione" on storage.objects for delete to authenticated
  using (bucket_id = 'pdf' and (storage.foldername(name))[1] = auth.uid()::text);

-- Avvisi tra i dispositivi dello stesso utente ("ho salvato"): ognuno usa solo il proprio canale privato.
drop policy if exists "canale personale: ascolto" on realtime.messages;
create policy "canale personale: ascolto" on realtime.messages for select to authenticated
  using (realtime.topic() = 'user:' || (select auth.uid())::text and extension = 'broadcast');
drop policy if exists "canale personale: invio" on realtime.messages;
create policy "canale personale: invio" on realtime.messages for insert to authenticated
  with check (realtime.topic() = 'user:' || (select auth.uid())::text and extension = 'broadcast');
