#!/usr/bin/env bash
# Switches the production backend from the Stripe sandbox to the live account: the key, the two webhook
# secrets and the seven price IDs. Read §2 of deploy/GO-LIVE-CHECKLIST.md first.
#
#     bash scripts/stripe-go-live.sh
#
# Needs `az login`. The price IDs are the live ones that scripts/stripe-prices.py --live created on 2026-12-30.
set -euo pipefail

printf 'Live secret key (sk_live_): '; read -rs SK; echo
printf 'Signing secret of the billing webhook (whsec_): '; read -rs WH; echo
printf 'Signing secret of the Connect webhook (whsec_): '; read -rs CWH; echo
case "$SK,$WH,$CWH" in
  sk_live_*,whsec_*,whsec_*)
    az containerapp secret set -n pplcrm-api -g pplcrm-cad-prod --output none --secrets \
      "stripe-secret-key=$SK" "stripe-webhook-secret=$WH" "stripe-connect-webhook-secret=$CWH" \
      stripe-plan-grassroots-price-id=price_1UsSZY0ihtxu8FVZUxKQa6Ym \
      stripe-plan-movement-price-id=price_1UsSZY0ihtxu8FVZzbo0IAqo
    # STRIPE_PRICES_SET_AT is not read by the app. It makes Azure start a new revision, which loads the values.
    az containerapp update -n pplcrm-api -g pplcrm-cad-prod --output none --set-env-vars \
      STRIPE_PLAN_GRASSROOTS_ANNUAL_PRICE_ID=price_1UsSZY0ihtxu8FVZWnhG9eI8 \
      STRIPE_PLAN_MOVEMENT_ANNUAL_PRICE_ID=price_1UsSZY0ihtxu8FVZL3cr0Csb \
      STRIPE_CAMPAIGN_ADDON_PRICE_ID=price_1UsSZZ0ihtxu8FVZpgyHjNjw \
      STRIPE_EXTRA_SEAT_PRICE_ID=price_1UsSZZ0ihtxu8FVZzzDhKHT0 \
      STRIPE_EXTRA_SEAT_ANNUAL_PRICE_ID=price_1UsSZZ0ihtxu8FVZKF7CXUMo \
      "STRIPE_PRICES_SET_AT=$(date +%s)"
    echo 'Live Stripe is on.'
    ;;
  *) echo 'One of the three values has the wrong start. Nothing changed.'
    exit 1
    ;;
esac
