# App per l'orologio (Zepp OS)

Una mini app per gli Amazfit con Zepp OS 4 o successivo, provata in compilazione per schermo tondo (466 px) e quadrato (390 px). Mostra pompa di calore, fotovoltaico, bollitore, tubo dell'acqua calda, bagno, temperatura esterna e gli eventuali avvisi. **Legge soltanto**: non manda comandi.

## Come funziona

```
orologio ──Bluetooth──▶ app Zepp sul telefono ──https──▶ Cloudflare Access ──tunnel──▶ Pi, GET /api/watch
```

- L'orologio non ha una rete sua: la richiesta la fa la parte dell'app che gira nel telefono (`watch/app-side/`).
- Le righe arrivano già pronte dal Pi ([`src/web/watch.ts`](../src/web/watch.ts)): per cambiare che cosa si vede basta un deploy, senza reinstallare l'app.
- Indirizzo e token non sono nel codice, perché il pacchetto passa dai server di Zepp quando si installa. Si inseriscono una volta nelle impostazioni dell'app sul telefono.

## Accesso

L'orologio ha un'applicazione Cloudflare Access tutta sua, sul percorso `/api/watch` della dashboard, e un token di servizio che vale solo lì. Il limite c'è due volte: in Cloudflare, per il percorso, e nell'app sul Pi, che con quel token risponde solo a `GET /api/watch`.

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

3. Inquadra il codice con la funzione Scansiona della modalità sviluppatore.
4. Nelle impostazioni dell'app "Casa", in Zepp, incolla il codice di collegamento: indirizzo, Client ID e Client Secret separati da uno spazio.

   ```
   https://pdc.example.org 0123….access 4567…
   ```

## Prove

- `npm test` controlla le righe, l'accesso, il codice di collegamento e l'impaginazione (niente tagliato dal bordo tondo).
- `npm run build`, in `watch/`, compila il pacchetto in `dist/`. **Non basta a dire che `preview` funziona:** `build` riscrive le classi JavaScript, `preview` no.
- La libreria `@zeppos/zml` è ferma alla 0.0.43. La 0.0.50 ha una classe con un campo chiamato `set`, che il compilatore di Zepp (`qjsc` 1.0.2) rifiuta in `preview` con `SyntaxError: invalid property name at app.js:1`. Prima di aggiornarla, prova `npm run preview`.
