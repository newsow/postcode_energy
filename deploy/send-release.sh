#!/usr/bin/env bash
set -euo pipefail

host=${1:?set the VM host}
release=${2:?set the commit SHA}
archive=${3:?set the image archive path}
identity=${4:?set the SSH private key path}
if [[ ! $release =~ ^[a-f0-9]{40}$ ]]; then
    echo 'Expected a commit SHA' >&2
    exit 1
fi

known_hosts=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)/known_hosts
ssh -F /dev/null -T -o BatchMode=yes -o ConnectTimeout=10 \
    -o IdentitiesOnly=yes -o StrictHostKeyChecking=yes -o "UserKnownHostsFile=$known_hosts" \
    -i "$identity" -- "postcode-ci@$host" "release $release" <"$archive"
