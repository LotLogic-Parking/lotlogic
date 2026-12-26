// authorization.html: the page the QR code on every booter's ID badge opens.
//
// A searchable list of every property where LotLogic holds an authorization in
// force today (GET /authorization/properties). Tapping one opens its proof:
// who signed, the dates, and the signed contract
// (GET /authorization/properties/<id>). A link straight to one property also
// works: /authorization/<property uuid> or ?p=<uuid>.
//
// The backend (routers/authorizations.py) answers only for authorizations in
// force today, so whatever this page shows is live. The ticking "checked"
// clock makes a screenshot easy to tell apart from the live page.
import { API } from './lib/api.js';

const app = document.getElementById('app');
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

let clockTimer = null;
let properties = null; // the list, loaded once
let query = '';        // kept across list ↔ detail

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

async function getJson(path) {
  const r = await fetch(API + path, { headers: { accept: 'application/json' } });
  if (!r.ok) {
    const err = new Error('HTTP ' + r.status);
    err.status = r.status;
    throw err;
  }
  return r.json();
}

function fmtDate(iso) {
  if (!iso) return '';
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(y, m - 1, d).toLocaleDateString(undefined, { month: 'long', day: 'numeric', year: 'numeric' });
}

function place(p) {
  const cityLine = [p.city, p.state].filter(Boolean).join(', ');
  const addr = p.address || '';
  if (cityLine && !addr.toLowerCase().includes((p.city || '').toLowerCase())) return [addr, cityLine].filter(Boolean).join(', ');
  return addr || cityLine;
}

function render(html) {
  if (clockTimer) { clearInterval(clockTimer); clockTimer = null; }
  app.innerHTML = html;
  window.scrollTo(0, 0);
}

function loading(msg) {
  render(`<div class="az-muted"><span class="az-spinner" aria-hidden="true"></span>${esc(msg)}</div>`);
}

function showConnectionError(retry) {
  render(`
    <div class="az-alert">Could not reach LotLogic records. Check your connection.</div>
    <button type="button" class="az-btn az-btn-quiet" id="azAgain" style="margin-top:14px">Try again</button>
  `);
  document.getElementById('azAgain').addEventListener('click', retry);
}

// ── The list ────────────────────────────────────────────────────────────────

function matches(p, q) {
  if (!q) return true;
  const hay = [p.name, p.address, p.city, p.state].filter(Boolean).join(' ').toLowerCase();
  return q.toLowerCase().split(/\s+/).every(word => hay.includes(word));
}

function listItems() {
  const hits = properties.filter(p => matches(p, query.trim()));
  if (!hits.length) return '<li class="az-muted az-small">No property under a LotLogic authorization matches that.</li>';
  return hits.map(p => `
    <li><a class="az-pick" href="?p=${esc(p.id)}" data-id="${esc(p.id)}">
      <strong>${esc(p.name)}</strong>
      <span>${esc(place(p))}</span>
    </a></li>`).join('');
}

function wireList() {
  document.getElementById('azResults').querySelectorAll('.az-pick').forEach(a => {
    a.addEventListener('click', e => {
      e.preventDefault();
      history.pushState({ id: a.dataset.id }, '', `?p=${a.dataset.id}`);
      showProperty(a.dataset.id);
    });
  });
}

async function showList() {
  if (!properties) {
    loading('Loading LotLogic contracts…');
    try {
      ({ properties } = await getJson('/authorization/properties'));
    } catch {
      return showConnectionError(showList);
    }
  }
  render(`
    <p class="az-muted" style="margin-bottom:14px">Every property where LotLogic is currently authorized to enforce parking. Find yours to see the signed authorization.</p>
    <label class="az-label" for="azSearch">Search ${properties.length} ${properties.length === 1 ? 'property' : 'properties'}</label>
    <input id="azSearch" class="az-input" type="search" autocomplete="off" placeholder="Property name or street" maxlength="80" value="${esc(query)}">
    <ul class="az-list" id="azResults">${listItems()}</ul>
  `);
  const input = document.getElementById('azSearch');
  input.addEventListener('input', () => {
    query = input.value;
    document.getElementById('azResults').innerHTML = listItems();
    wireList();
  });
  wireList();
}

// ── One property ────────────────────────────────────────────────────────────

const CHECK_ICON = '<svg width="34" height="34" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="11" fill="currentColor"/><path d="M7 12.5l3.2 3.2L17 9" fill="none" stroke="#fff" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg>';

const BACK = '<button type="button" class="az-link" id="azBack" style="margin-bottom:16px">← All contracts</button>';

function wireBack() {
  document.getElementById('azBack').addEventListener('click', () => {
    history.pushState({}, '', window.location.pathname.startsWith('/authorization/') ? '/authorization' : window.location.pathname);
    showList();
  });
}

async function showProperty(id) {
  loading('Checking LotLogic records…');
  let p;
  try {
    p = await getJson(`/authorization/properties/${encodeURIComponent(id)}`);
  } catch (err) {
    if (err.status === 404) {
      render(`${BACK}<div class="az-alert">LotLogic has no authorization in force for this property right now.</div>`);
      wireBack();
      return;
    }
    return showConnectionError(() => showProperty(id));
  }

  const signer = [p.authorized_by_name, p.authorized_by_title].filter(Boolean).join(', ');
  const contractUrl = `${API}/authorization/properties/${encodeURIComponent(p.id)}/contract`;
  render(`
    ${BACK}
    <div class="az-status" role="status">
      ${CHECK_ICON}
      <div>
        <div class="az-status-word">AUTHORIZED</div>
        <div class="az-status-sub">LotLogic is authorized to enforce parking here</div>
      </div>
    </div>
    <div class="az-property">${esc(p.name)}</div>
    <div class="az-address">${esc(place(p))}</div>
    <dl class="az-facts">
      ${signer ? `<div class="az-fact"><dt>Authorized by</dt><dd>${esc(signer)}</dd></div>` : ''}
      ${p.authorizing_company ? `<div class="az-fact"><dt>On behalf of</dt><dd>${esc(p.authorizing_company)}</dd></div>` : ''}
      <div class="az-fact"><dt>In effect since</dt><dd>${esc(fmtDate(p.effective_date))}</dd></div>
      <div class="az-fact"><dt>Valid through</dt><dd>${p.expires_on ? esc(fmtDate(p.expires_on)) : 'Until terminated'}</dd></div>
    </dl>
    <a class="az-btn" href="${esc(contractUrl)}" target="_blank" rel="noopener">View the signed authorization</a>
    <div class="az-verified">
      <span class="az-pulse" aria-hidden="true"></span>Live from LotLogic records. Checked <span class="az-clock" id="azClock"></span>
    </div>
  `);
  wireBack();
  const clock = document.getElementById('azClock');
  const tick = () => { clock.textContent = new Date().toLocaleString(undefined, { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit', second: '2-digit' }); };
  tick();
  clockTimer = setInterval(tick, 1000);
}

// ── Routing ─────────────────────────────────────────────────────────────────

function idFromUrl() {
  const parts = window.location.pathname.split('/').filter(Boolean);
  const fromPath = parts.length >= 2 ? parts[parts.length - 1] : null;
  return [new URLSearchParams(window.location.search).get('p'), fromPath].find(v => v && UUID_RE.test(v)) || null;
}

function route() {
  const id = idFromUrl();
  if (id) showProperty(id);
  else showList();
}

window.addEventListener('popstate', route);
route();
