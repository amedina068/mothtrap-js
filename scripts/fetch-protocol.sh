#!/bin/sh
# Clones the rustybar-protocol tag of .protocol-ref into .rustybar-protocol/
# and installs the reference server. The tests and the contract suite use it.
set -eu
cd "$(dirname "$0")/.."

ref="$(tr -d '[:space:]' < .protocol-ref)"
if ! printf '%s' "$ref" | grep -Eq '^protocol-v[0-9]+\.[0-9]+\.[0-9]+$'; then
  echo ".protocol-ref has the value \"$ref\". It must be a tag such as protocol-v1.0.0." >&2
  exit 1
fi

current=""
if [ -d .rustybar-protocol/.git ]; then
  current="$(git -C .rustybar-protocol describe --tags --exact-match 2>/dev/null || true)"
fi

if [ "$current" = "$ref" ]; then
  echo "rustybar-protocol $ref is already in .rustybar-protocol."
else
  rm -rf .rustybar-protocol
  git -c advice.detachedHead=false clone --quiet --depth 1 --branch "$ref" \
    https://github.com/amedina068/rustybar-protocol.git .rustybar-protocol
  echo "Cloned rustybar-protocol $ref into .rustybar-protocol."
fi

npm ci --prefix .rustybar-protocol/contract --omit=dev --no-audit --no-fund --ignore-scripts
