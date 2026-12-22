# Making a release

A release is a `vX.Y.Z` tag. Pushing the tag runs the tests, builds the
server and aligner images for amd64 and arm64, publishes them to the GitHub
Container Registry under that version, and creates the GitHub release with
its notes. Nothing is published if the tests fail or if the tag does not
match the version written in the code.

## Steps

1. Choose the version. While it starts with `0`, raise the middle number for
   anything people must act on when updating, and the last number otherwise.
2. On a branch:
   - set `version` in `server/Cargo.toml` and run `cargo check` in `server/`
     so `Cargo.lock` follows;
   - in `CHANGELOG.md`, rename "Unreleased" to `## X.Y.Z (YYYY-MM-DD)`, tidy
     it into what a person updating needs to know, and start a new empty
     "Unreleased" above it.
     For 0.1.0 the section is already drafted as `## 0.1.0 (not yet
     released)`: bring it up to date, put the date in its heading, and take
     out anything under "Not yet tried" that has since been tried.
3. Check it: `scripts/check-version.sh X.Y.Z`. Preview the notes with
   `scripts/release-notes.sh X.Y.Z`.
4. Merge the branch to `main` and wait for its checks.
5. Tag that commit and push the tag:

   ```sh
   git switch main && git pull
   git tag -a vX.Y.Z -m "Earmark X.Y.Z"
   git push origin vX.Y.Z
   ```

6. Watch the "Release" workflow. When it finishes, the release is on the
   repository's Releases page with a `docker-compose.yml` and an Unraid
   template pinned to the version.

A tag with a suffix, such as `v0.3.0-rc.1`, is published as a pre-release:
its images get only their exact version tag, and `latest` does not move.

## Rehearsing a release

To see the whole thing work without publishing anything: on GitHub,
**Actions**, **Release**, **Run workflow**, and give the version (`0.1.0`).
From a terminal: `gh workflow run release.yml -f version=0.1.0`.

A rehearsal runs the same jobs as a tag: the version check, the tests, both
images built for amd64 and arm64, and the notes and pinned files. It pushes
no image and creates no release or tag. What it would have attached is kept
with the run as the artifact `release-rehearsal-X.Y.Z`, and the notes are
shown on the run's summary page. If the changelog still says "Unreleased",
the rehearsal uses that section; the real release insists on a section for
the version.

## Image tags

| Tag | Moves when |
| --- | --- |
| `edge` | every merge to `main` |
| `X.Y.Z` | never |
| `X.Y` | a newer `X.Y.*` is released |
| `X` | a newer `X.*` is released (from 1.0 on) |
| `latest` | any full release |

## If a release goes wrong

- **The workflow failed before publishing** (tests, or the version check):
  fix it on `main`, delete the tag (`git push origin :vX.Y.Z`,
  `git tag -d vX.Y.Z`) and tag again.
- **A bad release is out**: do not move or reuse its tag, because people may
  already have pulled it. Release a fixed `X.Y.Z+1` and say so in the bad
  release's notes.

## While the repository is private

The images are private too, and the release page is visible only to people
with access. Making the project public means: switching the repository to public
and setting each package
(`books-server`, `books-aligner`) to public on its settings page.

## Checks and their cost

The hosted checks run on pull requests: the server's tests for server
changes, the web reader's for web changes, and both together (`e2e/`). Main
builds and publishes the `edge` image. The Apple app's build and tests
("App") are started by hand, because macOS runners use up a private
repository's included minutes ten times as fast as Linux ones.

`scripts/check.sh` runs the same Linux checks on your own machine. Use it
before merging whenever the hosted checks cannot run, for example when the
month's minutes are spent.
