#!/bin/sh
A=$HOME/lightning-dust-mite/cbx-CIB-26-m11-arms; W=$HOME/lightning-dust-mite/cbx-CIB-26-m11; O=$A/out
CHROME="$HOME/.cache/codebax-toolchain/browsers/chromium-1200/chrome-mac-x64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing"
i=0
for it in c45:c45:1 c50:c50:1 c40uv:c40uv:1 c45:c45:2 c50:c50:2; do
  label=${it%%:*}; r=${it##*:}; dir=$(echo $it | cut -d: -f2); id=cancel-$label-$r; i=$((i+1)); port=$((9900+i*2))
  [ -f $O/$id/DONE ] && continue
  ok=0; n=0
  while [ $n -lt 6 ]; do python3 $HOME/coding-agent-environment/scripts/memory-admission.py check --weight heavy > $A/adm.last 2>&1 && { ok=1; break; }; n=$((n+1)); sleep 120; done
  [ $ok -ne 1 ] && { echo "REFUSED $id" >> $A/progress2.txt; exit 2; }
  mkdir -p $O/$id; echo "START $id $(date +%T) $(uptime | sed 's/.*load/load/')" >> $A/progress2.txt
  ( cd $W && env TMPDIR=$A/tmp CHROME_BIN="$CHROME" EXT_DIR=$A/$dir SW_BUNDLE=$O/$id/sw-harness.js OUT_DIR=$O/$id PORT=$port TLS_PORT=$((port+1)) \
    CANCEL_DOWNLOAD_OFFSETS=100 CANCEL_EXTRACT_OFFSETS=150,300,500,750,1000 CANCEL_REPS=5 \
    sh -c "node tools/chrome-e2e/bundle.mjs $O/$id/sw-harness.js && node tools/chrome-e2e/tierATiming.mjs cancelLoad" > $O/$id.log 2>&1 )
  [ -f $O/$id/cancel-load.json ] && { touch $O/$id/DONE; echo "END $id $(date +%T)" >> $A/progress2.txt; } || echo "FAILED $id" >> $A/progress2.txt
done
echo ALLDONE >> $A/progress2.txt
