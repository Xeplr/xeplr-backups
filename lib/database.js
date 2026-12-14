// backup-database — databases on a saved server, one app's together in one
// job, each in turn: db-dump (pg_dump / mysqldump, @xeplr/actions) into the
// app's data folder, s3-upload to <folder>/<server>/<engine>/<database>/<file>
// (or drive-upload into a Drive folder as <server>_<engine>_<database>_<file>),
// the local file deleted. One failing does not stop the others.
var actions = require('@xeplr/actions');
var { failed, sendAway, eachInTurn, whereTo } = require('./upload');

// Kinds of things a job's dropdowns list (ui-jobs optionSources, see index.js).
var OPTIONS = { servers: 'backupServers', databases: 'backupDatabases', buckets: 'backupBuckets' };

/** The databases a job names: its list, or the one a job saved before lists had. Each once. */
function databasesOf(input) {
  var list = Array.isArray(input.databases) ? input.databases : [];
  if (!list.length && input.database) list = [input.database];
  return list.map(function(d) { return String(d).trim(); }).filter(function(d, i, all) { return d && all.indexOf(d) === i; });
}

async function backupOne(input, database, system) {
  var started = Date.now();
  var dump = await actions.runAction(actions.builtins.dbDump, { dbType: input.dbType, connection: input.connection, database: database }, { system: system });
  if (dump.status !== 'success') throw failed('The dump', dump);
  var file = dump.output;
  var sent = await sendAway(file, input.targetConnection, [input.dbType, database], system);
  return Object.assign({ database: database, fileName: file.fileName, bytes: file.bytes, sha256: file.sha256 }, sent, { durationMs: Date.now() - started });
}

module.exports = {
  OPTIONS: OPTIONS,
  databasesOf: databasesOf,
  action: {
    name: 'backup-database',
    description: 'Back up databases to S3 or Google Drive — one app\'s together: dump each (pg_dump / mysqldump), upload it, delete the local copy.',
    inputSchema: [
      // NOT `required`: jobs swaps each *ConnectionInfoId for its login and
      // removes the id before the action's inputs are checked, so a required
      // id fails every run ("Missing required input field"). execute checks
      // the logins arrived instead.
      { name: 'connectionInfoId', label: 'Database server', type: 'string', order: 1, optionsFrom: OPTIONS.servers,
        description: 'A saved database server (Backup connections).' },
      { name: 'databases', label: 'Databases', type: 'array', order: 2, optionsFrom: OPTIONS.databases, dependsOn: 'connectionInfoId',
        description: 'Which databases on that server — one app\'s together. Backed up one after another.' },
      { name: 'database', type: 'string', hidden: true, order: 3,
        description: 'One database: a job saved before Databases was a list.' },
      { name: 'targetConnectionInfoId', label: 'Upload to', type: 'string', order: 4, optionsFrom: OPTIONS.buckets,
        description: 'A saved S3 bucket or Google Drive folder (Backup connections).' },
      // What jobs fills in for the run from the ids above — declared, or the
      // input check strips them before execute sees them. Never saved in a job.
      { name: 'dbType', type: 'string', hidden: true, system: true },
      { name: 'connection', type: 'object', hidden: true, system: true },
      { name: 'targetConnection', type: 'object', hidden: true, system: true }
    ],
    example: { bucket: 'xeplr-db-backups', dbType: 'postgres', backedUp: [{ database: 'taskie', fileName: 'taskie-2026-11-14T02-00-00.dump', bytes: 52428800, key: 'backups/ip-172-31-24-174/postgres/taskie/taskie-2026-11-14T02-00-00.dump' }], failed: [] },
    execute: async function(ctx) {
      var input = ctx.input;
      var system = ctx.system || {};
      if (!input.connection) throw new Error('Choose the database server');
      if (!input.targetConnection) throw new Error('Choose where to upload to');
      var names = databasesOf(input);
      if (!names.length) throw new Error('Choose at least one database');
      return eachInTurn(names, function(name) { return backupOne(input, name, system); }, 'database', whereTo(input.targetConnection, { dbType: input.dbType }));
    }
  }
};
