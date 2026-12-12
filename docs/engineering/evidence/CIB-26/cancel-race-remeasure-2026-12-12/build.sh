#!/bin/sh
set -e
W=$HOME/lightning-dust-mite/cbx-CIB-26-m11; A=$HOME/lightning-dust-mite/cbx-CIB-26-m11-fix
cd $W
T=apps/extension/src/tar.ts
b() { # name rev const
  git checkout -q --detach $2; git checkout -q -- .
  pnpm install --frozen-lockfile >/dev/null 2>&1 || true
  [ "$3" != 40 ] && sed -i '' "s/^export const EXTRACT_YIELD_MS = 40;/export const EXTRACT_YIELD_MS = $3;/" $T
  (cd apps/extension && pnpm build >$A/build-$1.log 2>&1)
  rm -rf $A/$1; cp -R apps/extension/.output/chrome-mv3 $A/$1; git diff > $A/diff-$1.patch; git checkout -q -- .
  echo "built $1 $(git rev-parse HEAD) $(date +%T)" >> $A/build.log
}
b ctl40 origin/mvp-1.0 40
b fix40 8d3f74b57a1eed0af5c0fbf5aa8e24ab890073e4 40
b fix45 8d3f74b57a1eed0af5c0fbf5aa8e24ab890073e4 45
b fix50 8d3f74b57a1eed0af5c0fbf5aa8e24ab890073e4 50
echo BUILDDONE >> $A/build.log
