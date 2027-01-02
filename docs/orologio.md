# App per l'orologio (Zepp OS)

Una mini app per gli Amazfit con Zepp OS 4 o successivo, provata in compilazione per schermo tondo (466 px) e quadrato (390 px). Mostra pompa di calore, fotovoltaico, bollitore, tubo dell'acqua calda, bagno, temperatura esterna e gli eventuali avvisi. Dà **pochi comandi**: acqua calda adesso, 30 minuti di termosifone in bagno, e dire che si esce o si è tornati. Con lo swipe laterale si passa a **luci**, **persiane** e **allarme con il cancello**, se la dashboard li può comandare.

## Come funziona

```
orologio ──Bluetooth──▶ app Zepp sul telefono ──https──▶ Cloudflare Access ──tunnel──▶ Pi, /api/watch
```

- L'orologio non ha una rete sua: la richiesta la fa la parte dell'app che gira nel telefono (`watch/app-side/`).
- Righe e pulsanti arrivano già pronti dal Pi ([`src/web/watch.ts`](../src/web/watch.ts)): testi, domanda di conferma e motivo di un rifiuto. Per cambiarli, o per aggiungere un comando, basta un deploy, senza reinstallare l'app.
- Sull'orologio i messaggi si scrivono a mano ([`watch/shared/messages.js`](../watch/shared/messages.js), [`request.js`](../watch/shared/request.js)), senza la libreria `@zeppos/zml`, che resta solo nella parte sul telefono. La libreria si collega al telefono una volta sola, all'apertura, e su un orologio vero ha smesso di ricevere le risposte da quando l'app ha dei servizi (le notifiche): sente il telefono solo l'ultima parte dell'app che si è collegata. Per questo la pagina si ricollega a ogni richiesta, e di nuovo ogni 5 secondi di silenzio.
- Indirizzo e token non sono nel codice, perché il pacchetto passa dai server di Zepp quando si installa. Si inseriscono una volta nelle impostazioni dell'app sul telefono.

## Comandi

Un pulsante manda `POST /api/watch` con `{"command":"…"}`. I comandi sono solo quelli elencati in [`src/web/watch-commands.ts`](../src/web/watch-commands.ts), più quelli di luci, persiane e allarme descritti sotto, e decide sempre il Pi, che risponde con l'esito e con le righe aggiornate.

| Pulsante | Che cosa fa | Conferma |
|---|---|---|
| Acqua calda adesso | un giro della pompa di ricircolo | sì |
| Ferma la pompa | ferma il giro chiesto dall'orologio | no |
| Scalda 30 min | accende il termosifone in bagno, al più per 30 minuti | sì |
| Ferma | ferma lo «scalda adesso» | no |
| Usciamo / Siamo tornati | accende e spegne l'interruttore «fuori casa» | no |

Un pulsante che non si può usare resta al suo posto, grigio, con il motivo sotto. Un comando non si ripete mai da solo. Se la risposta non arriva l'app lo dice, e con «Aggiorna» si vede com'è andata; «Comando non partito» vuol dire che il telefono non l'ha nemmeno ricevuto. La schermata di conferma ignora i tocchi nei primi 0,7 secondi, perché un doppio tocco non confermi da solo.

**Acqua calda** ([`src/control/recirc.ts`](../src/control/recirc.ts)):

- parte un giro solo per volta, che finisce quando il tubo si scalda e comunque **entro 5 minuti**, anche se nella dashboard la durata massima è più lunga;
- tra la fine di un giro, di qualunque tipo, e una nuova richiesta passano **almeno 10 minuti**, anche se l'app sul Pi è stata riavviata nel frattempo;
- non parte se il tubo è già sopra la soglia della routine, se la pompa è già accesa o se non si sta spegnendo;
- funziona solo con `RECIRC_CONTROL=on` e con «Attiva la routine» acceso nella dashboard;
- l'orario della routine non conta: vale per il movimento, non per chi preme il pulsante.

**Termosifone** ([`src/control/radiator.ts`](../src/control/radiator.ts)):

- scalda fino alla temperatura impostata nella routine, a qualunque ora e anche con «fuori casa» attivo;
- non parte se il bagno è già a quella temperatura, se la temperatura manca, o se la routine l'ha spento dopo 90 minuti senza arrivarci;
- «Ferma» vale come lo spegnimento a mano: dentro una fascia resta spento fino alla successiva;
- funziona solo con `RADIATOR_CONTROL=on` e con la routine accesa nella dashboard.

**Usciamo / Siamo tornati** ([`src/control/away.ts`](../src/control/away.ts)) usa la stessa presa vuota dell'assistente vocale (`TUYA_STRIP_AWAY_OUTLET`), quindi i due non si contraddicono. «Usciamo» spegne il termosifone; «Siamo tornati» vale come presenza, e di sera lo fa partire prima che qualcuno entri in bagno.

**Luci e persiane** ([`src/web/watch-screens.ts`](../src/web/watch-screens.ts)) sono due schermate a parte, che si raggiungono con lo swipe verso sinistra; i pallini in alto dicono dove si è. Compaiono solo con `HUE_LIGHTS_CONTROL=on` e `TAHOMA_SHUTTERS_CONTROL=on`, e passano dagli stessi controlli della dashboard:

- luci: acceso, spento e luminosità (a passi di 25 punti) di una stanza, o di una sola luce dove ce n'è più d'una. Niente scene;
- persiane: «Apri», «Ferma» e «Chiudi», una persiana alla volta.

Questi comandi partono con un tocco, senza conferma, e la schermata resta dov'è: si può premere «Ferma» subito dopo «Chiudi». Le persiane RTS non dicono dove sono, quindi si legge solo l'ultimo comando dato dall'app.

**Allarme e cancello** ([`src/web/watch-alarm.ts`](../src/web/watch-alarm.ts)) sono l'ultima scheda. Compare solo con `PYRONIX_WATCH=on`, e comanda solo ciò che può comandare la dashboard (`PYRONIX_AREAS_CONTROL`, `PYRONIX_GATE_OUTPUT`), con gli stessi controlli ([`src/control/alarm.ts`](../src/control/alarm.ts)):

- **arrivare alla scheda collega la centrale**, e serve una ventina di secondi, quasi tutti ad aspettare che la centrale si faccia viva con il suo cloud. Intanto lo schermo resta acceso anche con il braccio abbassato, e quando è pronta l'orologio vibra. Finché è collegata l'app Pyronix sul telefono resta fuori: per questo la scheda è l'ultima, e dalle altre la centrale non viene mai chiamata;
- **«Aziona»** è il pulsante del cancello. Parte con un tocco, senza conferma, e come sul telecomando la seconda pressione lo ferma: per un secondo il pulsante non risponde, contro i doppi tocchi, poi è di nuovo pronto anche se la risposta alla prima non è arrivata. Resta sempre nello stesso punto dello schermo;
- **aree**: «Inserisci» e «Disinserisci», una alla volta e con una domanda. Se qualcosa è aperto la riga dice che cosa, e il pulsante diventa «Inserisci lo stesso», che lo esclude dall'allarme. Disinserire non chiede il codice;
- la scheda si aggiorna da sola ogni 4 secondi, così si vede quando un'area passa da «inserimento in corso» a «inserita». Smette dopo un minuto e mezzo senza tocchi;
- dall'ultimo aggiornamento la centrale resta collegata per altri **due minuti**, anche con lo schermo spento, e al massimo cinque dall'ultima pressione: chi riapre l'app entro tre minuti ritrova questa scheda, di solito già pronta;
- quando non è in diretta non mostra lo stato delle aree: un dato vecchio passerebbe per quello di adesso. Se l'app Pyronix occupa la centrale lo dice, e riprova solo quando premi «Aggiorna»;
- un comando dato a centrale scollegata non parte, nemmeno dopo: l'app si ricollega e chiede di ripremere.

**Siete in casa?** ([`src/control/presence-question.ts`](../src/control/presence-question.ts)): con `PRESENCE_QUESTION=on`, se il termosifone sta scaldando e nessuno entra in bagno da un'ora, l'orologio lo chiede con una notifica, anche ad app chiusa. La stessa domanda è in cima a «Casa». Le risposte sono due:

- «Siamo in casa» vale come presenza: il bagno resta caldo anche se nessuno ci entra;
- «Siamo fuori» è come «Usciamo».

La domanda arriva al più una volta per fascia, sparisce se qualcuno entra in bagno, e senza risposta non cambia niente.

Le notifiche si accendono dall'orologio, con «Attiva notifiche» in fondo a «Casa», che chiede i permessi. Il Pi non può svegliare l'orologio: è un servizio dell'app ([`watch/app-service/notices.js`](../watch/app-service/notices.js)) a chiedere, passando dal telefono. Il Pi gli dice ogni volta quando ricontrollare, perché sa quando può nascere una domanda: poche volte al giorno, più spesso solo mentre una domanda aspetta. Una risposta è confermata da una seconda notifica; «Risposta non confermata» vuol dire che il telefono non ha avuto l'esito da casa. Servono il telefono vicino e Zepp in esecuzione. Zepp OS tiene in funzione un solo servizio di questo tipo alla volta: se un'altra app prende il suo posto, riparte aprendo «Casa».

## Accesso

L'orologio ha un'applicazione Cloudflare Access tutta sua, sul percorso `/api/watch` della dashboard, e un token di servizio che vale solo lì. Il limite c'è due volte: in Cloudflare, per il percorso, e nell'app sul Pi, che con quel token risponde solo a `GET` e `POST /api/watch`. Chi avesse il token potrebbe quindi leggere quelle righe, compreso se siete fuori casa, e dare i comandi qui sopra, **anche aprire le persiane e, con `PYRONIX_WATCH=on`, disinserire l'allarme e aprire il cancello**, nient'altro. Trattalo come una chiave di casa: se è finito dove non doveva, creane uno nuovo e revoca il vecchio, e fallo prima di accendere `PYRONIX_WATCH`. Anche l'orologio lo diventa: attiva il blocco con il PIN quando non è al polso.

1. In Zero Trust crea un token di servizio, per esempio `orologio`.
2. Crea un'applicazione self-hosted con dominio `pdc.example.org` e percorso `api/watch`, con una sola policy di tipo Service Auth che include quel token.
3. Copia l'AUD della nuova applicazione in `ACCESS_WATCH_AUD` nel `.env` del Pi, poi `docker compose up -d`.

Per togliere l'accesso all'orologio, per esempio se si perde il telefono, basta revocare il token.

## Installazione

Serve un account gratuito Zepp Open Platform, lo stesso dell'app Zepp.

1. Nell'app Zepp attiva la modalità sviluppatore: Profilo, Impostazioni, Informazioni, sette tocchi sull'icona.
2. Dal computer:

   ```sh
   cd watch
   npm ci
   npm run login      # una volta
   npm run preview    # compila e mostra un codice QR
   ```

3. In Zepp apri Dispositivo, Generali, Modalità sviluppatore, premi `+` e poi Scansiona, e inquadra il codice.
4. Nelle impostazioni dell'app "Casa", in Zepp, incolla il codice di collegamento: indirizzo, Client ID e Client Secret separati da uno spazio.

   ```
   https://pdc.example.org 0123….access 4567…
   ```

Se cambia il codice in `watch/`, ripeti `npm run preview` e la scansione. Se cambiano solo righe o comandi basta il deploy.

## Prove

- `npm test` controlla i messaggi con il telefono, le righe, l'accesso, i limiti dei comandi, la scheda dell'allarme con una centrale finta, il codice di collegamento e l'impaginazione (niente tagliato dal bordo tondo).
- `npm run build`, in `watch/`, compila il pacchetto in `dist/`. **Non basta a dire che `preview` funziona:** `build` riscrive le classi JavaScript, `preview` no.
- La libreria `@zeppos/zml` è ferma alla 0.0.43, e serve solo in `watch/app-side/`, che gira nel telefono. Non importarla nelle parti che girano sull'orologio: un test lo controlla. Il compilatore di Zepp per l'orologio (`qjsc` 1.0.2) rifiuta anche, in `preview`, le classi con un campo chiamato `set` o `get`.
