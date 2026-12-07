# Eurotherm Smartcomfort: leggere le stanze dal bus

Obiettivo: avere temperatura e umidità di ogni stanza, il riferimento vero per il comfort. Il sensore della VRC 700 sta vicino alla porta e legge circa 0,5 °C in meno. La Smartcomfort **si legge e basta**: il software non le scrive mai, fino alla fase 4 e con un'approvazione esplicita.

## Cosa sappiamo (foto del 14 novembre 2026 e manuale 2012, `5648504.pdf`)

**Impianto**
- **Smartbase:** firmware 04.18.00. **Smartcontrol** (il pannello): firmware 17.25.03, 12 Vdc, 130 mA. Il firmware è più recente del manuale.
- **Il pannello non ha la presa di rete**, quindi Modbus TCP è escluso.
- **4 zone** sulle uscite A1–A4, con più testine per zona. A9 (bagni) non è collegata.
- A0, l'alimentazione delle testine, prende i 230 V dalla morsettiera di rete: le testine sono **quasi certamente a 230 V**. Da confermare sull'etichetta di una testina.
- **A12** (deumidificatore) è ancora cablato verso la VMC: è il contatto che l'utente ha disattivato.
- **A13** ("richiesta energia", contatto pulito) **non è collegato**: la Smartbase non chiede mai calore alla pompa di calore, che lavora solo sulla curva.

**Due bus separati**, ciascuno con alimentazione a 12 V e una coppia di segnale:

| Morsetti | Cosa collega |
|---|---|
| C1 `+ −` | alimentazione dei sensori di stanza (Smartpoint), 12 Vdc |
| C2 `b+ b−` `i f` | segnale dei sensori di stanza; `i f` è il ponticello di terminazione (inserito) |
| C3 `+ −` | alimentazione di pannello e sonda esterna, 12 Vdc |
| C4 `b+ b−` `i f` | segnale tra pannello, Smartbase, Smartair e sonda esterna |

Il manuale chiede un cavo schermato a 4 conduttori con coppie intrecciate, collegamento entra/esci e terminazione. È il cablaggio tipico dell'**RS485**. Per il modello successivo (SmartComfort 365) Eurotherm documenta **Modbus RTU a 19200 baud, 8N1**: è l'ipotesi di partenza, da verificare.

**Dove ascoltare: C4.** Il pannello mostra temperature, umidità e setpoint di tutte le stanze, quindi questi dati passano su C4 già raccolti. Su C2 passano solo le letture grezze dei sensori.

## Passo 1: multimetro (5 minuti, facoltativo)

Con l'impianto acceso, in tensione continua:

| Tra | Atteso se è RS485 |
|---|---|
| C3 `+` e C3 `−` | circa 12 V |
| C4 `b+` e C3 `−` | 0–5 V, di solito 2–3 V |
| C4 `b−` e C3 `−` | 0–5 V, di solito 2–3 V |
| C4 `b+` e C4 `b−` | qualche centinaio di mV, che oscilla se c'è traffico |

Se su `b+` e `b−` vedi tensioni vicine ai 12 V, il bus non è RS485 standard: fermati e mandami le misure.

## Passo 2: l'adattatore

Requisiti:
- USB–RS485 con chip **FTDI (FT232)** o **CH340/CH343**: funziona su Windows e sul Pi senza fatica.
- **Commutazione automatica della direzione**, senza RTS. Lo script non trasmette mai, ma con la commutazione automatica il trasmettitore resta spento anche in caso di errore.
- Morsetti **A, B e GND**.
- **Resistenza di terminazione da 120 Ω disinseribile** (ponticello o interruttore), oppure assente. Ascoltiamo vicino alla Smartbase, dove la terminazione c'è già: una terza resistenza carica il bus.
- **Isolato:** facoltativo per la prova col portatile a batteria; consigliato se diventerà l'adattatore fisso del Pi.

Esempio: il Waveshare **USB TO RS485 (C)** ha FT232RNL, isolamento ottico, direzione automatica e morsetti A+, B−, GND. Però ha la **120 Ω sempre inserita**. Se scegli questo modello, durante la cattura togli il ponticello `i f` di C4 sulla Smartbase, così la terminazione la fa l'adattatore nello stesso punto, e alla fine lo rimetti.

## Passo 3: collegamento

1. **Spegni l'interruttore della Smartbase**: sulla stessa scheda ci sono i 230 V delle testine.
2. Collega l'adattatore con fili corti, sotto il metro:
   - A (o A+, D+) su C4 `b+`;
   - B (o B−, D−) su C4 `b−`;
   - GND su C3 `−`.

   I fili vanno nello stesso morsetto, accanto a quelli esistenti; in alternativa usa un morsetto volante.
3. Non toccare i ponticelli `i f`, salvo il caso del Waveshare (C) visto sopra.
4. Riaccendi e controlla che il pannello funzioni normalmente.

## Passo 4: cattura col portatile

Il Pi non serve: basta il portatile, meglio se a batteria. Dalla cartella del repository:

```powershell
powershell -ExecutionPolicy Bypass -File tools\rs485\capture.ps1            # elenca le porte COM
powershell -ExecutionPolicy Bypass -File tools\rs485\capture.ps1 -Port COM5  # circa 6 minuti
```

**Cosa fa lo script**
- Prova in sequenza 11 combinazioni di velocità e parità, 30 secondi ciascuna, e scrive un file per combinazione in `rs485-capture-<data>\` (cartella ignorata da git).
- Non scrive mai sulla porta.

**Mentre gira**
- Ogni tanto apri sul pannello la schermata di una stanza.
- Una volta, cambia un setpoint e rimettilo com'era: così vediamo anche le scritture.

**Analisi**

```sh
npm run rs485:analyze -- rs485-capture-<data>
```

Il report dice quale velocità ha traffico pulito e se è Modbus RTU. Per riconoscere i frame usa il CRC: su byte casuali la copertura resta vicina allo 0%, su un bus Modbus alla velocità giusta è vicina al 100%.
- **Se è Modbus RTU:** il report mostra chi interroga chi, ogni quanto, e la tabella dei registri con i valori (colonna ÷10 per riconoscere le temperature).
- **Se non è Modbus RTU:** mostra il traffico diviso in pacchetti, da decodificare confrontandolo con il pannello.

**Se tutte le catture hanno pochi byte o tanti errori seriali,** prova in quest'ordine:
- inverti A e B;
- controlla il GND;
- poi passa a C2 (sensori).

Per una cattura lunga a velocità nota: `-Settings 19200-N -Seconds 600`.

## Dopo

**Se è Modbus RTU**
- Mappiamo i registri: stanza → temperatura, umidità, setpoint, stato della testina.
- Il Pi (nel vano tecnico o con un cavo dedicato) li ascolta in modo continuo e li salva nel database insieme ai dati della pompa di calore.

**Se il protocollo è proprietario**
- Qualche sera di decodifica sui pacchetti.

**Piano B**
- Sensori WiFi di temperatura e umidità nelle stanze.
