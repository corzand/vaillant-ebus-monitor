# pdc-monitor

Monitoraggio di una pompa di calore **Vaillant aroTHERM** con centralina **multiMATIC VRC 700** e pavimento radiante, letta dal bus **eBUS** con [ebusd](https://github.com/john30/ebusd) su un Raspberry Pi.

*English summary: a small TypeScript app that reads a Vaillant heat pump and its VRC 700 controller through ebusd, stores minute data in SQLite, and shows a dashboard plus a daily email report. Read-only by default. Docs and reports are in Italian, code and comments in English.*

## Cosa fa

- **Acquisizione:** legge ogni 60 secondi le grandezze di processo (mandata, ritorno, temperatura esterna, modulazione, potenza elettrica e termica, sensore ambiente), ogni 15 minuti i contatori e ogni minuto i parametri della centralina. Le corrispondenze con i messaggi ebusd sono in [`catalog.ts`](catalog.ts).
- **Archivio:** SQLite in modalità WAL, con replica continua su Backblaze B2 tramite Litestream.
- **Analisi:**
  - cicli del compressore e COP;
  - kWh per grado-giorno, con il meteo di Open-Meteo;
  - anomalie: cicli brevi, salto mandata/ritorno, mandata sopra la richiesta, resistenza accesa, perdita del bus;
  - il "regime basso" della pompa di calore (circa 0,3 kW invece di 0,5–0,6).
- **Dashboard** web (Svelte 5 e uPlot, in `web/`, un pacchetto a sé) e **report email delle 8** con l'API di Resend.
- **Monitoraggio:** battiti verso Healthchecks.io per l'app e per il bus.
- **Acqua calda (facoltativo):** consumi, cicli del compressore e accensioni della resistenza di una pompa di calore per l'acqua calda, letti ogni minuto da una presa Tuya con misura di potenza in rete locale, in sola lettura ([`src/tuya/`](src/tuya/)). Con una seconda presa sulla pompa di ricircolo: avvii della pompa e un avviso se resta accesa oltre 20 minuti. Al posto delle due prese va bene anche una ciabatta Tuya con un interruttore per presa e un solo misuratore (`TUYA_STRIP_*`).
- **Termosifone elettrico (facoltativo):** potenza, energia, tempo in cui scalda e quota della spesa di un termosifone dietro uno Shelly con misura di potenza (prima generazione, per esempio Shelly 1PM), letto ogni minuto in rete locale ([`src/shelly/`](src/shelly/)). Con un sensore di movimento Philips Hue in bagno, anche la temperatura della stanza ([`src/hue/`](src/hue/)) e, se la attivi, una routine che lo accende a orari, in base alla temperatura e a chi è in casa.
- **Luci (facoltativo):** le luci di un Bridge Philips Hue stanza per stanza, con le scene dell'app Hue, lette in rete locale ([`src/hue/`](src/hue/)). Se lo attivi, si accendono, si spengono e si regolano dalla sezione Casa della dashboard.
- **Persiane (facoltativo):** le persiane Somfy RTS di un TaHoma, dalla sua API locale ([`src/tahoma/`](src/tahoma/)). Se lo attivi, si aprono, si fermano e si chiudono dalla sezione Casa. L'RTS è a senso unico: la dashboard mostra l'ultimo comando inviato, non la posizione. Un'email avvisa se il TaHoma non risponde da più di 40 minuti.
- **Allarme (facoltativo):** aree, sensori, guasti e uscite di una centrale Pyronix con System ID di 8 caratteri (provata su una PCX 46 V10.00; altri la usano con Enforcer ed Euro 46), attraverso PyronixCloud ([`src/pyronix/`](src/pyronix/)). Non è un'API ufficiale: le condizioni d'uso di Pyronix non la ammettono, e può smettere di funzionare. Si vede nella sezione Casa solo con il login di Cloudflare Access. La centrale accetta un collegamento per volta, quindi l'app si collega solo quando premi «Leggi adesso» e si scollega da sola. Con `PYRONIX_AREAS_CONTROL=on` la pagina inserisce e disinserisce una o più aree, sempre con una conferma: se qualcosa è aperto lo elenca e chiede se inserire comunque, e dice che ha funzionato solo quando lo dice la centrale ([`src/control/alarm.ts`](src/control/alarm.ts)). Con `PYRONIX_GATE_OUTPUT` aziona anche il cancello collegato a un'uscita a tempo della centrale, e con `PYRONIX_WATCH=on` tutto questo si fa anche [dall'orologio](docs/orologio.md). Il cancello e una sola area si possono comandare anche [a voce](docs/voce.md). Non sostituisce gli avvisi dell'app Pyronix.
- **Fotovoltaico (facoltativo):** produzione, scambio con la rete e batterie di un impianto SolarEdge, a quarti d'ora, dall'API cloud in sola lettura ([`src/solaredge/`](src/solaredge/), impostazioni in [`deploy/.env.example`](deploy/.env.example)). Ne ricava il consumo della casa.
- **Stanze:** strumenti per leggere in ascolto passivo il bus RS485 dei termostati Eurotherm Smartcomfort ([`docs/eurotherm.md`](docs/eurotherm.md)).

## Sola lettura, con nove eccezioni da attivare a mano

L'app legge l'API HTTP di ebusd solo con `GET` e non pubblica mai su MQTT. Le uniche scritture stanno in [`src/control/`](src/control/) e sono spente finché non le attivi nel `.env`:

| Variabile | Cosa scrive |
|---|---|
| `CLOCK_SYNC=on` | data e ora della VRC 700 dopo un'interruzione di corrente (la centralina non ha batteria) |
| `RESTART_TEST=on` | una prova a tempo del modo operativo della ZONE 1 (Spento ↔ Giorno) |
| `MODULATION_TEST=on` | una prova di 4 giorni di curva, temperatura giorno e attivazione ambiente, poi il ritorno ai valori di prima |
| `RECIRC_CONTROL=on` | fuori dal bus: l'interruttore della presa Tuya della pompa di ricircolo dell'acqua calda (`TUYA_RECIRC_*`, o la sua presa sulla ciabatta `TUYA_STRIP_*`), e nient'altro. Serve anche accendere la routine dalla dashboard (Acqua calda), dove si cambiano le regole. Con la routine accesa, un giro si può chiedere anche [dall'orologio](docs/orologio.md) |
| `DHW_OUTLET_GUARD=on` | fuori dal bus: riaccende la presa del bollitore sulla ciabatta (`TUYA_STRIP_DHW_OUTLET`) se la trova spenta, e manda un'email. Può solo accendere, mai spegnere |
| `RADIATOR_CONTROL=on` | fuori dal bus: il relè dello Shelly del termosifone elettrico (`SHELLY_RADIATOR_HOST`), e nient'altro. Ogni accensione ha un timer di 15 minuti nello Shelly, che spegne da solo se l'app non la rinnova, e nessuna dura più di 90 minuti. Serve anche accendere la routine dalla dashboard (Riscaldamento), dove si scelgono temperatura e orari. Con la routine accesa, mezz'ora di calore si può chiedere anche [dall'orologio](docs/orologio.md) |
| `TUYA_STRIP_AWAY_OUTLET` | fuori dal bus: una presa vuota della ciabatta usata come interruttore «fuori casa», per esempio con un assistente vocale: finché è accesa la routine del termosifone non scalda. Da sola l'app può solo spegnerla, quando vede di nuovo movimento in bagno; la accende soltanto chi preme «Usciamo» [sull'orologio](docs/orologio.md). Con `PRESENCE_QUESTION=on`, se il termosifone scalda e in bagno non entra nessuno da un'ora, l'orologio chiede se siete in casa |
| `HUE_LIGHTS_CONTROL=on` | fuori dal bus: le luci del Bridge Hue (`HUE_BRIDGE`): acceso, spento e luminosità di una luce o di una stanza, e le scene già presenti nell'app Hue. Solo quando qualcuno preme nella dashboard (Casa), mai da sola. Nomi, stanze, scene, interruttori e automazioni dell'app Hue non si cambiano |
| `TAHOMA_SHUTTERS_CONTROL=on` | fuori dal bus: le persiane RTS del TaHoma (`TAHOMA_HOST`, `TAHOMA_TOKEN`), una alla volta: apri, ferma e chiudi, e nient'altro. Solo quando qualcuno preme nella dashboard (Casa), mai da sola. Tende da sole e dispositivi io non si comandano |

Ogni scrittore accetta solo i propri comandi esatti e controlla l'esito di ogni scrittura. `RESTART_TEST` e `MODULATION_TEST` erano prove fatte su un impianto preciso, con i suoi valori di partenza: leggi il codice prima di attivarle sul tuo. Scrivere sulla centralina è a tuo rischio.

## Provarla senza impianto

Serve Node.js 24.

```sh
npm ci
npm ci --prefix web   # gli strumenti della dashboard (Svelte, esbuild, svelte-check)
npm run dev        # dashboard su http://localhost:3000, con un ebusd simulato e 7 giorni di storico sintetico
npm test           # node --test
npm run typecheck
```

Contro un ebusd vero (solo letture). L'API HTTP di ebusd ascolta solo sul Pi, perché con `--enabledefine` può anche scrivere sul bus: dal PC ci si arriva con un tunnel SSH.

```sh
ssh -N -L 8080:127.0.0.1:8080 <utente>@<IP-DEL-PI> &
EBUSD_URL=http://localhost:8080 DB_PATH=./data/dev.db npm start
EBUSD_URL=http://localhost:8080 npm run snapshot    # legge una volta tutto il catalogo
```

## Installazione sul Pi

- [`setup-ebus.sh`](setup-ebus.sh): ebusd e Mosquitto in Docker.
- [`docs/deploy.md`](docs/deploy.md): l'app, la replica Litestream e l'aggiornamento automatico da GHCR. La CI costruisce l'immagine arm64 come `ghcr.io/<utente>/<repository>`. Nei file di [`deploy/`](deploy/) e in `docs/deploy.md` sostituisci `OWNER/vaillant-ebus-monitor` con il tuo.
- [`docs/ripristino.md`](docs/ripristino.md): ripristino dopo un guasto.
- [`docs/accesso-remoto.md`](docs/accesso-remoto.md): accesso da fuori casa con un tunnel Cloudflare e Cloudflare Access.
- [`docs/voce.md`](docs/voce.md): cancello e un'area dell'allarme con un assistente vocale, via Matter.
- [`docs/orologio.md`](docs/orologio.md): l'app per gli orologi Amazfit (Zepp OS), con pochi comandi: acqua calda, termosifone, usciamo / siamo tornati, luci, persiane, allarme e cancello.

La configurazione arriva da variabili d'ambiente ([`src/config.ts`](src/config.ts), esempio in [`deploy/.env.example`](deploy/.env.example)). Imposta `WEATHER_LATITUDE` e `WEATHER_LONGITUDE` sulla tua zona: il valore predefinito è solo un esempio.

## Documenti

- [`docs/design-fase-1.md`](docs/design-fase-1.md): architettura, modello dei dati e decisioni.
- [`docs/inventario-ebusd.md`](docs/inventario-ebusd.md): i messaggi che ebusd espone per questa centralina e questa pompa di calore.

Alcuni commenti nel codice rimandano a `NOTES.md`, il diario delle misure fatte sull'impianto: non è incluso in questo repository.

## Licenza

[MIT](LICENSE). Non è un progetto Vaillant né è affiliato a Vaillant: i nomi dei prodotti servono solo a dire con quale impianto funziona.
