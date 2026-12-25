// Runs against the compiled main process (npm test builds it first).
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { classifyRisk, toRelativeFolder } = require('../dist-main/main/scanner/safety');
const { scanDirectory, ScanCancelledError } = require('../dist-main/main/scanner/fileScanner');
const { getRuleRecommendations } = require('../dist-main/main/engine/ruleEngine');
const { trashFiles, moveFiles } = require('../dist-main/main/scanner/fileOps');
const { parseWindowsDisks } = require('../dist-main/main/scanner/driveActions');
const { extractJson } = require('../dist-main/main/engine/aiModel');

let root;
// Under home, because the system temp folder is (correctly) treated as protected
before(() => { root = fs.mkdtempSync(path.join(os.homedir(), 'bragg-test-')); });
after(() => { fs.rmSync(root, { recursive: true, force: true }); });

const YEAR = 365 * 864e5;
const write = (rel, data, ageMs = 0) => {
  const p = path.join(root, rel);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, data);
  if (ageMs) { const t = new Date(Date.now() - ageMs); fs.utimesSync(p, t, t); }
  return p;
};
const blob = (fill, kb = 40) => Buffer.alloc(kb * 1024, fill);
const rec = (recs, id) => recs.find(r => r.id === id);

test('protects system, app, library, hidden and package files on both platforms', () => {
  const h = '/Users/me';
  for (const p of [
    '/System/Library/a.dylib', '/Library/Fonts/a.ttf', '/usr/local/bin/x', '/Applications/X.app/Contents/a',
    `${h}/Library/Application Support/x/data.bin`, `${h}/.ssh/id_rsa`, `${h}/.zshrc`,
    `${h}/Pictures/Photos Library.photoslibrary/originals/1/a.heic`,
    `${h}/Library/Caches/com.apple.Safari/a`, `${h}/code/node_modules/x/i.js`,
    'C:\\Windows\\System32\\kernel32.dll', 'C:\\Program Files\\App\\big.pak', 'C:\\Program Files (x86)\\App\\a.bin',
    'C:\\ProgramData\\x\\y.dat', 'C:\\pagefile.sys', 'D:\\$RECYCLE.BIN\\S-1\\a.mp4',
    'C:\\Users\\me\\AppData\\Roaming\\x\\y.log', 'C:\\Users\\me\\Desktop\\Game.lnk',
  ]) assert.ok(classifyRisk(p, h), `should be protected: ${p}`);
});

test('leaves ordinary user files and old caches available', () => {
  const h = '/Users/me';
  for (const p of [
    `${h}/Downloads/movie.mp4`, `${h}/Documents/report.pdf`, `${h}/Downloads/setup.exe`, `${h}/Desktop/.DS_Store`,
    `${h}/Library/Caches/com.spotify.client/a.bin`, '/Volumes/USB/Videos/a.mov',
    'C:\\Users\\me\\Downloads\\movie.mp4', 'C:\\Users\\me\\AppData\\Local\\Temp\\a.tmp',
  ]) assert.equal(classifyRisk(p, h), undefined, p);
});

test('duplicates are matched by contents, never by name', async () => {
  write('dup/a/photo.jpg', blob('A'));
  write('dup/b/renamed.jpg', blob('A'));         // same contents, other name → duplicate
  write('dup/c/IMG_1.jpg', blob('B'));
  write('dup/d/IMG_1.jpg', blob('C'));           // same name + size, other contents → NOT a duplicate
  const tail = blob('T', 200); const tail2 = Buffer.from(tail); tail2[tail2.length - 1] = 0;
  write('dup/e/x.bin', tail); write('dup/f/x.bin', tail2); // differ only in the last byte

  const files = await scanDirectory(path.join(root, 'dup'));
  const dup = rec(getRuleRecommendations(files), 'dup-all');
  assert.equal(dup.files.length, 1);
  assert.match(dup.files[0].name, /photo|renamed/);
  assert.notEqual(dup.files[0].duplicateOf.path, dup.files[0].path);
});

test('symlinks and hard links are not duplicates', { skip: process.platform === 'win32' }, async () => {
  const p = write('links/real.mov', blob('L'));
  fs.symlinkSync(p, path.join(root, 'links/sym.mov'));
  fs.linkSync(p, path.join(root, 'links/hard.mov'));
  const files = await scanDirectory(path.join(root, 'links'));
  assert.equal(files.length, 1);
  assert.equal(rec(getRuleRecommendations(files), 'dup-all'), undefined);
});

test('files inside code projects are never recommended', async () => {
  write('proj/package.json', '{}');
  write('proj/assets/old.png', blob('P'), 2 * YEAR);
  write('proj/assets/copy.png', blob('P'), 2 * YEAR);
  const files = await scanDirectory(path.join(root, 'proj'));
  assert.deepEqual(getRuleRecommendations(files), []);
});

test('card size equals the files the action will touch', async () => {
  for (let i = 0; i < 205; i++) write(`many/${i}.log`, Buffer.alloc(100 + i), 60 * 864e5);
  const junk = rec(getRuleRecommendations(await scanDirectory(path.join(root, 'many'))), 'junk-files');
  assert.equal(junk.files.length, 200);
  assert.equal(junk.sizeBytes, junk.files.reduce((s, f) => s + f.size, 0));
});

test('delete goes through the trash and skips changed or missing files', async () => {
  const keep = write('del/ok.log', 'ok'); write('del/changed.log', 'v1'); const gone = write('del/gone.log', 'x');
  const files = await scanDirectory(path.join(root, 'del'));
  fs.writeFileSync(path.join(root, 'del/changed.log'), 'version two'); fs.unlinkSync(gone);
  const trashed = [];
  const r = await trashFiles(files, async p => { trashed.push(p); });
  assert.deepEqual(trashed, [keep]);
  assert.equal(r.doneIds.length, 1); assert.equal(r.failed.length, 2); assert.equal(r.success, false);
});

test('a failing trash never falls back to permanent deletion', async () => {
  const p = write('nofallback/a.log', 'x');
  const r = await trashFiles(await scanDirectory(path.dirname(p)), async () => { throw new Error('no trash here'); });
  assert.equal(r.doneIds.length, 0); assert.ok(fs.existsSync(p));
});

test('a duplicate is kept when the other copy has disappeared', async () => {
  write('keeper/a.jpg', blob('K')); write('keeper/b.jpg', blob('K'));
  const dup = rec(getRuleRecommendations(await scanDirectory(path.join(root, 'keeper'))), 'dup-all').files[0];
  fs.unlinkSync(dup.duplicateOf.path);
  const r = await trashFiles([dup], async p => fs.unlinkSync(p));
  assert.equal(r.doneIds.length, 0); assert.ok(fs.existsSync(dup.path));
});

test('protected files are refused even if the UI asks', async () => {
  const p = write('.hidden/a.txt', 'x'); const s = fs.statSync(p);
  const f = { id: '1', name: 'a.txt', path: p, size: s.size, mtime: s.mtimeMs };
  let called = false;
  const r = await trashFiles([f], async () => { called = true; });
  assert.equal(called, false); assert.match(r.message, /protected/);
});

test('moving keeps contents and never overwrites; repeated files move once', async () => {
  write('mv/src/a.txt', 'new'); write('mv/dest/a.txt', 'existing');
  const [f] = await scanDirectory(path.join(root, 'mv/src'));
  const dest = path.join(root, 'mv/dest');
  const r = await moveFiles([f, f], () => dest);
  assert.equal(r.success, true); assert.equal(r.doneIds.length, 1);
  assert.equal(fs.readFileSync(path.join(dest, 'a.txt'), 'utf8'), 'existing');
  assert.equal(fs.readFileSync(path.join(dest, 'a_1.txt'), 'utf8'), 'new');
  assert.ok(!fs.existsSync(f.path)); assert.equal(r.doneBytes, 0); // same disk frees nothing
});

// Needs a second writable disk: BRAGG_TEST_OTHER_DISK=/Volumes/X npm test
test('moving to another disk verifies the copy and keeps dates', { skip: !process.env.BRAGG_TEST_OTHER_DISK }, async () => {
  const other = fs.mkdtempSync(path.join(process.env.BRAGG_TEST_OTHER_DISK, 'bragg-test-'));
  try {
    write('xdev/v.mov', blob('V', 3000), 2 * YEAR);
    const [f] = await scanDirectory(path.join(root, 'xdev'));
    const r = await moveFiles([f], () => path.join(other, 'Videos'));
    const out = path.join(other, 'Videos/v.mov');
    assert.equal(r.message, 'Moved 1 file'); assert.equal(r.doneBytes, f.size);
    assert.deepEqual(fs.readFileSync(out), blob('V', 3000));
    assert.ok(Math.abs(fs.statSync(out).mtimeMs - f.mtime) < 2000);
    assert.ok(!fs.existsSync(f.path));
  } finally { fs.rmSync(other, { recursive: true, force: true }); }
});

test('scans can be cancelled; unreadable folders raise an error', async () => {
  const c = new AbortController(); c.abort();
  await assert.rejects(scanDirectory(root, undefined, c.signal), ScanCancelledError);
  await assert.rejects(scanDirectory(path.join(root, 'nope')));
});

test('AI folder suggestions cannot escape the chosen destination', () => {
  assert.equal(toRelativeFolder('/Volumes/MyDrive/Old Videos'), 'Old Videos');
  assert.equal(toRelativeFolder('D:\\Media\\2020'), path.join('Media', '2020'));
  assert.equal(toRelativeFolder('../../etc/x'), path.join('etc', 'x'));
  assert.equal(toRelativeFolder(undefined), '');
  assert.equal(path.join('/dest', toRelativeFolder('')), path.join('/dest'));
});

test('AI JSON is found inside fences and prose', () => {
  assert.deepEqual(extractJson('Sure!\n```json\n{"a":{"b":1}}\n```'), { a: { b: 1 } });
  assert.throws(() => extractJson('no json'));
});

test('Windows drive list: ignores system, network and optical drives', () => {
  const d = (DeviceID, DriveType, FreeSpace) => ({ DeviceID, DriveType, FreeSpace, Size: 1000, VolumeName: '' });
  assert.equal(parseWindowsDisks(JSON.stringify(d('C:', 3, 1))), null);
  const got = parseWindowsDisks(JSON.stringify([d('C:', 3, 1), d('Z:', 4, 900), d('D:', 5, 1), d('E:', 3, 500), d('F:', 2, 10)]));
  assert.equal(got.mountPoint, 'F:\\'); assert.equal(parseWindowsDisks('garbage'), null);
});
