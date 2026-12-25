const { test, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Module = require('node:module');

// Stand-in for Electron: a packaged app with a throwaway data folder
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bragg-lic-'));
const realLoad = Module._load;
Module._load = (id, ...rest) => (id === 'electron' ? { app: { getPath: () => dir, isPackaged: true } } : realLoad(id, ...rest));
const lic = require('../dist-main/main/license');

const file = path.join(dir, 'license.json');
const reply = (body, status = 200) => { global.fetch = async () => new Response(JSON.stringify(body), { status }); };
beforeEach(() => fs.rmSync(file, { force: true }));

test('a Bragg Manager key unlocks Pro', async () => {
  reply({ activated: true, instanceId: 'i1' });
  assert.equal((await lic.activateLicense(' KEY ')).success, true);
  assert.equal(lic.getLicenseState().isPro, true);
});

test('a refused key shows the reason and stays free', async () => {
  reply({ activated: false, error: 'Licence key not found.' });
  assert.deepEqual(await lic.activateLicense('KEY'), { success: false, message: 'Licence key not found.' });
  assert.equal(lic.getLicenseState().isPro, false);
});

test('editing isPro into the file does not unlock a shipped build', () => {
  fs.writeFileSync(file, JSON.stringify({ isPro: true, scanCount: 0, lastResetAt: Date.now() }));
  assert.equal(lic.getLicenseState().isPro, false);
});

test('launch check: revoked key loses Pro, outage and offline keep it', async () => {
  const pro = () => fs.writeFileSync(file, JSON.stringify({ isPro: true, licenseKey: 'K', instanceId: 'i', lastResetAt: Date.now() }));
  pro(); global.fetch = async () => { throw new Error('offline'); };
  await lic.revalidateLicense(); assert.equal(lic.getLicenseState().isPro, true);
  reply({}, 503); await lic.revalidateLicense(); assert.equal(lic.getLicenseState().isPro, true);
  reply({ valid: false, revoked: true });
  await lic.revalidateLicense(); assert.equal(lic.getLicenseState().isPro, false);
});

test('free allowances run out', async () => {
  for (let i = 0; i < 3; i++) { assert.ok(lic.canUse('delete')); lic.incrementDeleteCount(); }
  assert.equal(lic.canUse('delete'), false); assert.equal(lic.canUse('move'), true);
  for (let i = 0; i < 4; i++) await lic.incrementScanCount();
  assert.equal(lic.getLicenseState().trialExpired, true);
});

test('deactivating frees the device', async () => {
  fs.writeFileSync(file, JSON.stringify({ isPro: true, licenseKey: 'K', instanceId: 'i', lastResetAt: Date.now() }));
  reply({ deactivated: true });
  assert.equal((await lic.deactivateLicense()).success, true);
  assert.equal(lic.getLicenseState().licenseKey, undefined);
});
