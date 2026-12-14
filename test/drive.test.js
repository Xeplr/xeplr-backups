// Backups to a Google Drive shared drive, with nothing faked on our side: the
// connection as typed (key file, folder link) checked; Test opening the folder
// and saying what is wrong; and a folder backup run end to end — the real
// folder-archive (tar) and the real drive-upload — into a small Google
// stand-in on this machine (a token only for a JWT signed with the key, the
// folder, a resumable upload). The key is a real RSA key made for the run.
var test = require('node:test');
var assert = require('node:assert');
var fs = require('fs');
var os = require('os');
var path = require('path');
var http = require('http');
var crypto = require('crypto');

process.env.XEPLR_DATA_DIR = process.env.XEPLR_DATA_DIR || fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'xb-data-')));
require('@xeplr/db').registerApplication('xeplr-backups-test');
var actions = require('@xeplr/actions');
var backups = require('..');
var connections = backups.connections;
var FOLDER = backups.actions.backupFolder;

var pair = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
var EMAIL = 'backups@xeplr-test.iam.gserviceaccount.com';
var FOLDER_ID = '0AFolderInASharedDrive01';

/** Google, as far as a backup uses it. `folders[id]` = what GET of that folder answers. */
function google() {
  var uploads = [];
  var issued = new Set();
  var folders = {};
  folders[FOLDER_ID] = { status: 200, body: { id: FOLDER_ID, name: 'Server backups', mimeType: 'application/vnd.google-apps.folder', driveId: 'drive-1', capabilities: { canAddChildren: true } } };
  folders.MyDriveFolder01 = { status: 200, body: { id: 'MyDriveFolder01', name: 'Mine', mimeType: 'application/vnd.google-apps.folder' } };
  var server = http.createServer(function(req, res) {
    var chunks = [];
    req.on('data', function(c) { chunks.push(c); });
    req.on('end', function() {
      var body = Buffer.concat(chunks);
      var u = new URL(req.url, 'http://x');
      function send(status, obj) { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(obj || {})); }
      if (req.method === 'POST' && u.pathname === '/token') {
        var parts = String(new URLSearchParams(body.toString()).get('assertion') || '').split('.');
        var ok = parts.length === 3 && crypto.verify('RSA-SHA256', Buffer.from(parts[0] + '.' + parts[1]), pair.publicKey, Buffer.from(parts[2], 'base64url'));
        var claims = ok ? JSON.parse(Buffer.from(parts[1], 'base64url').toString()) : {};
        if (!ok || claims.iss !== EMAIL || claims.scope !== 'https://www.googleapis.com/auth/drive') return send(400, { error: 'invalid_grant' });
        var token = 'ya29.' + crypto.randomBytes(6).toString('hex');
        issued.add(token);
        return send(200, { access_token: token, expires_in: 3600 });
      }
      if (u.pathname.indexOf('/session/') === 0) {
        var up = uploads[Number(u.pathname.split('/')[2])];
        up.bytes = Buffer.concat([up.bytes, body]);
        return send(200, { id: 'file-' + up.n, name: up.meta.name, webViewLink: 'https://drive.google.com/file/d/file-' + up.n + '/view' });
      }
      if (!issued.has(String(req.headers.authorization || '').replace(/^Bearer /, ''))) return send(401, { error: { code: 401 } });
      if (req.method === 'GET' && u.pathname.indexOf('/drive/v3/files/') === 0) {
        var f = folders[decodeURIComponent(u.pathname.split('/').pop())];
        return f ? send(f.status, f.body) : send(404, { error: { code: 404, message: 'File not found' } });
      }
      if (req.method === 'POST' && u.pathname === '/upload/drive/v3/files') {
        var meta = JSON.parse(body.toString());
        if (!folders[meta.parents[0]]) return send(404, { error: { code: 404 } });
        uploads.push({ n: uploads.length, meta: meta, size: Number(req.headers['x-upload-content-length']), bytes: Buffer.alloc(0) });
        res.setHeader('location', 'http://127.0.0.1:' + server.address().port + '/session/' + (uploads.length - 1));
        return send(200, {});
      }
      send(404, { error: { code: 404 } });
    });
  });
  return new Promise(function(resolve) {
    server.listen(0, '127.0.0.1', function() {
      var base = 'http://127.0.0.1:' + server.address().port;
      resolve({ server: server, base: base, uploads: uploads, keyText: JSON.stringify({ type: 'service_account', client_email: EMAIL, private_key: pair.privateKey.export({ type: 'pkcs8', format: 'pem' }), token_uri: base + '/token' }) });
    });
  });
}

test('a Drive connection: the folder from its link, the key file kept secret, only its address shown', function() {
  var keyText = JSON.stringify({ type: 'service_account', client_email: EMAIL, private_key: 'x' });
  var c = connections.checked({ name: ' Drive backups ', kind: 'drive', details: { folder: 'https://drive.google.com/drive/folders/' + FOLDER_ID + '?usp=sharing' }, secret: { key: keyText } });
  assert.deepStrictEqual(c, { name: 'Drive backups', kind: 'drive', details: { folder: FOLDER_ID, serviceAccount: EMAIL }, secret: { key: keyText } });
  assert.throws(function() { connections.checked({ name: 'd', kind: 'drive', details: { folder: FOLDER_ID } }); }, /key file/);
  assert.throws(function() { connections.checked({ name: 'd', kind: 'drive', details: { folder: FOLDER_ID }, secret: { key: '{"type":"authorized_user"}' } }); }, /not a service account key file/);
  assert.throws(function() { connections.checked({ name: 'd', kind: 'drive', details: { folder: 'my folder' }, secret: { key: keyText } }); }, /folder's link/);
  var kept = connections.checked({ name: 'd', kind: 'drive', details: { folder: FOLDER_ID } }, { kind: 'drive', details: { serviceAccount: EMAIL } });
  assert.deepStrictEqual([kept.secret, kept.details.serviceAccount], [null, EMAIL], 'an edit with no key file keeps the stored one');
  assert.ok(JSON.stringify(connections.shown({ id: '1', name: 'd', kind: 'drive', details: c.details, secret: 'ENC' })).indexOf('private_key') < 0);
  assert.deepStrictEqual(connections.TARGET_KINDS, ['s3', 'drive']);
});

test('Test opens the folder: yes for a shared drive; says what to do for My Drive, a folder it cannot see, a bad key', async function() {
  var g = await google();
  try {
    var login = function(folder) { return { kind: 'drive', folder: folder, key: g.keyText, endpoint: g.base }; };
    assert.deepStrictEqual(await connections.testDrive(login(FOLDER_ID)), { ok: true, message: 'Signed in as ' + EMAIL + ' and can save files in "Server backups".' });
    var mine = await connections.testDrive(login('MyDriveFolder01'));
    assert.equal(mine.ok, false);
    assert.match(mine.message, /My Drive.*shared drive/);
    assert.match((await connections.testDrive(login('SomeoneElsesFolder1'))).message, /^Could not use the folder: the service account cannot see that folder\. Add it to the shared drive as Content manager\.$/);
    var other = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs8', format: 'pem' });
    var badKey = await connections.testDrive({ folder: FOLDER_ID, key: JSON.stringify({ type: 'service_account', client_email: EMAIL, private_key: other, token_uri: g.base + '/token' }), endpoint: g.base });
    assert.equal(badKey.ok, false);
  } finally {
    g.server.close();
  }
});

test('a folder backup to Drive, end to end: the real archive and upload, named by server and folder, the local archive gone', async function() {
  var g = await google();
  var root = require('@xeplr/db').dataDir.tenantFolder();
  fs.mkdirSync(path.join(root, 'uploads'), { recursive: true });
  fs.writeFileSync(path.join(root, 'uploads', 'orders.csv'), 'id,total\n1,340\n2,290\n');
  try {
    var target = await actions.resolveConnections({ targetConnectionInfoId: 'drv', folders: 'uploads' }, async function() {
      return { kind: 'drive', folder: FOLDER_ID, key: g.keyText, endpoint: g.base };
    });
    var result = await actions.runAction(FOLDER, target);
    assert.equal(result.status, 'success', JSON.stringify(result.error));
    var out = result.output;
    assert.equal(out.driveFolder, FOLDER_ID);
    assert.equal(out.bucket, undefined);
    assert.equal(g.uploads.length, 1);
    var up = g.uploads[0];
    assert.deepStrictEqual(up.meta.parents, [FOLDER_ID]);
    assert.match(up.meta.name, new RegExp('^' + os.hostname().replace(/[^A-Za-z0-9._-]+/g, '-').replace(/\./g, '\\.') + '_xeplr-backups-test_folders_uploads_.+\\.tar\\.gz$'));
    assert.equal(up.bytes.length, up.size, 'every byte of the archive reached Drive');
    assert.equal(crypto.createHash('sha256').update(up.bytes).digest('hex'), out.backedUp[0].sha256, 'the bytes Drive got are the archive that was made');
    assert.deepStrictEqual([out.backedUp[0].fileId, out.backedUp[0].name], ['file-0', up.meta.name]);
    await new Promise(function(r) { setTimeout(r, 50); });
    assert.equal(fs.existsSync(path.join(root, 'backups', out.backedUp[0].fileName)), false, 'the local archive is deleted');
  } finally {
    g.server.close();
  }
});

test('a file\'s name in a Drive folder: server, parts and file, nothing adding a folder', function() {
  assert.equal(backups.driveNameFor(['my host', 'postgres', 'a/b'], 'taskie.dump'), 'my-host_postgres_a-b_taskie.dump');
});
