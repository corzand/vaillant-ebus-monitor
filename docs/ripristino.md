# Ripristino da zero (microSD guasta o Pi da rifare)

La microSD contiene solo cose ricostruibili:
- **codice e configurazione** sono su GitHub;
- **i dati** sono replicati di continuo su Backblaze B2 da Litestream: si perdono al massimo gli ultimi minuti;
- **lo stick eBUS** ha firmware e impostazioni nella **sua** memoria: un guasto della microSD non lo tocca.

## Procedura

1. **Sistema.** Su una microSD nuova installa Raspberry Pi OS Lite 64-bit con Raspberry Pi Imager:
   - utente `pi`;
   - hostname `ebus`;
   - WiFi di casa;
   - SSH con la chiave del PC (`~/.ssh/id_ed25519.pub`).
2. **sudo senza password** per `pi`: è la stessa riga di `/etc/sudoers.d/010_pi-nopasswd`, sempre controllata con `visudo -cf` prima di installarla.
3. **Aggiornamento e Docker:** `sudo apt update && sudo apt full-upgrade -y`, poi `curl -fsSL https://get.docker.com | sh`, poi `sudo usermod -aG docker pi` e un riavvio.
4. **ebusd e Mosquitto:** copia `setup-ebus.sh` dal repository e lancia `bash setup-ebus.sh usb`.
5. **File dell'app:** passi 1 e 3 di `docs/deploy.md`, cioè login a GHCR, file in `~/pdc-monitor` e `.env` con le **stesse** credenziali B2 (sul PC sono in `.env.pi`). Non avviare ancora l'app.
6. **Ripristino del database**, prima di avviare l'app:

   ```sh
   cd ~/pdc-monitor
   docker compose run --rm litestream restore -if-replica-exists /data/pdc-monitor.db
   ls -la data/                       # deve comparire pdc-monitor.db
   ```

7. **Avvio:** `docker compose up -d`, poi il passo 4 di `docs/deploy.md` (timer degli aggiornamenti).
8. **Verifica:** sulla dashboard lo storico deve esserci; `/health` torna 200 entro qualche minuto se lo stick è sul bus.

## Prova periodica del ripristino

Una volta al mese, conviene verificare che la copia su B2 sia davvero ripristinabile. Il ripristino di prova scrive su un file separato e non tocca il database in uso:

```sh
cd ~/pdc-monitor
docker compose run --rm litestream restore -o /data/restore-test.db /data/pdc-monitor.db
docker run --rm -v "$PWD/data:/data" node:24-slim node --disable-warning=ExperimentalWarning -e \
  "const {DatabaseSync}=require('node:sqlite');const db=new DatabaseSync('/data/restore-test.db');console.log(db.prepare('select count(*) n, max(ts) last from process').get())"
rm data/restore-test.db*
```

Il numero di righe deve essere plausibile, e `last` deve essere di pochi minuti fa.
