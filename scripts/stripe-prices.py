#!/usr/bin/env python3
"""Creates the Stripe products and prices of pplCRM and sets up the billing portal.

    STRIPE_KEY=sk_test_... python3 scripts/stripe-prices.py
    STRIPE_KEY=sk_live_... python3 scripts/stripe-prices.py --live

Safe to run again: a price that exists already is reused, and no price is changed or archived. The
amounts are checked against libs/common/src/lib/billing/plans.ts first. When a plan price changes, edit
GRASSROOTS and MOVEMENT below as well. Prints the price IDs and the commands that put them in production.
"""
import json
import os
import re
import subprocess
import sys
from pathlib import Path

KEY = os.environ.get('STRIPE_KEY', '').strip()
LIVE = '--live' in sys.argv[1:]
if not re.match(r'(sk|rk)_live_' if LIVE else r'(sk|rk)_test_', KEY):
    sys.exit('STRIPE_KEY must be a ' + ('live' if LIVE else 'test') + ' secret or restricted key. Nothing changed.')

PLANS = Path(__file__).resolve().parent.parent / 'libs/common/src/lib/billing/plans.ts'

# Graduated tiers in cents a month: (up to this quantity, amount per step). A year costs ten months.
GRASSROOTS = [(1, 2900), (7, 2000), ('inf', 9000)]
MOVEMENT = [(1, 8900), (7, 3000), (10, 13000), ('inf', 44000)]


def call(method, path, data=None):
    command = ['curl', '-sS', '-m', '30', '-X', method, 'https://api.stripe.com/v1/' + path, '-K', '-']
    if method == 'GET':
        command.insert(1, '-G')
    for name, value in (data or {}).items():
        command += ['--data-urlencode', f'{name}={value}']
    # The key goes in through stdin, because other programs can read the arguments of a command.
    done = subprocess.run(command, input=f'header = "Authorization: Bearer {KEY}"\n', capture_output=True, text=True)
    if done.returncode != 0:
        sys.exit(f'Could not reach Stripe: {done.stderr.strip()}')
    reply = json.loads(done.stdout)
    if 'error' in reply:
        sys.exit(f"{method} {path}: {reply['error'].get('message')}")
    return reply


def ladder(name):
    source = PLANS.read_text(encoding='utf-8')
    block = source[source.index(f'const {name}: readonly') :]
    return [int(price.replace('_', '')) for price in re.findall(r'price: ([\d_]+)', block[: block.index('];')])]


def total(tiers, quantity):
    return sum(next(amount for top, amount in tiers if top == 'inf' or step <= top) for step in range(1, quantity + 1))


for tiers, name in ((GRASSROOTS, 'GRASSROOTS_BRACKETS'), (MOVEMENT, 'MOVEMENT_BRACKETS')):
    expected = ladder(name)
    if not expected or [total(tiers, i + 1) for i in range(len(expected))] != [price * 100 for price in expected]:
        sys.exit(f'The amounts here do not match {name} in plans.ts. Nothing changed.')

products = call('GET', 'products', {'limit': 100, 'active': 'true'})['data']
prices = call('GET', 'prices', {'limit': 100, 'active': 'true', 'expand[]': 'data.tiers'})['data']
if any(item['livemode'] != LIVE for item in products + prices):
    sys.exit('The key belongs to the other mode. Nothing changed.')


def product(name, description):
    found = next((item for item in products if item['name'] == name), None)
    if found is None:
        found = call('POST', 'products', {'name': name, 'description': description})
        print('Created product', name)
    return found['id']


def yearly(tiers):
    return [(top, amount * 10) for top, amount in tiers]


grassroots = product('pplCRM Grassroots', 'pplCRM Grassroots plan')
movement = product('pplCRM Movement', 'pplCRM Movement plan')
addon = product('pplCRM Campaign add-on', 'Canvassing, deliveries and the volunteer app, billed one month at a time')
extra_user = product('pplCRM extra staff user', 'A staff user beyond the ones included in Movement')
custom_domain = product('pplCRM Custom domain add-on', 'Public pages at one domain of your own')

WANTED = [
    ('STRIPE_PLAN_GRASSROOTS_PRICE_ID', grassroots, 'month', GRASSROOTS),
    ('STRIPE_PLAN_GRASSROOTS_ANNUAL_PRICE_ID', grassroots, 'year', yearly(GRASSROOTS)),
    ('STRIPE_PLAN_MOVEMENT_PRICE_ID', movement, 'month', MOVEMENT),
    ('STRIPE_PLAN_MOVEMENT_ANNUAL_PRICE_ID', movement, 'year', yearly(MOVEMENT)),
    ('STRIPE_CAMPAIGN_ADDON_PRICE_ID', addon, 'month', 9900),
    ('STRIPE_EXTRA_SEAT_PRICE_ID', extra_user, 'month', 2000),
    ('STRIPE_EXTRA_SEAT_ANNUAL_PRICE_ID', extra_user, 'year', 20000),
    ('STRIPE_CUSTOM_DOMAIN_PRICE_ID', custom_domain, 'month', 1000),
    ('STRIPE_CUSTOM_DOMAIN_ANNUAL_PRICE_ID', custom_domain, 'year', 10000),
]


def matches(price, product_id, interval, amount):
    recurring = price.get('recurring') or {}
    if price.get('tiers'):
        actual = [(tier['up_to'] or 'inf', tier['unit_amount']) for tier in price['tiers']]
        if price['tiers_mode'] != 'graduated' or any(tier.get('flat_amount') for tier in price['tiers']):
            return False
    else:
        actual = price['unit_amount']
    return (
        price['product'] == product_id
        and price['currency'] == 'usd'
        and price['tax_behavior'] == 'exclusive'
        and recurring.get('interval') == interval
        and recurring.get('interval_count') == 1
        and recurring.get('usage_type') == 'licensed'
        and actual == amount
    )


ids = {}
for env, product_id, interval, amount in WANTED:
    price = next((item for item in prices if matches(item, product_id, interval, amount)), None)
    if price is None:
        data = {
            'product': product_id,
            'currency': 'usd',
            'recurring[interval]': interval,
            'tax_behavior': 'exclusive',
            'expand[]': 'tiers',
        }
        if isinstance(amount, int):
            data['unit_amount'] = amount
        else:
            data.update({'billing_scheme': 'tiered', 'tiers_mode': 'graduated'})
            for i, (top, cents) in enumerate(amount):
                data[f'tiers[{i}][up_to]'] = top
                data[f'tiers[{i}][unit_amount]'] = cents
        price = call('POST', 'prices', data)
        if not matches(price, product_id, interval, amount):
            sys.exit(f"Stripe stored something else for {env}: check {price['id']}")
        print('Created price', env)
    ids[env] = price['id']

# Cancelling, plan changes and quantities stay in pplCRM, which runs its own checks on them.
PORTAL = {
    'features[customer_update][enabled]': 'true',
    'features[customer_update][allowed_updates][0]': 'name',
    'features[customer_update][allowed_updates][1]': 'address',
    'features[customer_update][allowed_updates][2]': 'tax_id',
    'features[invoice_history][enabled]': 'true',
    'features[payment_method_update][enabled]': 'true',
    'features[subscription_cancel][enabled]': 'false',
    'features[subscription_update][enabled]': 'false',
}
portals = call('GET', 'billing_portal/configurations', {'limit': 100})['data']
default = next((item for item in portals if item['is_default']), None)
portal = call('POST', 'billing_portal/configurations' + (f"/{default['id']}" if default else ''), PORTAL)
print('Billing portal set up' if portal['is_default'] else 'Billing portal created, but it is NOT the default one')

print('\nPrice IDs:')
for env, price_id in ids.items():
    print(f'  {env}={price_id}')

APP = '-n pplcrm-api -g pplcrm-cad-prod --output none'
MONTHLY = ('STRIPE_PLAN_GRASSROOTS_PRICE_ID', 'STRIPE_PLAN_MOVEMENT_PRICE_ID')
secrets = ' '.join(f"{env.lower().replace('_', '-')}={ids[env]}" for env in MONTHLY)
variables = ' '.join(f'{env}={price_id}' for env, price_id in ids.items() if env not in MONTHLY)
print('\nTo put them in production, just before the release that needs them:\n')
print(f'az containerapp secret set {APP} --secrets {secrets} && \\')
print(f'az containerapp update {APP} --set-env-vars {variables} STRIPE_PRICES_SET_AT=$(date +%s)')
