#!/bin/sh
set -eu

mkdir -p /lean-guest/opt /lean-guest/usr/local
mksquashfs /opt/lean /lean-guest/opt/lean.squashfs -noappend -no-progress -comp zstd -processors 2
cp -a /lean-bin /lean-guest/usr/local/bin
cp -a /opt/elan /lean-guest/opt/elan
# Gondolin copies hard links as separate files. Store one copy of the elan binary.
for tool in /lean-guest/opt/elan/bin/*; do
    if [ "${tool##*/}" != elan ]; then ln -sf elan "$tool"; fi
done

# The official Lean binaries use glibc, but the Alpine guest uses musl.
ldd /opt/lean/bin/lean /opt/lean/bin/lake /opt/lean/bin/clang /opt/lean/bin/ld.lld > /tmp/lean-ldd
if grep -q 'not found' /tmp/lean-ldd; then exit 1; fi
awk '$2 == "=>" && $3 ~ /^\/(usr\/)?lib\// {print $3} $1 ~ /^\/lib/ {print $1}' /tmp/lean-ldd \
    | sort -u | while read -r library; do
        install -D -m 0755 "$library" "/lean-guest$library"
    done
