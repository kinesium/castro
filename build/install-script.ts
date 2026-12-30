// install.sh, which each release carries, for a machine without Castro: curl -fsSL <release>/install.sh | sh. Everything it
// downloads is checked against the SHA-256 hashes written into it when the release was made: Castro's package, and the
// Node Castro runs on (ADR-0016), which it hands to Castro's own installer so that one is not downloaded twice.
import { PLATFORMS, type RuntimePin } from "../src/setup/runtimes.ts";

export interface InstallScriptValues {
	version: string;
	/** The release's page, for people reading the script. */
	releaseUrl: string;
	/** Where the package is, an https: URL, or a file: one in tests. */
	packageUrl: string;
	packageSha256: string;
	node: RuntimePin;
}

/** Single-quoted for sh; every value here is a URL, a version or a hash, but none is trusted to be. */
function quoted(value: string): string {
	return `'${value.replaceAll("'", `'\\''`)}'`;
}

function nodeCase({ downloads }: RuntimePin): string {
	return PLATFORMS.map(
		(platform) => `    ${platform})
      node_file=${quoted(downloads[platform].file)}
      node_sha256=${quoted(downloads[platform].sha256)}
      ;;`,
	).join("\n");
}

export function installScript({ version, releaseUrl, packageUrl, packageSha256, node }: InstallScriptValues): string {
	return `#!/bin/sh
# Installs Castro ${version} on this Mac or Linux machine: ${releaseUrl}
# It downloads Castro's package and the Node Castro runs on, checks each against the SHA-256 written below when the
# release was made, and installs Castro as castro update --from does: into ~/.castro/install, with castro linked into
# ~/.local/bin. Running it again repairs an install; castro update moves to newer releases.
set -eu

castro_version=${quoted(version)}
castro_package_url=${quoted(packageUrl)}
castro_package_sha256=${quoted(packageSha256)}
node_version=${quoted(node.version)}

fail() {
  printf 'Installing Castro failed: %s\\n' "$*" >&2
  exit 1
}

sha256() {
  if [ "$castro_system" = Darwin ]; then /usr/bin/shasum -a 256 "$1"; else sha256sum "$1"; fi | cut -d ' ' -f 1
}

# Names this machine as Node names its builds.
find_platform() {
  case "$castro_system-$(uname -m)" in
    Darwin-arm64) castro_platform=darwin-arm64 ;;
    Darwin-*)
      # Apple silicon gets the native Node, even when this shell runs under Rosetta.
      if [ "$(/usr/sbin/sysctl -n hw.optional.arm64 2>/dev/null || true)" = 1 ]; then
        castro_platform=darwin-arm64
      else
        castro_platform=darwin-x64
      fi
      ;;
    Linux-aarch64 | Linux-arm64) castro_platform=linux-arm64 ;;
    Linux-x86_64) castro_platform=linux-x64 ;;
    Linux-*) fail "Castro runs on arm64 and x64 processors only." ;;
    *) fail "Castro runs on macOS and Linux only." ;;
  esac
}

choose_node() {
  case "$castro_platform" in
${nodeCase(node)}
  esac
}

# Castro needs git, which keeps its checkpoints, and ps, which tells the agents that run.
check_needs() {
  if [ "$castro_system" = Darwin ]; then
    /usr/bin/xcode-select -p >/dev/null 2>&1 ||
      fail "Castro needs Xcode's Command Line Tools; run xcode-select --install, then this script again."
    return
  fi
  if ldd --version 2>&1 | grep -qi musl; then
    fail "Castro needs a Linux with glibc, as the Node it runs on does; this one has musl."
  fi
  command -v git >/dev/null 2>&1 || fail "Castro needs git; install it, then run this script again."
  [ -x /bin/ps ] || fail "Castro needs ps; install the package procps, or procps-ng, then run this script again."
}

# Downloads a URL to a file and checks it against a SHA-256.
download() {
  curl --fail --silent --show-error --location --retry 3 --proto '=https,file' --proto-redir '=https' \\
    --output "$2" "$1" || fail "Could not download $1."
  actual=$(sha256 "$2")
  [ "$actual" = "$3" ] || fail "$1 has the SHA-256 $actual, not $3, which this script expects."
}

# Everything runs from this function, called on the last line, so a download cut short runs nothing.
install_castro() {
  castro_system=$(uname -s)
  find_platform
  choose_node
  check_needs

  tmp=$(mktemp -d "\${TMPDIR:-/tmp}/castro-install.XXXXXX") || fail "Could not make a temporary folder."
  trap 'rm -rf "$tmp"' EXIT
  trap 'exit 130' INT TERM

  printf 'Downloading Castro %s\\n' "$castro_version"
  download "$castro_package_url" "$tmp/castro.tar.gz" "$castro_package_sha256"
  mkdir "$tmp/package"
  /usr/bin/tar -xzf "$tmp/castro.tar.gz" -C "$tmp/package" || fail "Could not extract Castro's package."

  node_mirror=\${CASTRO_NODE_MIRROR:-https://nodejs.org/dist}
  node_mirror=\${node_mirror%/}
  printf 'Downloading Node %s\\n' "$node_version"
  mkdir -p "$tmp/node-mirror/v$node_version"
  download "$node_mirror/v$node_version/$node_file" "$tmp/node-mirror/v$node_version/$node_file" "$node_sha256"
  /usr/bin/tar -xf "$tmp/node-mirror/v$node_version/$node_file" -C "$tmp" || fail "Could not extract Node."

  # Castro's installer takes its Node from the download just checked, which it checks again, rather than download it
  # twice.
  CASTRO_NODE_MIRROR=$(printf 'file://%s/node-mirror' "$tmp" | sed 's/ /%20/g')
  export CASTRO_NODE_MIRROR
  "$tmp/\${node_file%.tar.*}/bin/node" "$tmp/package/castro/bin/castro.js" update --self --from "$tmp/package/castro" ||
    fail "Castro's installer stopped; what it printed above says why."
  printf 'Castro %s is installed. Run castro in a terminal.\\n' "$castro_version"
}

install_castro
`;
}
