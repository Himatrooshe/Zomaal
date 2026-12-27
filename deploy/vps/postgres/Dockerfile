# PostgreSQL 16 with WAL-G (backups), supercronic (backup schedule) and age.
FROM postgres:16-bookworm

ARG TARGETARCH
ARG WALG_VERSION=v3.0.10
ARG SUPERCRONIC_VERSION=v0.2.52
# Debian's own age is too old for the keys that current age-keygen creates.
ARG AGE_VERSION=v1.4.0

RUN set -eux; \
  case "$TARGETARCH" in \
    amd64) walg_arch=amd64; \
      walg_sha=ef16ca5fc079feab65c79cfdb75d80ce0d84622a3ab25b1fd2c8a3b9f1e0d9e5; \
      age_sha=63d2f666efd5456eff86c956449ecb322f2b6eb6c5a5af4714ebb318650867cd; \
      cron_sha=e618162b8c48b42027460defcfebf68349011c99c65e263a9965623a035be48f ;; \
    arm64) walg_arch=aarch64; \
      walg_sha=b137200f2adef0787ac5b460d0c2be56be0284811bbb42f5f8819daa82058223; \
      age_sha=2d6f8a8c3eb30f365103993601a71fce71e57eeccf6a4c43c42192f899eab436; \
      cron_sha=24b5a952bd025cb4d49f900b9c68e3d7c525e155296b08457cb9bc6514be2a1d ;; \
    *) echo "Unsupported architecture: $TARGETARCH" >&2; exit 1 ;; \
  esac; \
  apt-get update; \
  apt-get install -y --no-install-recommends ca-certificates curl jq; \
  rm -rf /var/lib/apt/lists/*; \
  curl -fsSL -o /usr/local/bin/wal-g \
    "https://github.com/wal-g/wal-g/releases/download/${WALG_VERSION}/wal-g-pg-22.04-${walg_arch}"; \
  curl -fsSL -o /usr/local/bin/supercronic \
    "https://github.com/aptible/supercronic/releases/download/${SUPERCRONIC_VERSION}/supercronic-linux-${TARGETARCH}"; \
  curl -fsSL -o /tmp/age.tar.gz \
    "https://github.com/FiloSottile/age/releases/download/${AGE_VERSION}/age-${AGE_VERSION}-linux-${TARGETARCH}.tar.gz"; \
  echo "${age_sha}  /tmp/age.tar.gz" | sha256sum -c -; \
  tar -xzf /tmp/age.tar.gz --no-same-owner --strip-components=1 -C /usr/local/bin age/age age/age-keygen; \
  rm /tmp/age.tar.gz; \
  echo "${walg_sha}  /usr/local/bin/wal-g" | sha256sum -c -; \
  echo "${cron_sha}  /usr/local/bin/supercronic" | sha256sum -c -; \
  chmod 755 /usr/local/bin/wal-g /usr/local/bin/supercronic; \
  wal-g --version; \
  age --version

COPY --chmod=755 wal-fetch.sh /usr/local/bin/wal-fetch.sh
