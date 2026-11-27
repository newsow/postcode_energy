#!/usr/bin/env bash
set -euo pipefail

if [[ $EUID -ne 0 || ! ${1:-} =~ ^[0-9]{1,3}(\.[0-9]{1,3}){3}$ ]]; then
    echo 'Usage: sudo deploy/install-vm.sh <public IPv4> [CI public key file]' >&2
    exit 1
fi

source_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
install -d -m 0700 /opt/postcode-energy
install -m 0644 "$source_dir/compose.yaml" /opt/postcode-energy/compose.yaml
install -m 0755 "$source_dir/deploy-release.sh" /usr/local/sbin/postcode-deploy
install -m 0755 "$source_dir/receive-release.sh" /usr/local/sbin/postcode-ci

if [[ ! -e /opt/postcode-energy/.env ]]; then
    (
        umask 077
        printf 'POSTCODE_SITE=https://%s\nPOSTGRES_PASSWORD=%s\n' "$1" "$(openssl rand -hex 32)"             >/opt/postcode-energy/.env
    )
fi

if ! id postcode-ci >/dev/null 2>&1; then
    useradd --system --create-home --home-dir /var/lib/postcode-ci --shell /bin/bash postcode-ci
fi
install -d -m 0700 -o postcode-ci -g "$(id -gn postcode-ci)" /var/lib/postcode-ci/.ssh

sudoers=$(mktemp)
trap 'unlink "$sudoers"' EXIT
printf 'postcode-ci ALL=(root) NOPASSWD: /usr/local/sbin/postcode-deploy\n' >"$sudoers"
visudo -cf "$sudoers" >/dev/null
install -m 0440 "$sudoers" /etc/sudoers.d/postcode-ci

if [[ $# -eq 2 ]]; then
    awk '
        NR == 1 && $1 == "ssh-ed25519" && $2 ~ /^[A-Za-z0-9+\/=]+$/ {
            print "restrict,command=\"/usr/local/sbin/postcode-ci\" " $1 " " $2
            valid = 1
        }
        END {if (NR != 1 || !valid) exit 1}
    ' "$2" >"$sudoers"
    install -m 0600 -o postcode-ci -g "$(id -gn postcode-ci)" "$sudoers" /var/lib/postcode-ci/.ssh/authorized_keys
fi
