#!/usr/bin/env bash
# Fails unless every manifest carries the same version. With an argument (a tag
# such as v1.2.0-beta.1, or a bare version) it must also equal that.
# Prints the version on success.
set -euo pipefail
cd "$(dirname "$0")/.."

versions=()
versions+=("package.json=$(node -p 'JSON.parse(require("fs").readFileSync("package.json", "utf8")).version ?? ""')")
versions+=("package-lock.json=$(node -p 'JSON.parse(require("fs").readFileSync("package-lock.json", "utf8")).version ?? ""')")
versions+=("package-lock.json[root]=$(node -p 'JSON.parse(require("fs").readFileSync("package-lock.json", "utf8")).packages?.[""]?.version ?? ""')")

first=${versions[0]#*=}
for entry in "${versions[@]}"; do
  if [ -z "${entry#*=}" ] || [ "${entry#*=}" != "$first" ]; then
    echo "manifests disagree or a version is missing: ${versions[*]}" >&2
    exit 1
  fi
done

if [ $# -ge 1 ] && [ "${1#v}" != "$first" ]; then
  echo "version mismatch: wanted ${1#v}, manifests say $first" >&2
  exit 1
fi
echo "$first"
