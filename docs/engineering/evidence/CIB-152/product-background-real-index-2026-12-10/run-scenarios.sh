#!/bin/bash
# CIB-152 evidence driver (as run on 2026-12-10). Run from the repository root after `pnpm build:firefox` in apps/extension.
# Usage: run-scenarios.sh <scenario>...   scenarios: default idle15s idle5s   (the 2026-12-10 order was default, idle15s v1, idle5s, idle15s v2)
# Needs ADMIT from `python3 ~/coding-agent-environment/scripts/memory-admission.py check --weight heavy` (re-checked before every run).
set -u
OUT=docs/engineering/evidence/CIB-152/product-background-real-index-2026-12-10
FF=${CODEBAX_FIREFOX_BIN:-$HOME/Applications/Firefox-161.0.1.app/Contents/MacOS/firefox}
GD=${CODEBAX_GECKODRIVER_BIN:-$HOME/.cache/codebax-toolchain/bin/geckodriver}
run() { # name args...
  name=$1; shift
  for try in 1 2 3 4; do
    python3 ~/coding-agent-environment/scripts/memory-admission.py check --weight heavy | grep -q ^ADMIT && break
    echo "REFUSED $name try $try"; sleep 60
  done
  S=$(mktemp -d)
  timeout 400 node tools/firefox-e2e/productRun.mjs --firefox "$FF" --geckodriver "$GD" \
    --built apps/extension/.output/firefox-mv3 --scratch "$S/s" --out "$OUT/$name.json" "$@" > "$OUT/$name.log" 2>&1
  echo "$name rc=$?"
  ps aux | grep "$S" | grep -v grep | awk '{print $2}' | tr '\n' ' '; echo "(leftover pids for $name)"
  rm -rf "${S:?}"
}
for sc in "$@"; do
  for i in 1 2 3; do
    case $sc in
      default) run default-idle30s-run$i --drip-ms 65000 --files 300 --after-ms 45000 ;;
      idle15s) run idle15s-run$i --drip-ms 40000 --files 300 --idle-timeout-ms 15000 ;;
      idle5s) run idle5s-forced-unload-run$i --drip-ms 20000 --files 40 --idle-timeout-ms 5000 --after-ms 5000 ;;
      *) echo "unknown scenario $sc"; exit 2 ;;
    esac
  done
done
echo ALLDONE
