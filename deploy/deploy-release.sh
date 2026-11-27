#!/usr/bin/env bash
set -euo pipefail
umask 077

release=${1:-}
if [[ ! $release =~ ^[a-f0-9]{40}$ ]]; then
    echo 'Expected a commit SHA' >&2
    exit 1
fi

cd /opt/postcode-energy
exec 9>.deploy.lock
flock -w 60 9

docker image load --quiet
docker image inspect "postcode/api:$release" "postcode/web:$release" >/dev/null
export POSTCODE_RELEASE=$release

compose=(docker compose --env-file .env -f compose.yaml)
db_container=$("${compose[@]}" ps -q --status running db)
if [[ -n $db_container ]]; then
    mkdir -p backups
    backup="backups/$(date -u +%Y%m%dT%H%M%SZ)-$release.dump"
    "${compose[@]}" exec -T db sh -ec 'exec pg_dump -Fc -U "$POSTGRES_USER" "$POSTGRES_DB"' >"$backup.part"
    mv "$backup.part" "$backup"
fi

"${compose[@]}" up -d --wait --wait-timeout 150
printf 'POSTCODE_RELEASE=%s\n' "$release" >.release.env.next
mv .release.env.next .release.env
printf 'Deployed %s\n' "$release"
