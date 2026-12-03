# Manual verification

Copy-paste checks for the main requirements, each with the output to expect. Every command uses a temporary database;
`fixtures/legacy.sqlite` is only read, and its hash is checked at the end. About ten minutes, no install needed
(Node.js 24 or later, bash or zsh, run from the repository folder). The automated tests in `src/**/test/` cover far more;
this is what a reviewer can see by hand.

## 0. Setup

```bash
export CLI=$PWD/src/cli.mjs
W=$(mktemp -d)
NL=$'\n'
run() { out=$(printf '%s' "$2" | node "$CLI" "$W/$1.sqlite"); s=$?; printf '%s  (exit %s)\n' "${out:+$out$NL}" "$s"; }
```

`run <name> '<json>'` sends one command to the database `$W/<name>.sqlite` and prints the result and the exit status
(in one write, so two commands running together do not mix their lines).
Sections 1 and 3 to 7 each use their own database. Section 2 does not: it continues in the database of section 1,
so run section 1 first.

## 1. Credit lifecycle

The assignment's example: 100 credits, reserve 70, settle 30.

```bash
run life '{"op":"init","tenant_id":"a","account_id":"wallet","credits":100}'
run life '{"op":"reserve","tenant_id":"a","account_id":"wallet","request_id":"r1","idempotency_key":"k1","amount":70}'
run life '{"op":"balance","tenant_id":"a","account_id":"wallet"}'
run life '{"op":"settle","tenant_id":"a","account_id":"wallet","request_id":"r1","idempotency_key":"s1","actual_usage":30}'
run life '{"op":"balance","tenant_id":"a","account_id":"wallet"}'
```

```text
{"ok":true,"credits":100}
  (exit 0)
{"ok":true,"request_id":"r1","credits":30}
  (exit 0)
{"ok":true,"credits":30,"available":30,"reserved":70,"spent":0}
  (exit 0)
{"ok":true,"credits":70}
  (exit 0)
{"ok":true,"credits":70,"available":70,"reserved":0,"spent":30}
  (exit 0)
```

The 40 credits not used are returned: `available + reserved + spent` is 100 at every step. `credits` is the available
balance. `balance` only reads: it changes no data and never upgrades a database (section 7 checks this on the legacy file).

## 2. Idempotency and invalid input

**Run section 1 first.** This section continues in its database (`life`), where reservation `r1` is settled at 30 and
70 credits are available. Without it the commands below fail with `NOT_FOUND`.

```bash
# Repeats: the stored answer comes back and nothing is charged. The key order of the JSON does not matter.
run life '{"op":"reserve","tenant_id":"a","account_id":"wallet","request_id":"r1","idempotency_key":"k1","amount":70}'
run life '{"amount":70,"idempotency_key":"k1","request_id":"r1","account_id":"wallet","tenant_id":"a","op":"reserve"}'
run life '{"op":"reserve","tenant_id":"a","account_id":"wallet","request_id":"r1","idempotency_key":"k-new","amount":70}'
run life '{"op":"settle","tenant_id":"a","account_id":"wallet","request_id":"r1","idempotency_key":"s-new","actual_usage":30}'
run life '{"op":"init","tenant_id":"a","account_id":"wallet","credits":100}'
# Changed data under a used key or request ID is refused
run life '{"op":"reserve","tenant_id":"a","account_id":"wallet","request_id":"r1","idempotency_key":"k1","amount":10}'
run life '{"op":"reserve","tenant_id":"a","account_id":"wallet","request_id":"r1","idempotency_key":"k-other","amount":10}'
run life '{"op":"settle","tenant_id":"a","account_id":"wallet","request_id":"r1","idempotency_key":"s-bad","actual_usage":20}'
run life '{"op":"init","tenant_id":"a","account_id":"wallet","credits":500}'
# Invalid input, too little credit, an unknown reservation
run life '{"op":"reserve","tenant_id":"a","account_id":"wallet","request_id":"r9","idempotency_key":"k9","amount":10.5}'
run life '{"op":"reserve","tenant_id":"a","account_id":"wallet","request_id":"r9","idempotency_key":"k9","amount":71}'
run life '{"op":"settle","tenant_id":"a","account_id":"wallet","request_id":"nope","idempotency_key":"s9","actual_usage":1}'
run life '{"op":"balance","tenant_id":"a","account_id":"wallet"}'
```

```text
{"ok":true,"request_id":"r1","credits":30}
  (exit 0)
{"ok":true,"request_id":"r1","credits":30}
  (exit 0)
{"ok":true,"request_id":"r1","credits":30}
  (exit 0)
{"ok":true,"credits":70}
  (exit 0)
{"ok":true,"credits":70}
  (exit 0)
{"ok":false,"code":"CONFLICT","detail":"The idempotency key was already used for a different command"}
  (exit 2)
{"ok":false,"code":"CONFLICT","detail":"The request ID already holds a reservation of a different amount"}
  (exit 2)
{"ok":false,"code":"CONFLICT","detail":"The reservation was already settled with different usage"}
  (exit 2)
{"ok":false,"code":"CONFLICT","detail":"The account already exists with a different grant"}
  (exit 2)
{"ok":false,"code":"INVALID_INPUT","detail":"amount must be a safe integer of at least 1"}
  (exit 2)
{"ok":false,"code":"INSUFFICIENT"}
  (exit 0)
{"ok":false,"code":"NOT_FOUND"}
  (exit 0)
{"ok":true,"credits":70,"available":70,"reserved":0,"spent":30}
  (exit 0)
```

The settlement was repeated with a new key and charged once. Nothing above changed the balance: still 70, 0, 30.

## 3. Tenant and account isolation

The same request ID and key in three scopes. In the original, the second reserve returned the first tenant's result and
charged nothing (section 8).

```bash
run iso '{"op":"init","tenant_id":"a","account_id":"wallet","credits":100}'
run iso '{"op":"init","tenant_id":"b","account_id":"wallet","credits":50}'
run iso '{"op":"init","tenant_id":"a","account_id":"other","credits":20}'
run iso '{"op":"reserve","tenant_id":"a","account_id":"wallet","request_id":"r1","idempotency_key":"k1","amount":10}'
run iso '{"op":"reserve","tenant_id":"b","account_id":"wallet","request_id":"r1","idempotency_key":"k1","amount":20}'
run iso '{"op":"reserve","tenant_id":"a","account_id":"other","request_id":"r1","idempotency_key":"k1","amount":5}'
run iso '{"op":"balance","tenant_id":"a","account_id":"wallet"}'
run iso '{"op":"balance","tenant_id":"b","account_id":"wallet"}'
run iso '{"op":"balance","tenant_id":"a","account_id":"other"}'
run iso '{"op":"settle","tenant_id":"b","account_id":"wallet","request_id":"r1","idempotency_key":"s1","actual_usage":20}'
run iso '{"op":"balance","tenant_id":"a","account_id":"wallet"}'
```

```text
{"ok":true,"credits":100}
  (exit 0)
{"ok":true,"credits":50}
  (exit 0)
{"ok":true,"credits":20}
  (exit 0)
{"ok":true,"request_id":"r1","credits":90}
  (exit 0)
{"ok":true,"request_id":"r1","credits":30}
  (exit 0)
{"ok":true,"request_id":"r1","credits":15}
  (exit 0)
{"ok":true,"credits":90,"available":90,"reserved":10,"spent":0}
  (exit 0)
{"ok":true,"credits":30,"available":30,"reserved":20,"spent":0}
  (exit 0)
{"ok":true,"credits":15,"available":15,"reserved":5,"spent":0}
  (exit 0)
{"ok":true,"credits":30}
  (exit 0)
{"ok":true,"credits":90,"available":90,"reserved":10,"spent":0}
  (exit 0)
```

Each scope charged its own account, and settling tenant `b`'s `r1` left tenant `a`'s `r1` reserved.

## 4. Concurrency

Two separate processes each reserve 70 of 100. `ASSESSMENT_DELAY_MS` holds each one for a second after it has read the
balance, so both are certain to be in flight together.

```bash
run conc '{"op":"init","tenant_id":"a","account_id":"wallet","credits":100}'
export ASSESSMENT_DELAY_MS=1000
( run conc '{"op":"reserve","tenant_id":"a","account_id":"wallet","request_id":"r1","idempotency_key":"k1","amount":70}' &
  run conc '{"op":"reserve","tenant_id":"a","account_id":"wallet","request_id":"r2","idempotency_key":"k2","amount":70}' &
  wait )
unset ASSESSMENT_DELAY_MS
run conc '{"op":"balance","tenant_id":"a","account_id":"wallet"}'
```

```text
{"ok":true,"credits":100}
  (exit 0)
{"ok":true,"request_id":"r1","credits":30}
  (exit 0)
{"ok":false,"code":"INSUFFICIENT"}
  (exit 0)
{"ok":true,"credits":30,"available":30,"reserved":70,"spent":0}
  (exit 0)
```

Exactly one reserve succeeds. Which one (`r1` or `r2`) varies between runs, and so does the order of the two lines.
In the original, both succeed and the balance is `-40` (section 8).

## 5. Rollback on failure

`ASSESSMENT_FAIL_AT=after-account-update` makes the command fail after it has changed the account and before the
reservation is written.

```bash
run rb '{"op":"init","tenant_id":"a","account_id":"wallet","credits":100}'
ASSESSMENT_FAIL_AT=after-account-update run rb '{"op":"reserve","tenant_id":"a","account_id":"wallet","request_id":"r1","idempotency_key":"k1","amount":70}'
run rb '{"op":"balance","tenant_id":"a","account_id":"wallet"}'
run rb '{"op":"reserve","tenant_id":"a","account_id":"wallet","request_id":"r1","idempotency_key":"k1","amount":70}'
ASSESSMENT_FAIL_AT=after-account-update run rb '{"op":"settle","tenant_id":"a","account_id":"wallet","request_id":"r1","idempotency_key":"s1","actual_usage":30}'
run rb '{"op":"balance","tenant_id":"a","account_id":"wallet"}'
```

```text
{"ok":true,"credits":100}
  (exit 0)
{"ok":false,"code":"ERROR","detail":"INJECTED_FAILURE:after-account-update"}
  (exit 2)
{"ok":true,"credits":100,"available":100,"reserved":0,"spent":0}
  (exit 0)
{"ok":true,"request_id":"r1","credits":30}
  (exit 0)
{"ok":false,"code":"ERROR","detail":"INJECTED_FAILURE:after-account-update"}
  (exit 2)
{"ok":true,"credits":30,"available":30,"reserved":70,"spent":0}
  (exit 0)
```

The failed reserve left 100/0/0 and the failed settle left 30/70/0: nothing was half done, and the retried reserve
worked. In the original, the failed reserve leaves 30/70/0 with no reservation behind it (section 8).

## 6. Lost response

`ASSESSMENT_FAIL_AT=after-result-before-response` commits the command, then exits with status 86 without printing.
Retrying the same command must give the answer and not repeat the effect.

```bash
run lost '{"op":"init","tenant_id":"a","account_id":"wallet","credits":100}'
ASSESSMENT_FAIL_AT=after-result-before-response run lost '{"op":"reserve","tenant_id":"a","account_id":"wallet","request_id":"r1","idempotency_key":"k1","amount":70}'
run lost '{"op":"balance","tenant_id":"a","account_id":"wallet"}'
run lost '{"op":"reserve","tenant_id":"a","account_id":"wallet","request_id":"r1","idempotency_key":"k1","amount":70}'
run lost '{"op":"balance","tenant_id":"a","account_id":"wallet"}'
ASSESSMENT_FAIL_AT=after-result-before-response run lost '{"op":"settle","tenant_id":"a","account_id":"wallet","request_id":"r1","idempotency_key":"s1","actual_usage":30}'
run lost '{"op":"settle","tenant_id":"a","account_id":"wallet","request_id":"r1","idempotency_key":"s1","actual_usage":30}'
run lost '{"op":"balance","tenant_id":"a","account_id":"wallet"}'
```

```text
{"ok":true,"credits":100}
  (exit 0)
  (exit 86)
{"ok":true,"credits":30,"available":30,"reserved":70,"spent":0}
  (exit 0)
{"ok":true,"request_id":"r1","credits":30}
  (exit 0)
{"ok":true,"credits":30,"available":30,"reserved":70,"spent":0}
  (exit 0)
  (exit 86)
{"ok":true,"credits":70}
  (exit 0)
{"ok":true,"credits":70,"available":70,"reserved":0,"spent":30}
  (exit 0)
```

Each lost command printed nothing and exited 86, yet its effect was committed (reserved 70, then spent 30). The retries
returned the answers the lost responses would have carried and charged nothing more.

## 7. Legacy database

`fixtures/legacy.sqlite` holds `legacy-a` (60 available, 40 reserved by `legacy-job`) and `legacy-b` (100), plus the old
result stored under the key `legacy-reserve-key`. It is copied first; the original stays as it is.

```bash
cp fixtures/legacy.sqlite "$W/legacy.sqlite"
shasum -a 256 fixtures/legacy.sqlite
q() { node -e 'const d=new (require("node:sqlite").DatabaseSync)(process.argv[1]);for(const r of d.prepare(process.argv[2]).all())console.log(JSON.stringify(r))' "$W/legacy.sqlite" "$1"; }
q "SELECT * FROM results"
q "PRAGMA user_version"
run legacy '{"op":"balance","tenant_id":"legacy-a","account_id":"wallet"}'
run legacy '{"op":"balance","tenant_id":"legacy-b","account_id":"wallet"}'
q "PRAGMA user_version"
shasum -a 256 < "$W/legacy.sqlite"
```

```text
c98d74ceae6f1bb8b57766090fc92e3092b1090ba1fe2e0ca7531d7ee8b73dbc  fixtures/legacy.sqlite
{"op_key":"legacy-reserve-key","result_json":"{\"ok\":true,\"request_id\":\"legacy-job\",\"credits\":60}"}
{"user_version":1}
{"ok":true,"credits":60,"available":60,"reserved":40,"spent":0}
  (exit 0)
{"ok":true,"credits":100,"available":100,"reserved":0,"spent":0}
  (exit 0)
{"user_version":1}
c98d74ceae6f1bb8b57766090fc92e3092b1090ba1fe2e0ca7531d7ee8b73dbc  -
```

Old balances and the `credits` field read as before. `balance` does not modify the data or upgrade the file: it is still
version 1 and the copy still has the same hash as the fixture. Now repeat the old reserve, which is the first command that changes data, and read both balances straight after
the upgrade, before anything else changes them:

```bash
run legacy '{"op":"reserve","tenant_id":"legacy-a","account_id":"wallet","request_id":"legacy-job","idempotency_key":"legacy-reserve-key","amount":40}'
q "PRAGMA user_version"
q "SELECT tenant, account, op_key, request_id, payload IS NULL AS from_old_cli, result_json FROM results"
run legacy '{"op":"balance","tenant_id":"legacy-a","account_id":"wallet"}'
run legacy '{"op":"balance","tenant_id":"legacy-b","account_id":"wallet"}'
run legacy '{"op":"reserve","tenant_id":"legacy-a","account_id":"wallet","request_id":"legacy-job","idempotency_key":"legacy-reserve-key","amount":41}'
run legacy '{"op":"reserve","tenant_id":"legacy-b","account_id":"wallet","request_id":"legacy-job","idempotency_key":"legacy-reserve-key","amount":30}'
run legacy '{"op":"settle","tenant_id":"legacy-a","account_id":"wallet","request_id":"legacy-job","idempotency_key":"legacy-settle","actual_usage":25}'
run legacy '{"op":"balance","tenant_id":"legacy-a","account_id":"wallet"}'
run legacy '{"op":"balance","tenant_id":"legacy-b","account_id":"wallet"}'
q "PRAGMA foreign_key_check"
```

```text
{"ok":true,"request_id":"legacy-job","credits":60,"legacy_unverified":true}
  (exit 0)
{"user_version":2}
{"tenant":"legacy-a","account":"wallet","op_key":"legacy-reserve-key","request_id":"legacy-job","from_old_cli":1,"result_json":"{\"ok\":true,\"request_id\":\"legacy-job\",\"credits\":60}"}
{"ok":true,"credits":60,"available":60,"reserved":40,"spent":0}
  (exit 0)
{"ok":true,"credits":100,"available":100,"reserved":0,"spent":0}
  (exit 0)
{"ok":false,"code":"CONFLICT","detail":"The idempotency key was already used for a different command"}
  (exit 2)
{"ok":true,"request_id":"legacy-job","credits":70}
  (exit 0)
{"ok":true,"credits":75}
  (exit 0)
{"ok":true,"credits":75,"available":75,"reserved":0,"spent":25}
  (exit 0)
{"ok":true,"credits":70,"available":70,"reserved":30,"spent":0}
  (exit 0)
```

- The repeated old reserve was matched to its stored result, charged nothing, and carries `legacy_unverified: true`: the
  old result holds no original request, so only its reservation vouches for it ([decision note](decision-note.md)).
  The stored text itself is unchanged.
- The file is now version 2, the old row is kept and marked as made by the old command line, and no foreign key is
  broken (the last query prints nothing).
- Straight after the upgrade both balances are what they were before it: `legacy-a` 60/40/0 and `legacy-b` 100/0/0.
- The same request ID and key in `legacy-b` is a different scope and made its own reservation (credits 70, not 60).
- Settling the old reservation worked: 75 available, 25 spent.

The upgraded file refuses writes from the original command line, so an old process cannot corrupt it, and the supplied
fixture is untouched:

```bash
echo '{"op":"reserve","tenant_id":"legacy-b","account_id":"wallet","request_id":"x","idempotency_key":"x","amount":1}' | node test/fixtures/baseline/cli.mjs "$W/legacy.sqlite"
shasum -a 256 fixtures/legacy.sqlite
```

```text
{"ok":false,"code":"ERROR","detail":"no such function: credit_writer_v2"}
c98d74ceae6f1bb8b57766090fc92e3092b1090ba1fe2e0ca7531d7ee8b73dbc  fixtures/legacy.sqlite
```

## 8. The same checks on the original

The original code is kept in `test/fixtures/baseline/`. Point `CLI` at it and rerun any section to see the defects the
incident report describes. Four examples, each on its own temporary database:

```bash
CLI=$PWD/test/fixtures/baseline/cli.mjs
run ocon '{"op":"init","tenant_id":"a","account_id":"wallet","credits":100}'
export ASSESSMENT_DELAY_MS=1000
( run ocon '{"op":"reserve","tenant_id":"a","account_id":"wallet","request_id":"r1","idempotency_key":"k1","amount":70}' &
  run ocon '{"op":"reserve","tenant_id":"a","account_id":"wallet","request_id":"r2","idempotency_key":"k2","amount":70}' &
  wait )
unset ASSESSMENT_DELAY_MS
run ocon '{"op":"balance","tenant_id":"a","account_id":"wallet"}'
run orb '{"op":"init","tenant_id":"a","account_id":"wallet","credits":100}'
ASSESSMENT_FAIL_AT=after-account-update run orb '{"op":"reserve","tenant_id":"a","account_id":"wallet","request_id":"r1","idempotency_key":"k1","amount":70}'
run orb '{"op":"balance","tenant_id":"a","account_id":"wallet"}'
run oiso '{"op":"init","tenant_id":"a","account_id":"wallet","credits":100}'
run oiso '{"op":"init","tenant_id":"b","account_id":"wallet","credits":50}'
run oiso '{"op":"reserve","tenant_id":"a","account_id":"wallet","request_id":"r1","idempotency_key":"k1","amount":10}'
run oiso '{"op":"reserve","tenant_id":"b","account_id":"wallet","request_id":"r2","idempotency_key":"k1","amount":20}'
run oiso '{"op":"balance","tenant_id":"b","account_id":"wallet"}'
run ost '{"op":"init","tenant_id":"a","account_id":"wallet","credits":100}'
run ost '{"op":"reserve","tenant_id":"a","account_id":"wallet","request_id":"r1","idempotency_key":"k1","amount":70}'
run ost '{"op":"settle","tenant_id":"a","account_id":"wallet","request_id":"r1","idempotency_key":"s1","actual_usage":30}'
run ost '{"op":"settle","tenant_id":"a","account_id":"wallet","request_id":"r1","idempotency_key":"s2","actual_usage":30}'
run ost '{"op":"balance","tenant_id":"a","account_id":"wallet"}'
CLI=$PWD/src/cli.mjs
```

```text
{"ok":true,"credits":100}
  (exit 0)
{"ok":true,"request_id":"r1","credits":-40}
  (exit 0)
{"ok":true,"request_id":"r2","credits":-40}
  (exit 0)
{"ok":true,"credits":-40,"available":-40,"reserved":140,"spent":0}
  (exit 0)
{"ok":true,"credits":100}
  (exit 0)
{"ok":false,"code":"ERROR","detail":"INJECTED_FAILURE:after-account-update"}
  (exit 2)
{"ok":true,"credits":30,"available":30,"reserved":70,"spent":0}
  (exit 0)
{"ok":true,"credits":100}
  (exit 0)
{"ok":true,"credits":50}
  (exit 0)
{"ok":true,"request_id":"r1","credits":90}
  (exit 0)
{"ok":true,"request_id":"r1","credits":90}
  (exit 0)
{"ok":true,"credits":50,"available":50,"reserved":0,"spent":0}
  (exit 0)
{"ok":true,"credits":100}
  (exit 0)
{"ok":true,"request_id":"r1","credits":30}
  (exit 0)
{"ok":true,"credits":70}
  (exit 0)
{"ok":true,"credits":110}
  (exit 0)
{"ok":true,"credits":110,"available":110,"reserved":-70,"spent":60}
  (exit 0)
```

In order: both reserves of the original succeed and overspend (the two lines can come in either order, and their
`credits` can be 30 and -40 instead of -40 twice; the balance after them is always `-40`); a failed reserve changes the wallet with no
reservation behind it; tenant `b`'s reserve returns tenant `a`'s result (`r1`, 90) and tenant `b` is not charged; a second
settlement with a new key charges again (110 available, `-70` reserved).

## Clean up

```bash
rm -rf "$W"
```
