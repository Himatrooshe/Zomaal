FROM alpine:3.22

ARG TARGETARCH
ARG SUPERCRONIC_VERSION=v0.2.52

RUN set -eux; \
  case "$TARGETARCH" in \
    amd64) sha=e618162b8c48b42027460defcfebf68349011c99c65e263a9965623a035be48f ;; \
    arm64) sha=24b5a952bd025cb4d49f900b9c68e3d7c525e155296b08457cb9bc6514be2a1d ;; \
    *) echo "Unsupported architecture: $TARGETARCH" >&2; exit 1 ;; \
  esac; \
  apk add --no-cache curl; \
  curl -fsSL -o /usr/local/bin/supercronic \
    "https://github.com/aptible/supercronic/releases/download/${SUPERCRONIC_VERSION}/supercronic-linux-${TARGETARCH}"; \
  echo "${sha}  /usr/local/bin/supercronic" | sha256sum -c -; \
  chmod 755 /usr/local/bin/supercronic

COPY --chmod=755 run-job.sh /usr/local/bin/run-job
COPY crontab /etc/zomaal-crontab

USER nobody
CMD ["supercronic", "-passthrough-logs", "/etc/zomaal-crontab"]
