const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createStore, newKey, KEY_RE, PRICE_KOBO } = require('../server/server');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bragg-store-'));
const dataFile = path.join(dir, 'devices.json');
const payments = new Map(); // fake Paystack
let down = false, server, base, ip = 0;

const fetchImpl = async (url, init = {}) => {
  if (down) throw new Error('offline');
  assert.equal(init.headers.Authorization, 'Bearer sk_test_x');
  if (url.endsWith('/transaction/initialize')) {
    const b = JSON.parse(init.body);
    payments.set(b.reference, { reference: b.reference, status: 'abandoned', amount: b.amount, currency: b.currency, callback: b.callback_url });
    return Response.json({ status: true, data: { authorization_url: 'https://checkout.paystack.com/abc', reference: b.reference } });
  }
  const t = payments.get(url.split('/').pop());
  return t ? Response.json({ status: true, data: t }) : Response.json({ status: false, message: 'Transaction reference not found.' }, { status: 404 });
};
const paid = (over = {}) => { const k = newKey(); payments.set(k, { reference: k, status: 'success', amount: PRICE_KOBO, currency: 'NGN', ...over }); return k; };
const req = (p, init = {}) => fetch(base + p, { redirect: 'manual', ...init, headers: { 'x-real-ip': String(ip), ...init.headers } });
const api = async (action, body) => (await req(`/api/license/${action}`, { method: 'POST', body: JSON.stringify(body) })).json();

before(async () => {
  server = createStore({ secretKey: 'sk_test_x', publicUrl: 'https://store.test', dataFile, fetchImpl });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => { server.close(); fs.rmSync(dir, { recursive: true, force: true }); });
beforeEach(() => { ip++; down = false; });

test('buying: checkout, wait, pay, then the page shows a working key', async () => {
  const r = await req('/buy', { method: 'POST', body: new URLSearchParams({ email: 'a@b.co', amount: '1' }) });
  assert.equal(r.status, 303); assert.equal(r.headers.get('location'), 'https://checkout.paystack.com/abc');
  const [key, t] = [...payments].at(-1);
  assert.match(key, KEY_RE); assert.equal(t.amount, 1_800_000); assert.equal(t.callback, 'https://store.test/thanks');
  const waiting = await (await req(`/thanks?reference=${key}`)).text();
  assert.match(waiting, /Waiting for your payment/); assert.ok(!waiting.includes(key));
  assert.equal((await api('activate', { key })).activated, false); // knowing the key before paying is useless
  t.status = 'success';
  assert.ok((await (await req(`/thanks?reference=${key}`)).text()).includes(key));
  assert.equal((await api('activate', { key: ` ${key.toLowerCase()} `, device: 'Mac' })).activated, true);
});

test('bad emails never reach Paystack', async () => {
  const n = payments.size;
  assert.equal((await req('/buy', { method: 'POST', body: new URLSearchParams({ email: 'nope' }) })).status, 400);
  assert.equal(payments.size, n);
});

test('two devices per key; removing one frees a place', async () => {
  const key = paid();
  const a = await api('activate', { key }); await api('activate', { key, device: 'Windows PC' });
  assert.match((await api('activate', { key })).error, /already on 2 devices/);
  await api('deactivate', { key, instanceId: a.instanceId });
  assert.equal((await api('activate', { key })).activated, true);
});

test('underpaid, wrong-currency, refunded and invented keys are refused', async () => {
  for (const key of [paid({ amount: 100 }), paid({ currency: 'KES' }), paid({ status: 'reversed' }), newKey(), '__proto__', '../balance'])
    assert.equal((await api('activate', { key })).activated, false, key);
});

test('refund revokes; an outage never does', async () => {
  const key = paid();
  assert.deepEqual(await api('validate', { key }), { valid: true, revoked: false });
  payments.get(key).status = 'reversed';
  assert.deepEqual(await api('validate', { key }), { valid: false, revoked: true });
  down = true;
  assert.equal((await req('/api/license/validate', { method: 'POST', body: JSON.stringify({ key }) })).status, 503);
});

test('serves only the public pages and escapes input', async () => {
  for (const p of ['/', '/terms.html', '/privacy.html', '/eula.html']) assert.equal((await req(p)).status, 200);
  for (const p of ['/server/server.js', '/..%2fserver%2fserver.js', '/constructor', '/.env']) assert.equal((await req(p)).status, 404);
  assert.ok(!(await (await req('/thanks?reference=<script>x</script>')).text()).includes('<script>'));
});

test('limits floods and oversized requests', async () => {
  assert.equal((await req('/api/license/activate', { method: 'POST', body: 'x'.repeat(20_000) })).status, 413);
  let last; for (let i = 0; i < 31; i++) last = await req('/thanks?reference=x');
  assert.equal(last.status, 429);
});
