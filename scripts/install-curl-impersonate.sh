#!/bin/sh
set -eu

case "$TARGETARCH" in
    amd64) platform=x86_64-linux-gnu; checksum=41ef1eabf946270ba55056f5e1505ce28728fc736371a6d1c8810ad6ad2c8dba ;;
    arm64) platform=aarch64-linux-gnu; checksum=d89411f9dded53b817e6bd2d6e0b5b570487f2be418ecc9d97088404baebc9ae ;;
    *) echo "Unsupported curl-impersonate architecture: $TARGETARCH" >&2; exit 1 ;;
esac

for attempt in 1 2 3 4; do
    if curl --fail --location --silent --show-error --continue-at - \
        --connect-timeout 15 --max-time 600 --max-redirs 5 \
        --proto '=https' --proto-redir '=https' \
        "https://github.com/lexiforest/curl-impersonate/releases/download/v2.4.2/libcurl-impersonate-v2.4.2.${platform}.tar.gz" \
        --output /tmp/libcurl.tar.gz; then break; fi
    if [ "$attempt" -eq 4 ]; then exit 1; fi
    sleep 1
done

printf '%s  %s\n' "$checksum" /tmp/libcurl.tar.gz | sha256sum --check
mkdir -p /opt/curl-impersonate
tar -xzf /tmp/libcurl.tar.gz -C /opt/curl-impersonate \
    --wildcards 'libcurl-impersonate*.so*' 'LICENSE*'
rm /tmp/libcurl.tar.gz
