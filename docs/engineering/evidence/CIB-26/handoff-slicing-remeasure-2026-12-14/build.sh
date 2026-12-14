#!/bin/sh
# builds ctl45, new45, base arms (extension + SW harness bundle) in the build worktree
set -e
W=$HOME/lightning-dust-mite/cbx-CIB-26-phaseb-build; A=$HOME/lightning-dust-mite/cbx-CIB-26-phaseb-work
cd $W
T=apps/extension/src/tar.ts
b() { # name rev expr
  git checkout -q --detach $2; git checkout -q -- .
  pnpm install --frozen-lockfile >$A/install-$1.log 2>&1 || true
  case $1 in
    ctl45) sed -i '' "s/^export const EXTRACT_YIELD_MS = 40;/export const EXTRACT_YIELD_MS = 45;/" $T;;
    base) sed -i '' "s/^export const EXTRACT_YIELD_MS = 45;/export const EXTRACT_YIELD_MS = 25;/; s/if (typeof scheduler?.postTask/if (false \&\& typeof scheduler?.postTask/" $T;;
  esac
  (cd apps/extension && pnpm build >$A/build-$1.log 2>&1)
  rm -rf $A/$1; cp -R apps/extension/.output/chrome-mv3 $A/$1
  node tools/chrome-e2e/bundle.mjs $A/sw-$1.js >$A/bundle-$1.log 2>&1
  git diff > $A/diff-$1.patch; git checkout -q -- .
  echo "built $1 $(git rev-parse HEAD) $(date +%T)" >> $A/build.log
}
b ctl45 e95d01a8 
b new45 87e2ba4b
b base 87e2ba4b
echo BUILDDONE >> $A/build.log
