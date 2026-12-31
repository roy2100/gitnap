#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
SHELL_DIR="${MACWEBSHELL_DIR:-$ROOT_DIR/../macwebshell}"
BIN_DIR="$ROOT_DIR/bin"
VERSION="${GITNAP_VERSION:-0.4.0}"

mkdir -p "$BIN_DIR"

echo "==> Building Rust highlighter (libgitnap_hl.a)..."
(cd "$ROOT_DIR/native/highlighter" && cargo build --release)

echo "==> Building Go core (gitnap-core)..."
(cd "$ROOT_DIR" && CGO_ENABLED=1 go build -trimpath -buildvcs=false -ldflags="-w -s" -o "$BIN_DIR/gitnap-core" .)

echo "==> Building frontend..."
(cd "$ROOT_DIR/frontend" && pnpm run build)

echo "==> Building Swift macOS shell (GitNap)..."
(cd "$ROOT_DIR/macos" && swift build -c release)
SWIFT_BIN="$(cd "$ROOT_DIR/macos" && swift build -c release --show-bin-path)/GitNap"

echo "==> Bundling bin/GitNap.app..."
"$SHELL_DIR/scripts/bundle-app.sh" \
  --name "GitNap" \
  --bundle-id "com.roy2100.gitnap" \
  --version "$VERSION" \
  --binary "$SWIFT_BIN" \
  --extra-bin "$BIN_DIR/gitnap-core" \
  --frontend "$ROOT_DIR/frontend/dist" \
  --icon "$ROOT_DIR/build/darwin/icons.icns" \
  --out "$BIN_DIR/GitNap.app"
