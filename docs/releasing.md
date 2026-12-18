# Releasing

`main` is stable. `dev` is the integration branch: feature branches merge into `dev`, and `dev` merges into `main` for a release. CI runs on pushes and pull requests to both.

A release is a tag `v<semver>`. A version with a pre-release part (`0.2.0-beta.1`) is a beta; anything else is stable. The tag's commit must be on `main` (stable) or `dev` (beta), and the tag must match the version in `package.json` and `package-lock.json`.

The `plan` job of `.github/workflows/release.yml` checks all of that first. Then `build` runs tests, strict example validation, typechecking, and `npm pack`, and—for a pushed tag only—`publish` creates the GitHub release and `npm` publishes the package. Running the workflow by hand (`workflow_dispatch`) on a branch is a dry run: it checks, packs, and runs `npm publish --dry-run` without publishing anything.

## First release note

npm always assigns `latest` to the **first** publish of a new package regardless of `--tag`. Make the initial release (`0.1.0`) a **stable** release on `main` (not a `-beta.1` pre-release).

## Stable

1. Merge `dev` into `main` (for the initial `0.1.0` release, verify `package.json` is already `0.1.0` and `CHANGELOG.md` has `## Unreleased` ready).
2. Run `scripts/set-version.sh <version>` (e.g. `scripts/set-version.sh 0.1.0`).
3. Commit `package.json`, `package-lock.json`, and `CHANGELOG.md`; push `main`.
4. Wait for green CI on that exact commit.
5. Dry run: `gh workflow run release.yml --ref main`; wait for green.
6. Tag that exact commit and push the tag:
   `git tag v0.1.0 && git push origin v0.1.0`. Watch the run to the end (`gh run watch`).
7. Verify the published package in a clean temp directory:
   ```sh
   cd "$(mktemp -d)" && npm install hwdiagram@0.1.0 && node -e "console.log(require('hwdiagram/package.json').version)"
   npm view hwdiagram dist-tags.latest
   ```

## Betas

1. Make sure `CHANGELOG.md` has a `## Unreleased` heading with the notes.
2. `scripts/set-version.sh 0.2.0-beta.1`.
3. Commit `package.json`, `package-lock.json`, and `CHANGELOG.md`.
4. Push `dev`; wait for green CI.
5. Dry run: `gh workflow run release.yml --ref dev`; wait for green.
6. Tag that exact commit and push the tag:
   `git tag v0.2.0-beta.1 && git push origin v0.2.0-beta.1`. Watch the run to the end.

What each destination does with a beta:
- **GitHub release:** marked pre-release, so it is never `latest`.
- **npm:** published with `--tag <prerelease-tag>` (e.g. `--tag beta` for `0.2.0-beta.1`, or `--tag next` if numeric), leaving `latest` on the current stable version.

## When a tag fails

A release runs the tag's own workflow, so a failed tag cannot be fixed in place. Never move or replace a published version. Re-run the failed jobs of the tag's run if the cause was transient; otherwise fix forward with the next version. If nothing was published anywhere, the tag and its GitHub release may be deleted. Log the failure in `docs/preflight.md`.

## One-time setup

1. **Tag ruleset:** target `v*`, restrict creation, update, and deletion to maintainers.
2. **GitHub environment `npm`:** create environment `npm` in repo settings, restrict deployment branches/tags to tag pattern `v*`.
3. **npm Trusted Publishing (OIDC):**
   - Publish the very first version (`0.1.0`) or configure Trusted Publishing in npmjs.com package settings:
     - **Repository owner/name:** `AnisAbdellatif/hwdiagram`
     - **Workflow filename:** `release.yml`
     - **Environment name:** `npm`
   - Note: if npm doesn't let you configure Trusted Publishing before the package exists on npm, publish `0.1.0` once manually (or with a temporary `NPM_TOKEN` secret in the `npm` environment), configure Trusted Publishing on npmjs.com, then delete `NPM_TOKEN`.

## Optional: Homebrew tap formula

If distributing to RTL/hardware users without Node via a Homebrew tap (`AnisAbdellatif/homebrew-tap`), a formula after publishing `v<ver>` looks like:

```ruby
class Hwdiagram < Formula
  desc "Hardware block diagrams, FSMs, and timing diagrams from YAML"
  homepage "https://github.com/AnisAbdellatif/hwdiagram"
  url "https://registry.npmjs.org/hwdiagram/-/hwdiagram-<ver>.tgz"
  sha256 "<sha256-of-npm-tgz>"
  license "MIT"

  depends_on "node"
  depends_on "librsvg"

  def install
    system "npm", "install", *std_npm_args
    bin.install_symlink Dir["#{libexec}/bin/*"]
  end

  test do
    assert_match version.to_s, shell_output("#{bin}/hwdiagram --version")
  end
end
```
