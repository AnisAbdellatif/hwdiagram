# Pre-flight checklist

Run the items for what you touched before every push. They are the commands `.github/workflows/ci.yml` runs, with the same flags. If CI changes, change this file in the same commit.

## Always

```sh
scripts/check-version.sh                          # package.json and package-lock.json agree
npm test
npm run validate:examples
node bin/hwdiagram.mjs render examples/*.yaml --png
git diff --exit-code 'examples/*.svg'             # tracked example SVGs stay deterministic and up to date
npm run typecheck
npm pack --dry-run
scripts/smoke-pack.sh                             # install packed tarball in temp dir and smoke-test CLI + ESM API
```

## Scripts and workflows

Anything under `scripts/`, any `*.sh`, or `.github/`:

```sh
for f in $(git ls-files '*.sh'); do bash -n "$f"; done
shellcheck $(git ls-files '*.sh')   # CI fails on info-level findings too
actionlint
```

If you use `sed`/`perl` with a `$` inside single quotes, add `# shellcheck disable=SC2016` with a one-line reason.

## Release path changed

Touched `release.yml`, `scripts/set-version.sh`, `scripts/check-version.sh`, or a manifest's version: dry-run on your branch (the branch must be on GitHub). Set a pre-release version first if a beta is coming.

```sh
gh workflow run release.yml --ref <branch>
gh run watch
```

The dry run plans, tests, packs, and dry-runs `npm publish`; it publishes nothing.

## Before tagging

- CI on the exact commit to be tagged is green.
- The release dry run passed on that same commit.
- `docs/releasing.md` has the rest.

## Missing toolchain

If a check cannot run locally, say so in the commit or PR message and watch that CI job.

## Failure log

Every red CI or release run gets a row. If no item above would have caught it, add one.

| Date | Run | Failed | Missed check / fix |
| --- | --- | --- | --- |
| 2026-12-18 | [50369418685](https://github.com/AnisAbdellatif/hwdiagram/actions/runs/50369418685) (and 50341651363, 50318309587, 50308063215) | `test (20)` failed `test/grid.test.mjs` (`dense 323–410 ms` > `300 ms`) | Dropped EOL Node 20 from CI matrix (`[22, 24]`) and relaxed shared-runner timing ceiling in `test/grid.test.mjs` |
| 2026-12-18 | [50402850272](https://github.com/AnisAbdellatif/hwdiagram/actions/runs/50402850272) | `test (22)` / `test (24)` failed `git diff --exit-code examples/` on tracked `.png` binaries | Rasterized PNG bytes vary across host fonts/librsvg; scope diff check to deterministic `'examples/*.svg'` while still verifying non-empty `.png` output |
