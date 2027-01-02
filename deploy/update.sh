#!/usr/bin/env bash
# Run every 5 minutes by pdc-monitor-update.timer.
# Pulls ghcr.io/OWNER/vaillant-ebus-monitor:latest; if it changed, restarts the app and waits for
# /health/live (liveness only, not the bus). If the new version is not alive within 2 minutes,
# it goes back to the previous image and remembers the bad one so that it is not retried.
set -euo pipefail
cd "$(dirname "$0")"

IMAGE=ghcr.io/OWNER/vaillant-ebus-monitor
BAD_FILE=.bad-image
log() { echo "$(date '+%F %T') $*"; }

before=$(docker image inspect --format '{{.Id}}' "$IMAGE:latest" 2>/dev/null || echo none)
docker compose pull --quiet app
after=$(docker image inspect --format '{{.Id}}' "$IMAGE:latest")

if [ "$after" = "$before" ]; then exit 0; fi
if [ -f "$BAD_FILE" ] && [ "$(cat "$BAD_FILE")" = "$after" ]; then
  # Same release that already failed: stay on the previous one until a new release arrives.
  [ "$before" != none ] && docker tag "$before" "$IMAGE:latest"
  exit 0
fi

log "new image $after, restarting"
[ "$before" != none ] && docker tag "$before" "$IMAGE:previous"
docker compose up -d app

for _ in $(seq 1 24); do
  sleep 5
  if curl -fsS --max-time 4 http://127.0.0.1:3000/health/live >/dev/null; then
    log "deploy ok"
    rm -f "$BAD_FILE"
    # The same image, in its own container: only where it is in use.
    if [ -n "$(docker ps -q --filter name='^pdc-voice$')" ]; then docker compose --profile voice up -d voice; fi
    exit 0
  fi
done

log "new image not alive after 2 minutes: rolling back"
echo "$after" > "$BAD_FILE"
if [ "$before" != none ]; then
  docker tag "$IMAGE:previous" "$IMAGE:latest"
  docker compose up -d app
fi
exit 1
