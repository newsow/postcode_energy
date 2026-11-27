#!/bin/sh
set -eu

case "$POSTCODE_SITE" in
    https://*) export POSTCODE_TLS_SERVER_NAME="${POSTCODE_SITE#https://}" ;;
esac

exec caddy run --config /etc/caddy/Caddyfile --adapter caddyfile
