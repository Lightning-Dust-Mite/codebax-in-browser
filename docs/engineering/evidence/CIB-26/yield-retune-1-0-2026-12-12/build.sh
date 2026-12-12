#!/bin/sh
# builds yield arms from one 1.0 tree; progress in build.log
set -e
W=$HOME/lightning-dust-mite/cbx-CIB-26-m11
A=$HOME/lightning-dust-mite/cbx-CIB-26-m11-arms
cd $W
pnpm install --frozen-lockfile >$A/install.log 2>&1 || true
T=apps/extension/src/tar.ts
cp $T $A/tar.orig.ts
build() { # name const mode
  cp $A/tar.orig.ts $T
  sed -i '' "s/^export const EXTRACT_YIELD_MS = 40;/export const EXTRACT_YIELD_MS = $2;/" $T
  case $3 in
   mc) sed -i '' 's/  if (typeof scheduler?.postTask === "function")/  if (false \&\& typeof scheduler?.postTask === "function")/' $T;;
   uv) sed -i '' 's/{ priority: "background" }/{ priority: "user-visible" }/g; s/options: { priority: "background" }/options: { priority: "user-visible" }/' $T;;
  esac
  (cd apps/extension && pnpm build >$A/build-$1.log 2>&1)
  rm -rf $A/$1; cp -R apps/extension/.output/chrome-mv3 $A/$1
  git diff --stat > $A/diff-$1.txt; git diff $T > $A/diff-$1.patch
  echo "built $1 $(date +%T)" >> $A/build.log
}
build base 25 mc
build c40 40 pt
build c45 45 pt
build c50 50 pt
build c40uv 40 uv
cp $A/tar.orig.ts $T
echo BUILDDONE >> $A/build.log
