# Deploy sul Raspberry Pi

L'app gira in `~/pdc-monitor`, in un progetto Docker Compose separato da `~/ebus`, perché `setup-ebus.sh` riscrive il suo compose. Si collega alla rete Docker di ebusd (`ebus_default`) e lo legge come `http://ebusd:8080`, solo in GET.

## Come arriva una nuova versione

1. **Merge su `main`:** lo fa l'utente, dopo la revisione della pull request.
2. **GitHub Actions:** esegue `tsc` e i test. Se passano, costruisce l'immagine `linux/arm64` e la pubblica come `ghcr.io/OWNER/vaillant-ebus-monitor:latest`, più un tag con lo SHA del commit.
3. **Sul Pi:** ogni 5 minuti il timer `pdc-monitor-update.timer` lancia `update.sh`. Se l'immagine è cambiata, lo script riavvia l'app e aspetta che `/health/live` risponda.
4. **Rollback:** se entro 2 minuti l'app non è viva, lo script torna all'immagine precedente e non riprova più quella difettosa.

`/health/live` controlla solo che l'app sia viva e riesca a scrivere sul database, **non** il bus: un rilascio non viene annullato solo perché lo stick è scollegato.

## Installazione (una volta sola)

### 1. Accesso del Pi al registro delle immagini: fatto il 13 novembre 2026

Il pacchetto su GHCR è privato.
- **Token:** classic, senza scadenza, con il solo permesso `read:packages`. Copia sul PC in `ghcr.password.txt`, che git ignora.
- **Login:** fatto sul Pi come `pi`, cioè l'utente del servizio di aggiornamento. La credenziale è in `~/.docker/config.json`, con permessi 600.

Per rifarlo con un token nuovo:
1. Crealo da https://github.com/settings/tokens/new?scopes=read:packages&description=pdc-monitor-pi
2. Sul Pi lancia il comando qui sotto, che chiede di incollare il token senza mostrarlo:

```sh
read -rs TOKEN && echo "$TOKEN" | docker login ghcr.io -u <utente-github> --password-stdin && unset TOKEN
```

### 2. Bucket per la replica (Backblaze B2): fatto il 13 novembre 2026

- **Bucket** privato `<nome-del-bucket>`, regione `eu-central-003`, endpoint `https://s3.eu-central-003.backblazeb2.com`.
  - Crittografia lato server SSE-B2.
  - Regola di pulizia: le versioni nascoste si cancellano dopo 1 giorno. Litestream elimina da solo snapshot e WAL vecchi; senza questa regola B2 li conserverebbe come versioni nascoste e lo spazio crescerebbe.
- **Application key** `pdc-monitor-litestream`, limitata al bucket, con permessi di elenco, lettura, scrittura e cancellazione dei file.
- **Valori per Litestream:** sono in `.env.pi` sul PC, nella cartella del repository. Git lo ignora.
  - Se il file va perso, crea dal pannello B2 una nuova chiave limitata al bucket: la parte segreta si vede una volta sola.
- **Prova:** replica e ripristino verificati con questa chiave verso il bucket vero (1500 righe su 1500).

### 3. File sul Pi

Dal PC, nella cartella del repository:

```sh
ssh pi@<IP-DEL-PI> 'mkdir -p ~/pdc-monitor/data'
scp deploy/compose.yml deploy/litestream.yml deploy/update.sh deploy/.env.example \
    deploy/pdc-monitor-update.service deploy/pdc-monitor-update.timer pi@<IP-DEL-PI>:~/pdc-monitor/
scp .env.pi pi@<IP-DEL-PI>:~/pdc-monitor/.env     # B2 values (see step 2)
```

Sul Pi:

```sh
cd ~/pdc-monitor
chmod 600 .env && nano .env    # optional: add RESEND_API_KEY / MAIL_TO and HEALTHCHECK_* lines from .env.example
chmod +x update.sh
docker compose up -d
curl -s localhost:3000/health/live                      # {"ok":true,"version":"<sha>"}
```

La dashboard risponde solo dal Pi stesso: si apre attraverso il tunnel, con il login, anche da casa (`docs/accesso-remoto.md`). Senza tunnel ci sono due strade:

- `ssh -N -L 3000:127.0.0.1:3000 pi@<IP-DEL-PI>` dal PC, poi http://localhost:3000;
- `DASHBOARD_BIND=0.0.0.0` nel `.env`, poi `docker compose up -d app`: la dashboard è su `http://<IP-DEL-PI>:3000` per tutta la rete di casa, **senza login**. Chi è sul WiFi può premere anche i comandi.

### 4. Aggiornamento automatico

```sh
sudo cp ~/pdc-monitor/pdc-monitor-update.{service,timer} /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now pdc-monitor-update.timer
systemctl list-timers pdc-monitor-update.timer
journalctl -u pdc-monitor-update --since today          # deploy e rollback
```

## Operazioni utili

| Cosa | Comando (sul Pi, in `~/pdc-monitor`) |
|---|---|
| Stato | `docker compose ps` |
| Log dell'app | `docker logs --tail 100 pdc-monitor` |
| Log della replica | `docker logs --tail 50 pdc-litestream` |
| Tornare a una versione precisa | `docker pull ghcr.io/OWNER/vaillant-ebus-monitor:<sha> && docker tag ghcr.io/OWNER/vaillant-ebus-monitor:<sha> ghcr.io/OWNER/vaillant-ebus-monitor:latest && docker compose up -d app` e poi `sudo systemctl stop pdc-monitor-update.timer`, finché non c'è un rilascio corretto |
| Fermare gli aggiornamenti | `sudo systemctl stop pdc-monitor-update.timer` |
| Lettura una tantum di tutte le grandezze | `docker exec pdc-monitor node --disable-warning=ExperimentalWarning src/snapshot.ts` |

## Variabili d'ambiente

Sono definite in `src/config.ts` e il compose imposta già quelle del Pi. Nel `.env` vanno solo:
- segreti: B2, API key di Resend, URL di Healthchecks;
- eventuali modifiche, per esempio `FLUSH_INTERVAL_SEC` o `RAW_RETENTION_DAYS`;
- gli interruttori delle scritture approvate dall'utente: sul bus `CLOCK_SYNC=on` (orologio della VRC 700), `RESTART_TEST=on` (prova di ripartenza) e `MODULATION_TEST=on` (prova della modulazione ambiente); fuori dal bus `RECIRC_CONTROL=on` (presa della pompa di ricircolo, poi la routine si accende dalla dashboard) e `RADIATOR_CONTROL=on` (Shelly del termosifone elettrico, allo stesso modo). Vedi `NOTES.md`.
