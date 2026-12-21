#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
export PATH="$HOME/.cargo/bin:$PATH"
if [ -z "${DATABASE_URL:-}" ]; then
  DATABASE_URL="$(scripts/rust-db.sh start | tail -n 1)"
  export DATABASE_URL
fi
exec cargo run -p flare-server -- dev
