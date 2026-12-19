#!/usr/bin/env bash
# Smoke-tests the packed npm tarball in an isolated temp directory: installs it
# the way a user does and exercises the CLI binary and ESM library exports.
# Usage: scripts/smoke-pack.sh [path/to/hwdiagram-*.tgz]
set -euo pipefail
repo_root=$(cd "$(dirname "$0")/.." && pwd)
cd "$repo_root"

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

if [ $# -ge 1 ]; then
  tgz=$(cd "$(dirname "$1")" && pwd)/$(basename "$1")
else
  npm pack --pack-destination "$tmp" >/dev/null
  set -- "$tmp"/hwdiagram-*.tgz
  [ -f "$1" ] || { echo "npm pack produced no tarball" >&2; exit 1; }
  tgz=$1
fi

ver=$(scripts/check-version.sh)
install_dir="$tmp/install"
mkdir -p "$install_dir"
cd "$install_dir"
npm init -y >/dev/null
npm install --no-audit --no-fund "$tgz" >/dev/null

got_ver=$(npx --no-install hwdiagram --version)
[ "$got_ver" = "$ver" ] || { echo "CLI version mismatch: got '$got_ver', want '$ver'" >&2; exit 1; }

npx --no-install hwdiagram describe >/dev/null
npx --no-install hwdiagram render "$repo_root/examples/csr_bitfield.yaml" -o "$tmp/out.svg" >/dev/null
grep -q '<svg ' "$tmp/out.svg"

node --input-type=module -e '
import assert from "node:assert/strict";
import { render, validate, audit, fromYosys, fromVcd, fromWavedrom } from "hwdiagram";
assert.equal(typeof fromYosys, "function");
assert.equal(typeof fromVcd, "function");
assert.equal(typeof fromWavedrom, "function");
const spec = "inputs: {a: 8}\noutputs: {y: 8}\nnets: [\"a -> y\"]\n";
assert.equal(validate(spec).ok, true);
assert.equal((await audit(spec)).ok, true);
const r = await render(spec);
assert.equal(r.ok, true);
assert.match(r.svg, /^<svg /);
'
echo "smoke-pack ok ($ver)"
