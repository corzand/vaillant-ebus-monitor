# Cancello e allarme a voce

Con un assistente vocale che parla **Matter** (per esempio un Echo di Amazon) si può aprire il cancello e inserire o disinserire **una** area dell'allarme. Tutto passa dalla centrale Pyronix, con gli stessi comandi della dashboard.

```
voce ──▶ Echo ──Matter, in casa──▶ pdc-voice ──▶ app, /api/voice ──▶ PyronixCloud ──▶ centrale
```

- `pdc-voice` ([`voice/`](../voice/)) è un processo a parte, con la rete di casa: gli assistenti lo trovano in multicast e gli parlano sulla porta UDP 5540. Non conosce le password della centrale, ma solo `VOICE_TOKEN`.
- Le regole stanno nell'app ([`src/control/voice.ts`](../src/control/voice.ts)).
- Non servono skill, account da sviluppatore né altri cloud, a parte quello dell'assistente e quello della centrale.

## Sicurezza

**Nessuno chiede un codice:** chi si fa sentire da un assistente, anche da una finestra aperta, apre il cancello e disinserisce quell'area. Lo stesso vale per chi può usare l'app dell'assistente con il tuo account.

- Con `VOICE_AREA` scegli un'area che inserisci **quando sei in casa**, per esempio quella della notte. Le altre non si toccano a voce: se esci inserendo la totale, nessuno la disinserisce parlando.
- Nell'app dell'assistente non mettere questi dispositivi in una stanza o in un gruppo: «accendi tutto» varrebbe anche per loro. «Spegni tutto» non fa niente.
- `/api/voice` risponde solo a chi ha `VOICE_TOKEN`, e mai attraverso il tunnel.

## Come si comporta

L'assistente dice «ok» subito, ma alla centrale ci si collega in 10–40 secondi, e ogni tanto il primo tentativo fallisce. Per questo ci sono due sensori finti, che si aprono per 10 secondi quando si sa com'è andata.

| Dispositivo | Che cosa fa |
|---|---|
| Cancello | acceso: preme il pulsante del cancello |
| Inserisci allarme | acceso: inserisce l'area |
| Disinserisci allarme | acceso: disinserisce l'area |
| Allarme inserito (sensore) | si apre quando la centrale dice «inserita», finito il tempo di uscita |
| Comando non riuscito (sensore) | si apre se un comando non è andato a buon fine; arriva anche un'email |

- I tre interruttori si rispengono da soli, e spegnerli non fa niente.
- **Con qualcosa di aperto l'area non si inserisce:** a voce nessuno ha visto che cosa resterebbe escluso. Dalla dashboard si può fare lo stesso.
- Un comando che non riesce a partire in tempo non parte più: 45 secondi per il cancello, che non deve muoversi molto dopo; 100 per l'area, che ha il tempo di un secondo tentativo.
- **Cancello:** è un pulsante, come sul telecomando, quindi «apri» su un cancello già aperto lo chiude. Ripetere «apri il cancello» mentre si muove non lo ferma: per 25 secondi dall'ultima pressione la voce viene ignorata. Per fermarlo usa il telecomando, l'orologio o la dashboard.
- Se l'app Pyronix è collegata alla centrale, il comando a voce non riesce.

## Attivazione

1. Nel `.env`:

   ```sh
   VOICE_TOKEN=…            # openssl rand -hex 32
   VOICE_GATE=on
   VOICE_AREA=1             # il numero dell'area nella centrale
   VOICE_INTERFACE=eth0     # la scheda di rete di casa
   ```

2. `docker compose up -d app && docker compose --profile voice up -d voice`
3. `docker logs pdc-voice` mostra il codice di 11 cifre da scrivere nell'app dell'assistente, che avvisa che il dispositivo non è certificato. Una volta accoppiato, il codice non vale più.
4. Nell'app dell'assistente crea le routine:

   | Quando | Fai |
   |---|---|
   | dici «apri il cancello» | accendi Cancello |
   | dici «inserisci allarme notte» | accendi Inserisci allarme |
   | dici «disinserisci allarme notte» | accendi Disinserisci allarme |
   | Allarme inserito si apre | l'assistente dice «Allarme notte inserito» |
   | Comando non riuscito si apre | l'assistente dice «Non ci sono riuscito, controlla l'allarme» |

Con chi è accoppiato sta in `voice/`, accanto a `compose.yml`: se si perde, si accoppia di nuovo. Per spegnere tutto: `docker compose --profile voice rm -sf voice`, e togli `VOICE_TOKEN` dal `.env`.

## Prove

- `npm test`: le regole, con una centrale finta.
- `npm --prefix voice test`: il ponte vero, accoppiato e comandato da un secondo programma Matter sullo stesso computer.
- Amazon cerca i dispositivi solo sulla porta 5540, quindi ce ne può essere uno solo per computer.
