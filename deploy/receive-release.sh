#!/usr/bin/env bash
set -euo pipefail

if [[ ${SSH_ORIGINAL_COMMAND:-} =~ ^release\ ([a-f0-9]{40})$ ]]; then
    exec sudo -n /usr/local/sbin/postcode-deploy "${BASH_REMATCH[1]}"
fi

echo 'Expected: release <commit SHA>' >&2
exit 1
