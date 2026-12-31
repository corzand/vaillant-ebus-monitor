# App per l'orologio (Zepp OS)

Una mini app per gli Amazfit con Zepp OS 4 o successivo, provata in compilazione per schermo tondo (466 px) e quadrato (390 px). Mostra pompa di calore, fotovoltaico, bollitore, tubo dell'acqua calda, bagno, temperatura esterna e gli eventuali avvisi. Dà **un solo comando**, «Acqua calda adesso», che accende la pompa di ricircolo per un giro.

## Come funziona

```
orologio ──Bluetooth──▶ app Zepp sul telefono ──https──▶ Cloudflare Access ──tunnel──▶ Pi, /api/watch
```

- L'orologio non ha una rete sua: la richiesta la fa la parte dell'app che gira nel telefono (`watch/app-side/`).
- Le righe arrivano già pronte dal Pi ([`src/web/watch.ts`](../src/web/watch.ts)): per cambiare che cosa si vede basta un deploy, senza reinstallare l'app.
- Indirizzo e token non sono nel codice, perché il pacchetto passa dai server di Zepp quando si installa. Si inseriscono una volta nelle impostazioni dell'app sul telefono.

## Acqua calda adesso

Il pulsante chiede conferma, poi manda `POST /api/watch` con `{"command":"hot_water"}`. Il Pi risponde con l'esito e con le righe aggiornate. Decide sempre il Pi, con le regole della [routine del ricircolo](../src/control/recirc.ts):

- parte un giro solo per volta, che finisce quando il tubo si scalda e comunque **entro 5 minuti**, anche se nella dashboard la durata massima è più lunga;
- tra la fine di un giro, di qualunque tipo, e una nuova richiesta passano **almeno 10 minuti**, anche se l'app sul Pi è stata riavviata nel frattempo;
- non parte se il tubo è già sopra la soglia della routine, se la pompa è già accesa o se non si sta spegnendo;
- funziona solo con `RECIRC_CONTROL=on` e con «Attiva la routine» acceso nella dashboard;
- l'orario della routine non conta: vale per il movimento, non per chi preme il pulsante.

Quando non si può, al posto del pulsante c'è il motivo. Se la risposta non arriva, l'app non ripete il comando: lo dice, e con «Aggiorna» si vede se la pompa è accesa. In Eventi il giro compare come «Ricircolo chiesto dall'orologio».

## Accesso

L'orologio ha un'applicazione Cloudflare Access tutta sua, sul percorso `/api/watch` della dashboard, e un token di servizio che vale solo lì. Il limite c'è due volte: in Cloudflare, per il percorso, e nell'app sul Pi, che con quel token risponde solo a `GET` e `POST /api/watch`. Chi avesse il token potrebbe quindi leggere quelle righe e chiedere acqua calda, nient'altro.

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

Se cambia il codice in `watch/`, ripeti `npm run preview` e la scansione. Se cambiano solo le righe basta il deploy.

## Prove

- `npm test` controlla le righe, l'accesso, i limiti del comando, il codice di collegamento e l'impaginazione (niente tagliato dal bordo tondo).
- `npm run build`, in `watch/`, compila il pacchetto in `dist/`. **Non basta a dire che `preview` funziona:** `build` riscrive le classi JavaScript, `preview` no.
- La libreria `@zeppos/zml` è ferma alla 0.0.43. La 0.0.50 ha una classe con un campo chiamato `set`, che il compilatore di Zepp (`qjsc` 1.0.2) rifiuta in `preview` con `SyntaxError: invalid property name at app.js:1`. Prima di aggiornarla, prova `npm run preview`.
