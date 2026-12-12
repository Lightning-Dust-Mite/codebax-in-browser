#!/bin/sh
# usage: probe.sh id builddir extractOffsets port
A=$HOME/lightning-dust-mite/cbx-CIB-26-m11-arms; W=$HOME/lightning-dust-mite/cbx-CIB-26-m11; O=$A/out
CHROME="$HOME/.cache/codebax-toolchain/browsers/chromium-1200/chrome-mac-x64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing"
id=$1; dir=$2; offs=$3; port=$4
python3 $HOME/coding-agent-environment/scripts/memory-admission.py check --weight heavy > $A/adm.last 2>&1 || { echo "REFUSED $id" >> $A/progress3.txt; exit 2; }
mkdir -p $O/$id; echo "START $id $(date +%T) $(uptime | sed 's/.*load/load/')" >> $A/progress3.txt
( cd $W && env TMPDIR=$A/tmp CHROME_BIN="$CHROME" EXT_DIR=$A/$dir SW_BUNDLE=$O/$id/sw-harness.js OUT_DIR=$O/$id PORT=$port TLS_PORT=$((port+1)) \
 CANCEL_DOWNLOAD_OFFSETS=100 CANCEL_EXTRACT_OFFSETS=$offs CANCEL_REPS=5 \
 sh -c "node tools/chrome-e2e/bundle.mjs $O/$id/sw-harness.js && node tools/chrome-e2e/tierATiming.mjs cancelLoad" > $O/$id.log 2>&1 )
echo "END $id $(date +%T)" >> $A/progress3.txt
