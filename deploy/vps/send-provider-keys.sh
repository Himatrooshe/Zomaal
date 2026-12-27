#!/bin/bash
# Run on YOUR computer, in the repository. Copies the provider keys (Twilio,
# Shopify, couriers, Meta...) from your local .env to the server's .env and
# restarts the API. Shows names, never values. Safe to run again.
#
#   PROJECT=my-project ZONE=my-zone SERVER=my-server ./deploy/vps/send-provider-keys.sh
#
# Not copied: database, JWT and encryption keys (the server has its own),
# addresses, demo logins, and Stripe, which the app refuses in production.
set -euo pipefail
cd "$(dirname "$0")/../.."
: "${PROJECT:?}" "${ZONE:?}" "${SERVER:?}"

NAMES='TWILIO_ACCOUNT_SID TWILIO_AUTH_TOKEN TWILIO_SERVICE_SID
SENDIT_PUBLIC_KEY SENDIT_SECRET_KEY QUICKLIVRAISON_API_KEY QUICKLIVRAISON_WEBHOOK_SECRET
FORCELOG_API_KEY OZONEEXPRESS_CUSTOMER_ID OZONEEXPRESS_API_KEY
SHOPIFY_API_KEY SHOPIFY_API_SECRET YOUCAN_CLIENT_ID YOUCAN_CLIENT_SECRET
LIGHTFUNNELS_CLIENT_ID LIGHTFUNNELS_CLIENT_SECRET TIKTOK_ADS_APP_ID TIKTOK_ADS_APP_SECRET
GOOGLE_ADS_CLIENT_ID GOOGLE_ADS_CLIENT_SECRET SNAPCHAT_ADS_CLIENT_ID SNAPCHAT_ADS_CLIENT_SECRET
META_APP_ID META_APP_SECRET META_WHATSAPP_CONFIG_ID META_WHATSAPP_WEBHOOK_VERIFY_TOKEN
SHOPIFY_ENABLED YOUCAN_ENABLED LIGHTFUNNELS_ENABLED TIKTOK_ADS_ENABLED GOOGLE_ADS_ENABLED
SNAPCHAT_ADS_ENABLED WHATSAPP_ENABLED'

lines=
for name in $NAMES; do
  value=$(sed -n "s/^$name=//p" .env | tail -n 1 | sed -E "s/[[:space:]]+$//; s/^\"(.*)\"$/\1/; s/^'(.*)'$/\1/")
  [ -n "$value" ] || continue
  case "$value" in
    *[\$\"\'\ \#]*) echo "Skipped $name: it contains a character that .env cannot hold"; continue ;;
  esac
  lines+="$name=$value"$'\n'
  echo "Sending $name"
done
[ -n "$lines" ] || { echo "No provider keys found in .env" >&2; exit 1; }

# The values travel on stdin, so they are in no process list or log.
printf '%s' "$lines" | gcloud compute ssh "$SERVER" --project "$PROJECT" --zone "$ZONE" --tunnel-through-iap \
  --command 'sudo -iu deploy /opt/zomaal/set-env.sh'
