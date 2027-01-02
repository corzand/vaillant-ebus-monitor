# Accesso remoto (tunnel Cloudflare)

La dashboard si raggiunge attraverso un tunnel Cloudflare, da casa e da fuori, senza aprire porte sul router. Da fuori casa il tunnel porta anche a SSH.

Il tunnel parte dal Pi verso Cloudflare, su un dominio proprio (qui `example.org`). Il tunnel si chiama `pdc-monitor`.

| Indirizzo | Porta sul Pi | Protezione |
|---|---|---|
| `https://pdc.example.org` | dashboard (`localhost:3000`) | Cloudflare Access (login con Google, solo l'account dell'utente), più la verifica del token Access nell'app |
| `ssh-pdc.example.org` | SSH (`localhost:22`) | Cloudflare Access (email dell'utente o token di servizio `claude-pdc`), più la sola chiave SSH |

**Cloudflare Access** (Zero Trust, piano gratuito, team `<team>.cloudflareaccess.com`).
- Due applicazioni self-hosted, "Pompa di calore" (`pdc`) e "Pompa di calore SSH" (`ssh-pdc`).
- Metodo di accesso della dashboard: Google, l'unico ammesso da quell'applicazione. La sessione dura un mese.
- Metodo di accesso di SSH: One-time PIN, cioè un codice inviato per email. Resta come riserva se il login con Google non funziona.
- Policy "Solo io": l'email dell'utente. Su SSH c'è anche "Claude dal PC": Service Auth con il token di servizio `claude-pdc`.
- Il token è salvato sul PC in `cloudflare-access-token.txt`, escluso da git.

**Nell'app, una seconda difesa.**
- Ogni richiesta che passa dal tunnel ha l'intestazione `cf-connecting-ip`, e il client non può toglierla.
- L'app la lascia passare solo con un token Access valido (`Cf-Access-Jwt-Assertion` o cookie `CF_Authorization`), con questi controlli (`src/web/access-jwt.ts`):
  - firma RS256 con le chiavi pubbliche del team;
  - emittente e audience, cioè l'AUD dell'applicazione;
  - scadenza.
- In alternativa basta la password di `DASHBOARD_PASSWORD`, se impostata.
- Senza nessuna delle due configurate, rifiuta (403).
- Dalla rete di casa la porta 3000 non risponde: `compose.yml` la apre solo sul Pi stesso, da dove arriva il tunnel. Con `DASHBOARD_BIND=0.0.0.0` nel `.env` risponde a tutta la rete, senza login.
- Se manca internet la dashboard si apre con `ssh -N -L 3000:127.0.0.1:3000 pi@<IP-DEL-PI>`, poi http://localhost:3000.
- Impostazioni nel `.env` del Pi: `ACCESS_TEAM_DOMAIN`, `ACCESS_AUD`.

**SSH:** sshd vede le connessioni del tunnel come provenienti da `localhost`, e lì accetta solo chiavi (`/etc/ssh/sshd_config.d/10-tunnel.conf`, da `deploy/sshd-tunnel.conf`). Dalla rete di casa non cambia niente.

## Login con Google

Serve un client OAuth di Google, che si crea una volta sola con l'account che avrà accesso.

1. Su https://console.cloud.google.com crea un progetto, poi "APIs & Services", "Credentials", "Configure Consent Screen", "Get started". Come "Audience" scegli "External".
2. "Create OAuth client", tipo "Web application", con questi due indirizzi:
   - Authorized JavaScript origins: `https://<team>.cloudflareaccess.com`
   - Authorized redirect URIs: `https://<team>.cloudflareaccess.com/cdn-cgi/access/callback`
3. Nel pannello Zero Trust: "Integrations", "Identity providers", "Add new identity provider", "Google". Inserisci Client ID e Client secret, salva e premi "Test".
4. Nell'applicazione della dashboard lascia Google come unico metodo di accesso. La policy "Solo io" resta quella con l'email dell'utente: "External" permette a qualunque account Google di arrivare fino a Cloudflare, ed è la policy a fermarlo.

Guida ufficiale: https://developers.cloudflare.com/cloudflare-one/integrations/identity-providers/google/

## File sul Pi

| Percorso | Contenuto |
|---|---|
| `~/pdc-monitor/cloudflared/cert.pem` | certificato dell'account, da `cloudflared tunnel login`. Serve solo per creare o cancellare tunnel e nomi DNS. |
| `~/pdc-monitor/cloudflared/<id>.json` | credenziali del tunnel (segrete) |
| `~/pdc-monitor/cloudflared/config.yml` | nomi e servizi del tunnel (modello: `deploy/cloudflared-config.example.yml`) |

Il container `pdc-tunnel` (`cloudflare/cloudflared`) fa parte di `compose.yml` con il profilo `tunnel`, quindi `update.sh` non lo tocca.

```sh
cd ~/pdc-monitor
docker compose --profile tunnel up -d tunnel      # avvio (riparte da solo dopo un riavvio del Pi)
docker logs --tail 20 pdc-tunnel                  # stato: "Registered tunnel connection"
docker compose --profile tunnel stop tunnel       # spegnere l'accesso remoto
```

## Dal PC

Serve `cloudflared` sul PC (`winget install Cloudflare.cloudflared`), che fa da tramite per ssh. Il token di servizio lo passa `~/.ssh/pdc-access-proxy.sh`, che legge `cloudflare-access-token.txt`. Nel file `~/.ssh/config`:

```
Host pdc-remoto
  HostName ssh-pdc.example.org
  User pi
  ProxyCommand "C:/Program Files/Git/bin/bash.exe" ~/.ssh/pdc-access-proxy.sh %h
```

Poi `ssh pdc-remoto` funziona da qualsiasi rete, con la stessa chiave di casa e senza login nel browser.

Senza token, per esempio da un altro computer, si usa `cloudflared access ssh --hostname %h`, che apre il browser per il codice via email.

## Ricreare tutto da zero

```sh
cd ~/pdc-monitor
CF="docker run --rm --user 1000:1000 -e HOME=/work -v $PWD/cloudflared:/work/.cloudflared cloudflare/cloudflared:2026.10.7"
$CF tunnel login                                   # link da aprire nel browser, dominio example.org
$CF tunnel create pdc-monitor                      # stampa l'id e scrive <id>.json
$CF tunnel route dns pdc-monitor pdc.example.org
$CF tunnel route dns pdc-monitor ssh-pdc.example.org
# config.yml dal modello, con l'id; poi:
docker compose --profile tunnel up -d tunnel
```
