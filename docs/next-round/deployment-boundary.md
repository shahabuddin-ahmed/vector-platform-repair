# The deployment boundary: what a rollback must show before traffic returns

This answers the open point from the review of the recovery report: what evidence I would require from an installed
rollback before allowing traffic again, including tenant-scoped reads and whether the old build can create a ledger
record.

Before returning traffic, identify the installed release, verify the row-write fences and refused writes, probe
tenant-scoped reads for the operations the release will serve, and compare the ledger with the pre-rollback
snapshot. Verify routing before the canary. The local gate exercises those ledger checks on a synthetic fixture.

| Verdict        | Exit | Fixture evidence                                                          |
| -------------- | ---- | ------------------------------------------------------------------------- |
| `PASS`         | 0    | Checks 2 through 5 pass, including balance and the tested reserve replays |
| `BALANCE ONLY` | 3    | Checks 2, 3, 4a and 5 pass. The reserve replay probes fail                |
| `FAIL`         | 1    | Another evidence check fails                                              |
| `NOT RUN`      | 2    | Required setup or a required database read failed                         |

For the original build the verdict is **`BALANCE ONLY`: it cannot write, and its balance reads are correct, but its
reserve retry returns another tenant's stored result.**

Run it with `bash docs/next-round/rollback-gate.sh [path to the release's cli.mjs]`. Output:
[rollback-gate.txt](rollback-gate.txt).

## 1. What changed since the recovery report

The review noted that the write gate was tested for updates only. I tested inserts and deletes, and found a gap.

The first upgrade fenced only updates of `accounts` and `reservations`. A program without the fence function could
still:

-   insert a reservation with no change to the account, so `reserved` no longer matched the open reservations;
-   insert a stored result, which the current build then replayed as a genuine answer (`credits: 999`, without
    `legacy_unverified`);
-   delete stored results or reservations.

The original build's `init` of a new tenant failed because its `INSERT` no longer matched the column count
(`table accounts has 7 columns but 5 values were supplied`). An older release that names its columns would get past
that error. The original build's fresh reserve and settle already hit the update fences.

**Fix:** a new migration,
[20261211000001-fence-inserts-and-deletes.ts](../../src/infra/migrations/20261211000001-fence-inserts-and-deletes.ts),
puts a fence trigger on insert, update and delete of all three tables, nine in all. It runs inside every write
transaction of the current writer and adds any missing fences, so a dropped fence comes back on the current writer's
next accepted `init`, `reserve` or `settle`. The earlier migration is unchanged. Tests:
[migration.integ.test.ts](../../src/infra/test/migration.integ.test.ts), "refuses an insert or a delete of any credit
table", "a database upgraded by the build that fenced only updates" and "a fully fenced database".

**The schema version stays 2, on purpose.** The fix adds triggers and changes no table, and the build of the earlier
submission defines the same fence function, so it passes all nine fences. Raising the version would make that build
refuse every command on the file, `balance` included: a rollback to it would become an outage, for no safety gain. A
change that only adds must not lock out the release before it. Run on a fenced file, the earlier build reserved,
answered the retry with the same result and no second charge, settled and read the balance correctly
([write-fence.txt](../evidence/write-fence.txt)).

## 2. The gate

| #   | Check                                   | Evidence required                                                                                                                                                            | Original build              |
| --- | --------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------- |
| 1   | Which release is running                | The version every instance reports, matched to the release record. Here: the file's hash and the Node version                                                                | Recorded                    |
| 2   | The database fences every row write     | Version 2 and exactly nine canonical trigger definitions. Each table has one `BEFORE` trigger for insert, update and delete that calls the fence function                    | PASS                        |
| 3   | No ledger record created, changed, gone | Fresh `init`, `reserve` and `settle` exit nonzero with JSON `ok: false`. The nine raw row-write probes fail with the fence error. Version, triggers and dump are identical   | PASS: 9 of 9 refused        |
| 4a  | Balance reads scoped to tenant          | Both `balance` probes exit 0 and match the known balances for tenants A and B                                                                                                | PASS                        |
| 4b  | Stored-result reads scoped to tenant    | Both `reserve` retries use the same request ID and key across tenants. Each exits 0 and matches its known fixture reply                                                      | **FAIL**: B gets A's answer |
| 5   | Ledger whole and equal to the snapshot  | Balances add up to the grant, reserved equals open reservations, keys and integrity hold, open reservations unchanged; version, triggers and full dump equal to the snapshot | PASS                        |
| 6   | Canary                                  | Synthetic tenants first, then a small share of traffic; stop on a fence error, a cross-tenant mismatch or the alert                                                          | Not run                     |

The fixture setup checks the expected exit statuses and responses. The lost reply exits 86 with no output, and a
read-only query verifies its stored result before any retry. The expected balances are A `42/71/0` and B `52/41/4`
in available, reserved and spent order. The reserve replays return 42 credits for A and 56 for B.

Check 4b reuses the request ID and key across tenants. The original lookup uses the key alone, so the shared key
exposes it returning A's result to B.

For `BALANCE ONLY`, require the router configuration and a probe showing that `reserve` and `settle` reach the
repaired writer. `PASS` additionally covers the tested reserve replays. Fresh writes still go to the repaired writer.

**The gate is for a release that must not write the ledger.** The earlier repaired build is a writer, so it fails
check 3 on purpose (its verdict is `FAIL`). A rollback to it is judged by its own evidence instead: it writes correctly
on a fenced file ([write-fence.txt](../evidence/write-fence.txt)), and checks 2 and 5 still apply to the database.

## 3. Whether the old build can create a ledger record

The tested commands created no ledger record. The schema version, triggers and dump were identical after the write
probes.

| Attempt                                                          | Answer                                                                                        |
| ---------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| Original build: `init` of a new tenant                           | Refused, exit 2, on the column count before the fence was reached                             |
| Original build: `init` of an existing tenant, same grant         | `ok:true` with the current balance, exit 0, nothing written: a repeat, as the contract allows |
| Original build: `reserve` with a new request and key             | Refused by the fence, exit 2                                                                  |
| Original build: `settle`                                         | Refused by the fence, exit 2                                                                  |
| Raw insert, update and delete on each of the three tables (nine) | Each refused by the fence: `no such function: credit_writer_v2`                               |

## 4. What this still does not show

-   **An installed release.** The gate ran the original code from the repository, not a release installed by a deploy
    pipeline on every instance. The gate is written to take the installed release's path, but it was not run that way.
-   **The router.** Sending `reserve` and `settle` to the repaired writer is design; nothing here routes traffic.
-   **The fence covers row writes only, and is not access control.** It stops insert, update and delete of the three
    tables. `ALTER TABLE` and `DROP TABLE` are not row writes, and any program can define a function named
    `credit_writer_v2`. It stops an older build by mistake, not a person on purpose; that needs file and database
    permissions.
-   **A restored backup from the earlier build** has only the two update fences until the current writer's first
    accepted `init`, `reserve` or `settle`. Verify all nine on the restored file before any traffic.
-   **Rules across tables are checked by the gate, not kept by the database.** "Reserved equals open reservations" is
    checked at the upgrade and in gate check 5, not by a constraint. The reconciler's sweep should check it too.
-   **Concurrency.** The gate runs one command at a time.

**Production hardening, not built here**

-   The fixture gate trusts its tools. Run it in a pinned CI image with known versions of `node`, `sqlite3` and
    `shasum`, and require the release identity and evidence queries to succeed before promotion.
-   Run the two read-only checks below on the restored database. Compare the version and canonical trigger definitions
    with the expected nine, then require zero ledger violations and `ok` integrity. Compare the open reservations and
    full dump with the pre-rollback snapshot. They mirror gate checks 2 and 5, which ran only on the fixture database;
    they were not run on a real restored file.
-   The gate compares canonical trigger spelling with spaces and line breaks collapsed. Standardize that spelling in
    production evidence.

```bash
# Check 2. Expect user_version 2 and the nine canonical fence definitions.
sqlite3 -readonly "$DB" 'PRAGMA user_version;' \
  "SELECT name, tbl_name, sql FROM sqlite_schema WHERE type = 'trigger' ORDER BY name;"

# Check 5. Expect zero violations and integrity ok. Compare open reservations with the snapshot.
sqlite3 -readonly -header -column "$DB" "
  SELECT
    (SELECT count(*) FROM accounts WHERE available + reserved + spent <> granted) AS grant_broken,
    (SELECT count(*) FROM accounts a WHERE a.reserved <> (
      SELECT total(amount) FROM reservations r
      WHERE r.tenant = a.tenant AND r.account = a.account AND r.state = 'reserved'
    )) AS reserved_broken,
    (SELECT count(*) FROM accounts a WHERE a.spent > (
      SELECT total(amount) FROM reservations r
      WHERE r.tenant = a.tenant AND r.account = a.account AND r.state = 'settled'
    )) AS spent_broken,
    (SELECT count(*) FROM pragma_foreign_key_check) AS keys_broken,
    (SELECT count(*) FROM reservations WHERE state = 'reserved') AS open_reservations,
    (SELECT total(amount) FROM reservations WHERE state = 'reserved') AS open_amount;
  PRAGMA integrity_check;"
```
