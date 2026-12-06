#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
APP_NAME="GitNap.app"
SOURCE_APP="${ROOT_DIR}/bin/${APP_NAME}"
DEST_DIR="/Applications"

usage() {
  cat <<EOF
Usage: $(basename "$0") [--user]

Builds ${APP_NAME} with wails3 and installs it to /Applications (default)
or ~/Applications when --user is specified.
EOF
}

for arg in "$@"; do
  case "$arg" in
    --user)
      DEST_DIR="${HOME}/Applications"
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      echo "Unknown option: $arg" >&2
      usage >&2
      exit 1
      ;;
  esac
done

GOPATH_BIN="$(go env GOPATH)/bin"
export PATH="${GOPATH_BIN}:${PATH}"

if ! command -v wails3 >/dev/null 2>&1; then
  echo "Error: wails3 CLI not found. Install with:" >&2
  echo "  go install github.com/wailsapp/wails/v3/cmd/wails3@latest" >&2
  exit 1
fi

cd "${ROOT_DIR}"

echo "Building ${APP_NAME}..."
wails3 package

if [ ! -d "${SOURCE_APP}" ]; then
  echo "Error: expected app bundle at ${SOURCE_APP}" >&2
  exit 1
fi

mkdir -p "${DEST_DIR}"
TARGET_APP="${DEST_DIR}/${APP_NAME}"

# Quit a running installed instance cleanly before replacing the bundle.
for running_name in "GitNap" "gitnap"; do
  if pgrep -x "${running_name}" >/dev/null 2>&1; then
    echo "Closing running ${running_name} instance..."
    osascript -e "tell application \"${running_name}\" to quit" >/dev/null 2>&1 || true
    sleep 0.5
  fi
done

echo "Installing to ${TARGET_APP}..."
if [ -w "${DEST_DIR}" ]; then
  rm -rf "${TARGET_APP}"
  ditto "${SOURCE_APP}" "${TARGET_APP}"
  touch "${TARGET_APP}"
else
  echo "Administrator privileges required to write to ${DEST_DIR}..."
  sudo rm -rf "${TARGET_APP}"
  sudo ditto "${SOURCE_APP}" "${TARGET_APP}"
  sudo touch "${TARGET_APP}"
fi

echo "Installed ${TARGET_APP}."
echo "Launch with: open -a GitNap"
