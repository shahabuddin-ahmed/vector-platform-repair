# Vector platform repair

A repaired credit system: a Node.js command line over one SQLite file. It reads one JSON command on standard input and
prints one JSON result. The command contract, the `credits` output field and `fixtures/legacy.sqlite` are preserved.
The original code is kept in `test/fixtures/baseline/` so the tests can run against it.

Diagnosis, the decisions and the limits are in [docs/decision-note.md](docs/decision-note.md). Every claim here has
output behind it in [docs/evidence/](docs/evidence/) and [docs/investigation/](docs/investigation/).

AI conversations behind this work:

- Claude Code (implementation): https://claude.ai/code/cshk_01LMao9bP4Bu22WLEP1ZDKNn2oDYWWFKDUDREyze8Ypx26
- Claude Code, complete session export (the shared link omits the parts lost to context compaction): [docs/ai-conversation/claude-code-full-session.html](docs/ai-conversation/claude-code-full-session.html), a saved page; download it to view it
- Codex (independent review): https://chatgpt.com/s/cx_6b10ee162ae88191bfed930e2a1ed6df
- Codex (independent review): https://chatgpt.com/s/cx_6b10ef2b961c8191b447805b8f696064

## Quick start

Needs Node.js 24 or later. There is no build step, no install and no runtime dependency. From the repository folder:

```bash
node -v      # v24 or later
npm test     # smoke test, then 284 tests, about 75 seconds
```

The credit lifecycle on a temporary database (100 credits, reserve 70, settle 30):

```bash
DB=$(mktemp -d)/demo.sqlite
echo '{"op":"init","tenant_id":"a","account_id":"wallet","credits":100}' | node src/cli.mjs "$DB"
echo '{"op":"reserve","tenant_id":"a","account_id":"wallet","request_id":"r1","idempotency_key":"k1","amount":70}' | node src/cli.mjs "$DB"
echo '{"op":"settle","tenant_id":"a","account_id":"wallet","request_id":"r1","idempotency_key":"s1","actual_usage":30}' | node src/cli.mjs "$DB"
echo '{"op":"balance","tenant_id":"a","account_id":"wallet"}' | node src/cli.mjs "$DB"
```

```text
{"ok":true,"credits":100}
{"ok":true,"request_id":"r1","credits":30}
{"ok":true,"credits":70}
{"ok":true,"credits":70,"available":70,"reserved":0,"spent":30}
```

[docs/manual-verification.md](docs/manual-verification.md) goes on from here with copy-paste commands and the output to
expect for idempotency and invalid input, tenant isolation, concurrency, rollback, lost responses and the legacy
database. It uses temporary databases, leaves `fixtures/legacy.sqlite` untouched, and shows the original code failing
the same checks.

### Commands

| Command | Needs | Answer |
|---|---|---|
| `init` | `tenant_id`, `account_id`, `credits` (whole number, at least 1) | `{ok, credits}`. Repeating the same grant answers the current balance; another grant is `CONFLICT` |
| `balance` | `tenant_id`, `account_id` | `{ok, credits, available, reserved, spent}`, or `NOT_FOUND`. Read only: changes no data and never upgrades the database |
| `reserve` | scope, `request_id`, `idempotency_key`, `amount` (at least 1) | `{ok, request_id, credits}`, or `INSUFFICIENT` |
| `settle` | scope, `request_id`, `actual_usage` (0 up to the reserved amount); `idempotency_key` optional | `{ok, credits}` |

Request IDs and keys belong to one tenant and account. A repeat of a command returns the stored answer and charges
nothing; the same key or request ID with other data is `CONFLICT`. IDs and keys are non-empty text; amounts are whole
numbers (`10.0` and `1e1` count, `10.5` and `10.0000000000000001` do not).

| Outcome | `code` | Exit |
|---|---|---|
| Success | none | 0 |
| Nothing to do | `NOT_FOUND`, `INSUFFICIENT`, `UNKNOWN_OPERATION` | 0 |
| Rejected | `INVALID_INPUT`, `CONFLICT`, `UNVERIFIABLE` | 2 |
| Database busy for 10 s, upgrade refused, newer database | `BUSY`, `MIGRATION_REFUSED`, `SCHEMA_UNSUPPORTED` | 2 |
| Other failure | `ERROR` with `detail` | 2 |
| Unreadable JSON, no database path, file cannot be opened | `INVALID_INPUT` or `ERROR` | 1 |
| Committed, then the response was lost (fault control below) | none | 86 |

A rejected command changes nothing, not even the database version. Fault controls for tests: `ASSESSMENT_DELAY_MS` (pause
before the update in `reserve` and `settle`); `ASSESSMENT_FAIL_AT=after-account-update` (the command fails with `ERROR`,
exit 2, and everything is undone); `ASSESSMENT_FAIL_AT=after-result-before-response` (the command commits, then exits 86
without answering; retrying must not repeat the effect).

## Test

```bash
npm test                   # smoke test, then 284 tests, about 75 seconds, no install needed
npm run test-unit          # only the input-rule tests (*.unit.test.ts), no database
npm run test-integ         # only the tests that run the command line (*.integ.test.ts)
npm ci                     # only for the next two; downloads from the npm registry
npm run lint               # tsc --noEmit
npm run format:check       # Prettier: 4 spaces, double quotes, 120 columns
VECTOR_CLI=$PWD/test/fixtures/baseline/cli.mjs node --test --test-concurrency=1 "src/**/*.test.ts"   # the original: 161 fail
```

Tests start the command line as separate processes on temporary databases, so they check what a caller sees. They sit
beside the code in `test/` folders: `*.unit.test.ts` (input rules, 94 tests) and `*.integ.test.ts` (190). On the original,
the 94 unit tests pass because they never start the command line, and 29 of the 190 integration tests pass. Latest results:
[docs/evidence/write-fence.txt](docs/evidence/write-fence.txt) (earlier runs: `review-fixes.txt`,
`step7-final-verification.txt`).

## Upgrading an existing database

The first accepted changing command (`init`, `reserve` or `settle`) upgrades an old database in place, inside its own
transaction. `balance` and rejected commands never do. The upgrade stores each account's grant, scopes keys and request
IDs to tenant and account, adds foreign keys and `CHECK` rules, and installs triggers that stop the old command line
from writing. It is one-way.

1. Stop every old process. Do not run the old command line against an upgraded file: it can no longer write, but its
   reads can be wrong.
2. With nothing writing, back up: `sqlite3 live.sqlite "VACUUM INTO 'backup.sqlite'"`, or copy the file together with
   any `-journal` or `-wal` file. Check `PRAGMA integrity_check` on the backup.
3. Rehearse on a copy. Record `balance` for each account.
4. Run the first changing command on the real file, for example an `init` that repeats an existing grant.
5. Check `PRAGMA user_version` is `2`, `PRAGMA foreign_key_check` is empty, and balances match step 3.

**Rollback:** stop the program and restore the backup. Writes made after the upgrade are lost.

**A database the upgrade refuses** answers every write with `MIGRATION_REFUSED` and a `detail` naming the rule, changes
nothing and still answers `balance`. This stops writes for all tenants in that file until the data is fixed on a copy.
It happens for a balance that is negative, fractional, text or above 9007199254740991, a total above that,
`reserved` or `spent` that does not match the reservations, a result that is not JSON or names no reservation, an
unknown column, index or trigger, a failed integrity check, an ID that is empty or not text, or another table, view or
trigger that depends on the credit tables. A file damaged by the reported incidents, for example a wallet changed by a
failed write with no reservation, is refused for every tenant until it is fixed on a copy. The check for other tables,
views and triggers is by text: a view or trigger whose SQL merely mentions `accounts`, `reservations` or `results` is
refused even if it is unrelated (a plain table is not). These queries (run with `sqlite3` on a copy) find the common
ones; each should return nothing:

```sql
SELECT tenant, account FROM accounts WHERE typeof(tenant) <> 'text' OR typeof(account) <> 'text' OR tenant = '' OR account = '';
SELECT request_id, tenant, account FROM reservations WHERE typeof(request_id) <> 'text' OR typeof(tenant) <> 'text' OR typeof(account) <> 'text' OR request_id = '' OR tenant = '' OR account = '';
SELECT type, name FROM sqlite_schema WHERE name NOT IN ('accounts','reservations','results') AND tbl_name NOT IN ('accounts','reservations','results') AND (lower(sql) LIKE '%accounts%' OR lower(sql) LIKE '%reservations%' OR lower(sql) LIKE '%results%');
SELECT a.tenant, a.account, a.reserved, (SELECT total(amount) FROM reservations r WHERE r.tenant = a.tenant AND r.account = a.account AND r.state = 'reserved') AS open_reservations FROM accounts a WHERE a.reserved <> open_reservations;
SELECT a.tenant, a.account, a.spent, (SELECT total(amount) FROM reservations r WHERE r.tenant = a.tenant AND r.account = a.account AND r.state = 'settled') AS settled FROM accounts a WHERE a.spent > settled;
SELECT o.op_key, o.result_json FROM results o WHERE NOT json_valid(o.result_json) OR NOT EXISTS (SELECT 1 FROM reservations r WHERE r.request_id = CASE WHEN json_type(o.result_json, '$.request_id') IN ('integer', 'real') THEN CAST(CAST(json_extract(o.result_json, '$.request_id') AS REAL) AS TEXT) ELSE json_extract(o.result_json, '$.request_id') END);
```

The original stores a number sent as an ID (`tenant_id`, `account_id` or `request_id`) as text such as `5.0`; settle it
with the string `"5.0"`. A number in a stored result is read the same way, so the number 5 and the text `"5"` name
different reservations. Repeating such an old reserve, with its old key or a new one, answers `UNVERIFIABLE` and
charges nothing: the stored result says `5`, not `"5.0"`, so it cannot be matched to the command. Settling still works.

With all nine fences installed, an insert, update or delete of `accounts`, `reservations` or `results` from a
connection without the writer function fails with `no such function: credit_writer_v2`. To repair a copy by hand, drop
the nine triggers whose names end in `_fence` first; the current writer's next accepted `init`, `reserve` or `settle`
puts back any that are missing. The fence covers row writes only: `ALTER TABLE` and
`DROP TABLE` are not fenced, and it guards against an older build by mistake, not a person on purpose.

A database upgraded by the build of the earlier submission has only the two update fences. The current writer adds
the other fences on its next accepted `init`, `reserve` or `settle`. The version stays `2`, so the earlier writer still
runs on the file. The reader-release fixture gate and the separate writer rollback evidence are in
[docs/next-round/deployment-boundary.md](docs/next-round/deployment-boundary.md).

## Code

`src/cli.mjs` starts `src/app.ts`. A command goes controller, service, repo, model, as in the author's Express boilerplate
(`develop` branch); `constant/` and `infra/` sit beside them.

```text
src/app.ts             runs one command; the one handler that turns an exception into output and an exit status
src/controller/        checks the input before the database is opened, then calls one service action
src/service/           rules, one transaction, and what the caller sees (built field by field)
src/repo/              one SQL statement per method; transaction.ts commits or rolls back
src/model/             the shape of a row of each table: account, reservation, result
src/constant/          command, error, exit, database and env (fault controls) constants
src/exception/         CommandException and its subclasses, each with a code and an exit status
src/infra/             connection, write-fence function, upgrade (migrator.ts, migrations/), fault controls
```

Where it differs from the boilerplate, and why:

| Boilerplate | Here | Why |
|---|---|---|
| Express router, `web/` folders, HTTP status | One controller switches on `op`; exceptions in `src/exception/` carry an exit status | A command line has no routes |
| Joi `validateRequest`, `sendResponse`; unknown fields rejected | Hand-written checks in the controller; `app.ts` prints; unknown fields ignored | Joi is a runtime dependency; the original ignored extra fields |
| Sequelize models, `async` layers | Row interfaces in `src/model/`, tables defined by migration SQL, SQL in the repo, synchronous layers | See below |
| `enum`, constructor parameter properties, extensionless imports | `as const` objects with a type of the same name, explicit fields, `.ts` imports | Node runs the files by removing types, so it cannot run those |
| Repo and service interfaces, `newXRepo()` factories | Plain classes | One implementation each, and the tests run the real command line |
| Migrations with `up` and `down`, run by a `db:migrate` command | One `up`, run inside the first accepted command, one-way | The contract has no deploy step; rollback restores the backup |
| Config module, logger, ESLint, Jest, yarn | Constants, standard output for the result, `tsc` and Prettier, `node:test`, npm | Three development-only dependencies and none at run time |
| Internal `id` plus public UUID | Tenant, account and request IDs as the caller sends them | The contract defines them |

**Why not Sequelize.** Its SQLite driver needs the native `sqlite3` package, so `node test/smoke.mjs` would fail until
`npm ci` had run, and its API has no documented way to define the SQL function the write fence calls (without the fence an old process
can still corrupt an upgraded file). The boilerplate's own rule keeps writes that must be safe under concurrency as SQL in
the repo, which is what `reserveFunds` and `settleFunds` are. Sequelize's `BEGIN IMMEDIATE` support was checked in its source
and would work; the blockers are the driver and the fence.

## Tooling and limits

- TypeScript runs through Node's type stripping, so there is no build step. Tested on Node 24.20.0 only; 24.0 to 24.2
  print an experimental warning on standard error. `typescript`, `@types/node` and `prettier` are development-only,
  locked in `package-lock.json` (npm ships with Node).
- The original `src/cli.mjs` was repaired first in JavaScript (steps 1 and 2 in the history), then ported, so each change
  is visible on its own.
- The overlap tests rely on a 1000 ms delay against a process start gap of roughly 10 ms, so they are timing-based,
  though not flaky in the recorded runs. The lock-timeout test waits the real 10.5 s.
- No test covers power loss, other operating systems or network filesystems. Throughput is untested.
- One writer at a time per database file. Tenant IDs are trusted input, not authentication.
