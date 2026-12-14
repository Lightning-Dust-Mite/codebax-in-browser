#!/bin/sh
# cancel jobs then cost jobs; one heavy job at a time; two consecutive ADMITs before each launch
A=$HOME/lightning-dust-mite/cbx-CIB-26-phaseb-1-0-work; W=$HOME/lightning-dust-mite/cbx-CIB-26-phaseb-1-0-build; O=$A/out; mkdir -p $O $A/tmp
CHROME="$HOME/.cache/codebax-toolchain/browsers/chromium-1200/chrome-mac-x64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing"
JOBS="ctl45-L1-a:ctl45:900,950,1000:10 new45-L1-a:new45:900,950,1000:10 ctl45-L2-a:ctl45:1050,1100,750:10 new45-L2-a:new45:1050,1100,750:10 new45-L1-b:new45:900,950,1000:10 ctl45-L1-b:ctl45:900,950,1000:10 new45-L2-b:new45:1050,1100,750:10 ctl45-L2-b:ctl45:1050,1100,750:10"
for r in 1 2 3; do
  case $r in 1) ord="base ctl45 new45";; 2) ord="new45 base ctl45";; 3) ord="ctl45 new45 base";; esac
  for a in $ord; do JOBS="$JOBS $a-C$r:$a:3000:5"; done
done
port=9960
adm() { python3 $HOME/coding-agent-environment/scripts/memory-admission.py check --weight heavy > $A/adm.last 2>&1; }
for it in $JOBS; do
  id=${it%%:*}; rest=${it#*:}; dir=${rest%%:*}; rest=${rest#*:}; offs=${rest%%:*}; reps=${rest##*:}; port=$((port+2))
  [ -f $O/$id/DONE ] && continue
  ok=0; n=0
  while [ $n -lt 15 ]; do
    if adm; then a1=$(head -1 $A/adm.last); if adm; then ok=1; a2=$(head -1 $A/adm.last); break; fi; fi
    n=$((n+1)); sleep 60
  done
  [ $ok -ne 1 ] && { echo "REFUSED $id $(date +%T) $(head -1 $A/adm.last)" >> $A/progress.txt; echo STOPPED >> $A/progress.txt; exit 2; }
  mkdir -p $O/$id; echo "START $id $(date +%T) $(uptime | sed 's/.*load/load/') free=$(df -h $HOME | tail -1 | awk '{print $4}') | $a1 | $a2" >> $A/progress.txt
  ( cd $W && env TMPDIR=$A/tmp CHROME_BIN="$CHROME" EXT_DIR=$A/$dir SW_BUNDLE=$A/sw-$dir.js OUT_DIR=$O/$id PORT=$port TLS_PORT=$((port+1)) \
    CANCEL_DOWNLOAD_OFFSETS=100 CANCEL_EXTRACT_OFFSETS=$offs CANCEL_REPS=$reps node tools/chrome-e2e/tierATiming.mjs cancelLoad > $O/$id.log 2>&1 )
  [ -f $O/$id/cancel-load.json ] && { touch $O/$id/DONE; echo "END $id $(date +%T)" >> $A/progress.txt; } || echo "FAILED $id $(date +%T)" >> $A/progress.txt
done
echo ALLDONE $(date +%T) >> $A/progress.txt
