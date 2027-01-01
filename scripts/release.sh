#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SHELL_DIR="${MACWEBSHELL_DIR:-${ROOT_DIR}/../macwebshell}"
APP_NAME="GitNap"
BUNDLE_ID="com.roy2100.gitnap"
BIN_DIR="${ROOT_DIR}/bin"
CONFIG_YML="${ROOT_DIR}/build/config.yml"
INFO_PLIST="${ROOT_DIR}/build/darwin/Info.plist"
INFO_DEV_PLIST="${ROOT_DIR}/build/darwin/Info.dev.plist"

DRY_RUN=false
BUILD_ONLY=false
DRAFT=false
PRERELEASE=false
ALLOW_BRANCH=false
NOTES_FILE=""
VERSION_ARG=""

usage() {
  cat <<EOF
Usage: $(basename "$0") <version|patch|minor|major> [options]

Automates the macOS Universal release workflow for ${APP_NAME}:
  1. Validates git state and required tools
  2. Bumps version in build/config.yml and Darwin Info.plist files
  3. Runs frontend typecheck/check:jsx/tests/build and Go unit tests
  4. Builds macOS Universal (.app, .dmg, .zip) and verifies arch/codesign/checksums
  5. Commits, tags, pushes, and publishes a GitHub Release via gh

Arguments:
  <version>           Explicit semver (e.g. 0.4.0 or v0.4.0)
  patch|minor|major   Increment the current version in build/config.yml

Options:
  --dry-run           Show planned version, commits, and steps without changing anything
  --build-only        Build and verify universal DMG/ZIP/checksums using current version (no git/GitHub mutations)
  --notes-file <path> Use custom release notes from file instead of auto-generated notes
  --draft             Create the GitHub Release as a draft
  --prerelease        Mark the GitHub Release as a prerelease
  --allow-branch      Allow releasing from a branch other than main
  -h, --help          Show this help message
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --dry-run)
      DRY_RUN=true
      shift
      ;;
    --build-only)
      BUILD_ONLY=true
      shift
      ;;
    --draft)
      DRAFT=true
      shift
      ;;
    --prerelease)
      PRERELEASE=true
      shift
      ;;
    --allow-branch)
      ALLOW_BRANCH=true
      shift
      ;;
    --notes-file)
      if [[ $# -lt 2 ]]; then
        echo "Error: --notes-file requires a path argument" >&2
        exit 1
      fi
      NOTES_FILE="$2"
      shift 2
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    -*)
      echo "Error: unknown option '$1'" >&2
      usage >&2
      exit 1
      ;;
    *)
      if [[ -n "${VERSION_ARG}" ]]; then
        echo "Error: unexpected extra argument '$1'" >&2
        usage >&2
        exit 1
      fi
      VERSION_ARG="$1"
      shift
      ;;
  esac
done

if [[ "$(uname -s)" != "Darwin" ]]; then
  echo "Error: release.sh must be run on macOS." >&2
  exit 1
fi

if [[ -n "${NOTES_FILE}" && ! -f "${NOTES_FILE}" ]]; then
  echo "Error: notes file not found: ${NOTES_FILE}" >&2
  exit 1
fi

if [[ ! -x "${SHELL_DIR}/scripts/bundle-app.sh" ]]; then
  echo "Error: bundle-app.sh not found at ${SHELL_DIR}/scripts/bundle-app.sh" >&2
  exit 1
fi

require_cmd() {
  if ! command -v "$1" >/dev/null 2>&1; then
    echo "Error: required command '$1' not found in PATH." >&2
    exit 1
  fi
}

for cmd in git go cargo pnpm swift lipo codesign ditto hdiutil shasum /usr/libexec/PlistBuddy perl; do
  require_cmd "${cmd}"
done
if [[ "${BUILD_ONLY}" == "false" ]]; then
  require_cmd gh
fi

cd "${ROOT_DIR}"

# Read current version from build/config.yml
CURRENT_VERSION="$(sed -nE 's/^[[:space:]]*version:[[:space:]]*"([0-9]+\.[0-9]+\.[0-9]+)"/\1/p' "${CONFIG_YML}" | head -n 1)"
if [[ -z "${CURRENT_VERSION}" ]]; then
  echo "Error: failed to read current version from ${CONFIG_YML}" >&2
  exit 1
fi

bump_semver() {
  local base="$1"
  local kind="$2"
  local major minor patch
  IFS='.' read -r major minor patch <<< "${base}"
  case "${kind}" in
    patch) echo "${major}.${minor}.$((patch + 1))" ;;
    minor) echo "${major}.$((minor + 1)).0" ;;
    major) echo "$((major + 1)).0.0" ;;
  esac
}

if [[ "${BUILD_ONLY}" == "true" ]]; then
  TARGET_VERSION="${CURRENT_VERSION}"
else
  if [[ -z "${VERSION_ARG}" ]]; then
    echo "Error: missing version argument (e.g. patch, minor, major, or 0.4.0)." >&2
    usage >&2
    exit 1
  fi

  case "${VERSION_ARG}" in
    patch|minor|major)
      TARGET_VERSION="$(bump_semver "${CURRENT_VERSION}" "${VERSION_ARG}")"
      ;;
    *)
      TARGET_VERSION="${VERSION_ARG#v}"
      if [[ ! "${TARGET_VERSION}" =~ ^[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.-]+)?$ ]]; then
        echo "Error: invalid semver '${VERSION_ARG}'." >&2
        exit 1
      fi
      ;;
  esac
fi

TAG="v${TARGET_VERSION}"
PREV_TAG="$(git describe --tags --abbrev=0 2>/dev/null || true)"
CURRENT_BRANCH="$(git rev-parse --abbrev-ref HEAD)"
DMG_NAME="${APP_NAME}-${TAG}-macos-universal.dmg"
ZIP_NAME="${APP_NAME}-${TAG}-macos-universal.zip"

if [[ "${BUILD_ONLY}" == "false" ]]; then
  if [[ "${ALLOW_BRANCH}" == "false" && "${CURRENT_BRANCH}" != "main" ]]; then
    echo "Error: must release from 'main' branch (current: '${CURRENT_BRANCH}'). Pass --allow-branch to override." >&2
    exit 1
  fi

  if [[ -n "$(git status --porcelain)" ]]; then
    echo "Error: working tree is not clean. Commit or stash changes before releasing." >&2
    git status -sb >&2
    exit 1
  fi

  if git rev-parse "${TAG}" >/dev/null 2>&1; then
    echo "Error: git tag '${TAG}' already exists locally." >&2
    exit 1
  fi

  if git ls-remote --tags origin "refs/tags/${TAG}" | grep -q "${TAG}"; then
    echo "Error: git tag '${TAG}' already exists on origin." >&2
    exit 1
  fi

  if ! gh auth status >/dev/null 2>&1; then
    echo "Error: gh CLI is not authenticated. Run 'gh auth login' first." >&2
    exit 1
  fi
fi

generate_notes() {
  local repo_url commits_section compare_line
  repo_url="$(gh repo view --json url -q .url 2>/dev/null || echo "https://github.com/roy2100/gitnap")"

  if [[ -n "${PREV_TAG}" ]]; then
    commits_section="$(git log "${PREV_TAG}..HEAD" --no-merges --pretty=format:'- %s (`%h`)')"
    compare_line="**Full Changelog**: ${repo_url}/compare/${PREV_TAG}...${TAG}"
  else
    commits_section="$(git log --no-merges --pretty=format:'- %s (`%h`)')"
    compare_line=""
  fi

  if [[ -z "${commits_section}" ]]; then
    commits_section="- Maintenance release."
  fi

  cat <<EOF
## ${APP_NAME} ${TAG} (macOS Universal)

### What's Changed

${commits_section}

${compare_line}

### Installation (macOS 13+, Apple Silicon & Intel)

1. Download \`${DMG_NAME}\` (or \`.zip\`), open it, and drag \`${APP_NAME}.app\` into \`/Applications\`.
2. Because this build is ad-hoc signed (not notarized with an Apple Developer ID), macOS Gatekeeper may warn on first launch. Run:
   \`\`\`bash
   xattr -cr /Applications/${APP_NAME}.app
   \`\`\`
   Then open ${APP_NAME} normally.
EOF
}

if [[ "${DRY_RUN}" == "true" ]]; then
  echo "=== Dry Run ==="
  echo "Branch:          ${CURRENT_BRANCH}"
  echo "Current version: ${CURRENT_VERSION}"
  echo "Target version:  ${TARGET_VERSION} (tag: ${TAG})"
  echo "Previous tag:    ${PREV_TAG:-<none>}"
  echo "Build only:      ${BUILD_ONLY}"
  echo "Assets:"
  echo "  - bin/${DMG_NAME}"
  echo "  - bin/${ZIP_NAME}"
  echo "  - bin/checksums.txt"
  echo ""
  echo "=== Release Notes Preview ==="
  if [[ -n "${NOTES_FILE}" ]]; then
    cat "${NOTES_FILE}"
  else
    generate_notes
  fi
  exit 0
fi

# 1. Bump version files
if [[ "${BUILD_ONLY}" == "false" ]]; then
  echo "==> Bumping version to ${TARGET_VERSION}..."
  TARGET_VERSION="${TARGET_VERSION}" perl -0777 -i -pe 's/(^info:\n(?:[ \t]+[^\n]+\n)*?[ \t]+version:[ \t]*)"[^"]+"/${1}"$ENV{TARGET_VERSION}"/m' "${CONFIG_YML}"
  /usr/libexec/PlistBuddy -c "Set :CFBundleVersion ${TARGET_VERSION}" "${INFO_PLIST}"
  /usr/libexec/PlistBuddy -c "Set :CFBundleShortVersionString ${TARGET_VERSION}" "${INFO_PLIST}"
  /usr/libexec/PlistBuddy -c "Set :CFBundleVersion ${TARGET_VERSION}" "${INFO_DEV_PLIST}"
  /usr/libexec/PlistBuddy -c "Set :CFBundleShortVersionString ${TARGET_VERSION}" "${INFO_DEV_PLIST}"
fi

# 2. Build Universal Rust highlighter (arm64 + x86_64) before Go tests and builds
echo "==> Building Universal Rust highlighter (libgitnap_hl.a)..."
(
  cd "${ROOT_DIR}/native/highlighter"
  MACOSX_DEPLOYMENT_TARGET=13.0 cargo build --release --target aarch64-apple-darwin
  MACOSX_DEPLOYMENT_TARGET=13.0 cargo build --release --target x86_64-apple-darwin
  mkdir -p target/release
  lipo -create \
    target/aarch64-apple-darwin/release/libgitnap_hl.a \
    target/x86_64-apple-darwin/release/libgitnap_hl.a \
    -output target/release/libgitnap_hl.a
)

# 3. Frontend typecheck/lint/tests/build and Go tests
echo "==> Running frontend typecheck, JSX check, tests, production build, and Go tests..."
(cd "${ROOT_DIR}/frontend" && pnpm run typecheck && pnpm run check:jsx && pnpm test && pnpm build)
CGO_ENABLED=1 go test -count=1 ./...

# 4. Build macOS Universal Go core + Swift shell, .app, .dmg, .zip, and checksums
echo "==> Building macOS Universal .app and .dmg..."
mkdir -p "${BIN_DIR}"
rm -f "${BIN_DIR}/${APP_NAME}.dmg" "${BIN_DIR}/${DMG_NAME}" "${BIN_DIR}/${ZIP_NAME}" "${BIN_DIR}/checksums.txt" \
      "${BIN_DIR}/gitnap-core-arm64" "${BIN_DIR}/gitnap-core-amd64" "${BIN_DIR}/gitnap-core"

MACOSX_DEPLOYMENT_TARGET=13.0 CGO_ENABLED=1 GOOS=darwin GOARCH=arm64 CC="clang -arch arm64" \
  go build -trimpath -buildvcs=false -ldflags="-w -s" -o "${BIN_DIR}/gitnap-core-arm64" .
MACOSX_DEPLOYMENT_TARGET=13.0 CGO_ENABLED=1 GOOS=darwin GOARCH=amd64 CC="clang -arch x86_64" \
  go build -trimpath -buildvcs=false -ldflags="-w -s" -o "${BIN_DIR}/gitnap-core-amd64" .
lipo -create -output "${BIN_DIR}/gitnap-core" "${BIN_DIR}/gitnap-core-arm64" "${BIN_DIR}/gitnap-core-amd64"
rm -f "${BIN_DIR}/gitnap-core-arm64" "${BIN_DIR}/gitnap-core-amd64"

(cd "${ROOT_DIR}/macos" && swift build -c release --arch arm64 --arch x86_64)
SWIFT_BIN="$(cd "${ROOT_DIR}/macos" && swift build -c release --arch arm64 --arch x86_64 --show-bin-path)/${APP_NAME}"

"${SHELL_DIR}/scripts/bundle-app.sh" \
  --name "${APP_NAME}" \
  --bundle-id "${BUNDLE_ID}" \
  --version "${TARGET_VERSION}" \
  --binary "${SWIFT_BIN}" \
  --extra-bin "${BIN_DIR}/gitnap-core" \
  --frontend "${ROOT_DIR}/frontend/dist" \
  --icon "${ROOT_DIR}/build/darwin/icons.icns" \
  --out "${BIN_DIR}/${APP_NAME}.app"

DMG_STAGE="$(mktemp -d)"
cleanup_tmp() {
  rm -rf "${DMG_STAGE}" "${TMP_NOTES:-}"
}
trap cleanup_tmp EXIT

ditto "${BIN_DIR}/${APP_NAME}.app" "${DMG_STAGE}/${APP_NAME}.app"
ln -s /Applications "${DMG_STAGE}/Applications"
hdiutil create -volname "${APP_NAME}" -srcfolder "${DMG_STAGE}" -ov -format UDZO "${BIN_DIR}/${DMG_NAME}"
cp "${BIN_DIR}/${DMG_NAME}" "${BIN_DIR}/${APP_NAME}.dmg"

ditto -c -k --sequesterRsrc --keepParent "${BIN_DIR}/${APP_NAME}.app" "${BIN_DIR}/${ZIP_NAME}"
(cd "${BIN_DIR}" && shasum -a 256 "${DMG_NAME}" "${ZIP_NAME}" > checksums.txt)

# 4. Verify artifacts
echo "==> Verifying Universal binaries, signature, plist version, and checksums..."
for bin_path in \
  "${BIN_DIR}/${APP_NAME}.app/Contents/MacOS/${APP_NAME}" \
  "${BIN_DIR}/${APP_NAME}.app/Contents/MacOS/gitnap-core"; do
  ARCHS="$(lipo -archs "${bin_path}")"
  if [[ "${ARCHS}" != *"x86_64"* || "${ARCHS}" != *"arm64"* ]]; then
    echo "Error: expected universal binary (x86_64 + arm64) for ${bin_path}, got: ${ARCHS}" >&2
    exit 1
  fi
done
codesign --verify --deep --strict "${BIN_DIR}/${APP_NAME}.app"
BUNDLED_VERSION="$(/usr/libexec/PlistBuddy -c "Print :CFBundleShortVersionString" "${BIN_DIR}/${APP_NAME}.app/Contents/Info.plist")"
if [[ "${BUNDLED_VERSION}" != "${TARGET_VERSION}" ]]; then
  echo "Error: Info.plist version mismatch (expected ${TARGET_VERSION}, got ${BUNDLED_VERSION})" >&2
  exit 1
fi
(cd "${BIN_DIR}" && shasum -a 256 -c checksums.txt)

if [[ "${BUILD_ONLY}" == "true" ]]; then
  echo "==> Build-only complete:"
  ls -lh "${BIN_DIR}/${DMG_NAME}" "${BIN_DIR}/${ZIP_NAME}" "${BIN_DIR}/checksums.txt"
  exit 0
fi

# 5. Generate release notes BEFORE committing the version bump so commit log stays clean
TMP_NOTES="$(mktemp)"
if [[ -n "${NOTES_FILE}" ]]; then
  cp "${NOTES_FILE}" "${TMP_NOTES}"
else
  generate_notes > "${TMP_NOTES}"
fi

# 6. Commit, tag, and push
echo "==> Committing version bump, tagging ${TAG}, and pushing..."
git add "${CONFIG_YML}" "${INFO_PLIST}" "${INFO_DEV_PLIST}"
git commit -m "chore: bump version to ${TAG}"
git tag -a "${TAG}" -m "${APP_NAME} ${TAG}"
git push origin "${CURRENT_BRANCH}"
git push origin "${TAG}"

# 7. Publish GitHub Release
echo "==> Publishing GitHub Release ${TAG}..."
GH_ARGS=(
  release create "${TAG}"
  "${BIN_DIR}/${DMG_NAME}"
  "${BIN_DIR}/${ZIP_NAME}"
  "${BIN_DIR}/checksums.txt"
  --title "${APP_NAME} ${TAG}"
  --notes-file "${TMP_NOTES}"
)
if [[ "${DRAFT}" == "true" ]]; then
  GH_ARGS+=(--draft)
elif [[ "${PRERELEASE}" == "true" ]]; then
  GH_ARGS+=(--prerelease)
else
  GH_ARGS+=(--latest)
fi

gh "${GH_ARGS[@]}"
echo "==> Released ${APP_NAME} ${TAG} successfully."
