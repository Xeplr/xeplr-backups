// ONE FILE, SENT AND GONE — what both backups do with what they made: s3-upload
// to its key (or drive-upload into the Drive folder, the same path as its
// name: a Drive folder is flat), then the local file deleted, whether the
// upload worked or not, so a failing bucket never fills the disk.
var fs = require('fs');
var os = require('os');
var actions = require('@xeplr/actions');
var { PREFIX_ROOT } = require('./connections');

function failed(step, result) {
  var e = new Error(step + ': ' + ((result.error && result.error.message) || 'failed'));
  e.details = result.error || null;
  return e;
}

function safe(s) { return String(s).replace(/[^A-Za-z0-9._-]+/g, '-'); }

/** <folder>/<server>/<part>/…/<file> — each part made safe, so nothing from a name can add a folder. */
function keyFor(prefix, parts, fileName) {
  return [String(prefix || PREFIX_ROOT).replace(/\/+$/, '')].concat(parts.map(safe), [fileName]).join('/');
}

function host() { return os.hostname(); }

/** The file's name in a Drive folder: <server>_<part>_…_<file>, each part made safe. */
function driveNameFor(parts, fileName) {
  return parts.map(safe).concat([fileName]).join('_');
}

/**
 * Upload `file` ({ filePath, fileName }) to `target` — an S3 bucket under
 * `parts`, or a Drive folder (`target.kind === 'drive'`) named by them;
 * delete it locally either way.
 */
async function sendAway(file, target, parts, system) {
  try {
    var where = [host()].concat(parts);
    if (target.kind === 'drive') {
      var sent = await actions.runAction(actions.builtins.driveUpload, { connection: target, filePath: file.filePath, name: driveNameFor(where, file.fileName) }, { system: system });
      if (sent.status !== 'success') throw failed('The upload', sent);
      return { name: sent.output.name, fileId: sent.output.id, link: sent.output.webViewLink || null };
    }
    var key = keyFor(target.prefix, where, file.fileName);
    var upload = await actions.runAction(actions.builtins.s3Upload, { connection: target, filePath: file.filePath, key: key }, { system: system });
    if (upload.status !== 'success') throw failed('The upload', upload);
    return { key: upload.output.key, versionId: upload.output.versionId || null };
  } finally {
    fs.rm(file.filePath, { force: true }, function() {});
  }
}

/** Where a run's backups went, for its output: the bucket, or the Drive folder. */
function whereTo(target, extra) {
  var t = target || {};
  return Object.assign(t.kind === 'drive' ? { driveFolder: t.folder } : { bucket: t.bucket }, extra);
}

/**
 * Each of `names` in turn through `one(name)`: one failing does not stop the
 * others; the run fails naming each that did, with what was done in `details`.
 */
async function eachInTurn(names, one, what, extra) {
  var done = [];
  var bad = [];
  for (var i = 0; i < names.length; i++) {
    var o = {};
    o[what] = names[i];
    try { done.push(await one(names[i])); } catch (err) { bad.push(Object.assign(o, { error: err.message })); }
  }
  var out = Object.assign({}, extra, { backedUp: done, failed: bad });
  if (bad.length) {
    var e = new Error(bad.length + ' of ' + names.length + ' not backed up — ' + bad.map(function(b) { return b[what] + ': ' + b.error; }).join('; '));
    e.details = out;
    throw e;
  }
  return out;
}

module.exports = { whereTo: whereTo, failed: failed, keyFor: keyFor, driveNameFor: driveNameFor, sendAway: sendAway, eachInTurn: eachInTurn };
