// backup-folder — folders of THIS APP'S OWN data folder (<XEPLR_DATA_DIR>/
// <app>/<company>/…: uploads, imports, DuckDB files), each in turn:
// folder-archive (@xeplr/actions: tar, no shell, the folder's backups/ and
// tmp/ never in it) into its backups/, s3-upload to
// <folder>/<server>/<app>/folders/<folder>/<file> (or drive-upload into a Drive
// folder as <server>_<app>_folders_<folder>_<file>), the local archive deleted.
//
// An app backs up only its own files: the folders are checked by @xeplr/db's
// dataDir like every file step's, so a path outside, ../ or a link pointing
// out is refused. A server's other folders are each app's to back up, by
// mounting this package itself.
var actions = require('@xeplr/actions');
var { getApplicationId } = require('@xeplr/db');
var { failed, sendAway, eachInTurn, whereTo } = require('./upload');
var { OPTIONS } = require('./database');

var MAX_FOLDERS = 20;

/** The folders a job names: comma separated or one per line, each once; blank or "." is all of it. */
function foldersOf(text) {
  var list = (Array.isArray(text) ? text : String(text === undefined || text === null ? '' : text).split(/[\n,]/))
    .map(function(f) { return String(f).trim().replace(/\/+$/, '') || (String(f).trim() ? '.' : ''); })
    .filter(function(f, i, all) { return f && all.indexOf(f) === i; });
  return list.length ? list : ['.'];
}

async function backupOne(input, folder, system) {
  var started = Date.now();
  var made = await actions.runAction(actions.builtins.folderArchive, { folder: folder, exclude: input.exclude }, { system: system });
  if (made.status !== 'success') throw failed('The archive', made);
  var file = made.output;
  var app = getApplicationId ? getApplicationId() : null;
  var sent = await sendAway(file, input.targetConnection, [app || 'app', 'folders', file.folder === '.' ? 'all' : file.folder], system);
  return Object.assign({ folder: file.folder, fileName: file.fileName, bytes: file.bytes, sha256: file.sha256 }, sent, { warning: file.warning, durationMs: Date.now() - started });
}

module.exports = {
  foldersOf: foldersOf,
  action: {
    name: 'backup-folder',
    description: 'Back up folders of this app\'s own data folder to S3 or Google Drive: each archived (.tar.gz), uploaded, and the local archive deleted.',
    inputSchema: [
      { name: 'folders', label: 'Folders', type: 'string', order: 1,
        description: 'Folders in this app\'s data folder, comma separated — e.g. uploads, imports. Blank for all of it.' },
      { name: 'exclude', label: 'Leave out', type: 'string', order: 2,
        description: 'Names or patterns to skip, comma separated — e.g. node_modules, *.log.' },
      // NOT `required`: see backup-database.
      { name: 'targetConnectionInfoId', label: 'Upload to', type: 'string', order: 3, optionsFrom: OPTIONS.buckets,
        description: 'A saved S3 bucket or Google Drive folder (Backup connections).' },
      { name: 'targetConnection', type: 'object', hidden: true, system: true }
    ],
    example: { bucket: 'xeplr-db-backups', backedUp: [{ folder: 'uploads', fileName: 'uploads-2026-11-14T02-00-00.tar.gz', bytes: 104857600, key: 'backups/ip-172-31-24-174/xeplr-bi/folders/uploads/uploads-2026-11-14T02-00-00.tar.gz', warning: null }], failed: [] },
    execute: async function(ctx) {
      var input = ctx.input;
      var system = ctx.system || {};
      if (!input.targetConnection) throw new Error('Choose where to upload to');
      var names = foldersOf(input.folders);
      if (names.length > MAX_FOLDERS) throw new Error('At most ' + MAX_FOLDERS + ' folders in one job');
      return eachInTurn(names, function(name) { return backupOne(input, name, system); }, 'folder', whereTo(input.targetConnection));
    }
  }
};
