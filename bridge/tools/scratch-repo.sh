#!/usr/bin/env bash
# (Re)creates a scratch git repo for the capture scenarios: one commit, then an uncommitted edit,
# so the workspace scenario has a diff to show. A new root commit makes OpenCode see a new project.
# Usage: tools/scratch-repo.sh <dir>
set -euo pipefail
dir="$1"
rm -rf "$dir"
mkdir -p "$dir"
cd "$dir"
git init -q
printf 'def add(a, b):\n    return a + b\n' > calc.py
printf '# scratch\n' > README.md
git add .
git -c user.name=oracle -c user.email=oracle@example.com commit -qm "init $(date +%s%N)"
printf 'def add(a, b):\n    return a + b\n\ndef sub(a, b):\n    return a - b\n' > calc.py
