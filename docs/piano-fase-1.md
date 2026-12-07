# Piano di implementazione – Fase 1

Riferimenti: `docs/design-fase-1.md` e il brief. Ogni passo è una pull request che l'utente rivede e unisce. Fa eccezione il passo 1, che è il primo commit del repository.

Nota: il "Primo compito" del brief chiede l'inventario dei messaggi ebusd prima di scrivere codice. Con l'ok dell'utente (12 novembre 2026), l'ordine è stato cambiato: prima si scrivono le parti che non dipendono dall'inventario, mentre l'inventario aspetta che lo stick sia collegato al bus.

## Si può fare subito

| # | Passo | Risultato verificabile |
|---|---|---|
| 0 | Infrastruttura sul Pi: riavvio, `hello-world`, `setup-ebus.sh usb` | `ebusd` e `mosquitto` in esecuzione; ebusd apre lo stick (senza bus: nessun dispositivo) |
| 1 | Repository: `git init`, `.gitignore` (file password, `.env`, `data/`), repository privato su GitHub | primo commit su `main` |
| 2 | Scheletro: `package.json` (Node 24 LTS, ESM), `tsconfig` (strict, `noEmit`, `erasableSyntaxOnly`), cartelle, script `test`, `typecheck`, `snapshot` | `npm run typecheck` e `npm test` passano |
| 3 | `analytics` con i test: formula della curva, gradi-giorno, cicli, energia e COP, soglie delle anomalie, aggregazione oraria nei giorni del cambio d'ora | test verdi; casi del brief riprodotti |
| 4 | Catalogo provvisorio, finto ebusd (`node:http`), `poller`, `store` (SQLite WAL, colonne gestite dal catalogo, buffer e flush, cambi di parametro scritti subito), gestione dell'ora non sincronizzata | test di integrazione sul giro completo, con errori e timeout simulati |
| 5 | `web`: API e dashboard (uPlot, esbuild) | dashboard alimentata dal finto ebusd, provata dal telefono |
| 6 | `jobs` (aggregati orari, report delle 8, pulizia dei dati vecchi), `weather` (Open-Meteo con recupero dei buchi), `notifier` (email), battiti verso Healthchecks.io | report generato sui dati simulati; email di prova |
| 7 | CI con GitHub Actions (`tsc`, test, immagine arm64 su GHCR); deploy sul Pi (compose, Litestream su B2, timer systemd di 5 minuti con rollback su `/health`); procedura di ripristino in `docs/` | un merge su `main` aggiorna il Pi da solo; un `litestream restore` di prova funziona |

## Serve lo stick collegato al bus

| # | Passo | Risultato verificabile |
|---|---|---|
| B1 | Inventario dei messaggi (`ebusctl info`, `scan result`, `find`), separando i valori spontanei da quelli da richiedere | tabella di corrispondenza con le grandezze del brief |
| B2 | Catalogo reale al posto di quello provvisorio | `npm run snapshot` legge tutte le grandezze |
| B3 | Validazione sui display; registrazione di una giornata vera come dati per i test | discrepanze annotate in `NOTES.md` |

## Cosa serve dall'utente

- Passo 1: `gh` (la CLI di GitHub) non è installato sul PC. Va installato e collegato all'account, oppure il repository vuoto si crea dal sito.
- Passo 6: indirizzo email per gli avvisi; credenziali SMTP o un servizio di invio; account Healthchecks.io.
- Passo 7: bucket privato su B2 con una chiave limitata a quel bucket; token GitHub di sola lettura dei pacchetti per il Pi.
- Passi B1–B3: lo stick collegato ai morsetti BUS del modulo della pompa di calore.
