# WhatsApp automation — what's left

Code is on `main`. Module details: `docs/module-context/15-whatsapp.md`.

Status checked on 2026-12-25 against the Cloud Run service configuration:

- Real WhatsApp is on: `WHATSAPP_ENABLED=true`, `WHATSAPP_MOCK_DATA=false`.
- `META_APP_ID` and `META_WHATSAPP_CONFIG_ID` are set.
- `META_APP_SECRET`, `WHATSAPP_TOKEN_ENCRYPTION_KEY`, `META_WHATSAPP_WEBHOOK_VERIFY_TOKEN` and
  `WHATSAPP_SCHEDULER_SECRET` come from Secret Manager.
- The dispatch scheduler is still off: `WHATSAPP_SCHEDULER_ENABLED=false`.

These values are set directly on the Cloud Run service, not in `.github/workflows/ci-cd.yml`. Deploys keep them
because the workflow merges env vars and secrets instead of replacing them.

## 1. Meta (confirm with the client)

- [ ] Meta Business account with business verification.
- [ ] Meta app (type Business) with the **WhatsApp** product and Tech Provider approval.
- [ ] App review for `whatsapp_business_management` and `whatsapp_business_messaging`.
- [x] Embedded Signup configuration: `META_WHATSAPP_CONFIG_ID` is set.

## 2. Backend / ops

- [x] App ID, config ID, app secret, token encryption key, webhook verify token and scheduler secret are configured.
- [x] Mock data is off and real WhatsApp is enabled.
- [ ] Meta webhook: callback `https://<backend>/webhooks/whatsapp` with the same verify token, subscribed to
      `messages`, `message_template_status_update` and `account_update`. Confirm it in the Meta app dashboard.
- [ ] Cloud Scheduler: every minute, `POST /internal/whatsapp/dispatch` with the scheduler secret header.
      Could not be checked on 2026-12-25 because Google Cloud billing was off.
- [ ] Turn the dispatcher on: `WHATSAPP_SCHEDULER_ENABLED=true` on Cloud Run, once the scheduler job exists.
- [ ] Run the end-to-end QA (section 5 of `Zomaal-WhatsApp-API-QA-Test-Plan.md`) with a real number.
- [ ] Remove the mock code: follow "Removing the mock" in `docs/module-context/15-whatsapp.md`.

## 3. Super admin

- [ ] Set the price per message for each store currency: `PUT /admin/whatsapp/pricing/:currency` (e.g. `MAD`).
      Without it every message fails with `PRICING_NOT_SET`.
- [ ] Add `whatsapp` to `features` of every paid plan that should include it (trials already have it).
- [ ] Credit merchant balances on request: `POST /admin/stores/:storeId/whatsapp/balance`.

## 4. Frontend

- [ ] Build the screens against the API (guide: `Zomaal-WhatsApp-Frontend-API-Guide.md`).
- [ ] Wire the Meta Embedded Signup popup with the `appId` from `GET /whatsapp/config`.

## Not in v1 (decide later)

Editable message text, image header, per-customer language, Ameex-triggered messages, self-serve balance top-up.
