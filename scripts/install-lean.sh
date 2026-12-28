#!/bin/sh
set -eu

elan_version=4.5.0
lean_version=4.37.1
case "$TARGETARCH" in
    amd64)
        elan_arch=x86_64
        lean_platform=linux
        elan_sha=797beeb1244d07a6887942f85b32b5c03339c5a69adbb24ffa6ca747eb6bd5e4
        lean_sha=dd354d8f12414de3ca9c53290c70c38f4272bd6d6c9b659da24fd3438873bea1
        ;;
    arm64)
        elan_arch=aarch64
        lean_platform=linux_aarch64
        elan_sha=bcbd317af7c5b6a14c55cbaa601045f4bd2513ec36ae38cc0764bd894e270695
        lean_sha=58a922df91f3ffb084639f0cacc2cf370716c520a41d26c2a4da7e22fc31078f
        ;;
    *) echo "Unsupported Lean architecture: $TARGETARCH" >&2; exit 1 ;;
esac

download() {
    curl --fail --location --silent --show-error --retry 3 \
        --connect-timeout 15 --max-time 600 --max-redirs 5 \
        --proto '=https' --proto-redir '=https' \
        "https://github.com/leanprover/$1" --output "$2"
    printf '%s  %s\n' "$3" "$2" | sha256sum --check
}

cd /tmp
download "elan/releases/download/v$elan_version/elan-$elan_arch-unknown-linux-gnu.tar.gz" elan.tar.gz "$elan_sha"
download "lean4/releases/download/v$lean_version/lean-$lean_version-$lean_platform.tar.zst" lean.tar.zst "$lean_sha"
tar -xzf elan.tar.gz elan-init
mkdir -p /opt/lean
tar --zstd -xf lean.tar.zst -C /opt/lean --strip-components=1 --no-same-owner
export ELAN_HOME=/opt/elan
./elan-init -y --no-modify-path --default-toolchain none
"$ELAN_HOME/bin/elan" toolchain link "leanprover/lean4:v$lean_version" /opt/lean
"$ELAN_HOME/bin/elan" default "leanprover/lean4:v$lean_version"
rm elan-init elan.tar.gz lean.tar.zst
