#!/usr/bin/env bash
# Installa ebusd + Mosquitto su Raspberry Pi per Vaillant aroTHERM / multiMATIC.
#
# Uso:
#   bash setup-ebus.sh usb                 # stick eBUS collegato alla USB del Pi
#   bash setup-ebus.sh wifi 192.168.1.50   # stick eBUS in WiFi, con il suo indirizzo IP
#
# Crea ~/ebus con docker-compose.yml e la configurazione di Mosquitto,
# avvia i container e mostra cosa ebusd vede sul bus.
#
# Mosquitto (1883), ebusctl (8888) e l'API HTTP (8080) sono esposti solo su 127.0.0.1, quindi
# raggiungibili solo dal Pi. Tutti e tre possono mandare telegrammi sul bus senza autenticazione:
# con --enabledefine anche l'API HTTP accetta define=<definizione> e la invia subito (required=1),
# quindi non è di sola lettura. ebusd parla con Mosquitto, e l'app con ebusd, sulla rete interna di
# Docker. Dal PC si arriva all'API HTTP con un tunnel SSH: ssh -L 8080:127.0.0.1:8080 <utente>@<pi>
set -euo pipefail

MODE="${1:-usb}"
STICK_IP="${2:-}"
DIR="$HOME/ebus"

case "$MODE" in
  usb)
    if [ ! -e /dev/ttyACM0 ]; then
      echo "Attenzione: /dev/ttyACM0 non trovato. Lo stick è collegato alla USB del Pi?"
      echo "Dispositivi seriali visti:"
      ls /dev/ttyACM* /dev/ttyUSB* 2>/dev/null || echo "  nessuno"
      exit 1
    fi
    DEVICE="ens:/dev/ttyACM0"
    DEVICES_BLOCK=$'    devices:\n      - /dev/ttyACM0:/dev/ttyACM0'
    ;;
  wifi)
    if [ -z "$STICK_IP" ]; then
      echo "Uso: bash setup-ebus.sh wifi IP_DELLO_STICK"
      exit 1
    fi
    DEVICE="ens:${STICK_IP}:9999"
    DEVICES_BLOCK=""
    ;;
  *)
    echo "Modo sconosciuto: $MODE (usa usb oppure wifi)"
    exit 1
    ;;
esac

if ! command -v docker >/dev/null; then
  echo "Docker non è installato: esegui prima  curl -fsSL https://get.docker.com | sh"
  exit 1
fi

mkdir -p "$DIR/mosquitto/config" "$DIR/mosquitto/data"

cat > "$DIR/mosquitto/config/mosquitto.conf" <<'EOF'
listener 1883
allow_anonymous true
persistence true
persistence_location /mosquitto/data/
EOF

# Messages missing from the official Vaillant configuration, defined at runtime (read only).
# A definition is lost when ebusd restarts, so a side container defines it again.
cat > "$DIR/extra-messages.sh" <<'EOF'
#!/bin/sh
# Room humidity shown by the VRC 700: register B524 06 00 09 01 07 00, a read (writes have 01
# as second byte). Found by the community: john30/ebusd discussion 1482, ebusd-configuration #520.
MSG='r,700,RoomHumidity,room humidity shown by the controller,,15,b524,060009010700,ign,,IGN:4,,,,humidity,,EXP,,%,room humidity'
while true; do
  # After the scan has loaded the 700 configuration, define the message if it is missing.
  if ebusctl -s ebusd find -e -c 700 MaxRoomHumidity 2>/dev/null | grep -q MaxRoomHumidity \
     && ! ebusctl -s ebusd find -e -c 700 RoomHumidity 2>/dev/null | grep -q RoomHumidity; then
    echo "$(date '+%F %T') define 700 RoomHumidity: $(ebusctl -s ebusd define -r "$MSG")"
  fi
  sleep 60
done
EOF

cat > "$DIR/docker-compose.yml" <<EOF
# Docker keeps container logs forever by default: ebusd alone writes ~18 MB a day on the microSD.
x-logging: &logging
  driver: json-file
  options:
    max-size: "10m"
    max-file: "3"

services:
  mosquitto:
    image: eclipse-mosquitto:2
    container_name: mosquitto
    restart: unless-stopped
    logging: *logging
    ports:
      - "127.0.0.1:1883:1883"   # MQTT, only from the Pi
    volumes:
      - ./mosquitto/config:/mosquitto/config
      - ./mosquitto/data:/mosquitto/data

  ebusd:
    image: john30/ebusd:latest
    container_name: ebusd
    restart: unless-stopped
    logging: *logging
    depends_on:
      - mosquitto
${DEVICES_BLOCK}
    ports:
      - "127.0.0.1:8888:8888"   # ebusctl, only from the Pi
      - "127.0.0.1:8080:8080"   # API HTTP / JSON, only from the Pi (it can write: see the header)
    command:
      - "--foreground"
      - "--scanconfig"
      - "--device=${DEVICE}"
      - "--httpport=8080"
      - "--mqtthost=mosquitto"
      - "--mqttport=1883"
      - "--mqttjson"
      - "--enabledefine"   # for extra-messages.sh; also enables HTTP define, hence 8080 only on 127.0.0.1

  ebusd-extra:
    image: john30/ebusd:latest
    container_name: ebusd-extra
    restart: unless-stopped
    logging: *logging
    depends_on:
      - ebusd
    entrypoint: ["/bin/sh", "/extra-messages.sh"]
    volumes:
      - ./extra-messages.sh:/extra-messages.sh:ro
EOF

cd "$DIR"
docker compose pull
docker compose up -d

echo
echo "Attendo 90 secondi: ebusd ascolta il bus e scarica le configurazioni Vaillant..."
sleep 90

echo
echo "=== Stato di ebusd ==="
docker exec ebusd ebusctl info || true

echo
echo "=== Dispositivi trovati sul bus ==="
docker exec ebusd ebusctl scan result || true

echo
echo "Fatto. Dati in JSON, dal Pi:  curl http://127.0.0.1:8080/data"
echo "Log di ebusd:         docker logs -f ebusd"
