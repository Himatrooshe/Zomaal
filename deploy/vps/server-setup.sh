#!/bin/bash
# Prepares a fresh Ubuntu 24.04 server. Run as root; safe to run again.
#
#   ./server-setup.sh                        uses the SSH keys root already has
#   SSH_PUBLIC_KEY='ssh-ed25519 AAAA...' ./server-setup.sh
#
# Options (environment variables):
#   CLOUDFLARE_ONLY=1   accept ports 80/443 only from Cloudflare. Turn this on
#                       after the domain is proxied; running again with 0 undoes it.
#   SWAP_GB=2           size of the swap file; 0 for none
#   GOOGLE_LOGIN=1      for a Google Cloud server with OS Login: people and GitHub
#                       sign in through Google, and deploy gets no SSH key
#
# KEEP YOUR ROOT SESSION OPEN until `ssh deploy@<server>` works in a second
# terminal: this script turns off root and password logins.
set -euo pipefail

CLOUDFLARE_ONLY=${CLOUDFLARE_ONLY:-0}
SWAP_GB=${SWAP_GB:-2}
GOOGLE_LOGIN=${GOOGLE_LOGIN:-0}
APP_DIR=/opt/zomaal
export DEBIAN_FRONTEND=noninteractive

[ "$(id -u)" = 0 ] || { echo "Run as root" >&2; exit 1; }
. /etc/os-release
[ "$ID" = ubuntu ] && [ "$VERSION_ID" = 24.04 ] || { echo "Ubuntu 24.04 is required" >&2; exit 1; }
say() { printf '\n== %s\n' "$*"; }

say "Packages"
apt-get update -q
apt-get install -yq ca-certificates curl fail2ban iptables openssh-server python3-systemd sudo ufw unattended-upgrades

say "User deploy"
id deploy >/dev/null 2>&1 || adduser --disabled-password --gecos '' deploy
if [ "$GOOGLE_LOGIN" != 1 ]; then
  install -d -m 700 -o deploy -g deploy /home/deploy/.ssh
  keys=/home/deploy/.ssh/authorized_keys
  touch "$keys"
  add_key() { [ -z "$1" ] || grep -qxF -- "$1" "$keys" || echo "$1" >>"$keys"; }
  if [ -n "${SSH_PUBLIC_KEY:-}" ]; then
    add_key "$SSH_PUBLIC_KEY"
  elif [ -f /root/.ssh/authorized_keys ]; then
    while IFS= read -r line; do add_key "$line"; done < <(grep -E '^(ssh-|ecdsa-|sk-)' /root/.ssh/authorized_keys || true)
  fi
  chown deploy:deploy "$keys"
  chmod 600 "$keys"
  ssh-keygen -lf "$keys" >/dev/null 2>&1 || {
    echo "deploy has no valid SSH key. Set SSH_PUBLIC_KEY. SSH was not changed." >&2
    exit 1
  }
  # Root logins are off, so deploy administers the server. Membership of the
  # docker group already equals root, so a sudo password would add nothing.
  echo 'deploy ALL=(ALL) NOPASSWD:ALL' >/etc/sudoers.d/90-deploy
  chmod 440 /etc/sudoers.d/90-deploy
  visudo -cq
fi

say "SSH: keys only, no root"
# 00- sorts first, and sshd keeps the first value it reads.
cat >/etc/ssh/sshd_config.d/00-zomaal.conf <<'CONF'
PermitRootLogin no
PasswordAuthentication no
KbdInteractiveAuthentication no
PubkeyAuthentication yes
CONF
[ "$GOOGLE_LOGIN" = 1 ] || echo 'AllowUsers deploy' >>/etc/ssh/sshd_config.d/00-zomaal.conf
mkdir -p /run/sshd
sshd -t
systemctl reload-or-restart ssh

say "Time zone, updates, fail2ban"
timedatectl set-timezone UTC
cat >/etc/apt/apt.conf.d/20auto-upgrades <<'CONF'
APT::Periodic::Update-Package-Lists "1";
APT::Periodic::Unattended-Upgrade "1";
CONF
cat >/etc/fail2ban/jail.d/sshd.local <<'CONF'
[sshd]
enabled = true
backend = systemd
maxretry = 5
bantime = 1h
CONF
systemctl enable --now unattended-upgrades fail2ban
systemctl restart fail2ban

if [ "$SWAP_GB" -gt 0 ] && [ ! -f /swapfile ]; then
  say "Swap"
  fallocate -l "${SWAP_GB}G" /swapfile
  chmod 600 /swapfile
  mkswap /swapfile
fi
if [ "$SWAP_GB" -gt 0 ]; then
  grep -q "^/swapfile " /proc/swaps || swapon /swapfile
  grep -q '^/swapfile ' /etc/fstab || echo '/swapfile none swap sw 0 0' >>/etc/fstab
  echo 'vm.swappiness=10' >/etc/sysctl.d/90-zomaal.conf
  sysctl -q -p /etc/sysctl.d/90-zomaal.conf
fi

say "Docker"
install -d -m 755 /etc/apt/keyrings
curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
chmod a+r /etc/apt/keyrings/docker.asc
echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/ubuntu ${VERSION_CODENAME} stable" \
  >/etc/apt/sources.list.d/docker.list
apt-get update -q
apt-get install -yq docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
systemctl enable --now docker
usermod -aG docker deploy

say "Firewall"
ufw default deny incoming
ufw default allow outgoing
ufw allow 22/tcp
ufw allow 80/tcp
ufw allow 443/tcp
ufw --force enable

# Docker publishes ports before ufw sees the traffic, so a ufw rule cannot
# limit 80/443 to Cloudflare. Docker's own DOCKER-USER chain can.
cat >/usr/local/sbin/zomaal-cloudflare-only <<'SCRIPT'
#!/bin/bash
# start: accept 80/443 only from Cloudflare. stop: accept from everyone.
set -euo pipefail
RANGES='173.245.48.0/20 103.21.244.0/22 103.22.200.0/22 103.31.4.0/22 141.101.64.0/18
108.162.192.0/18 190.93.240.0/20 188.114.96.0/20 197.234.240.0/22 198.41.128.0/17
162.158.0.0/15 104.16.0.0/13 104.24.0.0/14 172.64.0.0/13 131.0.72.0/22'
interface=$(ip -4 route show default | awk '{for (i = 1; i < NF; i++) if ($i == "dev") {print $(i + 1); exit}}')
jump() { iptables "$1" DOCKER-USER -i "$interface" -p tcp -m conntrack --ctstate NEW --ctorigdstport "$2" -j ZOMAAL-CF; }
for port in 80 443; do
  while jump -D "$port" 2>/dev/null; do :; done
done
iptables -F ZOMAAL-CF 2>/dev/null || true
iptables -X ZOMAAL-CF 2>/dev/null || true
[ "${1:-start}" = start ] || exit 0
iptables -N ZOMAAL-CF
for range in $RANGES; do iptables -A ZOMAAL-CF -s "$range" -j RETURN; done
iptables -A ZOMAAL-CF -j DROP
for port in 80 443; do jump -I "$port"; done
SCRIPT
chmod 755 /usr/local/sbin/zomaal-cloudflare-only
cat >/etc/systemd/system/zomaal-cloudflare-only.service <<'UNIT'
[Unit]
Description=Accept web traffic only from Cloudflare
After=docker.service
Requires=docker.service
PartOf=docker.service

[Service]
Type=oneshot
RemainAfterExit=yes
ExecStart=/usr/local/sbin/zomaal-cloudflare-only start
ExecStop=/usr/local/sbin/zomaal-cloudflare-only stop

[Install]
WantedBy=docker.service
UNIT
systemctl daemon-reload
if [ "$CLOUDFLARE_ONLY" = 1 ]; then
  systemctl enable zomaal-cloudflare-only
  systemctl restart zomaal-cloudflare-only
else
  systemctl disable --now zomaal-cloudflare-only 2>/dev/null || true
fi

say "Application folder"
install -d -m 750 -o deploy -g deploy "$APP_DIR"
install -d -m 700 -o deploy -g deploy "$APP_DIR/secrets"
if [ -f "$APP_DIR/.env" ]; then chmod 600 "$APP_DIR/.env"; fi

say "Done"
docker --version
docker compose version
ufw status
if [ "$GOOGLE_LOGIN" = 1 ]; then exit 0; fi
echo
echo "Now open a SECOND terminal and run: ssh deploy@<server>"
echo "Close this root session only after that works."
