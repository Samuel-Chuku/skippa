#!/usr/bin/env bash
# Prepares data dirs, testnet configs and fresh keys. Safe to re-run: never overwrites a key or .env.
set -euo pipefail
umask 077
cd "$(dirname "$0")"
IMAGE=nervos/fiber:0.10.1

if [ ! -f .env ]; then
  if [ -e data/game/ckb/key ] || [ -e data/payer/ckb/key ]; then
    echo "Keys exist but .env is missing. Restore .env; a new password cannot decrypt them." >&2
    exit 1
  fi
  echo "FIBER_SECRET_KEY_PASSWORD=$(openssl rand -hex 32)" > .env
fi

make_node() { # name, p2p port, rpc port
  local dir="data/$1"
  mkdir -p "$dir/ckb"
  if [ ! -f "$dir/config.yml" ]; then
    docker run --rm --entrypoint cat "$IMAGE" /usr/local/share/fiber/config/testnet/config.yml > "$dir/config.tmp"
    sed -e "s|/ip4/0.0.0.0/tcp/8228|/ip4/127.0.0.1/tcp/$2|" \
        -e "s|127.0.0.1:8227|127.0.0.1:$3|" \
        -e "s|announce_listening_addr: true|announce_listening_addr: false|" \
        "$dir/config.tmp" > "$dir/config.yml"
    rm "$dir/config.tmp"
  fi
  grep -q "^  listening_addr: \"/ip4/127.0.0.1/tcp/$2\"" "$dir/config.yml" &&
    grep -q "^  listening_addr: \"127.0.0.1:$3\"" "$dir/config.yml" &&
    grep -q "^  chain: testnet" "$dir/config.yml" ||
    { echo "$dir/config.yml is not what we expect; stopping." >&2; exit 1; }
  # fnn ignores opens that leave under 100 CKB spendable by default. Pool channels leave 41.
  if [ "$1" = game ] && ! grep -q "^  open_channel_auto_accept_min_ckb_funding_amount:" "$dir/config.yml"; then
    sed -i "s|^  chain: testnet|&\n  open_channel_auto_accept_min_ckb_funding_amount: 4000000000|" "$dir/config.yml"
  fi
  [ -e "$dir/ckb/key" ] || openssl rand -hex 32 > "$dir/ckb/key"
}

make_node game 8228 8227
make_node payer 8238 8237
echo "Ready. Next: docker compose up -d"
