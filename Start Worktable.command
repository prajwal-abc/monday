#!/bin/zsh
# Double-click this file to start Worktable. Close the window to stop it.
cd "$(dirname "$0")" || exit 1
command -v node >/dev/null || { echo "Node.js is missing. Install the LTS version from https://nodejs.org, then try again."; read -r; exit 1; }
[ -d node_modules/preact ] || npm install --omit=dev || { read -r; exit 1; }
PORT_USED=$(sed -n 's/^PORT=//p' .env 2>/dev/null)
(sleep 2; open "http://localhost:${PORT_USED:-4300}") &
node server/index.js
