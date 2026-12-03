#!/usr/bin/env bash
# CIB-19 headed V1 campaign wrapper: variants A, B, C sequentially, each behind heavy admission, then a completion marker.
#   bash run_v1_headed_all.sh            -> prints the plan only (launches nothing)
#   bash run_v1_headed_all.sh --launch   -> runs everything under `campaign_resume.py run-marked`, which writes the marker when the run ends (any rc)
# Admission refusal (memory-admission.py exit != 0) stops the run before the next variant starts; the marker then carries that rc.
# Needs a logged-in macOS GUI session (headed Chromium), `gh` authenticated, and Playwright resolvable (PLAYWRIGHT_BROWSERS_PATH set).
# Env overrides: CAMPAIGN_DIR, MARKER_ID (must match [A-Za-z0-9_-]+), OUT_DIR, ADMISSION, EXTRA_ARGS (e.g. "--cpu-throttle 4").
set -uo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
CAMPAIGN_DIR="${CAMPAIGN_DIR:-$HOME/lightning-dust-mite/codebax-in-browser}"
RESUME="$CAMPAIGN_DIR/.claude/hooks/campaign_resume.py"
ADMISSION="${ADMISSION:-$HOME/coding-agent-environment/scripts/memory-admission.py}"
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
MARKER_ID="${MARKER_ID:-cib19-v1-headed-$STAMP}"
OUT_DIR="${OUT_DIR:-$HERE/../v1-data/headed-$STAMP}"
if ! [[ "$MARKER_ID" =~ ^[A-Za-z0-9_-]+$ ]]; then echo "MARKER_ID '$MARKER_ID' must match [A-Za-z0-9_-]+" >&2; exit 2; fi

inner() {
  mkdir -p "$OUT_DIR"
  overall=0
  for v in A B C; do
    python3 "$ADMISSION" check --weight heavy || { rc=$?; echo "admission REFUSED before variant $v (rc=$rc); stopping" >&2; return "$rc"; }
    # shellcheck disable=SC2086
    node "$HERE/run_v1_headed.mjs" --variant "$v" --headed --out "$OUT_DIR/$v-headed.json" ${EXTRA_ARGS:-} || { rc=$?; echo "variant $v ended rc=$rc" >&2; [ "$overall" -eq 0 ] && overall=$rc; }
    [ "$v" != "C" ] && sleep 30 # politeness gap between variants (each variant also spaces its own page loads)
  done
  return "$overall"
}

if [ "${1:-}" = "--inner" ]; then inner; exit $?; fi
if [ "${1:-}" != "--launch" ]; then
  echo "PLAN ONLY (nothing launched). Would run: python3 $RESUME run-marked $CAMPAIGN_DIR $MARKER_ID -- bash $HERE/run_v1_headed_all.sh --inner"
  echo "output dir: $OUT_DIR"; echo "re-run with --launch to start"; exit 0
fi
export OUT_DIR MARKER_ID CAMPAIGN_DIR ADMISSION
exec python3 "$RESUME" run-marked "$CAMPAIGN_DIR" "$MARKER_ID" -- bash "$HERE/run_v1_headed_all.sh" --inner
