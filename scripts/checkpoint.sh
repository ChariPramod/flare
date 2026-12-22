#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
if [[ -x .tools/node/bin/node ]]; then export PATH="$PWD/.tools/node/bin:$PWD/.tools/pnpm/node_modules/.bin:$PWD/.tools/bin:$PATH"; fi
export PATH="$HOME/.cargo/bin:$PATH"
command -v gitleaks >/dev/null || { echo 'Install gitleaks before a checkpoint (see README).'; exit 1; }
pnpm docs:check
pnpm lint
pnpm typecheck
pnpm openapi:check
pnpm test
pnpm build
cargo fmt --all --check
cargo clippy --workspace --all-targets -- -D warnings
bash scripts/rust-db.sh start
cargo test --workspace
gitleaks dir . --redact --config .gitleaks.toml
printf '\nCheckpoint checks passed. Suggested scope: %s\n' "${1:-platform}"
