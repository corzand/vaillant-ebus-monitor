# Progetto della nuova dashboard

Il progetto per dividere la dashboard in sezioni e per poter approfondire. È stato concordato con l'utente il 13 dicembre 2026, prima di scrivere codice.

## Situazione di partenza

La dashboard è una pagina sola, che si allunga in fondo a ogni nuova funzione:
- in alto Oggi e Adesso;
- la barra del periodo;
- totali e grafici della pompa di calore;
- Casa e fotovoltaico, Spesa elettrica, Acqua calda;
- in fondo Giorni ed Eventi.

Il codice sta quasi tutto in `web/src/main.ts`, circa 1 200 righe che costruiscono la pagina a mano. Per approfondire c'è solo lo zoom trascinando su un grafico, che sul telefono non funziona. Su un anno, "Casa e fotovoltaico" scarica 7,5 MB di quarti d'ora.

## Cosa vogliamo

- Sezioni separate, con una **Panoramica** iniziale che risponde a "va tutto bene?" e "quanto consumo e spendo oggi?". Ogni riquadro porta alla sua sezione.
- **Approfondimento** in quattro modi:
  - nel tempo: mese, giorno, ore;
  - nei componenti: dalla casa al singolo consumatore, fino alla singola ricarica o al singolo ciclo;
  - nei dettagli tecnici: prima kWh, € e comfort, poi mandata, modulazione e parametri;
  - nei confronti: con il periodo precedente, poi con lo stesso periodo dell'anno scorso.
- **Telefono e PC alla pari**. Sul telefono la navigazione sta in basso.

## Ipotesi

1. Il periodo resta unico e si conserva passando da una sezione all'altra (decisione del 16 novembre). La Panoramica guarda sempre all'istante attuale e a oggi.
2. Ogni vista ha il suo indirizzo: si può salvare nei preferiti e il tasto "indietro" funziona.
3. Il server resta senza dipendenze a runtime. Il framework della dashboard è solo una dipendenza di sviluppo: l'immagine contiene i file statici già compilati.
4. Ogni sezione carica solo i suoi dati: il Pi ha 1 GB di RAM e il telefono va servito bene.
5. Accesso e sicurezza non cambiano (rete di casa più Cloudflare Access).
6. Si procede a passi, uno per PR, con la dashboard sempre usabile.
7. Il report delle 8 e la mail delle offerte non cambiano.

## Progetto

### Struttura e navigazione

- **Una sola pagina, le sezioni come viste**, ognuna con il suo indirizzo:
  - `#/` Panoramica;
  - `#/casa`, `#/energia`, `#/riscaldamento`, `#/acqua-calda`, `#/eventi`;
  - approfondimenti come `#/energia/ricariche`, `#/energia/offerte` e `#/riscaldamento/cicli`.
- **Periodo e confronto nell'indirizzo**: `?range=7` oppure `?from=…&to=…` come oggi, più `&cmp=prev` o `&cmp=year`. Stanno prima del cancelletto e la sezione dopo, per esempio `/?range=7#/energia`: i vecchi segnalibri `?range=` funzionano ancora e cambiare sezione non tocca il periodo.
- **Layout**:
  - in alto il titolo e lo stato;
  - sul PC le sezioni sono schede in alto; sul telefono, sotto i 640 px, una barra fissa in basso con sei icone ed etichette;
  - la barra del periodo sta nelle sezioni, non nella Panoramica né in Casa. Sul telefono si riduce a una riga che si apre toccandola.
- **Dati**:
  - ogni sezione chiede all'API i suoi dati quando si apre o cambia il periodo;
  - le risposte restano in memoria per periodo;
  - ogni 5 minuti si aggiorna solo la sezione visibile.

### Panoramica

Non ha barra del periodo. Dall'alto in basso:

1. **Stato**: "Tutto regolare" con l'ora dell'ultima lettura. Altrimenti un riquadro per ogni problema aperto: bus muto, anomalia attiva, SolarEdge fermo da più di 6 ore, presa che non risponde.
2. **Adesso**:
   - pompa di calore: compressore, potenza, mandata;
   - acqua calda: potenza e stato;
   - temperatura esterna.
3. **Oggi** dalla mezzanotte, ogni numero con il confronto "ieri alla stessa ora": kWh della pompa di calore, kWh dell'acqua calda, consumo della casa e spesa, fotovoltaico, ricariche.
4. **Ultime 24 ore**: grafico compatto dei consumi per componente, con la produzione. Toccandolo si apre Energia.
5. **Offerte**: esito dell'ultima scansione settimanale.
6. **Ultimi eventi**: i 3 più recenti.

"Adesso" si aggiorna ogni minuto, il resto ogni 5 minuti. Un `/api/overview` raccoglie i dati in una sola chiamata.

### Energia e spesa

1. **Numeri del periodo**: consumo della casa, spesa, fotovoltaico prodotto e usato, autosufficienza, prelievo e immissione.
2. **Grafico**:
   - barre impilate per componente (pompa di calore, acqua calda, ogni auto, resto), con la linea della produzione;
   - interruttore kWh / €;
   - barre per mese oltre i 3 mesi, per giorno fino a 3 mesi, per ora fino a 10 giorni, per quarto d'ora fino a 2 giorni;
   - **approfondimento nel tempo**: toccando una barra, quella barra diventa il periodo. Sopra il grafico c'è il percorso (Stagione › Dicembre › 13 dicembre) per risalire.
3. **Chi consuma**: una riga per componente con kWh, percentuale, quota presa dalla rete, € ed eventuale confronto. Toccando una riga:
   - pompa di calore → Riscaldamento;
   - acqua calda → Acqua calda;
   - un'auto → elenco delle sue ricariche (inizio, durata, kWh, €, auto certa o incerta). Toccando una ricarica si apre il suo giorno.
4. **Spesa**: voci come in bolletta, quote fisse, prezzi in vigore, mese dei valori ARERA.
5. **Offerte**: le prime 10 dell'ultima scansione, con penali, condizioni e collegamenti.
6. **Dettagli tecnici**, chiusi all'inizio: batterie, prelievo e immissione per quarto d'ora.

### Riscaldamento

1. **Numeri del periodo**:
   - kWh dal contatore, resa termica, COP stimato;
   - **kWh per grado-giorno**, la misura usata nei confronti;
   - ore di compressore, cicli (quanti, durata media, il più corto, sotto i 15 minuti);
   - mandata media, esterna media;
   - spesa attribuita.
2. **Barre per giorno** (kWh) con la linea dei gradi-giorno. Toccando un giorno si apre quel giorno.
3. **Grafici di dettaglio**: temperature, potenze, modulazione, con le linee dei cambi di parametro. Sul telefono modulazione e ritorno stanno nei dettagli tecnici.
4. **Cicli**: elenco con inizio, durata, kWh, mandata media ed esterna. I cicli corti sono evidenziati; toccandone uno il grafico si centra su quel ciclo.
5. **Giorni**: la tabella di oggi.
6. **Impostazioni**: i parametri attuali e la loro storia.
7. **Anomalie del periodo**.

### Acqua calda

1. **Numeri del periodo**:
   - kWh, kWh al giorno;
   - cicli, accensioni della resistenza e relativi kWh, consumo a riposo;
   - spesa attribuita;
   - ricircolo: avvii, ore, Wh, avviso per le corse oltre i 20 minuti.
2. **Grafico**: potenza con le fasce del ricircolo sui periodi brevi; barre giornaliere sui periodi lunghi, con approfondimento.
3. **Accensioni della resistenza**: elenco con data, durata e kWh.

### Eventi

- Cronologia del periodo: note, cambi di parametro (prima e dopo), anomalie con durata, assenze del bus, aggiornamenti, orologio della centralina.
- Filtri: Tutti, Note, Impostazioni, Anomalie, Sistema.
- "Aggiungi una nota".
- Ogni evento porta al suo contesto: un cambio di parametro apre Riscaldamento sui 2 giorni prima e dopo; un'anomalia apre la sezione giusta, con il grafico centrato.

### Confronti

- **Scelta**: nella barra del periodo, "Confronta con: nessuno · periodo precedente · stesso periodo dell'anno scorso".
  - Il periodo precedente ha la stessa durata, subito prima.
  - L'anno scorso ha le stesse date; il 29 febbraio diventa il 28.
- **Numeri**: valore di confronto e differenza ("125 kWh · era 140 · −11 %"). Il colore dice se è meglio o peggio:
  - è meglio scendere per kWh, € e cicli corti;
  - è meglio salire per COP e autosufficienza.
- **Temperature diverse**: se l'esterna media differisce di oltre 2 °C, un avviso rimanda ai kWh per grado-giorno.
- **Grafici a barre**: le barre del confronto vuote, accanto, allineate per posizione.
- **Tabelle**: una colonna con la differenza.
- **Dati mancanti**: "nessun dato per l'anno scorso", mai zeri. Prima del 14 dicembre 2025 non ci sono dati del fotovoltaico, prima di novembre 2026 non c'è il bus e prima dell'11 dicembre 2026 non c'è la presa. Senza tariffa non c'è spesa.
- **Sovrapposizioni** sui grafici di dettaglio: rinviate.
- **Dati**: il browser fa due chiamate alla stessa API.

### Dati e API

- **Somme lato server**: le somme per barra e per componente le calcola il server. La divisione fra componenti (`houseStack`, `splitCost`) diventa codice comune a server e dashboard. I quarti d'ora arrivano al browser solo fino a 2 giorni.
- **Nuove API**:
  - `/api/energy?bucket=…`: somme per barra e componente, kWh ed €;
  - `/api/charging`: le sessioni di ricarica;
  - `/api/offers`: l'ultima scansione, salvata nel database;
  - `/api/overview`: i dati della Panoramica in una chiamata.

### Tecnologia

- **Svelte 5**, compilato da esbuild con il suo plugin (`web/build.ts`). I tipi li controlla `svelte-check`, incluso in `npm run typecheck`.
- **La dashboard è un pacchetto npm a sé** (`web/package.json`), con TypeScript 6. `svelte-check` non funziona con TypeScript 7.0, che il server usa, perché il 7.0 non ha più l'API JavaScript del compilatore. Comandi: `npm ci --prefix web` una volta, poi `npm run build:web` e `npm run typecheck` dal progetto principale.
- **Calcoli in TypeScript puro** (periodi, confronti, somme, divisione fra componenti), con test `node --test`. I componenti si limitano a mostrare i dati.
- **uPlot** resta, avvolto in un componente. L'approfondimento si fa toccando, non trascinando.

## Piano di lavoro

| Passo | Contenuto |
|---|---|
| 1. Fondamenta | Svelte, struttura, indirizzi, navigazione, periodo condiviso, componente uPlot. I contenuti di oggi si spostano nelle cinque sezioni senza cambiare. |
| 2. Dati lato server | Divisione per componente nel server; `/api/energy`, `/api/charging`, `/api/offers`; esito della scansione salvato. |
| 3. Energia e spesa | Numeri, grafico kWh/€ con approfondimento nel tempo, "Chi consuma", ricariche, offerte, dettagli tecnici. |
| 4. Panoramica | Stato, Adesso, Oggi con "ieri alla stessa ora", 24 ore, offerte, eventi; `/api/overview`. |
| 5. Riscaldamento e Acqua calda | Barre giornaliere, cicli, impostazioni, kWh per grado-giorno; accensioni della resistenza. |
| 6. Eventi | Filtri e collegamento al contesto. |
| 7. Confronti | Periodo precedente e anno scorso: numeri, barre, tabelle, dati mancanti. |
| Più avanti | Firma energetica (kWh al giorno contro esterna, prima e dopo una modifica), sovrapposizioni sui grafici. |

**Verifiche a ogni passo**:
- test della logica;
- `svelte-check`;
- screenshot a larghezza di telefono e di PC con `npm run dev`;
- prova su una copia del database reale per peso e tempi delle risposte.

## Rischi

- **Plugin Svelte per esbuild**: va verificata la compatibilità per prima cosa.
- **Regressioni nello spostamento dei contenuti**: il passo 1 non cambia nulla di quello che si vede, oltre alla divisione in sezioni.
- **Telefono**: uPlot non gestisce il tocco per lo zoom. L'approfondimento si fa toccando barre e righe.

## Registro delle decisioni

| # | Decisione | Alternative scartate | Perché |
|---|---|---|---|
| 1 | Divisione mista: Panoramica, Energia e spesa, Riscaldamento, Acqua calda, Eventi | per impianto; per tema | energia e soldi sono trasversali; la pompa di calore è il cuore tecnico; le auto da sole sarebbero una sezione sottile (scelta lasciata a chi progetta) |
| 2 | Approfondimento nel tempo, nei componenti, nei dettagli tecnici e nei confronti | uno solo | richiesta dell'utente |
| 3 | Telefono e PC alla pari; sul telefono navigazione in basso | navigazione in alto | richiesta dell'utente; si raggiunge con il pollice |
| 4 | Confronti con il periodo precedente, poi con lo stesso periodo dell'anno scorso | prima e dopo una modifica | richiesta dell'utente |
| 5 | Periodo unico conservato fra le sezioni; Panoramica sull'istante attuale | un periodo per sezione | decisione del 16 novembre |
| 6 | Nessuna dipendenza a runtime; ogni sezione carica i suoi dati | Grafana, librerie lato server | vincoli del progetto; Pi 3 con 1 GB |
| 7 | Una pagina con le sezioni come viste, ognuna con il suo indirizzo | pagine HTML separate; pagina lunga con sezioni richiudibili | navigazione immediata, stato condiviso, dati per sezione |
| 8 | Svelte 5 con esbuild e `svelte-check`; calcoli in TS puro con `node --test` | Preact con signals; senza framework | scelta dell'utente: un po' più efficiente e meno codice; nessun peso sul Pi |
| 9 | Somme per barra e per componente calcolate dal server | tutto nel browser | 7,5 MB su un anno sono troppi per il telefono |
| 10 | Confronti con due chiamate alla stessa API | API dedicate | nessun lavoro lato server; la cache c'è già |
| 11 | Sette passi, il primo solo strutturale | rifacimento in un colpo | regressioni isolate, dashboard sempre usabile |
| 12 | Firma energetica e sovrapposizioni rinviate | farle subito | non servono finché le basi non ci sono |
| 13 | Dashboard come pacchetto npm a sé, con TypeScript 6 (passo 1) | TypeScript 7.1 ancora in release candidate in tutto il progetto; niente `svelte-check` | `svelte-check` richiede l'API JavaScript che TypeScript 7.0 non ha; il server resta su TypeScript 7 |
| 14 | Periodo nella query prima del cancelletto, sezione dopo (`/?range=7#/energia`) (passo 1) | tutto dopo il cancelletto | i segnalibri di prima funzionano ancora; cambiare sezione non tocca il periodo |
| 15 | Passo 1: struttura Svelte che ospita il codice di prima, diviso in un modulo per sezione | riscrivere subito tutto in Svelte | spostamento a contenuti invariati, con meno rischio di regressioni; ogni passo successivo sostituisce un modulo con componenti |
| 16 | Grafico principale di Energia in SVG (componente Svelte); uPlot resta per i grafici di dettaglio nel tempo (passo 3) | uPlot anche per le barre | toccare una barra funziona anche sul telefono (uPlot non gestisce il tocco); ogni barra ha la sua etichetta accessibile; le barre sono al più qualche centinaio |
| 17 | Toccare una barra ne mostra il dettaglio e un pulsante "Apri"; non apre subito (passo 3) | aprire al primo tocco | sul telefono si legge una barra senza cambiare periodo per sbaglio |
| 18 | Panoramica: tutto da `/api/overview` una volta al minuto (passo 4) | "Adesso" ogni minuto e il resto ogni 5 | la risposta costa pochi millisecondi; una chiamata sola è più semplice |
| 19 | Le schede di dettaglio della pompa di calore ("Adesso": potenze, COP istantaneo, mandata nominale, ambiente) passano in Riscaldamento (passo 4) | lasciarle nella Panoramica | la Panoramica dice se va tutto bene e quanto si consuma; il dettaglio tecnico sta nella sua sezione |
| 20 | Nello stato contano le anomalie delle ultime 24 ore, una riga per tipo (passo 4) | solo le anomalie in corso | un'anomalia si chiude quando l'analisi la rivede, quindi "in corso" non si sa con certezza; una riga per tipo, con il numero di volte, non diventa un elenco lungo |
| 21 | "Ieri alla stessa ora" per la casa: fino all'ultimo quarto d'ora arrivato da SolarEdge, ieri fino alla stessa ora (passo 4) | fino all'ora attuale | SolarEdge arriva con circa 2 ore di ritardo: un taglio diverso confronterebbe giornate di lunghezza diversa |
| 22 | Sul telefono si cambia sezione anche con uno swipe orizzontale, nell'ordine della barra; la nuova sezione entra dal lato da cui arriva (richiesta dell'utente, 13 dicembre) | solo la barra in basso | gesto naturale sul telefono. Non scatta su campi, tabelle che scorrono di lato, pagina ingrandita, due dita o vicino ai bordi (gesto "indietro" del sistema); nessuna animazione con "riduci movimento" |
| 23 | Cicli da `/api/cycles`: i 100 più recenti del periodo, con kWh, mandata ed esterna calcolati dalle letture al minuto; nella pagina i primi 10, gli altri a richiesta (passo 5) | tutti i cicli del periodo | una stagione ne ha più di mille; nessuno scorre oltre il centinaio, e il conteggio completo resta nei totali |
| 24 | Barre per giorno di Riscaldamento con i gradi-giorno su una scala propria, a destra (passo 5) | gradi-giorno sulla scala dei kWh | unità diverse: sulla stessa scala la linea sembrerebbe un consumo |
| 25 | Acqua calda oltre i due giorni: barre per giorno divise fra pompa di calore e resistenza, al posto della potenza; i giorni senza letture non compaiono (passo 5) | la potenza media per quarto d'ora anche sui periodi lunghi | su settimane e mesi la potenza è un muro di picchi; i giorni senza dati non sono zeri |
| 26 | Eventi: filtri sul client (una sola chiamata per il periodo), con il numero di eventi per filtro; le prove che hanno scritto impostazioni stanno in "Impostazioni" e regime basso e ricircolo lungo in "Anomalie" (passo 6) | una chiamata per filtro | i conteggi si vedono subito e cambiare filtro è immediato; un periodo ha al più qualche centinaio di eventi |
| 27 | Ogni evento con un contesto si apre anche dalla Panoramica e da Riscaldamento (stesso componente `EventList`); una nota apre Riscaldamento sulle 6 ore attorno; aggiornamenti e orologio non hanno contesto (passo 6) | contesto solo nella sezione Eventi | lo stesso evento si comporta allo stesso modo ovunque compaia |
| 28 | Confronto scelto nella barra del periodo e scritto nell'indirizzo (`&cmp=prev`, `&cmp=year`), con le date del periodo di confronto e il suo anno (passo 7) | un confronto per sezione | come il periodo, vale per tutte le sezioni e resta in un segnalibro |
| 29 | Energia: il periodo di confronto si taglia alla durata dei dati arrivati da SolarEdge (`until` di `/api/energy`) (passo 7) | periodi interi | i dati arrivano con circa 2 ore di ritardo: altrimenti il periodo in corso sembrerebbe consumare meno |
| 30 | Contatore della pompa di calore e acqua calda confrontati in kWh al giorno; temperature in gradi; quote (autosufficienza, compressore acceso) in punti (passo 7) | percentuali su tutto | i giorni interi e le ore di letture dei due periodi possono differire; una percentuale di una temperatura o di una quota non si legge |
| 31 | Senza confronto, per ora: spesa attribuita di Riscaldamento e Acqua calda, tabella dei giorni, grafici di dettaglio (passo 7) | confrontare tutto | la spesa chiederebbe un secondo `/api/energy`, che sulla stagione costa secondi al Pi; le righe dei giorni e le curve non si allineano in modo utile; il confronto c'è nelle schede e nelle barre |
| 32 | Panoramica senza il costo dell'ultimo quarto d'ora (richiesta dell'utente, 13 dicembre) | tenerlo in "Adesso" | con SolarEdge in ritardo di circa 2 ore non è un "adesso"; la spesa del giorno resta in "Oggi" e il dettaglio in Energia |
| 33 | Riscaldamento: "Adesso" sopra la barra del periodo, le impostazioni in fondo; niente più vecchio assetto, né nella sezione né nel report delle 8 (richiesta dell'utente, 13 dicembre) | l'ordine del passo 5 | lo stato attuale non dipende dal periodo; le impostazioni si guardano di rado; il riferimento dell'1–8 novembre non serve più |
| 34 | Sotto il giorno le barre dell'energia sono in kWh all'ora (kW medi), anche quando ogni barra è un quarto d'ora; giorni e mesi restano in kWh; ogni asse dice la sua unità e le tacche sono tonde (richiesta dell'utente, 13 dicembre) | kWh per barra | una ricarica a 3,6 kW faceva barre da 0,9 kWh e la scala non tornava |
| 35 | "Chi consuma" con la colonna "Rete": la quota dei kWh di ogni parte arrivata dalla rete, divisa quarto d'ora per quarto d'ora come la spesa (richiesta dell'utente, 15 dicembre) | solo kWh ed € | a parità di kWh due parti possono costare diverso, perché una ha consumato con il sole e l'altra di notte: senza la quota sembra un errore |
| 36 | Sezione Casa con le luci Hue, subito dopo la Panoramica e senza periodo; comandi stanza per stanza e luce per luce, scene usate di recente per prime (1º gennaio 2027) | luci nella Panoramica | la Panoramica resta una pagina da leggere, senza pulsanti che si premono per sbaglio; Casa accoglierà anche i prossimi dispositivi |
| 37 | Cursore della luminosità da 1 a 100: a spegnere è solo l'interruttore, e a luce spenta il cursore resta, in grigio, sulla luminosità con cui si riaccende. Il comando parte al rilascio, e quello di una stanza cambia solo le luci già accese (1º gennaio 2027) | uno zero che spegne; comando a ogni movimento; la stanza intera | abbassando una luce non la si deve spegnere per sbaglio; il Bridge regge pochi comandi al secondo; abbassare una luce non deve accenderne un'altra accanto a chi dorme |
| 38 | Persiane RTS in Casa, sotto le luci: tre pulsanti (apri, ferma, chiudi) e l'ultimo comando dell'app, mai «aperta» o «chiusa» (1º gennaio 2027) | uno stato dedotto dai comandi; un pulsante «my» | l'RTS è a senso unico e il telecomando muove le stesse persiane: uno stato dedotto sarebbe spesso sbagliato. «my» sul telecomando serve a fermare, e per quello c'è già «Ferma» |
| 39 | Nessun pulsante aspetta gli altri, e ogni comando occupa la radio per 0 secondi invece dei 15–30 del TaHoma (1º gennaio 2027) | un comando alla volta | «Ferma» deve funzionare subito dopo «Chiudi» |
| 40 | Allarme in Casa, sotto le persiane: si legge premendo «Leggi adesso», poi resta in diretta finché la pagina è in vista, al più 5 minuti (2 gennaio 2027) | lettura continua; lettura a ogni apertura di Casa | la centrale accetta un collegamento per volta: l'app sul telefono resterebbe fuori anche quando si viene solo per le luci |
| 41 | Ciò che non è in diretta è in grigio, con l'ora della lettura, e senza login c'è solo l'invito a entrare (2 gennaio 2027) | l'ultimo stato senza data | un allarme letto ieri non deve passare per quello di oggi, e chi è sul WiFi non deve sapere se è inserito |
| 42 | Aree dell'allarme: si scelgono una o più aree, poi «Inserisci…» o «Disinserisci…», poi la conferma con i loro nomi; solo in diretta (2 gennaio 2027) | un interruttore per area | un tocco per sbaglio non deve disinserire la casa, e più aree insieme sono un comando solo |
| 43 | Se qualcosa è aperto, la conferma lo elenca e il pulsante diventa «Inserisci comunque»; cambia solo riproponendo la domanda, mai sotto il dito (2 gennaio 2027) | inserire sempre escludendo ciò che è aperto, come fa l'app Pyronix | una finestra lasciata fuori dall'allarme deve saperla chi inserisce |
| 44 | «Fatto» solo quando lo dice la centrale; senza risposta la pagina dice che il comando può aver avuto effetto, e non lo ripete (2 gennaio 2027) | riprovare da sola | un comando ripetuto può annullare ciò che una persona ha fatto nel frattempo |
| 45 | Il cancello è un solo pulsante, «Aziona», senza conferma e mai «Apri»; la seconda pressione lo ferma, e si ignora solo un doppio tocco entro un secondo; dopo, la pagina dice «comando inviato» (2 gennaio 2027) | una conferma, com'era all'inizio; «Apri» e «Chiudi» | si usa come il telecomando, e una conferma ogni volta è di troppo; l'uscita è un impulso: la centrale non sa se il cancello è aperto, e non dice se si muove |
