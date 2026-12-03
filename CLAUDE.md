# @xeplr/backups — map

Two `@xeplr/jobs` actions (`backup-database`: pg_dump/mysqldump → S3; `backup-folder`: the app's own
data folder → .tar.gz → S3), plus the saved, encrypted logins they use (`backup_connections`) and their
router. Used by `xeplr-monitor` (its API). The dump/archive/upload steps themselves are `@xeplr/actions`
builtins — this package only chains them. The Connections page UI is `@xeplr/ui-monitor`'s.

## Where things are
- `index.js` — host wiring: `register(jobs)`, `resolveConnection(id, at)` (given to `jobs.init`), `router(opts)` (adds `jobsUsing`), `optionSources(base)` (for `registerJobsUI`), `jobsUsing(id)`, `migrationsDir`, `authMigrationsDir`
- `lib/connections.js` — `BackupConnection` (a `@xeplr/db` `BaseModel`), `checked()` (validates a typed connection; S3 prefix must be `backups` or inside it), `shown()` (never the secret), `all/get/add/edit/remove`, `resolve()` (decrypts for one run), `databasesOn()` (lists DBs on a server), `test()`
- `lib/database.js` — `backup-database` action (`action.inputSchema`, `execute`), `databasesOf()`, `OPTIONS` (dropdown source names)
- `lib/folders.js` — `backup-folder` action, `foldersOf()`, `MAX_FOLDERS`
- `lib/upload.js` — `sendAway()` (s3-upload then delete local file in `finally`), `keyFor()` (`<prefix>/<hostname>/<parts…>/<file>`), `eachInTurn()` (one failure does not stop the rest), `failed()`
- `lib/router.js` — `router({ requireApi, jobsUsing, audit? })`, `API` (permission names)
- `lib/catalog.js` — every route `lib/router.js` serves with its group (`backups:view|manage`, the label rows' groups) + the menu; exported as `catalog`, registered with the host's auth by base-apis `createApp` routes `{ router, catalog }`
- `migrations/backups_0001_connections.sql` — the table (host's own DB)
- `migrations-auth/backups_0001_access.sql` — `menus` 'Backup connections', `apis` rows (`backups:view` / `backups:manage`), role mappings (Super Admin, CompanyAdmin, Admin)

## Flow
- Job run: `@xeplr/jobs` → `resolveConnection()` swaps `connectionInfoId`/`targetConnectionInfoId` for logins → `database.action.execute()` → `eachInTurn(databasesOf())` → `backupOne()` → `actions.runAction(builtins.dbDump)` → `sendAway()` → `runAction(builtins.s3Upload)` → local file removed.
- Folders: same via `builtins.folderArchive`; the S3 key part is `getApplicationId()`.
- Page: `GET/POST/PATCH/DELETE /`, `POST /:id/test`, `GET /servers|/databases|/buckets` → `lib/connections.js`.

## To change X, edit Y
- A form field on a job → that action's `inputSchema` (`lib/database.js` / `lib/folders.js`)
- Where backups land in S3 → `lib/upload.js → keyFor()` / `sendAway()`
- Connection validation (ports, bucket/region rules) → `lib/connections.js → checked()`
- Which DBs are offered → `databasesOn()` and `SYSTEM_DATABASES`
- New route → `lib/router.js` + its line in `lib/catalog.js` (`test/catalog.test.js` fails otherwise) + a NEW `API` name + a NEW `migrations-auth/backups_000N_*.sql` with its `apis` row and role mappings (same change)
- Table change → NEW `migrations/backups_000N_*.sql`
- Dropdown URLs → `index.js → optionSources()`

## Rules and traps
- `*ConnectionInfoId` inputs must NOT be `required`: jobs removes the id before input checks. The filled-in `dbType`/`connection`/`targetConnection` must stay declared (`hidden`, `system`) or they are stripped.
- Secrets are encrypted with `process.env.ENCRYPTION_KEY` (`@xeplr/utils/isomorphic/crypto`) and only decrypted in `resolve()`; `shown()` must never return `secret`.
- Every migration filename starts `backups_` (shared ledger) and every auth INSERT is insert-if-absent — `test/register.test.js` checks both, and that every `API` name appears in the auth SQL.
- Menu name 'Backup connections' must match the host's drawer key exactly.
- `jobsUsing()` uses Postgres `::jsonb`; a connection used by a job cannot be deleted (409).
- `databasesOn()` passes `timeoutMs` and closes its pool in `finally` — keep any new query stoppable (workspace rule).
- Folder paths are checked by `@xeplr/actions`/`@xeplr/db` dataDir; never widen beyond the app's own data folder.
- Peers `@xeplr/actions`, `@xeplr/db`, `express` come from the HOST.

## Test
- `npm test` (`node --test --test-concurrency=1 test/*.test.js`) — no DB needed; `test/actions.test.js` sets a temp `XEPLR_DATA_DIR` and fakes `actions.runAction`. `connections.test.js` covers `checked()`/`shown()`, `register.test.js` the wiring + migrations, `catalog.test.js` catalog == real router (devDep `@xeplr/auth` `catalogCheck`). No test hits a real DB or S3.
