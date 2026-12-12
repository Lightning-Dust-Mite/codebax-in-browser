#!/bin/sh
A=$HOME/lightning-dust-mite/cbx-CIB-26-m11-fix; W=$HOME/lightning-dust-mite/cbx-CIB-26-m11; O=$A/out; mkdir -p $O $A/tmp
CHROME="$HOME/.cache/codebax-toolchain/browsers/chromium-1200/chrome-mac-x64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing"
# id:builddir:offsets
JOBS="ctl40-L1:ctl40:1050,1100,1150 fix40-L1:fix40:1050,1100,1150 fix45-L1:fix45:900,950,1000 fix50-L1:fix50:900,950,1000 ctl40-L2:ctl40:1000,1200,500 fix40-L2:fix40:1000,1200,500 fix45-L2:fix45:1050,1100,750 fix50-L2:fix50:1050,1100,750"
port=9950
for it in $JOBS; do
  id=${it%%:*}; rest=${it#*:}; dir=${rest%%:*}; offs=${rest#*:}; port=$((port+2))
  [ -f $O/$id/DONE ] && continue
  ok=0; n=0
  while [ $n -lt 6 ]; do python3 $HOME/coding-agent-environment/scripts/memory-admission.py check --weight heavy > $A/adm.last 2>&1 && { ok=1; break; }; n=$((n+1)); sleep 100; done
  [ $ok -ne 1 ] && { echo "REFUSED $id $(head -1 $A/adm.last)" >> $A/progress.txt; echo STOPPED >> $A/progress.txt; exit 2; }
  mkdir -p $O/$id; echo "START $id $(date +%T) $(uptime | sed 's/.*load/load/') $(head -1 $A/adm.last)" >> $A/progress.txt
  ( cd $W && env TMPDIR=$A/tmp CHROME_BIN="$CHROME" EXT_DIR=$A/$dir SW_BUNDLE=$O/$id/sw-harness.js OUT_DIR=$O/$id PORT=$port TLS_PORT=$((port+1)) \
    CANCEL_DOWNLOAD_OFFSETS=100 CANCEL_EXTRACT_OFFSETS=$offs CANCEL_REPS=10 \
    sh -c "node tools/chrome-e2e/bundle.mjs $O/$id/sw-harness.js && node tools/chrome-e2e/tierATiming.mjs cancelLoad" > $O/$id.log 2>&1 )
  [ -f $O/$id/cancel-load.json ] && { touch $O/$id/DONE; echo "END $id $(date +%T)" >> $A/progress.txt; } || echo "FAILED $id" >> $A/progress.txt
done
echo ALLDONE >> $A/progress.txt
