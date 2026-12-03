// What the backup connections' router serves, by group — for the app that mounts it.
//
// The app mounts `router()` and this list together (@xeplr/base-apis 3.3:
// `routes: { '/api/monitor/connections': { router: backups.router(cfg), catalog: backups.catalog } }`),
// and base-apis registers each route with the app's auth, with the app's prefix
// in front. Auth adds the rows it lacks, mapped to Super Admin only; the app
// grants these groups to its roles (its migrations-auth/, or the Access Matrix).
//
// The groups are the ones migrations-auth/backups_0001_access.sql gives its
// label rows (lib/router.js API): each route sits in the group of the name it
// checks with requireApi, and carries that name as `label` (auth 1.11: its
// path row copies that label row's role grants, not the whole group's).
//
// Every route lib/router.js serves is here, and nothing else:
// test/catalog.test.js lists the real router and fails when they differ.
//
//   backups:view    list connections, the dropdowns, test a sign-in
//   backups:manage  add, edit, remove a connection
module.exports = {
  source: '@xeplr/backups',
  groups: ['backups:view', 'backups:manage'],
  routes: [
    { method: 'GET',    path: '/',          group: 'backups:view', label: 'List backup connections' },
    { method: 'GET',    path: '/servers',   group: 'backups:view', label: 'List backup connections' },
    { method: 'GET',    path: '/buckets',   group: 'backups:view', label: 'List backup connections' },
    { method: 'GET',    path: '/databases', group: 'backups:view', label: 'List backup connections' },
    { method: 'POST',   path: '/:id/test',  group: 'backups:view', label: 'Test a backup connection' },
    { method: 'POST',   path: '/',          group: 'backups:manage', label: 'Save a backup connection' },
    { method: 'PATCH',  path: '/:id',       group: 'backups:manage', label: 'Save a backup connection' },
    { method: 'DELETE', path: '/:id',       group: 'backups:manage', label: 'Remove a backup connection' }
  ],
  menus: [
    { name: 'Backup connections', group: 'backups:view' }
  ]
};
