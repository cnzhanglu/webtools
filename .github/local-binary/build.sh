#!/usr/bin/env bash
# Stage the tracked site and compiler output outside the site checkout.
set -euo pipefail
root="$(git -C "$(dirname "$0")" rev-parse --show-toplevel)"
stage="$(mktemp -d "${RUNNER_TEMP:-${TMPDIR:-/tmp}}/webtools-build.XXXXXX")"
trap 'rm -rf -- "$stage"' EXIT
mkdir "$stage/site"
commit="$(git -C "$root" rev-parse HEAD)"
git -C "$root" archive "$commit" index.html sw.js manifest.webmanifest icons shared tools | tar -xf - -C "$stage/site"
cp "$root/.github/local-binary/"{go.mod,main.go,main_test.go} "$stage/"
export GOTOOLCHAIN=local CGO_ENABLED=0
cd "$stage"

case "${1:-}" in
  test)
    go test ./...
    ;;
  build)
    os="${2:?GOOS required}"
    arch="${3:?GOARCH required}"
    out="${4:?absolute output directory required}"
    [[ "$out" == /* ]] || { echo "Use an absolute output directory outside the repository" >&2; exit 2; }
    case "$os/$arch" in
      linux/amd64|linux/arm64|darwin/amd64|darwin/arm64|windows/amd64|windows/arm64) ;;
      *) echo "Unsupported platform: $os/$arch" >&2; exit 2 ;;
    esac
    out="$(python3 -c 'import os, sys; print(os.path.realpath(sys.argv[1]))' "$out")"
    case "$out/" in
      "$root/"*) echo "Refusing to put release artifacts in the web root" >&2; exit 2 ;;
    esac
    mkdir -p "$out"
    bin=webtools
    [[ "$os" != windows ]] || bin=webtools.exe
    GOOS="$os" GOARCH="$arch" go build -buildvcs=false -trimpath -ldflags "-s -w -X main.version=$commit" -o "$bin" .
    if [[ "$os" == windows ]]; then
      python3 -m zipfile -c "$out/webtools-$os-$arch.zip" "$bin"
    else
      tar -czf "$out/webtools-$os-$arch.tar.gz" -- "$bin"
    fi
    ;;
  *)
    echo "Usage: $0 test | build GOOS GOARCH /absolute/output" >&2
    exit 2
    ;;
esac
