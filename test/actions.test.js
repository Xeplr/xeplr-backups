// The two actions as jobs runs them: their forms (dropdowns, no logins; the ids
// not required, the filled-in logins declared), where each backup goes, each
// item in turn with one failure not stopping the others — and the installed
// @xeplr/actions really has the steps they run.
var test = require('node:test');
var assert = require('node:assert');
var fs = require('fs');
var os = require('os');
var path = require('path');

process.env.XEPLR_DATA_DIR = process.env.XEPLR_DATA_DIR || fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'xb-data-')));
require('@xeplr/db').registerApplication('xeplr-backups-test');
var actions = require('@xeplr/actions');
var backups = require('..');
var DB = backups.actions.backupDatabase;
var FOLDER = backups.actions.backupFolder;

/** runAction faked for the duration of fn: dump / archive say what they made, the upload records its key. */
async function withFakeSteps(fn, failing) {
  var real = actions.runAction;
  var calls = [];
  actions.runAction = async function(def, input) {
    calls.push(def.name + ':' + (input.database || input.folder || input.key));
    if (def.name === 'db-dump') return input.database === failing ? { status: 'failed', error: { message: 'pg_dump: database "' + failing + '" does not exist' } }
      : { status: 'success', output: { filePath: '/nowhere/' + input.database + '.dump', fileName: input.database + '.dump', bytes: 10, sha256: 'x' } };
    if (def.name === 'folder-archive') return input.folder === failing ? { status: 'failed', error: { message: '"' + failing + '" is not a folder that exists.' } }
      : { status: 'success', output: { filePath: '/nowhere/a.tar.gz', fileName: 'a.tar.gz', bytes: 5, sha256: 'y', folder: input.folder, warning: null } };
    return { status: 'success', output: { bucket: 'b', key: input.key, versionId: 'v1' } };
  };
  try { return await fn(calls); } finally { actions.runAction = real; }
}

test('the installed @xeplr/actions has every step these run (2.2.2 had none: every backup failed)', function() {
  var b = actions.builtins;
  assert.deepStrictEqual([b.dbDump && b.dbDump.name, b.s3Upload && b.s3Upload.name, b.folderArchive && b.folderArchive.name, b.driveUpload && b.driveUpload.name], ['db-dump', 's3-upload', 'folder-archive', 'drive-upload']);
});

test('the forms: dropdowns and ticks, no logins; ids not required; what jobs fills in declared, hidden', function() {
  var shown = function(a) { return a.inputSchema.filter(function(f) { return !f.hidden; }).map(function(f) { return [f.name, f.type, f.optionsFrom || null, f.dependsOn || null]; }); };
  assert.deepStrictEqual(shown(DB), [['connectionInfoId', 'string', 'backupServers', null], ['databases', 'array', 'backupDatabases', 'connectionInfoId'], ['targetConnectionInfoId', 'string', 'backupBuckets', null]]);
  assert.deepStrictEqual(shown(FOLDER), [['folders', 'string', null, null], ['exclude', 'string', null, null], ['targetConnectionInfoId', 'string', 'backupBuckets', null]]);
  [DB, FOLDER].forEach(function(a) {
    assert.ok(a.inputSchema.every(function(f) { return !/ConnectionInfoId$|^connectionInfoId$/.test(f.name) || !f.required; }), a.name + ': a connection id is never required (jobs removes it)');
    assert.ok(a.inputSchema.every(function(f) { return !/password|secret/i.test(f.name); }));
  });
  assert.deepStrictEqual(DB.inputSchema.filter(function(f) { return f.system; }).map(function(f) { return f.name; }), ['dbType', 'connection', 'targetConnection']);
  assert.deepStrictEqual(FOLDER.inputSchema.filter(function(f) { return f.system; }).map(function(f) { return f.name; }), ['targetConnection']);
});

test('where a backup goes: <folder>/<server>/<parts…>/<file>, nothing from a name adding a folder', function() {
  assert.equal(backups.keyFor('backups', ['ip-172-31-24-174', 'postgres', 'taskie'], 'taskie.dump'), 'backups/ip-172-31-24-174/postgres/taskie/taskie.dump');
  assert.equal(backups.keyFor('backups/prod/', ['my host', 'mysql', 'a/b'], 'f.sql.gz'), 'backups/prod/my-host/mysql/a-b/f.sql.gz');
});

test('the databases / folders a job names: each once; blank folders is the whole data folder', function() {
  assert.deepStrictEqual(backups.databasesOf({ databases: ['xeplr_bi', ' xeplr_bi_jobs ', 'xeplr_bi'] }), ['xeplr_bi', 'xeplr_bi_jobs']);
  assert.deepStrictEqual(backups.databasesOf({ database: 'taskie' }), ['taskie']);
  assert.deepStrictEqual(backups.foldersOf('uploads/, imports\nuploads'), ['uploads', 'imports']);
  assert.deepStrictEqual(backups.foldersOf(''), ['.']);
  assert.deepStrictEqual(backups.foldersOf(undefined), ['.']);
});

test('several databases in turn; one failing does not stop the others, and the run fails naming it', function() {
  return withFakeSteps(async function(calls) {
    var input = { dbType: 'postgres', connection: {}, databases: ['xeplr_bi', 'broken', 'xeplr_bi_jobs'], targetConnection: { bucket: 'b', prefix: 'backups' } };
    await assert.rejects(DB.execute({ input: input, system: {} }), function(err) {
      assert.match(err.message, /^1 of 3 not backed up — broken: The dump: pg_dump: database "broken" does not exist$/);
      assert.deepStrictEqual(err.details.backedUp.map(function(b) { return b.database; }), ['xeplr_bi', 'xeplr_bi_jobs']);
      return true;
    });
    assert.deepStrictEqual(calls.map(function(c) { return c.split(':')[0]; }), ['db-dump', 's3-upload', 'db-dump', 'db-dump', 's3-upload']);
    assert.match(calls[1], new RegExp('^s3-upload:backups/[^/]+/postgres/xeplr_bi/xeplr_bi\\.dump$'));
  }, 'broken');
});

test('folders: each archived inside the app\'s data folder, uploaded under <server>/<app>/folders/<folder>/', function() {
  return withFakeSteps(async function(calls) {
    var out = await FOLDER.execute({ input: { folders: 'uploads, imports', exclude: '*.log', targetConnection: { bucket: 'b', prefix: 'backups' } }, system: {} });
    assert.deepStrictEqual(out.backedUp.map(function(b) { return b.folder; }), ['uploads', 'imports']);
    assert.match(calls[1], new RegExp('^s3-upload:backups/[^/]+/xeplr-backups-test/folders/uploads/a\\.tar\\.gz$'));
    await assert.rejects(FOLDER.execute({ input: { folders: 'uploads, gone', targetConnection: { bucket: 'b' } }, system: {} }), /^Error: 1 of 2 not backed up — gone: The archive: "gone" is not a folder that exists\.$/);
  }, 'gone');
});

test('the run exactly as jobs hands it over: ids swapped for logins and removed, and it still runs', async function() {
  var made = await actions.resolveConnections({ connectionInfoId: 'pg', targetConnectionInfoId: 's3', databases: ['taskie'] }, async function(id) {
    return id === 'pg' ? { dbType: 'postgres', connection: { host: 'h', user: 'u', password: 'p' } } : { bucket: 'b', region: 'ap-south-1', prefix: 'backups' };
  });
  assert.equal(made.connectionInfoId, undefined, 'jobs removes the id');
  var real = actions.runAction;
  await withFakeSteps(async function() {
    var result = await real(DB, made);
    assert.equal(result.status, 'success', JSON.stringify(result.error));
    var folder = await real(FOLDER, { targetConnection: made.targetConnection, folders: 'uploads' });
    assert.equal(folder.status, 'success', JSON.stringify(folder.error));
  });
  var none = await real(DB, { databases: ['taskie'] });
  assert.match(none.error.message, /Choose the database server/);
});

test('the dropdowns for registerJobsUI, relative to the jobs apiBase', function() {
  assert.deepStrictEqual(backups.optionSources('/monitor/connections/'), {
    backupServers: { url: '/monitor/connections/servers', label: 'name' },
    backupDatabases: { url: '/monitor/connections/databases', label: 'name' },
    backupBuckets: { url: '/monitor/connections/buckets', label: 'name' }
  });
});
