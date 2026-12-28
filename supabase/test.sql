-- Prova delle regole di accesso con due utenti finti (anna possiede, bruno è invitato, carlo è un estraneo).
-- SQL Editor: scrivi "begin;", incolla schema.sql e poi questo file. Finisce con rollback: non resta niente nel database.
-- Se una regola non tiene, si ferma con "FALLITO"; se va tutto bene restituisce "regole ok".
create function pg_temp.sono(u uuid) returns void language sql as $$
  select set_config('request.jwt.claims', json_build_object('sub', u, 'role', 'authenticated')::text, true) $$;
-- true se il comando viene rifiutato oppure non tocca nessuna riga
create function pg_temp.negato(q text) returns boolean language plpgsql as $$
declare n bigint;
begin
  execute q; get diagnostics n = row_count; return n = 0;
exception when others then return true;
end $$;
create function pg_temp.verifica(ok boolean, cosa text) returns void language plpgsql as $$
begin if ok is not true then raise exception 'FALLITO: %', cosa; end if; end $$;

insert into auth.users (id, email, aud, role) values
  ('00000000-0000-4000-8000-00000000000a', 'anna@prova.test', 'authenticated', 'authenticated'),
  ('00000000-0000-4000-8000-00000000000b', 'bruno@prova.test', 'authenticated', 'authenticated'),
  ('00000000-0000-4000-8000-00000000000c', 'carlo@prova.test', 'authenticated', 'authenticated');

set local role authenticated;
do $$
declare
  a uuid := '00000000-0000-4000-8000-00000000000a'; b uuid := '00000000-0000-4000-8000-00000000000b'; c uuid := '00000000-0000-4000-8000-00000000000c';
  na uuid := '00000000-0000-4000-8000-0000000000a1'; nb1 uuid := '00000000-0000-4000-8000-0000000000b1'; pa uuid := '00000000-0000-4000-8000-0000000000a2'; pb uuid := '00000000-0000-4000-8000-0000000000b2';
  grande jsonb; salvato uuid;
begin
  perform pg_temp.sono(a);
  -- come fa l'app: inserisce o aggiorna, e rilegge la riga
  insert into notebooks (id, title, folder, pages) values (na, 'Fisica', 'Scuola', jsonb_build_array(pa))
    on conflict (id) do update set title = excluded.title returning id into salvato;
  perform pg_temp.verifica(salvato = na, 'quaderno nuovo salvato e riletto');
  insert into pages (id, nb, w, h, items) values (pa, na, 595, 842, '[{"t":"text","v":"ciao"}]');
  insert into storage.objects (bucket_id, name) values ('pdf', a || '/' || na || '.pdf');
  perform share_notebook(na, 'bruno@prova.test');

  perform pg_temp.sono(b);
  perform pg_temp.verifica((select count(*) from notebooks) = 0, 'invito non accettato: il quaderno non si vede');
  perform pg_temp.verifica((select title = 'Fisica' and sender = 'anna@prova.test' from my_invites()), 'elenco inviti');
  perform pg_temp.verifica(pg_temp.negato(format('update shares set accepted = true where nb = %L', na)), 'si accetta solo con accept_invite');
  perform accept_invite(na);
  perform pg_temp.verifica((select count(*) from pages where nb = na) = 1, 'dopo aver accettato si leggono le pagine');
  perform pg_temp.verifica((select count(*) from storage.objects where name = a || '/' || na || '.pdf') = 1, 'e il PDF');

  insert into notebooks (id, title) values (nb1, 'Di Bruno');
  update pages set nb = nb1, user_id = b, items = '[]' where id = pa;
  perform pg_temp.verifica((select nb = na and user_id = a and items = '[]' from pages where id = pa), 'pagina sottratta');
  update notebooks set deleted = true, folder = 'X', user_id = b, title = 'Fisica 2' where id = na;
  perform pg_temp.verifica((select not deleted and folder = 'Scuola' and user_id = a and title = 'Fisica 2' from notebooks where id = na), 'quaderno eliminato da un invitato');
  perform pg_temp.verifica(pg_temp.negato(format('delete from pages where id = %L', pa)), 'pagina cancellata');
  perform pg_temp.verifica(pg_temp.negato(format('update storage.objects set name = %L where name = %L', b || '/rubato.pdf', a || '/' || na || '.pdf')), 'file spostato');
  insert into pages (id, nb, user_id, w, h) values (pb, na, c, 595, 842);
  perform pg_temp.verifica((select user_id = a from pages where id = pb), 'la pagina aggiunta è del proprietario del quaderno');
  insert into storage.objects (bucket_id, name) values ('pdf', a || '/' || na || '/audio1');
  perform pg_temp.verifica(pg_temp.negato(format('insert into storage.objects (bucket_id, name) values (''pdf'', %L)', a || '/' || nb1 || '/x')), 'file nello spazio di un altro');
  perform pg_temp.verifica(pg_temp.negato(format('select share_notebook(%L, ''carlo@prova.test'')', na)), 'ri-condivisione');

  perform pg_temp.verifica(pg_temp.negato(format('insert into notebooks (id, user_id, title) values (%L, %L, ''x'') returning id', gen_random_uuid(), a)), 'quaderno creato a nome di un altro');
  perform pg_temp.verifica(pg_temp.negato(format('insert into notebooks (id, pages) values (%L, ''null'')', gen_random_uuid())), 'quaderno malformato');
  perform pg_temp.verifica(pg_temp.negato(format('insert into pages (id, nb, w, h, pc) values (%L, %L, 1, 1, ''"><img>'')', gen_random_uuid(), nb1)), 'colore malformato');
  perform pg_temp.verifica(pg_temp.negato('select * from quotas'), 'quote leggibili');
  select jsonb_agg(md5(i::text) || md5((i + 1000000)::text)) into grande from generate_series(1, 400000) i;
  insert into pages (id, nb, w, h, items) values (gen_random_uuid(), nb1, 1, 1, grande);
  perform pg_temp.verifica(pg_temp.negato(format('insert into pages (id, nb, w, h, items) select gen_random_uuid(), nb, 1, 1, items from pages where nb = %L', nb1))
    or pg_temp.negato(format('insert into pages (id, nb, w, h, items) select gen_random_uuid(), nb, 1, 1, items from pages where nb = %L', nb1)), 'limite di spazio per le note');
  update pages set items = '[]' where nb = nb1;

  perform pg_temp.sono(c);
  perform pg_temp.verifica((select count(*) from notebooks) + (select count(*) from pages) + (select count(*) from shares) + (select count(*) from storage.objects) = 0, 'un estraneo vede qualcosa');
  perform pg_temp.verifica(pg_temp.negato(format('select accept_invite(%L)', na)), 'invito di un altro');

  perform pg_temp.sono(a);
  delete from shares where nb = na;
  perform pg_temp.sono(b);
  perform pg_temp.verifica((select count(*) from pages where nb = na) = 0, 'condivisione tolta');
end $$;
reset role;
insert into storage.objects (bucket_id, name, metadata) values ('pdf', '00000000-0000-4000-8000-00000000000b/pieno', '{"size": 209715200}');
set local role authenticated;
select pg_temp.sono('00000000-0000-4000-8000-00000000000b');
select pg_temp.verifica((select files_mb >= 200 and files_max = 200 from my_usage()), 'spazio usato');
select pg_temp.verifica(pg_temp.negato($$insert into storage.objects (bucket_id, name) values ('pdf', '00000000-0000-4000-8000-00000000000b/altro')$$), 'limite di spazio per i file');
reset role;
select 'regole ok' as esito;
rollback;
