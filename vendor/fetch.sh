#!/bin/sh
# Holt die Spracherkennungs-Bibliothek in fester Version von npm und prüft sie.
set -eu
cd "$(dirname "$0")"
T=$(mktemp -d)
curl -fsSL https://registry.npmjs.org/@huggingface/transformers/-/transformers-4.3.2.tgz | tar xz -C "$T"
echo "8b5a3171f8876bab2b1820a7d65eb87628e3d30bb5ea85b9dd398e76eb34decb  $T/package/dist/transformers.min.js" | sha256sum -c -
cp "$T/package/dist/transformers.min.js" transformers.min.js
rm -r "$T"
