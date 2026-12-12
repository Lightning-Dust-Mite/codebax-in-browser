#!/bin/sh
# sequential interleaved arms; resumable (skips jobs with done marker). Progress: progress.txt, ALLDONE marker at end.
A=$HOME/lightning-dust-mite/cbx-CIB-26-m11-arms
W=$HOME/lightning-dust-mite/cbx-CIB-26-m11
O=$A/out; mkdir -p $O $A/tmp
CHROME="$HOME/.cache/codebax-toolchain/browsers/chromium-1200/chrome-mac-x64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing"
# order list "label:builddir" ; rounds rotate so position effects spread
R1="base:base c40a:c40 c40b:c40 c45:c45 c50:c50 c40uv:c40uv"
R2="c40uv:c40uv c50:c50 c45:c45 c40b:c40 c40a:c40 base:base"
R3="c45:c45 base:base c40b:c40 c50:c50 c40uv:c40uv c40a:c40"
[ -n "$ROUNDS" ] || ROUNDS="1 2 3"
port=9801
for r in $ROUNDS; do
  eval L=\$R$r
  for it in $L; do
    label=${it%%:*}; dir=${it##*:}; id=$label-$r
    port=$((9800 + r*20 + $(echo $L | tr ' ' '\n' | grep -n "^$it\$" | cut -d: -f1)*2 ))
    if [ -f $O/$id/DONE ]; then continue; fi
    # heavy admission immediately before launch
    ok=0; n=0
    while [ $n -lt 6 ]; do
      if python3 $HOME/coding-agent-environment/scripts/memory-admission.py check --weight heavy > $A/adm.last 2>&1; then ok=1; break; fi
      n=$((n+1)); sleep 120
    done
    if [ $ok -ne 1 ]; then echo "REFUSED $id $(cat $A/adm.last)" >> $A/progress.txt; echo "INCOMPLETE-REFUSED" >> $A/progress.txt; exit 2; fi
    mkdir -p $O/$id
    echo "START $id $(date +%T) $(uptime | sed 's/.*load/load/') $(cat $A/adm.last)" >> $A/progress.txt
    ( cd $W && env TMPDIR=$A/tmp CHROME_BIN="$CHROME" EXT_DIR=$A/$dir SW_BUNDLE=$O/$id/sw-harness.js OUT_DIR=$O/$id PORT=$port TLS_PORT=$((port+1)) \
      CANCEL_DOWNLOAD_OFFSETS=100 CANCEL_EXTRACT_OFFSETS=3000 CANCEL_REPS=5 \
      sh -c "node tools/chrome-e2e/bundle.mjs $O/$id/sw-harness.js && node tools/chrome-e2e/tierATiming.mjs cancelLoad" > $O/$id.log 2>&1 )
    echo "load_after $(uptime | sed 's/.*load/load/')" >> $O/$id/load.txt
    if [ -f $O/$id/cancel-load.json ]; then touch $O/$id/DONE; echo "END $id $(date +%T)" >> $A/progress.txt; else echo "FAILED $id" >> $A/progress.txt; fi
  done
done
echo ALLDONE >> $A/progress.txt
