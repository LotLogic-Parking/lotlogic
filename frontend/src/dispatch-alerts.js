// dispatch-alerts.html: a tow partner chooses how to get dispatch alerts.
// Dashboard + email are always on; text messages are an optional, unchecked opt-in.
// POST /dispatch-alerts/preferences (lotlogic-backend routers/dispatch_alerts.py).
import { backendRegister, getRecaptchaToken } from './shared/register.js';
import { buildPreferences, confirmationMessage, preferencesError, squash } from './shared/dispatchAlerts.js';

const form = document.getElementById('prefs');
const box = document.getElementById('sms_opt_in');
const phone = document.getElementById('phone');
const phoneHint = document.getElementById('phone-hint');
const submit = document.getElementById('submit');
const status = document.getElementById('form-status');
const done = document.getElementById('done');

const FIELDS = { fullName: 'full_name', companyName: 'company_name', email: 'email', phone: 'phone' };

function syncPhone() {
  // Required only while the SMS box is checked.
  phone.required = box.checked;
  phone.setAttribute('aria-required', box.checked ? 'true' : 'false');
  phoneHint.textContent = box.checked ? 'Required for text message alerts.' : 'Optional. Needed only for text message alerts.';
}

function showErrors(errors) {
  for (const [key, id] of Object.entries(FIELDS)) {
    const input = document.getElementById(id);
    const msg = document.getElementById(id + '-error');
    const text = errors[key] || '';
    msg.textContent = text;
    input.setAttribute('aria-invalid', text ? 'true' : 'false');
  }
  const first = Object.keys(FIELDS).find(k => errors[k]);
  if (first) document.getElementById(FIELDS[first]).focus();
}

box.addEventListener('change', syncPhone);
syncPhone();

form.addEventListener('submit', async (e) => {
  e.preventDefault();
  status.textContent = '';
  const built = buildPreferences({
    fullName: form.full_name.value,
    companyName: form.company_name.value,
    email: form.email.value,
    phone: phone.value,
    smsOptIn: box.checked,
    shownDisclosure: squash(document.getElementById('sms-disclosure').textContent),
  });
  if (!built.ok) { showErrors(built.errors); return; }
  showErrors({});

  submit.disabled = true;
  submit.textContent = 'Saving…';
  try {
    let token = null;
    try { token = await getRecaptchaToken('dispatch_alerts'); } catch { token = null; }
    const result = await backendRegister('/dispatch-alerts/preferences', { ...built.payload, recaptcha_token: token || '' });
    form.hidden = true;
    done.querySelector('p').textContent = confirmationMessage(result);
    done.hidden = false;
    done.focus();
  } catch (err) {
    status.textContent = preferencesError(err);
  } finally {
    submit.disabled = false;
    submit.textContent = 'Save preferences';
  }
});
