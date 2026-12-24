#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
VERSION="1.7.4"
JAR="${TLA_JAR:-$ROOT/.tla/tla2tools-$VERSION.jar}"
SHA256="936a262061c914694dfd669a543be24573c45d5aa0ff20a8b96b23d01e050e88"
URL="https://github.com/tlaplus/tlaplus/releases/download/v$VERSION/tla2tools.jar"

verify_jar() {
  echo "$SHA256  $1" | sha256sum -c -
}

if [ ! -f "$JAR" ]; then
  mkdir -p "$(dirname "$JAR")"
  echo "Downloading pinned tla2tools.jar"
  DOWNLOAD="$(mktemp "$JAR.XXXXXX")"
  trap 'rm -f "$DOWNLOAD"' EXIT
  curl -fsSL -o "$DOWNLOAD" "$URL"
  verify_jar "$DOWNLOAD"
  mv "$DOWNLOAD" "$JAR"
  trap - EXIT
fi

verify_jar "$JAR"

LOG_DIR="$(mktemp -d)"
cleanup() {
  rm -rf "$LOG_DIR" "$ROOT/formal/states" "$ROOT/formal"/*_TTrace_*
}
trap cleanup EXIT

cd "$ROOT/formal"

echo "==> TLC fixed model"
java -jar "$JAR" -cleanup -config ChatterboxWorker_Fixed.cfg ChatterboxWorker.tla

echo "==> TLC buggy model (must fail)"
set +e
java -jar "$JAR" -cleanup -config ChatterboxWorker_BuggyCleanExit.cfg ChatterboxWorker.tla \
  >"$LOG_DIR/buggy.log" 2>&1
STATUS=$?
set -e

if [ "$STATUS" -eq 0 ]; then
  echo "Buggy config passed TLC; the negative model is vacuous." >&2
  exit 1
fi

if ! grep -q "NoDeadWorkerWithPending" "$LOG_DIR/buggy.log"; then
  echo "Buggy config failed, but not for the intended invariant:" >&2
  cat "$LOG_DIR/buggy.log" >&2
  exit 1
fi

echo "Buggy config failed for the intended reason (NoDeadWorkerWithPending)."
