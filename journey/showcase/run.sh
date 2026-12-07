#!/bin/bash
# Runs one step (or all, in order) with the folders for pictures and work set:
#   SHOWCASE_OUT=<pictures and page> SHOWCASE_WORK=<work folder> ./run.sh [step.mjs ...]
set -e
cd "$(dirname "$0")"
: "${SHOWCASE_OUT:?set SHOWCASE_OUT}" "${SHOWCASE_WORK:?set SHOWCASE_WORK}"
export SHOWCASE_OUT SHOWCASE_WORK
for s in "${@:-$(ls [0-9]-*.mjs | sort)}"; do for x in $s; do echo "== $x"; node --disable-warning=ExperimentalWarning "$x"; done; done
