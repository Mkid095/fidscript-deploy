FROM debian:bookworm-slim

RUN apt-get update \
  && apt-get install -y --no-install-recommends ca-certificates curl \
  && rm -rf /var/lib/apt/lists/*

ARG LEGO_VERSION=v4.23.0
ARG TARGETARCH=amd64
RUN set -e; tmp=$(mktemp -d) \
  && curl -fsSL "https://github.com/go-acme/lego/releases/download/${LEGO_VERSION}/lego_${LEGO_VERSION}_linux_${TARGETARCH}.tar.gz" -o "$tmp/lego.tgz" \
  && tar -xzf "$tmp/lego.tgz" -C "$tmp" \
  && install "$tmp/lego" /usr/local/bin/lego \
  && rm -rf "$tmp"
