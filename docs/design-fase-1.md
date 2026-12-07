# Design – Fase 1 (acquisizione)

Stato: approvato il 12 novembre 2026. Requisiti, dati dell'impianto e fasi venivano da un brief iniziale, non incluso in questo repository.

## Riepilogo

- **Cosa costruiamo.** `pdc-monitor` è un'app TypeScript/Node.js in un container sul Raspberry Pi, accanto a ebusd e Mosquitto.
  - Legge la pompa di calore tramite l'API HTTP di ebusd e salva su SQLite.
  - Calcola cicli, COP, gradi-giorno e anomalie.
  - Produce un report giornaliero e serve una dashboard leggera.
- **Perché.** Per misurare bene e consumare meno energia elettrica senza perdere comfort. Poi suggerire tarature e, solo in fase 4 e con approvazione esplicita, applicarle.
- **Per chi.** Un solo utente, che la consulta dal telefono e dal PC in rete di casa.
- **Vincoli.**
  - Hardware: Pi 3 con 1 GB di RAM e microSD da 32 GB (da verificare con `df -h`).
  - Sola lettura fino alla fase 4.
  - Bus lento (2400 baud).
  - Poche scritture su disco.
- **Fuori dal progetto.** Home Assistant, accesso da internet, acqua calda sanitaria (la produce un'altra macchina), qualsiasi scrittura sul bus prima della fase 4.

## Ipotesi

1. La dashboard non ha login: è in sola lettura e raggiungibile solo dalla rete di casa. Da rivedere in fase 4.
2. Se l'app si ferma non c'è nessun rischio per l'impianto, perché la centralina lavora da sola. L'app deve ripartire da sola e non perdere i dati già letti.
3. I dati sono salvati in UTC e mostrati in ora italiana. Il report delle 8 copre le 24 ore precedenti.
4. Si sviluppa sul PC con dati registrati o simulati. Sul Pi va solo l'immagine già pronta.

## Registro delle decisioni

| # | Decisione | Alternative scartate | Motivo |
|---|---|---|---|
| 1 | Obiettivi: monitoraggio, storico e analisi, controllo. Il controllo viene per ultimo. | Home Assistant | Non serve. Il controllo richiede scritture: prima si osserva. |
| 2 | Dashboard dal telefono in rete di casa. Avvisi via email. | Accesso da internet | Sicurezza, soprattutto in vista della fase 4. |
| 3 | TypeScript su Node.js LTS | Go o Rust (circa 50 MB di RAM in meno); Python | È l'ambiente dell'utente. Per questo carico la RAM non è un vincolo. |
| 4 | SQLite dentro l'app; dashboard servita dall'app (uPlot) | VictoriaMetrics + Grafana (250–400 MB, tre container, serve comunque SQLite per gli eventi); InfluxDB 2 (troppo pesante) | È la soluzione più leggera, con un solo database per misure ed eventi. |
| 5 | Lettura tramite l'API HTTP di ebusd, **solo GET** | MQTT con `/get` (l'app dovrebbe poter pubblicare); ibrido (rimandato a quando servirà) | L'app non contiene codice capace di scrivere: la sola lettura è garantita dalla costruzione, non dalla disciplina. |
| 6 | Valori al minuto per 13 mesi, aggregati orari per sempre, eventi e report per sempre | Tutto al minuto per sempre; solo 3 mesi | Una stagione intera più un mese di dettaglio, con poco spazio occupato. |
| 7 | Una colonna per grandezza, una tabella per frequenza di lettura; parametri letti ogni 60 s, cambi salvati come eventi | Una riga per lettura (circa 3 volte lo spazio, calcoli tra grandezze più complessi) | COP e ΔT dalla stessa riga, circa 170 MB l'anno. Un cambio di parametro viene registrato entro 1 minuto. |
| 8 | Replica continua con Litestream su Backblaze B2 | Database remoto come archivio principale (dipende da internet, due archivi); sola copia notturna (fino a 24 h di dati persi) | Pochi secondi di dati a rischio, nessuna modifica all'app. |
| 9 | Codice su GitHub, repository privato | — | Contiene dettagli della rete di casa. |
| 10 | Test con `node --test` e `node:assert`; `tsc --noEmit`; esbuild solo per la dashboard | Vitest, Jest | Zero dipendenze di test. Node esegue il TypeScript direttamente. |
| 11 | Deploy automatico: CI su GitHub, immagine arm64 su GHCR, il Pi controlla ogni 5 min, rollback automatico su `/health`. Lavoro su pull request, il merge lo fa l'utente. | Deploy manuale; runner GitHub sul Pi (troppa RAM); push via SSH (Pi esposto su internet) | Il merge coincide con l'approvazione. Nelle fasi 1–3 l'app non può danneggiare l'impianto. |
| 12 | Senza sincronizzazione dell'ora: letture tenute in memoria con l'orologio interno e orari corretti al momento della sincronizzazione | Ora del VRC 700 (giudicata inaffidabile); attesa senza registrare | Nessuna perdita e nessun orario dubbio, salvo un riavvio prima della sincronizzazione. Modulo DS3231 facoltativo. |
| 13 | Due battiti verso Healthchecks.io (sistema e bus); avviso via email dopo 60 minuti di silenzio; riepilogo al ritorno | — | Un Pi offline non può avvisare da solo: serve un osservatore esterno. |

## Architettura

Un solo processo Node, `pdc-monitor`, diviso in moduli:

- **catalog** (`catalog.ts`, tipizzato `as const`). Associa ogni grandezza logica al messaggio ebusd (circuito, nome, campo), con unità, intervallo di lettura, intervallo plausibile e tabella di conversione degli stati testuali in codici numerici.
- **poller**. Lettura a giri:
  - processo e parametri ogni 60 s, letti tutti insieme in pochi secondi, con un solo timestamp per giro;
  - contatori ogni 15 min.
  
  Usa `GET /data/<circuito>/<messaggio>?maxage=…`. Un errore su una lettura non blocca le altre.
- **store**. SQLite in modalità WAL. Le letture restano in memoria e vengono scritte ogni 5 min (configurabile). I cambi di parametro vengono scritti subito.
- **weather**. Temperatura esterna oraria della zona da Open-Meteo, con recupero delle ore mancanti.
- **analytics**. Funzioni pure: formula della curva, cicli, COP, gradi-giorno, aggregati, anomalie.
- **jobs**. Aggregazione oraria, report delle 8, pulizia dei dati oltre i 13 mesi.
- **web**. Porta 3000, con l'API JSON e la dashboard.
- **notifier**. Email.
- **heartbeat**. Due controlli su Healthchecks.io.

Il componente di scrittura della fase 4 non esiste in questa fase.

## Modello dei dati (SQLite)

| Tabella | Contenuto | Conservazione |
|---|---|---|
| `process` | `ts` (inizio del giro) più una colonna per grandezza di processo | 13 mesi |
| `counters` | `ts` più una colonna per contatore (energia, ore, avvii…) | sempre |
| `hourly` | per ogni grandezza di processo: media, minimo, massimo, numero di letture | sempre |
| `hour_totals` (dal 16 novembre) | per ogni ora: somme additive per i totali del periodo (kWh compressore e resa, tempo coperto, tempo a compressore acceso, avvii, somme di mandata ed esterna) | sempre |
| `events` | cicli, anomalie, `setting_change` (prima e dopo), `bus_down`, note manuali, deploy e rollback | sempre |
| `daily_reports` | il report di ogni giorno, così come è stato calcolato | sempre |

**Regole**
- **Colonne.** All'avvio si aggiungono da sole le colonne nuove del catalogo (`ALTER TABLE ADD COLUMN`). Le colonne tolte dal catalogo smettono di essere scritte, e non si cancella nulla.
- **Valori non validi.** Valori fuori intervallo o valori "sensore guasto" vengono scartati e contati; se si ripetono, diventano un'anomalia.
- **Buchi.** Le letture mancanti restano buchi: niente interpolazione.
- **Totali.** Energia, ore e avvii si calcolano per differenza tra contatori cumulativi, quindi sono giusti anche dopo un buco nei dati.
- **Parametri.** All'avvio si registra come evento il valore attuale dei parametri, che fa da punto di partenza.

## Resilienza

| Situazione | Comportamento |
|---|---|
| App bloccata o Pi riavviato | `restart: unless-stopped` più `/health` (ultimo giro riuscito, database scrivibile). Si perdono al massimo i 5 minuti in memoria. |
| ebusd o bus muti | Dopo 3 giri falliti si apre un evento `bus_down`, chiuso al ritorno delle letture. |
| Ora non sincronizzata | Si applica la decisione 12. L'app sa se l'ora è sincronizzata leggendo un file di stato del Pi montato in sola lettura (percorso da verificare). |
| Usura della microSD | WAL, scritture raggruppate, log solo su stdout, rotazione dei log Docker (3 file da 10 MB). |
| WiFi instabile | La raccolta dati non dipende dalla rete. Litestream, meteo e deploy riprovano e recuperano da soli. |
| microSD danneggiata | Scheda nuova, `setup-ebus.sh`, deploy, `litestream restore`. La procedura sta in `docs/`. |

## Dashboard e API

Una pagina sola, ottimizzata per il telefono, scritta in TypeScript semplice con uPlot.

**Riquadri**
- **Adesso:** stato del compressore, modulazione, potenze, COP istantaneo, mandata e ritorno, temperatura esterna, setpoint e curva, età dell'ultima lettura, stato del bus.
- **Periodo** (dal 16 novembre): uno solo per grafici, giorni ed eventi. Preset 24 h, 7 giorni, 30 giorni, stagione, oppure da–a a scelta; trascinare su un grafico lo restringe per tutta la pagina.
- **Totali del periodo** (dal 16 novembre): kWh del contatore sui giorni interi, resa termica, COP stimato, ore di compressore, cicli, mandata media, esterna e gradi-giorno.
- **Grafici:** sincronizzati, con lo stesso cursore. I cambi di parametro sono mostrati come linee verticali.
- **Giorni:** kWh elettrici e termici, COP, gradi-giorno, kWh per grado-giorno, cicli. Il vecchio assetto dell'1–8 novembre resta come riferimento.
- **Eventi:** l'elenco degli eventi, con la possibilità di aggiungere note manuali.

**API**
- `GET /api/now`
- `GET /api/series?cols&from&to`: oltre i 2 giorni risponde con gli aggregati orari.
- `GET /api/summary?from&to`: i totali del periodo; oltre i 2 giorni somma `hour_totals`, più le ore parziali ai bordi dalle letture al minuto.
- `GET /api/daily`
- `GET /api/events`
- `POST /api/notes`: scrive solo nel database dell'app.

## Test e sviluppo

- **Test unitari** su `analytics`:
  - formula della curva, con il caso del brief: curva 0.4, setpoint 19,5 °C, 10 °C fuori → circa 26,5 °C;
  - cicli: lo stato "autotest" non è un ciclo; cicli a cavallo della mezzanotte; cicli interrotti da un buco;
  - COP: integrale delle potenze confrontato con le differenze dei contatori;
  - gradi-giorno;
  - soglie delle anomalie;
  - giorni del cambio d'ora (23 o 25 ore).
- **Test di integrazione** con un finto ebusd (`node:http`) che riproduce risposte registrate, errori e timeout, su un database SQLite temporaneo.
- **Dati di riferimento:** le letture manuali del brief. Appena lo stick sarà sul bus, si registra una giornata vera da riprodurre nei test.
- **Validazione sui display:** `npm run snapshot` stampa tutte le grandezze con l'ora di lettura; l'utente le confronta con i display e le differenze vanno in `NOTES.md`.

## Repository e deploy

- **Repository** privato `pdc-monitor`: `src/`, `web/`, `catalog.ts`, `test/`, `deploy/` (compose e Litestream), `docs/`.
- **Configurazione:** variabili d'ambiente. I segreti (chiavi B2, credenziali email, URL di Healthchecks) stanno in `.env` sul Pi, fuori da git.
- **CI** a ogni push: `tsc --noEmit`, poi `node --test`, poi l'immagine `linux/arm64` su `ghcr.io`, con il tag del commit e `latest`. L'immagine viene pubblicata solo se i test passano.
- **Sul Pi:** `~/pdc-monitor/` è un progetto Compose separato da `~/ebus`. Si collega alla rete esterna `ebus_default` e raggiunge ebusd come `http://ebusd:8080`.
  - Container: `app` (porta 3000) e `litestream`.
  - Un timer systemd controlla ogni 5 minuti se c'è un'immagine nuova; se dopo l'aggiornamento `/health` non risponde bene entro 2 minuti, torna all'immagine precedente.
  - `docker login ghcr.io` va fatto una volta, con un token di sola lettura dei pacchetti.

## Prerequisiti della fase 4 (da non dimenticare)

- Chiudere o proteggere Mosquitto (accesso anonimo) e `ebusctl` sulla porta 8888, che oggi accettano scritture da tutta la rete di casa.
- Il componente di scrittura deve essere separato, con un rilascio a parte e approvazione esplicita (per esempio un environment GitHub protetto). Non deve passare dal deploy automatico normale.
- Rivedere l'accesso alla dashboard, che oggi non ha login.

## Domande aperte

- Canale per il report giornaliero e le proposte: email come per gli avvisi? Da confermare.
- Inventario reale dei messaggi ebusd e quali arrivano spontaneamente. Serve lo stick collegato al bus.
- Dettagli dell'API HTTP di ebusd sulla versione installata: `maxage`, e se supporta anche le scritture.
- Stabilità di `node:sqlite` nella versione di Node scelta, rispetto a `better-sqlite3`.
- Percorso del file che indica se l'ora è sincronizzata, su Raspberry Pi OS.
- Limiti gratuiti di Backblaze B2 sulle operazioni, e ogni quanto far inviare i dati a Litestream.
- Capienza della microSD e segnale WiFi nella posizione definitiva del Pi.
- Accesso all'Eurotherm e al fotovoltaico: arriverà più avanti.
