#!/bin/bash
# detached arm runner; one heavy job at a time, admission before each launch
W=$HOME/lightning-dust-mite/cbx-CIB-20-arms10
O=$HOME/lightning-dust-mite/cbx-CIB-20-arms10-out
export CHROME_BIN="$HOME/.cache/codebax-toolchain/browsers/chromium-1200/chrome-mac-x64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing"
cd "$W" || exit 1
P=$O/progress.txt
echo "start $(date -u +%FT%TZ) head $(git rev-parse HEAD)" >> $P
run() { name=$1; shift
  for i in $(seq 1 60); do
    a=$(python3 $HOME/coding-agent-environment/scripts/memory-admission.py check --weight heavy 2>&1 | tail -1)
    case "$a" in ADMIT*) break;; esac
    echo "$name wait $i: $a" >> $P; sleep 120
  done
  case "$a" in ADMIT*) ;; *) echo "$name SKIPPED not admitted: $a" >> $P; return;; esac
  echo "$name admission: $a | uptime: $(uptime) | chrome procs: $(pgrep -fc 'Google Chrome' )" >> $P
  echo "$name launch $(date -u +%FT%TZ)" >> $P
  node tools/chrome-e2e/productPathRun.mjs "$@" --navigations 100 --max-minutes 85 --out $O/$name.json > $O/$name.log 2>&1
  echo "$name exit $? $(date -u +%FT%TZ) | uptime: $(uptime)" >> $P
}
run active-1
run control-1 --no-extension
run idle-1 --extension-idle
run idle-storage-1 --extension-idle --sample-storage
run control-2 --no-extension
run active-2
echo ALLDONE >> $P
