#!/bin/sh
cd "$(dirname "$0")" || exit 1
PATH="$PATH:/opt/homebrew/bin:/usr/local/bin"
command -v node >/dev/null || { echo "Node.js 22 or later is required: https://nodejs.org/"; exit 1; }
exec node start.mjs
