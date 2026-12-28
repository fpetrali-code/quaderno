# GrafiteNote

App gratuita per prendere appunti a mano su iPad con Apple Pencil. Le note si vedono e si modificano anche da Mac e PC, nel browser. È una web app: si installa sull'iPad dalla schermata Home, funziona offline e si sincronizza quando c'è rete.

Costi: zero. Il codice gira su un hosting statico gratuito (GitHub Pages o Cloudflare Pages), le note stanno sul dispositivo e nel tuo OneDrive.

## Cosa fa

- Quaderni A4 verticali o orizzontali con 13 modelli di pagina: bianca, righe, quadretti, puntini, Cornell (parole chiave a sinistra, appunti a destra, riassunto in basso), a punti (righe con rientri), mappa mentale, tabella, frasi numerate, riquadri, a flusso, lista attività, pentagramma
- Colore della carta (bianca, avorio, gialla, azzurra, verde, rosa, grigia) e fori ad anelli sul margine
- Ogni pagina ha il suo modello: "Aggiungi pagina" → "Scegli modello…" per una pagina nuova o per cambiare quella corrente
- Penna sensibile alla pressione, stilografica (lo spessore cambia con la pressione e la direzione, attacco e stacco affusolati), evidenziatore trasparente, 8 colori più un selettore libero, spessore regolabile
- Gomma (cancella il tratto intero)
- Scrivi: penna, stilografica, matita, pennarello, pennello, evidenziatore, ognuno con spessore fine, medio, grosso o a piacere e tratto continuo, tratteggiato o punteggiato
- Forme: 27 già pronte tra linee, figure geometriche, simboli per diagrammi e assi cartesiani. Trascina per la misura, tocca per averne una già pronta
- Riempi: tocca dentro una forma chiusa (anche fatta a mano) per colorarla, ritocca con lo stesso colore per svuotarla. Non riempie le aree chiuse da più tratti separati
- Tabelle e grafici a barre, a linee e a torta: "Inserisci" (+). Per modificarli selezionali con il lazo e tocca "Modifica", oppure toccali con lo strumento Testo
- Lazo: seleziona tratti, testi e foto; trascina per spostare, tira la maniglia in basso a destra per ridimensionare; menu per copiare, duplicare, eliminare; toccando un colore ricolori la selezione
- Caselle di testo e foto (anche dalla fotocamera dell'iPad)
- Import di PDF su cui scrivere sopra, anche più file insieme
- Import di immagini (una pagina per foto), Word (.docx) e PowerPoint (.pptx) convertiti in PDF: la conversione è approssimata, per un risultato fedele salva prima in PDF
- Storico da GoodNotes: "Importa" legge i quaderni `.goodnotes` e gli zip del backup (le cartelle dello zip diventano cartelle). Tratti, testi, forme e foto restano modificabili, lo sfondo e le registrazioni arrivano con il quaderno. Non passano i "documenti di testo" di GoodNotes: per quelli usa l'export in PDF. Alla fine l'app elenca gli elementi che non è riuscita a leggere. Il formato non è pubblico: il lettore segue la [descrizione di goodnotes-codec](https://github.com/Taylor-Nilsen/goodnotes-codec) e un aggiornamento di GoodNotes può richiedere modifiche.
- Pagine aggiunte a un quaderno esistente da immagini, PDF, Word o PowerPoint (pulsante "Aggiungi pagina")
- Registrazione audio ("Inserisci" → "Registra audio") e allegati di qualsiasi tipo ("Inserisci" → "Allegati e registrazioni"): restano nel quaderno e si sincronizzano
- Per passare un quaderno a un'altra persona: menu ⋯, "Esporta copia modificabile", e mandale il file. Con "Importa" diventa un suo quaderno, separato dal tuo
- Export in PDF: su iPad apre il foglio di condivisione (AirDrop verso il Mac, File, Mail), su computer scarica il file
- Pannello pagine con miniature: sposta, duplica, elimina pagine
- Cartelle nella libreria: "Nuova cartella" per crearle, menu ⋯ per rinominarle, unirle o eliminarle (i quaderni restano). Le cartelle ancora vuote si vedono solo sul dispositivo dove le crei
- Copie: ogni quaderno aperto si salva su OneDrive anche in PDF e in copia modificabile `.grafitenote` (vedi sotto)
- Copia modificabile: menu ⋯ → "Esporta copia modificabile". "Importa" la riapre come quaderno nuovo, con tratti, allegati e registrazioni
- Ricerca per titolo e nel contenuto: testo digitato e scrittura a mano. La scrittura la legge l'app iPad quando torni alla libreria, poi si cerca da tutti i dispositivi; toccando il risultato si apre la pagina giusta
- Continuità: nella libreria "Continua da iPad" riapre l'ultimo quaderno alla pagina dove eri. Con Handoff attivo il Mac mostra l'icona nel Dock
- Forme a mano: disegna una linea, un rettangolo o un'ellisse e tieni ferma la penna mezzo secondo, si raddrizza
- Audio collegato agli appunti: se scrivi mentre registri, seleziona il tratto con il lazo e "Ascolta" fa partire l'audio da quel momento
- "Chiedi all'AI" con Claude, ChatGPT o Gemini (pulsante a stella)
- Impostazioni: OneDrive, cosa sincronizzare, file ancora da caricare, copie, spazio usato, versione, copia dei dati per l'assistenza
- Annulla e ripeti (anche con tocco a due e tre dita), zoom con due dita
- Sync automatica tra dispositivi attraverso il tuo OneDrive, con un controllo ogni 15 secondi

## Come si usa su iPad

- La matita scrive, il dito scorre la pagina. Il pulsante con la mano attiva il disegno col dito: in quel caso si scorre con due dita.
- Due dita che si allargano: zoom. Tocco veloce con due dita: annulla. Con tre dita: ripeti.
- Il pallino in alto a destra indica la sync: verde sincronizzato, blu in corso, rosso errore, grigio offline o non collegato.

## Installazione (una volta sola, circa 15 minuti)

### 1. Registra l'app da Microsoft

Serve perché GrafiteNote possa chiedere l'accesso alla sua cartella in OneDrive: vedi "OneDrive" più sotto. L'ID va in `config.js`. Senza, l'app funziona solo in locale.

### 2. Pubblica l'app (GitHub Pages)

1. Crea un account su github.com e un repository nuovo, per esempio `quaderno`.
2. **Add file > Upload files**: trascina tutto il contenuto della cartella `quaderno` (non la cartella stessa) e conferma.
3. **Settings > Pages**: Source "Deploy from a branch", branch `main`, cartella `/ (root)`, Save.
4. Dopo un minuto l'app è su `https://<tuo-utente>.github.io/quaderno/`.

Con il piano gratuito di GitHub il repository deve essere pubblico: si vede il codice, non le note, che stanno nel OneDrive di chi scrive. In alternativa Cloudflare Pages (Workers & Pages > Create > Pages > Upload assets) accetta la cartella trascinata e non richiede un repository.

Il sito si pubblica anche su Plesk (`grafitenote.golduck.it`): l'estensione Git del dominio segue `main` in modalità automatica e un webhook di GitHub la avvisa a ogni push. Se un aggiornamento non arriva: Settings > Webhooks > Recent Deliveries su GitHub, oppure "Estrai ora" nella pagina Git di Plesk. `.htaccess` contiene i tipi di file che servono ad Apache.

### 3. Installa sui dispositivi

- **iPad**: apri l'indirizzo in Safari, tocca Condividi > **Aggiungi alla schermata Home**. Apri GrafiteNote dall'icona, tocca **Collega** e accedi al tuo account Microsoft.
- **Mac e PC**: apri lo stesso indirizzo in Chrome, Edge o Safari e collega lo stesso account Microsoft. Chrome ed Edge offrono "Installa app" nella barra degli indirizzi.

## Aggiornare l'app

Ricarica i file modificati sul repository. I dispositivi prendono la nuova versione alla seconda apertura (la prima scarica l'aggiornamento in background).

## App per iPad

La cartella `ios` è la stessa app impacchettata con Capacitor 9, con in più il foglio di condivisione nativo e il doppio tocco (o la pressione laterale) della Apple Pencil, che segue la scelta fatta in Impostazioni > Apple Pencil.

- `npm run ios` copia i file web in `www/` e aggiorna il progetto Xcode (serve Node 24).
- A ogni push GitHub la compila su un Mac in cloud (`.github/workflows/ios.yml`).
- `node scripts/icons.mjs` rigenera le icone da `icons/src/`.
- Per installarla su iPad serve un account Apple Developer (99 € l'anno) e l'invio a TestFlight.

## Assistente nell'app iPad

Nell'editor dell'app iPad, il pulsante con la stella trascrive la scrittura a mano in testo. Su iPad con Apple Intelligence (iPadOS 26, chip M1, A17 Pro o successivi) riassume anche la pagina o il quaderno (prime 20 pagine) e risponde a domande. Le trascrizioni delle registrazioni in un'altra lingua vengono tradotte in italiano dal traduttore di iPadOS (serve iPadOS 18; la prima volta per una lingua l'iPad chiede di scaricarla).

Tutto gira sull'iPad con i motori di Apple: gratis, senza chiavi, le note non escono dal dispositivo. Queste voci non ci sono nel browser.

## Claude, ChatGPT o Gemini

Il pulsante con la stella, "Chiedi a Claude, ChatGPT o Gemini…", prepara il PDF della pagina o del quaderno e copia la richiesta; la conversazione avviene nell'app o nel sito che scegli, con il tuo account e senza chiavi. "Incolla la risposta come pagina" riporta la risposta nel quaderno. La scelta viene ricordata.

Per far leggere e scrivere i quaderni direttamente all'AI, dal computer, c'è il connettore qui sotto: funziona con Claude, con Codex (ChatGPT) e con Gemini CLI.

## OneDrive

Ogni persona collega il suo account Microsoft, personale o aziendale. GrafiteNote vede solo la sua cartella, `App/GrafiteNote` ("Apps" se l'account è in inglese):

- `sync/note`: un file per quaderno e uno per pagina. È quello che tiene allineati i dispositivi, non modificarlo a mano. Le versioni precedenti di una pagina si recuperano dalla cronologia versioni di OneDrive
- `sync/file`: PDF importati, registrazioni e allegati
- fuori da `sync`: le copie dei quaderni in PDF e `.grafitenote`, salvate quando torni alla libreria. "Apri copia" ne riapre una come quaderno nuovo

Se cancelli per sbaglio qualcosa da `sync`, il primo dispositivo che si sincronizza lo ricarica. L'app non cancella mai niente da OneDrive.

L'app si registra una volta sola e gli ID vanno in `config.js` (sono pubblici; **non** inserire mai un "client secret"). Google Drive, se registrato, riceve solo le copie: la sincronizzazione passa da OneDrive.

**Google** ([console.cloud.google.com](https://console.cloud.google.com)): crea un progetto, attiva "Google Drive API", configura la schermata di consenso (utenti esterni, ambito `drive.file`) e pubblicala in produzione. Poi crea due ID client OAuth:
- "Applicazione web", URI di reindirizzamento `https://fpetrali-code.github.io/quaderno/oauth.html` → `googleClientId`
- "iOS", bundle ID `it.golduck.grafitenote` → `googleIosClientId`

**Microsoft** ([entra.microsoft.com](https://entra.microsoft.com) → Registrazioni app): nuova registrazione "GrafiteNote", account di qualsiasi organizzazione e personali. In Autenticazione aggiungi due piattaforme:
- "Applicazione a pagina singola" con lo stesso indirizzo `oauth.html`
- "iOS/macOS" con bundle ID `it.golduck.grafitenote`

Il permesso (`Files.ReadWrite.AppFolder`) lo chiede l'app all'accesso. L'ID applicazione va in `microsoftClientId`. Finché l'autore non è verificato da Microsoft, chi usa l'account di un'altra azienda può aver bisogno dell'ok del suo amministratore.

Durata dell'accesso: nell'app iPad resta attivo. Nel browser Microsoft scade dopo un giorno (Google dopo un'ora): il pulsante in alto diventa "Ricollega", e se il browser ricorda l'account la finestra si chiude da sola. Un accesso più lungo richiederebbe un server con una chiave segreta.

## Claude

### Connettore per Claude Desktop e Claude Code

Nella cartella `mcp` c'è un connettore che permette a Claude di elencare, leggere (anche la scrittura a mano, come immagine), cercare e creare quaderni. Legge la cartella di GrafiteNote dentro il OneDrive del computer, quindi serve il client OneDrive con lo stesso account collegato nell'app; non chiede password. Rientra nell'abbonamento Claude, senza costi in più. Funziona sul computer dove lo installi.

1. Una volta sola: `cd mcp`, poi `npm install`. Se la cartella non viene trovata da sola, indicala con la variabile `GRAFITENOTE_DIR` (quella che finisce con `GrafiteNote/sync`).
2. Claude Code: `claude mcp add --scope user quaderno -- node C:/progetti/quaderno/mcp/server.mjs`
3. Claude Desktop: Impostazioni > Sviluppatore > Modifica configurazione, e aggiungi:

```json
{ "mcpServers": { "quaderno": { "command": "node", "args": ["C:/progetti/quaderno/mcp/server.mjs"] } } }
```

Poi riavvia Claude Desktop.

4. ChatGPT, tramite Codex (accesso con l'account ChatGPT): `codex mcp add quaderno -- node C:/progetti/quaderno/mcp/server.mjs`. Il sito e l'app di ChatGPT accettano solo connettori su internet, e solo con i piani aziendali.
5. Gemini CLI: `gemini mcp add -s user quaderno node C:/progetti/quaderno/mcp/server.mjs`. Da giugno 2026 Google l'ha sostituito con Antigravity CLI per chi non ha un piano a pagamento.

Esempi: "riassumi il quaderno Fisica", "cerca dove ho scritto preventivo", "crea un quaderno Riunione con questi punti".

## Limiti da sapere

- Se modifichi la stessa pagina da due dispositivi nello stesso momento, resta l'ultima versione salvata. Se due dispositivi aggiungono, tolgono o spostano pagine dello stesso quaderno nello stesso momento, vale l'ultimo elenco salvato e una pagina nuova può non comparire.
- La gomma cancella tratti interi, non porzioni.
- Le foto si salvano in JPEG: i PNG trasparenti diventano a fondo bianco.
- Sulle pagine PDF ruotate l'inchiostro nell'export può finire spostato.
- Eliminando un quaderno, un allegato o una registrazione, il file resta in OneDrive (`sync/file`).
- File oltre 250 MB restano solo sul dispositivo dove li hai aggiunti.
- Su iPad la registrazione si ferma se l'app va in background o lo schermo si blocca.
- Non si può lavorare in due sullo stesso quaderno: si manda una copia.
- Lo spazio è quello del tuo OneDrive (5 GB con un account Microsoft gratuito). Se finisce, le note restano sul dispositivo e l'app lo segnala.
- La ricerca nella scrittura a mano dipende da quanto l'iPad riconosce la calligrafia, e trova solo le pagine già lette da un iPad con l'app.
- Non ci sono ancora: modelli creati da te (planner, calendari), carta scura.

## Per sviluppatori

- Prova in locale: `node serve.mjs`, poi http://localhost:8095
- Test: `node --test tests/core.test.mjs`
- Ogni modifica ai file dell'app richiede di cambiare `CACHE` in `sw.js`, altrimenti gli iPad tengono la versione vecchia più a lungo.
- Struttura: `js/ink.js` geometria dei tratti (pura, testata), `js/editor.js` editor, `js/app.js` libreria e impostazioni, `js/drive.js` accesso a OneDrive, `js/sync.js` sync, `js/merge.js` regole della sync (pura, testata), `js/folders.js` regole delle cartelle (pura, testata), `js/db.js` archivio locale IndexedDB, `js/pdfdoc.js` lettura ed export PDF, `js/importers.js` zip, immagini e conversione Word/PowerPoint, `sw.js` funzionamento offline.
- `js/legacy.js` è un ponte temporaneo in sola lettura verso il vecchio progetto Supabase, per i file mai scaricati sul dispositivo. Quando su ogni dispositivo Impostazioni segna "Da caricare: Niente" si elimina, insieme all'indirizzo supabase.co nella CSP di `index.html`.
- Librerie in `vendor/`, senza passaggi di build: pdf.js 4.10.38, pdf-lib 1.17.1, perfect-freehand 1.2.2.
