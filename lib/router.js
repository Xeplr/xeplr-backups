// THE BACKUP CONNECTIONS' ROUTES — mounted where the host says (xeplr-monitor:
// /api/monitor/connections), behind the host's sign-in. A password or secret
// key goes in and never comes back out.
//
//   GET    /                 every connection (never its secret) — ConnectionsPage
//   POST   /                 { name, kind, details, secret } — add one
//   PATCH  /:id              the same; a blank secret keeps the stored one
//   DELETE /:id              remove it, unless a job still uses it (409, naming the jobs)
//   POST   /:id/test         can it sign in? { ok, message }
//   GET    /servers          the database servers, for a job's "Database server"
//   GET    /databases        ?connectionInfoId= — the databases on it, for "Databases"
//   GET    /buckets          the S3 buckets and Drive folders, for "Upload to"
//
// Each route checks its permission with the host's requireApi (the names are
// API below, inserted by migrations-auth/backups_0001_access.sql).
var express = require('express');
var connections = require('./connections');

var API = {
  list: 'List backup connections',
  save: 'Save a backup connection',
  remove: 'Remove a backup connection',
  test: 'Test a backup connection'
};

function who(req) { return (req.user && (req.user.email || req.user.id)) || 'unknown'; }
function ipOf(req) { return req.ip || (req.socket && req.socket.remoteAddress) || null; }

function answer(fn) {
  return function(req, res, next) {
    Promise.resolve().then(function() { return fn(req, res); }).then(function(out) {
      if (!res.headersSent) res.json(out === undefined ? { ok: true } : out);
    }).catch(function(err) { if (!res.headersSent) next(err); });
  };
}

/**
 * @param {{ requireApi: (name: string) => Function, jobsUsing: (id: string) => Promise<string[]>,
 *           audit?: (entry: { email, ip, action, name, ok, error? }) => any }} opts
 */
function router(opts) {
  if (!opts || typeof opts.requireApi !== 'function') throw new Error('@xeplr/backups router: pass { requireApi } — each route checks its permission');
  var requireApi = opts.requireApi;
  var audit = opts.audit || function() {};
  var r = express.Router();

  // A change, in the host's audit log whether it worked or not — by the connection's name, never its secret.
  function change(action, fn) {
    return answer(async function(req) {
      var name = (req.body && req.body.name) || req.params.id || null;
      try {
        var out = await fn(req);
        await audit({ email: who(req), ip: ipOf(req), action: action, name: (out && out.connection && out.connection.name) || name, ok: true });
        return out;
      } catch (err) {
        await audit({ email: who(req), ip: ipOf(req), action: action, name: name, ok: false, error: err.message });
        throw err;
      }
    });
  }

  function options(kinds) {
    return answer(async function() {
      var rows = (await connections.all()).filter(function(row) { return kinds.indexOf(row.kind) >= 0; });
      return { dataArray: rows.map(function(row) { return { id: row.id, name: row.name, kind: row.kind }; }) };
    });
  }

  r.get('/', requireApi(API.list), answer(async function() {
    return { dataArray: (await connections.all()).map(connections.shown) };
  }));
  r.get('/servers', requireApi(API.list), options(connections.DATABASE_KINDS));
  r.get('/buckets', requireApi(API.list), options(connections.TARGET_KINDS));
  r.get('/databases', requireApi(API.list), answer(async function(req) {
    var id = req.query.connectionInfoId;
    if (!id) return { dataArray: [] };
    // connectionId on each: @xeplr/ui-jobs also filters a dependent list in the
    // browser by it, and drops rows without it — an empty list, no error.
    return { dataArray: (await connections.databasesOn(id)).map(function(n) { return { id: n, name: n, connectionId: id }; }) };
  }));

  r.post('/', requireApi(API.save), change('connection-add', async function(req) { return { connection: await connections.add(req.body, who(req)) }; }));
  r.patch('/:id', requireApi(API.save), change('connection-edit', async function(req) { return { connection: await connections.edit(req.params.id, req.body) }; }));
  r.delete('/:id', requireApi(API.remove), change('connection-remove', async function(req) {
    var row = await connections.get(req.params.id);
    var using = opts.jobsUsing ? await opts.jobsUsing(row.id) : [];
    if (using.length) { var e = new Error(row.name + ' is used by ' + using.join(', ') + ' — change or delete ' + (using.length === 1 ? 'that job' : 'those jobs') + ' first'); e.status = 409; throw e; }
    await connections.remove(row.id);
    return { ok: true, connection: { name: row.name } };
  }));
  r.post('/:id/test', requireApi(API.test), answer(function(req) { return connections.test(req.params.id); }));
  return r;
}

module.exports = { router: router, API: API };
