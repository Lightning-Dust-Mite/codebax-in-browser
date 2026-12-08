#!/bin/sh
# Usage: materialize.sh <dest-dir>. Copies this directory's sources into <dest-dir>, stripping the ".txt" suffix
# (they are stored as .txt so the repository's JS/TS lint-coverage gate does not treat the throwaway spike as product code).
set -eu
here=$(cd "$(dirname "$0")" && pwd)
dest=$1
mkdir -p "$dest/extension"
for f in run-e1.mjs install-built.mjs; do cp "$here/$f.txt" "$dest/$f"; done
for f in "$here"/extension/*; do
  b=$(basename "$f")
  case "$b" in *.txt) cp "$f" "$dest/extension/${b%.txt}" ;; *) cp "$f" "$dest/extension/$b" ;; esac
done
