/**
 * Bragg Manager store: serves the website, sells Pro through Paystack, and checks licence keys.
 * No dependencies. Setup steps are in server/README.md.
 *
 * The licence key IS the Paystack transaction reference: we generate a long random one before
 * checkout, and it becomes valid once Paystack reports that payment as successful. Paystack is the
 * record of who paid; refunding a payment there also switches the key off.
 */
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { randomBytes, randomUUID } = require('node:crypto');

const PRICE_KOBO  = 18_000 * 100;
const CURRENCY    = 'NGN';
const PRODUCT     = 'bragg-manager-pro';
const MAX_DEVICES = 2; // matches the EULA
const SUPPORT     = 'nagil@bragglabs.com.ng';
const SITE_DIR    = path.join(__dirname, '..', 'landing');
const PAGES = { '/': 'index.html', '/index.html': 'index.html', '/terms.html': 'terms.html', '/privacy.html': 'privacy.html', '/eula.html': 'eula.html' };

// 32 characters with no 0/O or 1/I, so keys survive being read aloud or retyped
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const KEY_RE = /^BRAGG(-[A-HJ-NP-Z2-9]{4}){5}$/;
function newKey() {
  const chars = [...randomBytes(20)].map(b => ALPHABET[b % 32]).join('');
  return 'BRAGG-' + chars.match(/.{4}/g).join('-');
}

const esc = s => String(s).replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const page = (title, body, head = '') => `<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex"><meta name="referrer" content="no-referrer">${head}<title>${esc(title)} — Bragg Manager</title><style>
body{margin:0;background:#0c0c0e;color:#f2f2f7;font:16px/1.6 -apple-system,'Segoe UI',sans-serif;display:grid;place-items:center;min-height:100vh}
main{max-width:520px;padding:32px 24px}h1{font-size:26px;line-height:1.2}a{color:#00d4b8}p,li{color:#b5b5bd}
code{display:block;user-select:all;background:#1c1c1e;border:1px solid #00d4b8;border-radius:10px;padding:16px;font-size:16px;color:#fff;overflow-wrap:anywhere;text-align:center}
</style></head><body><main><h1>${esc(title)}</h1>${body}</main></body></html>`;

class PaystackDown extends Error {}

function createStore({ secretKey, publicUrl, dataFile, fetchImpl = fetch }) {
  async function paystack(route, init = {}) {
    let res, body;
    try {
      res = await fetchImpl(`https://api.paystack.co${route}`, {
        ...init,
        headers: { Authorization: `Bearer ${secretKey}`, 'Content-Type': 'application/json' },
        signal: AbortSignal.timeout(12_000),
      });
      body = await res.json();
    } catch (err) { throw new PaystackDown(err.message); }
    return { ok: res.ok && body.status === true, httpStatus: res.status, body };
  }

  /** 'paid' | 'refunded' | 'pending' | 'unknown'. Throws PaystackDown when there is no clear answer. */
  async function paymentState(key) {
    if (!KEY_RE.test(key)) return 'unknown';
    const { ok, httpStatus, body } = await paystack(`/transaction/verify/${key}`);
    if (!ok) {
      if (httpStatus === 404 || /not found/i.test(body.message ?? '')) return 'unknown';
      throw new PaystackDown(`${httpStatus} ${body.message}`);
    }
    const t = body.data;
    if (t.reference !== key) return 'unknown';
    if (t.status === 'reversed') return 'refunded';
    if (t.status !== 'success') return 'pending';
    // The same Paystack account may sell other things: the amount and currency must be ours
    return t.currency === CURRENCY && t.amount >= PRICE_KOBO ? 'paid' : 'unknown';
  }

  // Which devices use each key: { KEY: [{ id, device, at }] }. Losing this file only resets device counts.
  const load = () => { try { return JSON.parse(fs.readFileSync(dataFile, 'utf8')); } catch (e) { if (e.code === 'ENOENT') return {}; throw e; } };
  const save = data => {
    fs.mkdirSync(path.dirname(dataFile), { recursive: true });
    fs.writeFileSync(dataFile + '.tmp', JSON.stringify(data), { mode: 0o600 });
    fs.renameSync(dataFile + '.tmp', dataFile);
  };

  const license = {
    async activate({ key, device }) {
      const state = await paymentState(key);
      if (state === 'pending')  return { activated: false, error: 'This payment has not completed yet. Try again in a few minutes.' };
      if (state === 'refunded') return { activated: false, error: 'This licence was refunded.' };
      if (state !== 'paid')     return { activated: false, error: 'Licence key not found. Check it for typos.' };
      const data = load();
      const devices = Object.hasOwn(data, key) ? data[key] : [];
      if (devices.length >= MAX_DEVICES) {
        return { activated: false, error: `This key is already on ${MAX_DEVICES} devices. Remove it from one in Settings, or email ${SUPPORT}.` };
      }
      const id = randomUUID();
      save({ ...data, [key]: [...devices, { id, device: device === 'Windows PC' ? 'Windows PC' : 'Mac', at: new Date().toISOString() }] });
      return { activated: true, instanceId: id };
    },
    async validate({ key }) {
      const state = await paymentState(key);
      return { valid: state === 'paid', revoked: state === 'refunded' || state === 'unknown' };
    },
    async deactivate({ key, instanceId }) {
      const data = load();
      if (Object.hasOwn(data, key)) save({ ...data, [key]: data[key].filter(d => d.id !== instanceId) });
      return { deactivated: true };
    },
  };

  async function buy(email) {
    const { ok, body } = await paystack('/transaction/initialize', {
      method: 'POST',
      body: JSON.stringify({
        email, amount: PRICE_KOBO, currency: CURRENCY, reference: newKey(),
        callback_url: `${publicUrl}/thanks`, metadata: { product: PRODUCT },
      }),
    });
    if (!ok) throw new PaystackDown(body.message);
    return body.data.authorization_url;
  }

  // Simple per-visitor limit so nobody can use us to hammer Paystack
  const hits = new Map();
  function limited(req) {
    const ip = String(req.headers['x-real-ip'] ?? req.socket.remoteAddress);
    const now = Date.now();
    if (hits.size > 10_000) hits.clear();
    const h = hits.get(ip);
    if (!h || now - h.start > 60_000) { hits.set(ip, { start: now, n: 1 }); return false; }
    return ++h.n > 30;
  }

  async function readBody(req) {
    let raw = '';
    for await (const chunk of req) {
      raw += chunk;
      if (raw.length > 10_000) throw Object.assign(new Error('Too large'), { http: 413 });
    }
    return raw;
  }

  const send = (res, status, body, type = 'text/html; charset=utf-8', headers = {}) => {
    res.writeHead(status, { 'Content-Type': type, 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', ...headers });
    res.end(body);
  };
  const json = (res, status, body) => send(res, status, JSON.stringify(body), 'application/json', { 'Cache-Control': 'no-store' });
  const noStore = { 'Cache-Control': 'no-store' };

  return http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    const isApi = url.pathname.startsWith('/api/');
    try {
      if ((req.method === 'GET' || req.method === 'HEAD') && Object.hasOwn(PAGES, url.pathname)) {
        return send(res, 200, fs.readFileSync(path.join(SITE_DIR, PAGES[url.pathname])));
      }
      if (req.method === 'GET' && url.pathname === '/healthz') return json(res, 200, { ok: true });
      if (limited(req)) {
        return isApi ? json(res, 429, { error: 'Too many requests' }) : send(res, 429, page('Too many tries', '<p>Please wait a minute and try again.</p>'));
      }

      if (req.method === 'POST' && url.pathname === '/buy') {
        const email = (new URLSearchParams(await readBody(req)).get('email') ?? '').trim();
        if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
          return send(res, 400, page('Check your email address', '<p>That email doesn’t look right. <a href="/#pricing">Go back and try again</a>.</p>'));
        }
        return send(res, 303, '', 'text/plain', { ...noStore, Location: await buy(email) });
      }

      if (req.method === 'GET' && url.pathname === '/thanks') {
        const key = url.searchParams.get('reference') ?? '';
        const state = await paymentState(key);
        if (state === 'paid') {
          return send(res, 200, page('You’re Pro. Thank you!', `<p>This is your licence key. <strong>Save it now</strong>: take a screenshot or paste it somewhere safe.</p><code>${esc(key)}</code><ol><li>Open Bragg Manager and go to Settings.</li><li>Paste the key under License and click Activate.</li></ol><p>It works on ${MAX_DEVICES} devices, Mac or Windows. Don’t have the app yet? <a href="/#download">Download it</a>. Need help? <a href="mailto:${SUPPORT}">${SUPPORT}</a></p>`), undefined, noStore);
        }
        if (state === 'pending') {
          return send(res, 200, page('Waiting for your payment', `<p>Paystack hasn’t confirmed it yet. Bank transfers can take a few minutes. This page checks again by itself, so keep it open.</p><p>If you cancelled, <a href="/#pricing">start again</a>. If you were charged and this doesn’t change, email <a href="mailto:${SUPPORT}">${SUPPORT}</a>.</p>`, '<meta http-equiv="refresh" content="10">'), undefined, noStore);
        }
        return send(res, 404, page('We can’t find that payment', `<p>If you were charged, email <a href="mailto:${SUPPORT}">${SUPPORT}</a> with your Paystack receipt and we’ll sort it out.</p>`), undefined, noStore);
      }

      const action = /^\/api\/license\/(activate|validate|deactivate)$/.exec(url.pathname)?.[1];
      if (action && req.method === 'POST') {
        let body;
        try { body = JSON.parse(await readBody(req)); } catch (e) { return json(res, e.http ?? 400, { error: 'Bad request' }); }
        const key = String(body?.key ?? '').trim().toUpperCase();
        return json(res, 200, await license[action]({ key, device: body?.device, instanceId: body?.instanceId }));
      }
      return isApi ? json(res, 404, { error: 'Not found' }) : send(res, 404, page('Page not found', '<p><a href="/">Go to Bragg Manager</a></p>'));
    } catch (err) {
      console.error(new Date().toISOString(), req.method, url.pathname, err.message);
      const status = err.http ?? (err instanceof PaystackDown ? 503 : 500);
      if (isApi) return json(res, status, { error: 'Temporarily unavailable' });
      return send(res, status, page('Something went wrong', `<p>Please try again in a minute. If you were charged, email <a href="mailto:${SUPPORT}">${SUPPORT}</a>.</p>`), undefined, noStore);
    }
  });
}

module.exports = { createStore, newKey, KEY_RE, PRICE_KOBO };

if (require.main === module) {
  const { PAYSTACK_SECRET_KEY: secretKey = '', PUBLIC_URL = '', PORT = '8787', DATA_FILE, ALLOW_TEST_PAYMENTS } = process.env;
  const live = secretKey.startsWith('sk_live_');
  if (!live && !(secretKey.startsWith('sk_test_') && ALLOW_TEST_PAYMENTS === '1')) {
    console.error('Set PAYSTACK_SECRET_KEY to your sk_live_ key. For testing, use an sk_test_ key and ALLOW_TEST_PAYMENTS=1 (test cards then unlock Pro for free).');
    process.exit(1);
  }
  if (!/^https?:\/\/[^/]+$/.test(PUBLIC_URL)) { console.error('Set PUBLIC_URL, e.g. https://manager.bragglabs.com.ng (no trailing slash).'); process.exit(1); }
  createStore({ secretKey, publicUrl: PUBLIC_URL, dataFile: DATA_FILE ?? path.join(__dirname, 'data', 'devices.json') })
    .listen(Number(PORT), '127.0.0.1', () => console.log(`Store on 127.0.0.1:${PORT} (${live ? 'LIVE' : 'TEST'} payments)`));
}
