#!/bin/sh
# Un solo Dockerfile, tres procesos en Railway. Cada servicio define PROCESS.
set -e

case "${PROCESS:-web}" in
  web)
    # Las migraciones las aplica solo el web, antes de arrancar.
    # -H :: escucha en IPv4 e IPv6 (la red privada de Railway usa IPv6).
    npx prisma migrate deploy
    exec npm run start -- -H :: -p "${PORT:-3000}"
    ;;
  worker)
    exec npm run worker
    ;;
  cron)
    exec sh scripts/cron.sh
    ;;
  *)
    echo "PROCESS desconocido: ${PROCESS} (usar web | worker | cron)" >&2
    exit 1
    ;;
esac
