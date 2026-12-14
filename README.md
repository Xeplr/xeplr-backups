# @xeplr/backups

Database and folder backups to S3 or a Google Drive shared drive, for any xeplr app that runs [`@xeplr/jobs`](https://www.npmjs.com/package/@xeplr/jobs). Each backup is a **job** on the app's Jobs page (`@xeplr/ui-jobs`), on its own schedule, with Run now and the run history the Jobs page already has:

| action | backs up |
|---|---|
| `backup-database` | Databases on a saved Postgres or MySQL server, one app's together. Each in turn: `pg_dump -Fc` / `mysqldump` → S3 or Drive → the local file deleted. |
| `backup-folder` | Folders of **the app's own data folder** (`<XEPLR_DATA_DIR>/<app>/<company>/…`). Each in turn: `.tar.gz` → S3 or Drive → the local archive deleted. |

One item failing does not stop the others; the run fails, naming each that did. The dumping, archiving and uploading are `@xeplr/actions`' built-ins (`db-dump`, `folder-archive`, `s3-upload`, `drive-upload`): programs run with argument lists, never a shell; the password only in the dump program's environment.

## The scope rule: an app backs up only its own files

`backup-folder` reads only inside the app's own data folder — checked by `@xeplr/db`'s `dataDir` like every file step's: a path outside it, `../`, or a link pointing out is refused. The folder's own `backups/` and `tmp/` are never archived. So mounting this package in an app can never copy anything else on the server: each app that has files to keep mounts it itself.

## The logins

A **database connection is a server login** (Postgres or MySQL: host, port, user, password); a job picks which databases on it, from a list read live from that server. An **S3 connection** is a bucket, its region, a folder (`backups` or inside it) and an access key. A **Google Drive connection** is a folder in a shared drive (its link or id) and a service account's key file. A job's **Upload to** lists both kinds.

They are saved on the **Backup connections** page (`ConnectionsPage` from `@xeplr/ui-monitor`, served by this package's router) in the app's own database (`backup_connections`), the secret encrypted with the app's `ENCRYPTION_KEY` (`@xeplr/utils`). A secret is never sent back to a browser and never in a job: a job holds the connection's id, and `resolveConnection` fills in the login only for the run, after the run's record is written. A connection a job still uses cannot be removed.

## The S3 key: write only

```json
{
  "Version": "2012-10-17",
  "Statement": [{
    "Effect": "Allow",
    "Action": ["s3:PutObject", "s3:AbortMultipartUpload"],
    "Resource": "arn:aws:s3:::<bucket>/backups/*",
    "Condition": { "IpAddress": { "aws:SourceIp": "<server IP>/32" }, "Bool": { "aws:SecureTransport": "true" } }
  }]
}
```

Nothing to list, read or delete. Old backups go by the bucket's lifecycle rule; Object Lock keeps each one for its first days even from an admin (uploads carry the SHA-256 checksum Object Lock needs).

Where each goes:

```
<folder>/<server>/<engine>/<database>/<database>-<UTC time>.dump | .sql.gz
<folder>/<server>/<app>/folders/<folder>/<folder>-<UTC time>.tar.gz
```

## Google Drive: a shared drive, a service account

A Drive folder is flat, so the path above becomes the file's name: `<server>_<engine>_<database>_<file>`, `<server>_<app>_folders_<folder>_<file>`.

**Only a folder in a shared drive (Google Workspace) works.** A service account has no storage of its own, so a folder in someone's My Drive refuses its files — Test says so before any backup runs. A personal Gmail account has no shared drives.

Setting it up:

1. Google Cloud → APIs & Services → Library → **Google Drive API** → Enable.
2. IAM & Admin → Service accounts → create one (no roles) → Keys → Add key → **JSON**. The file downloads once.
3. In Drive, open the shared drive → Manage members → add the service account's address (`…@….iam.gserviceaccount.com`) as **Content manager**.
4. On the Backup connections page: Kind **Google Drive**, the folder's link, the key file. **Test** signs in and opens the folder, and says if it is in My Drive, not visible to the account, or read-only.

**Old backups stay until someone deletes them.** Drive has no lifecycle rule like S3's, and the account can add files and nothing more is asked of it, so nothing here removes old files. Watch the shared drive's storage.

## Mounting it in an app

Peers: `@xeplr/actions` (`^2.17.1` — the version with `db-dump`, `s3-upload`, `folder-archive` and `drive-upload`), `@xeplr/db`, `express`. For S3 uploads also `@aws-sdk/client-s3` and `@aws-sdk/lib-storage` (`^3`); Drive needs nothing more. On the server: `pg_dump` (at least the Postgres server's version) and `mysqldump` for MySQL, and `tar`.

```sh
npm i @xeplr/backups @xeplr/jobs @aws-sdk/client-s3 @aws-sdk/lib-storage
```

**1. The table**, in the app's own database, once at boot (already-applied files are skipped; the name `backups_0001_…` never collides with the app's own):

```js
var backups = require('@xeplr/backups')
await require('@xeplr/db').sqlMigrator.up({ db: process.env.DB_API, dir: backups.migrationsDir, connectionName: 'api' })
```

**2. The permissions**, in the auth database: add `backups.authMigrationsDir` and `@xeplr/jobs`' `migrations-auth` to `XEPLR_AUTH_MIGRATIONS` (comma separated):

```
XEPLR_AUTH_MIGRATIONS=./migrations-auth,./node_modules/@xeplr/jobs/migrations-auth,./node_modules/@xeplr/backups/migrations-auth
```

It adds the menu row `Backup connections` and four apis (`List backup connections`, `Test a backup connection`, `Save a backup connection`, `Remove a backup connection`), granted to Super Admin, CompanyAdmin and Admin. Insert-if-absent: safe beside rows the app already has.

**3. Jobs**: pass the resolver to `init`, then register the two actions. `XEPLR_DATA_DIR` (absolute) and `DB_JOBS` are required, and `registerApplication()` called at boot, as for any file step.

```js
var jobs = require('@xeplr/jobs')
await jobs.init({ database: process.env.DB_JOBS, connection: …, resolveConnection: backups.resolveConnection })
backups.register(jobs)
jobs.startScheduler()
```

An app whose jobs already resolve other connections chains them: ask `backups.connections.get(id)` first, or send `connectionInfoId`s of its own kind to its own resolver.

**4. The routes**, under `/api`, each checked by the app's own `requireApi`; `audit` is optional:

```js
var { requireApi } = require('@xeplr/base-apis')
app.use('/api/backups/connections', backups.router({ requireApi, audit: (entry) => … }))
app.use('/api', jobs.router({ auth: { list: requireApi('List jobs'), getById: requireApi('Get job'), save: requireApi('Save job'), delete: requireApi('Delete job') } }))
```

**5. The pages** (`@xeplr/ui-monitor`, `@xeplr/ui-jobs`):

```jsx
import { ConnectionsPage, createMonitorApi } from '@xeplr/ui-monitor'
import { registerJobsUI } from '@xeplr/ui-jobs'
import { authFetch } from '@xeplr/ui-account'

const api = createMonitorApi({ fetch: authFetch, base: '/api/backups' })   // ConnectionsPage calls <base>/connections
const jobsUI = registerJobsUI({
  apiBase: '/api',
  optionSources: {                                       // = backups.optionSources('/backups/connections')
    backupServers:   { url: '/backups/connections/servers',   label: 'name' },
    backupDatabases: { url: '/backups/connections/databases', label: 'name' },
    backupBuckets:   { url: '/backups/connections/buckets',   label: 'name' }
  }
})

<Route path="/backups/connections" element={<ConnectionsPage api={api} />} />
{jobsUI.routes}
```

Side-rail items by key: `Jobs` (`@xeplr/jobs`' menu row) and `Backup connections` (this package's).

`backups.optionSources(base)` returns the same three entries for a router mounted at `<jobs apiBase><base>`; the browser needs them as data, so a UI copies them (they never change).

## Exports

| export | |
|---|---|
| `register(jobs)` | Both actions on the app's `@xeplr/jobs` (after `init`). |
| `resolveConnection(id, { field })` | For `jobs.init`: a connection id → its login, for the run; only of the kind the field asks for (`targetConnectionInfoId`: S3 or Drive; otherwise a database server). |
| `router({ requireApi, audit? })` | The Backup connections routes (below). |
| `optionSources(base)` | `registerJobsUI`'s option sources for the actions' dropdowns. |
| `migrationsDir`, `authMigrationsDir` | The table, and the permissions. |
| `actions` | `{ backupDatabase, backupFolder }`, the action modules. |
| `connections` | The saved logins: `all`, `get`, `add`, `edit`, `remove`, `resolve`, `databasesOn`, `test`, `testDrive`, `checked`, `shown`, `TARGET_KINDS`. |
| `catalog` | What `router()` serves, by group — mount the two together (see [Every route is registered](#every-route-is-registered)). |
| `API` | The four api names the router checks. |
| `databasesOf`, `foldersOf`, `keyFor`, `driveNameFor` | What a job names, and where a backup goes (S3 key, Drive file name). |

## Routes (`router()`)

| route | |
|---|---|
| `GET /` | `{ dataArray }` — every connection, never its secret (`hasSecret`; S3: `accessKeyHint`; Drive: `serviceAccount`, the key's address). |
| `POST /` | `{ name, kind, details, secret }` — add one. `kind`: `postgres`, `mysql`, `s3`, `drive` (`details: { folder }`, `secret: { key }` = the key file's text). |
| `PATCH /:id` | The same; a blank secret keeps the stored one; the kind never changes. |
| `DELETE /:id` | Remove it — `409`, naming the jobs, while a job uses it. |
| `POST /:id/test` | `{ ok, message }` — a database server: connects and counts its databases. S3: the key can only write, so the first backup is the test. Drive: signs in and opens the folder (shared drive, may add files). |
| `GET /servers`, `/buckets` | The option lists for the jobs' dropdowns (`/buckets`: S3 buckets and Drive folders). |
| `GET /databases?connectionInfoId=` | That server's databases (its own system ones left out), each row with `connectionId` — `@xeplr/ui-jobs` filters a dependent list by it. |

### Every route is registered

`backups.catalog` lists every route `router()` serves, with its group. Mount the two together with `@xeplr/base-apis` 3.3 and each route is registered with **your** auth at startup, with your prefix in front (`/api/monitor/connections/:id/test`), mapped to Super Admin only:

```js
createApp(port, 'my-app', { routes: { '/api/monitor/connections': { router: backups.router({ requireApi }), catalog: backups.catalog } } })
```

Nothing to copy and no path rows to write: the same package under two prefixes gets the right rows in each. The groups are the ones `authMigrationsDir` gives its label rows, so the roles it grants (Super Admin, CompanyAdmin, Admin) cover the paths too.

| group | routes |
|---|---|
| `backups:view` | `GET /`, `/servers`, `/buckets`, `/databases`; `POST /:id/test` |
| `backups:manage` | `POST /`, `PATCH /:id`, `DELETE /:id` |

Each route also carries `label`, the label row that guards it today (`List backup connections`, `Test a backup connection`, `Save a backup connection`, `Remove a backup connection`): with `@xeplr/auth` 1.11 its path row copies exactly that row's role grants, not the whole group's.

Menu: `Backup connections` (`backups:view`). `test/catalog.test.js` lists the real router and fails when a route is missing from the catalog, or the catalog names one that does not exist.

## Rules, and why

| rule | why |
|---|---|
| A connection id input is **never `required`**; what jobs fills in (`connection`, `dbType`, `targetConnection`) is **declared**, hidden. | Jobs swaps each `*ConnectionInfoId` for its login and removes the id before the action's inputs are checked; a required id failed every run, and an undeclared login was stripped before `execute` saw it. |
| The local file is deleted whether the upload worked or not. | A failing bucket must not fill the disk; the next run makes a new one. |
| `folder-archive` never reads outside the app's data folder, nor its `backups/` and `tmp/`. | An embedded backup copies only its own app's files; a backup must not hold the backups before it. |

## Tests

`npm test` — the logins as typed (server logins, a bucket the key may only write to, secrets never shown), both actions run exactly as jobs hands them over (ids swapped and removed), several items with one failing, where each backup goes, the forms, the migrations' names and insert-if-absent rows, that the installed `@xeplr/actions` has the steps they run, and (`test/catalog.test.js`, via devDependency `@xeplr/auth`'s `catalogCheck`) that `catalog` is exactly the routes the real router serves, each with a declared group.

## License

MIT
