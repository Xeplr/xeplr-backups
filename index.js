// @xeplr/backups — database and folder backups to S3 or a Google Drive shared
// drive, for any xeplr app that runs @xeplr/jobs. Each is a JOB on the app's
// Jobs page (@xeplr/ui-jobs):
//
//   backup-database   databases on a saved Postgres / MySQL server, one app's
//                     together: pg_dump / mysqldump → S3 or Drive → the local file gone
//   backup-folder     folders of the app's OWN data folder (XEPLR_DATA_DIR/<app>/…)
//                     → .tar.gz → S3 or Drive → the local archive gone
//
// The logins (a server's, a bucket's) are saved on the Backup connections page
// (@xeplr/ui-monitor's ConnectionsPage, this package's router), encrypted with
// the app's ENCRYPTION_KEY; a job holds their ids, and the login is filled in
// only for the run (resolveConnection, given to jobs.init).
//
// The host:
//   - runs migrationsDir in its own database, and authMigrationsDir in its auth
//     database (XEPLR_AUTH_MIGRATIONS);
//   - passes resolveConnection to jobs.init, then calls register(jobs);
//   - mounts router({ requireApi }) under /api, with catalog beside it (base-apis 3.3);
//   - gives registerJobsUI optionSources(<where the router is, from the jobs apiBase>).
var path = require('path');
var connections = require('./lib/connections');
var database = require('./lib/database');
var folders = require('./lib/folders');
var upload = require('./lib/upload');
var routes = require('./lib/router');

var _jobs = null;

/** A job's connection id → the login, for that run only; only of the kind its field asks for. */
async function resolveConnection(id, at) {
  var row = await connections.get(id);
  if (at && at.field === 'targetConnectionInfoId') {
    if (connections.TARGET_KINDS.indexOf(row.kind) < 0) throw new Error('"Upload to" must be an S3 bucket or a Google Drive folder; ' + row.name + ' is ' + row.kind);
    return connections.resolve(id);
  }
  if (connections.DATABASE_KINDS.indexOf(row.kind) < 0) throw new Error('"Database server" must be a Postgres or MySQL connection; ' + row.name + ' is ' + (row.kind === 'drive' ? 'a Google Drive folder' : 'S3'));
  // A server login: each database is the action's own input, not the login's.
  return connections.resolve(id);
}

/** Both actions, registered on the host's @xeplr/jobs (after its init). */
function register(jobs) {
  if (!jobs || typeof jobs.registerAction !== 'function') throw new Error('@xeplr/backups register: pass the host\'s @xeplr/jobs');
  _jobs = jobs;
  jobs.registerAction(database.action);
  jobs.registerAction(folders.action);
  return [database.action.name, folders.action.name];
}

/** The jobs still naming a connection — a connection in use is not removed. */
async function jobsUsing(id) {
  if (!_jobs) return [];
  var Job = _jobs.boundModels().Job;
  var rows = await Job.query().select('name')
    .whereRaw('("inputs"::jsonb ->> \'connectionInfoId\') = ? OR ("inputs"::jsonb ->> \'targetConnectionInfoId\') = ?', [id, id]);
  return rows.map(function(r) { return r.name; });
}

/** The router, its permission check the host's; jobsUsing filled in. */
function router(opts) {
  return routes.router(Object.assign({ jobsUsing: jobsUsing }, opts));
}

/**
 * registerJobsUI's optionSources for the actions' dropdowns. `base`: where
 * router() is mounted, relative to the jobs apiBase — '/monitor/connections'
 * when the router is at /api/monitor/connections and apiBase is '/api'.
 */
function optionSources(base) {
  var b = String(base || '').replace(/\/+$/, '');
  var out = {};
  out[database.OPTIONS.servers] = { url: b + '/servers', label: 'name' };
  out[database.OPTIONS.databases] = { url: b + '/databases', label: 'name' };
  out[database.OPTIONS.buckets] = { url: b + '/buckets', label: 'name' };
  return out;
}

module.exports = {
  register: register,
  resolveConnection: resolveConnection,
  router: router,
  optionSources: optionSources,
  jobsUsing: jobsUsing,
  actions: { backupDatabase: database.action, backupFolder: folders.action },
  connections: connections,
  catalog: require('./lib/catalog'),
  API: routes.API,
  OPTIONS: database.OPTIONS,
  databasesOf: database.databasesOf,
  foldersOf: folders.foldersOf,
  keyFor: upload.keyFor,
  driveNameFor: upload.driveNameFor,
  migrationsDir: path.join(__dirname, 'migrations'),
  authMigrationsDir: path.join(__dirname, 'migrations-auth')
};
