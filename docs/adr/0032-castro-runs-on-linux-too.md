# Castro runs on Linux too, from the same package

Castro ran on macOS alone, since that was where its user worked, and the spec left Linux until there was a reason for it.
The reason is a second machine: whoever works on a Mac and on Linux wants the same agent, tasks and sessions on both, and a host that runs agents on either needs one harness for both.

Little of Castro was macOS's own, so there is one package for every platform, and what differs is chosen as it installs:

- Each pinned runtime names a download for `linux-arm64` and `linux-x64` beside the two Macs' ([ADR-0016](0016-castro-runs-on-its-own-pinned-node.md)).
  Node's is its `.tar.gz`, since GNU tar unpacks a `.tar.xz` only where `xz` is installed, and ripgrep's and fd's are the static builds, which run on any distribution.
- `install.sh` finds the platform, and stops with what is missing: glibc, `git` or `ps`.
- The package carries pi-tui's clipboard helper for X11 beside the one for macOS.

A job on Linux runs every level of the tests on each pull request, beside the Macs' ([ADR-0029](0029-ci-tests-each-change-once-on-the-macs-github-has.md)).

## Considered Options

- A package for each platform: smaller by less than a hundred kilobytes, but releases, their provenance and what installed versions read of them ([ADR-0026](0026-each-release-installs-itself.md)) would each split in two.
- The `node`, `rg` and `fd` a distribution brings: nothing to download, but Castro would run on versions it was never tested on, which is why it pins them on a Mac.
- Alpine and other distributions with musl: nodejs.org has a musl build for x64 alone, so they wait until someone needs them.
- Linux on CI in place of the Macs: its runners are plentiful, but installing from scratch, the case of file names and the terminal differ, so each platform is tested on itself.

## Consequences

- The rule on `main` names the job `test linux`, so it takes `node build/github-settings.ts --apply`, which is the owner's to run, before the job counts.
- Releases are built on a Mac as before, and the tag's tests run there; Linux has run the same files on their pull request.
- `castro update` on Linux needs a release from after this decision, as earlier ones name no Node for it, and says so.
