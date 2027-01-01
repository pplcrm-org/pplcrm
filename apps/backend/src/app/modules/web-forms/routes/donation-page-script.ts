import { TURNSTILE_ACTION, TURNSTILE_TOKEN_FIELD } from '../../../lib/turnstile';

/**
 * The browser script of the server-rendered donation page, served as a file because the page's
 * Content-Security-Policy allows no inline script. Plain JavaScript in a string: nothing compiles it,
 * and it runs as written in every browser. donation-page-script.spec.ts runs it against a real page.
 *
 * It checks the amount before anything is sent, shows Cloudflare's bot check when the page carries a
 * site key, and sends the form itself so that a refusal appears on the page with the answers kept.
 */
export const DONATION_PAGE_SCRIPT = `(function () {
  'use strict';

  var TURNSTILE_SCRIPT = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
  var CHECK_LOAD_TIMEOUT_MS = 15000;
  var FLEXIBLE_MIN_WIDTH = 300;

  var UNAVAILABLE =
    'The security check could not load, so this donation cannot be sent. Turn off any ad or script blocker ' +
    'for this page, then reload it. If that does not help, use another browser or contact the organization.';
  var UNFINISHED = 'The security check is not finished. If it shows a box, tick it. Then try again.';
  var EXPIRED = 'The security check expired and is running again.';
  var NOT_SENT = 'Your donation was not submitted. Check your connection and try again.';

  var form = document.getElementById('donation-form');
  if (!form) return;
  var button = document.getElementById('donation-submit');
  var formError = document.getElementById('form-error');
  var amount = document.getElementById('amount');
  var amountError = document.getElementById('amount-error');
  var check = document.getElementById('security-check');
  var checkStatus = document.getElementById('security-check-status');

  var buttonLabel = button.textContent;
  var sending = false;
  var token = '';
  var widgetId;
  var checkUnavailable = false;

  function amountIsValid() {
    if (!amount) return true;
    var text = amount.value.trim();
    var valid = false;
    if (new RegExp('^(?:' + amount.getAttribute('data-pattern') + ')$').test(text)) {
      var cents = Math.round(Number(text.replace(/[^0-9.]/g, '')) * 100);
      valid = cents >= Number(amount.getAttribute('data-min-cents')) && cents <= Number(amount.getAttribute('data-max-cents'));
    }
    amount.setAttribute('aria-invalid', String(!valid));
    amountError.textContent = valid ? '' : amount.getAttribute('data-message');
    return valid;
  }

  function setSending(value) {
    sending = value;
    button.disabled = value;
    button.textContent = value ? 'Sending…' : buttonLabel;
  }

  function resetCheck() {
    token = '';
    if (widgetId !== undefined && window.turnstile) window.turnstile.reset(widgetId);
  }

  function checkIsUnavailable() {
    if (token) return;
    checkUnavailable = true;
    checkStatus.textContent = UNAVAILABLE;
  }

  function renderCheck() {
    if (!window.turnstile) return checkIsUnavailable();
    widgetId = window.turnstile.render(check, {
      sitekey: check.getAttribute('data-sitekey'),
      action: '${TURNSTILE_ACTION}',
      theme: 'auto',
      size: check.clientWidth < FLEXIBLE_MIN_WIDTH ? 'compact' : 'flexible',
      'response-field': false,
      callback: function (value) {
        token = value;
        checkUnavailable = false;
        checkStatus.textContent = '';
      },
      'expired-callback': function () {
        token = '';
        checkStatus.textContent = EXPIRED;
      },
      'timeout-callback': function () {
        token = '';
        checkStatus.textContent = UNFINISHED;
      },
      'error-callback': function () {
        token = '';
        checkIsUnavailable();
        return true;
      },
      'unsupported-callback': checkIsUnavailable,
    });
    if (widgetId === undefined) checkIsUnavailable();
  }

  function loadCheck() {
    var script = document.createElement('script');
    script.src = TURNSTILE_SCRIPT;
    script.async = true;
    script.onload = renderCheck;
    script.onerror = checkIsUnavailable;
    document.head.appendChild(script);
    window.setTimeout(function () {
      if (widgetId === undefined) checkIsUnavailable();
    }, CHECK_LOAD_TIMEOUT_MS);
  }

  function refused(message) {
    formError.textContent = message || NOT_SENT;
    resetCheck();
    setSending(false);
  }

  form.addEventListener('submit', function (event) {
    event.preventDefault();
    if (sending) return;
    formError.textContent = '';
    if (!amountIsValid()) {
      amount.focus();
      return;
    }
    if (check && !token) {
      formError.textContent = checkUnavailable ? UNAVAILABLE : UNFINISHED;
      return;
    }
    setSending(true);

    var body = new URLSearchParams(new FormData(form));
    if (token) body.set('${TURNSTILE_TOKEN_FIELD}', token);
    fetch(form.getAttribute('action'), { method: 'POST', headers: { Accept: 'application/json' }, body: body })
      .then(function (response) {
        return response.json().then(function (result) {
          if (response.ok) window.location.assign(result.redirect_url || '/api/forms/success');
          else refused(result.error || result.message);
        });
      })
      .catch(function () {
        refused(NOT_SENT);
      });
  });

  if (amount) {
    amount.addEventListener('change', amountIsValid);
  }

  // Coming back from the payment page with the Back button shows this page as it was left: still
  // sending, with a token that is already used.
  window.addEventListener('pageshow', function (event) {
    if (!event.persisted) return;
    resetCheck();
    setSending(false);
  });

  if (check) loadCheck();
})();
`;
