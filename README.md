# Quaderno

App gratuita per prendere appunti a mano su iPad con Apple Pencil. Le note si vedono e si modificano anche da Mac e PC, nel browser. È una web app: si installa sull'iPad dalla schermata Home, funziona offline e si sincronizza quando c'è rete.

Costi: zero. Il codice gira su un hosting statico gratuito (GitHub Pages o Cloudflare Pages), le note stanno su Supabase col piano gratuito.

## Cosa fa

- Quaderni con carta bianca, a righe, a quadretti o a puntini, A4 verticale o orizzontale
- Penna sensibile alla pressione, evidenziatore trasparente, 8 colori più un selettore libero, spessore regolabile
- Gomma (cancella il tratto intero)
- Forme dritte: linea, freccia, rettangolo, ellisse
- Lazo: seleziona tratti, testi e foto; trascina per spostare, tira la maniglia in basso a destra per ridimensionare; menu per copiare, duplicare, eliminare; toccando un colore ricolori la selezione
- Caselle di testo e foto (anche dalla fotocamera dell'iPad)
- Import di PDF su cui scrivere sopra
- Export in PDF: su iPad apre il foglio di condivisione (AirDrop verso il Mac, File, Mail), su computer scarica il file
- Pannello pagine con miniature: sposta, duplica, elimina pagine
- Cartelle e ricerca per titolo nella libreria
- Annulla e ripeti (anche con tocco a due e tre dita), zoom con due dita
- Sync automatica tra dispositivi, ogni 15 secondi e dopo ogni modifica

## Come si usa su iPad

- La matita scrive, il dito scorre la pagina. Il pulsante con la mano attiva il disegno col dito: in quel caso si scorre con due dita.
- Due dita che si allargano: zoom. Tocco veloce con due dita: annulla. Con tre dita: ripeti.
- Il pallino in alto a destra indica la sync: verde sincronizzato, blu in corso, rosso errore, grigio offline o non collegato.

## Installazione (una volta sola, circa 15 minuti)

### 1. Crea il database su Supabase

1. Vai su supabase.com, crea un account gratuito e un nuovo progetto (regione: Europe, per esempio Frankfurt). Annota la password del database in un posto sicuro, all'app non serve.
2. Nel progetto apri **SQL Editor**, incolla tutto il contenuto di `supabase/schema.sql` e premi **Run**.
3. Apri **Project Settings > API** (o **API Keys**) e copia due valori: il **Project URL** e la chiave **anon** / **publishable**.
4. Apri `config.js` e incollali:

   ```js
   export const CONFIG = {
     supabaseUrl: 'https://xxxx.supabase.co',
     supabaseKey: 'la-chiave-anon',
   };
   ```

   La chiave anon è fatta per stare nel codice pubblico: i dati sono protetti dalle regole dello schema (ognuno vede solo i propri). Non usare mai la chiave `service_role`.

5. In **Authentication > Sign In / Providers > Email** puoi togliere "Confirm email" se non vuoi la mail di conferma. Se la lasci, imposta in **Authentication > URL Configuration** come Site URL l'indirizzo dell'app (punto 2).

### 2. Pubblica l'app (GitHub Pages)

1. Crea un account su github.com e un repository nuovo, per esempio `quaderno`.
2. **Add file > Upload files**: trascina tutto il contenuto della cartella `quaderno` (non la cartella stessa) e conferma.
3. **Settings > Pages**: Source "Deploy from a branch", branch `main`, cartella `/ (root)`, Save.
4. Dopo un minuto l'app è su `https://<tuo-utente>.github.io/quaderno/`.

Con il piano gratuito di GitHub il repository deve essere pubblico: si vede il codice, non le note, che stanno su Supabase. In alternativa Cloudflare Pages (Workers & Pages > Create > Pages > Upload assets) accetta la cartella trascinata e non richiede un repository.

### 3. Installa sui dispositivi

- **iPad**: apri l'indirizzo in Safari, tocca Condividi > **Aggiungi alla schermata Home**. Apri Quaderno dall'icona, tocca **Accedi**, poi **Registrati** la prima volta.
- **Mac e PC**: apri lo stesso indirizzo in Chrome, Edge o Safari e accedi con lo stesso account. Chrome ed Edge offrono "Installa app" nella barra degli indirizzi.

## Aggiornare l'app

Ricarica i file modificati sul repository. I dispositivi prendono la nuova versione alla seconda apertura (la prima scarica l'aggiornamento in background).

## Limiti da sapere

- Se modifichi la stessa pagina da due dispositivi nello stesso momento, resta l'ultima versione salvata. Pagine diverse dello stesso quaderno non danno problemi.
- La gomma cancella tratti interi, non porzioni.
- Le foto si salvano in JPEG: i PNG trasparenti diventano a fondo bianco.
- Sulle pagine PDF ruotate l'inchiostro nell'export può finire spostato.
- Eliminando un quaderno importato da PDF, il file originale resta nello storage di Supabase (Storage > pdf).
- Piano gratuito Supabase: 500 MB di database e 1 GB di file. I progetti gratuiti vanno in pausa dopo una settimana senza uso: si riattivano dalla dashboard, le note restano.
- Non ci sono ancora: riconoscimento e ricerca della scrittura a mano, registrazione audio, condivisione con altre persone, modelli di pagina oltre alle quattro carte. Le prime due richiedono servizi esterni, spesso a pagamento.

## Per sviluppatori

- Prova in locale: `node serve.mjs`, poi http://localhost:8095
- Test: `node --test tests/core.test.mjs`
- Struttura: `js/ink.js` geometria dei tratti (pura, testata), `js/editor.js` editor, `js/app.js` libreria e account, `js/sync.js` sync Supabase, `js/db.js` archivio locale IndexedDB, `js/pdfdoc.js` import ed export PDF, `sw.js` funzionamento offline.
- Librerie in `vendor/`, senza passaggi di build: pdf.js 4.10.38, pdf-lib 1.17.1, perfect-freehand 1.2.2, supabase-js 2.120.1.
