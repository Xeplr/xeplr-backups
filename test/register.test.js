// What a host wires: both actions on its jobs, the router refusing to start
// without the host's permission check, the migrations where the host runs
// them — named so they never collide with an app's own.
var test = require('node:test');
var assert = require('node:assert');
var fs = require('fs');
var backups = require('..');

test('register: both actions on the host\'s jobs', function() {
  var got = [];
  assert.deepStrictEqual(backups.register({ registerAction: function(a) { got.push(a.name); } }), ['backup-database', 'backup-folder']);
  assert.deepStrictEqual(got, ['backup-database', 'backup-folder']);
  assert.throws(function() { backups.register(null); }, /pass the host's @xeplr\/jobs/);
});

test('router: every route checks a permission the host enforces', function() {
  assert.throws(function() { backups.router({}); }, /pass \{ requireApi \}/);
  var asked = [];
  backups.router({ requireApi: function(name) { asked.push(name); return function(req, res, next) { next(); }; } });
  assert.deepStrictEqual(Array.from(new Set(asked)).sort(), Object.values(backups.API).sort());
});

test('migrations: prefixed with backups_, the table IF NOT EXISTS; the auth rows insert-if-absent, naming every API', function() {
  var files = fs.readdirSync(backups.migrationsDir).concat(fs.readdirSync(backups.authMigrationsDir));
  assert.ok(files.length && files.every(function(f) { return /^backups_\d{4}_/.test(f); }), files.join());
  var table = fs.readFileSync(backups.migrationsDir + '/backups_0001_connections.sql', 'utf8');
  assert.match(table, /CREATE TABLE IF NOT EXISTS "backup_connections"/);
  var access = fs.readFileSync(backups.authMigrationsDir + '/backups_0001_access.sql', 'utf8');
  Object.values(backups.API).forEach(function(name) { assert.ok(access.indexOf("('" + name + "'") >= 0, name); });
  assert.equal((access.match(/INSERT INTO/g) || []).length, (access.match(/NOT EXISTS/g) || []).length, 'every insert is insert-if-absent');
});
