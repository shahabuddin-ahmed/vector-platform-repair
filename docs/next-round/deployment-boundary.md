# What a rollback must prove before traffic returns

The review asked: what evidence would I need from a rollback before letting traffic back in? In particular, are reads
kept to each tenant, and can the old build create a ledger record?

## Short answer

Before a restored release gets traffic, I need proof of five things:

1. **Which release is running.**
2. **The database blocks every row write** (insert, update, delete) from code that does not have the fence function.
3. **The release cannot create, change or delete a ledger record.**
4. **Every read the release will serve gives each tenant only its own data.**
5. **The ledger adds up and matches the snapshot** taken before the rollback.

Then the routing is checked and a small canary runs. A script, the rollback gate, runs checks 1 to 5 on a test
database and gives one verdict:

| Verdict        | Exit | Meaning                                                                                                                      |
| -------------- | ---- | ---------------------------------------------------------------------------------------------------------------------------- |
| `PASS`         | 0    | Every check passes. The release may serve balance and the tested reserve retries. New writes still go to the repaired writer |
| `BALANCE ONLY` | 3    | Only the retry check (4b) fails. The release may serve balance; `reserve` and `settle` go to the repaired writer             |
| `FAIL`         | 1    | Any other check fails. No traffic: roll forward                                                                              |
| `NOT RUN`      | 2    | Setup or a required database read failed. Nothing was judged                                                                 |

**The original build gets `BALANCE ONLY`.** It cannot write, and its balances are correct, but a retry from tenant B
returns tenant A's stored answer.

Run it with `bash docs/next-round/rollback-gate.sh [path to the release's cli.mjs]`. Output:
[rollback-gate.txt](rollback-gate.txt).

## 1. A gap I found and fixed

At first the fence blocked only updates of `accounts` and `reservations`. When I tested inserts and deletes, code
without the fence function could still:

-   add a reservation without changing the balance;
-   add a fake stored result, which the repaired build then replayed as a real answer (`credits: 999`);
-   delete stored results or reservations.

The original build could not create a record, but not because of the fence: its `init` of a new tenant failed on
the column count (`table accounts has 7 columns but 5 values were supplied`). An older release that names its columns
would not hit that error, so I fenced inserts and deletes too. Its new `reserve` and `settle` were already stopped by
the update fence.

**The fix:** a new migration,
[20261211000001-fence-inserts-and-deletes.ts](../../src/infra/migrations/20261211000001-fence-inserts-and-deletes.ts),
adds a fence on insert, update and delete for all three tables: nine triggers. Every accepted `init`, `reserve` or
`settle` of the current build adds any fence that is missing, so a dropped fence comes back. The first migration is
unchanged. Tests: [migration.integ.test.ts](../../src/infra/test/migration.integ.test.ts).

**The schema version stays 2, on purpose.** The previous repaired build has the same fence function, so the fences do
not block it. Raising the version would make it refuse every command, even `balance`, so rolling back to it would be
an outage. Tested on a fenced file, it reserved, answered a retry without a second charge, settled and read the
balance correctly ([write-fence.txt](../evidence/write-fence.txt)).

## 2. The checks

| #   | Check              | Passes when                                                                                                                                                                        | Original build       |
| --- | ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------- |
| 1   | Release identity   | In production, every instance reports the expected version. Here: the file's hash and the Node version                                                                             | Recorded             |
| 2   | Fences             | Version 2 and exactly the nine expected fence triggers                                                                                                                             | PASS                 |
| 3   | No writes          | New `init`, `reserve` and `settle` are refused (`ok: false`, failing exit). Nine raw writes, one insert, update and delete per table, all hit the fence. The database is unchanged | PASS, 9 of 9         |
| 4a  | Balance per tenant | Balance for A and B exits 0 and matches the known values: A `42/71/0`, B `52/41/4` (available, reserved, spent)                                                                    | PASS                 |
| 4b  | Retry per tenant   | A and B retry with the **same** request ID and key, and each gets its own answer: A 42 credits, B 56                                                                               | **FAIL**: B gets A's |
| 5   | Ledger whole       | Balances add up, reserved equals the open reservations, integrity is `ok`, and the database, version and triggers included, equals the snapshot                                    | PASS                 |
| 6   | Canary             | Test tenants first, then a small share of traffic. Stop on a fence error, a tenant mismatch or the alert                                                                           | Not run              |

-   **The setup is checked too.** Every step must give its expected answer, and the lost reply (exit 86, no output)
    must already be stored before anything else runs.
-   **`BALANCE ONLY` also needs the router checked:** its configuration, and a probe showing that `reserve` and
    `settle` reach only the repaired writer.
-   **Why 4b uses the same IDs for both tenants:** the original looks up a stored result by key only. With different
    keys it would pass even though the bug is there.
-   **The gate is for a release that must not write.** The previous repaired build is a writer, so it gets `FAIL` on
    purpose. It is judged by its own evidence: it writes correctly on a fenced file, and checks 2 and 5 still apply.

## 3. Can the old build create a ledger record?

No. After every attempt the database was identical:

| Attempt                                            | Result                                                          |
| -------------------------------------------------- | --------------------------------------------------------------- |
| `init` of a new tenant                             | Refused (exit 2): wrong number of columns                       |
| `init` of an existing tenant, same grant           | `ok:true` with the current balance, nothing written: a repeat   |
| New `reserve`                                      | Refused by the fence (exit 2)                                   |
| `settle`                                           | Refused by the fence (exit 2)                                   |
| Raw insert, update and delete on each table (nine) | Each refused by the fence: `no such function: credit_writer_v2` |

## 4. What this does not prove yet

-   **An installed release.** The gate ran code from the repository, not a release installed on the servers.
-   **The router.** Sending `reserve` and `settle` to the repaired writer is design only.
-   **Security.** The fence covers row writes only: `ALTER TABLE` and `DROP TABLE` are not blocked, and any program can
    define the fence function. It stops an old build by mistake, not a person on purpose; that needs file and
    database permissions.
-   **Old backups.** A backup from the previous build has only the two update fences until the current build's first
    write. Check all nine before any traffic.
-   **A rule across tables.** "Reserved equals the open reservations" is checked at the upgrade and by the gate, not
    kept by the database. The reconciler should check it on every sweep.
-   **Concurrency.** The gate runs one command at a time.

## 5. Production hardening, not built here

-   Run the gate in a pinned CI image, so `node`, `sqlite3` and `shasum` are known versions, and require every check
    to succeed before promotion.
-   Run read-only checks 2 and 5 on the real restored database, with the queries below. So far they ran only on the
    test database.
-   Compare trigger definitions in one standard spelling.

<details>
<summary>Read-only queries for a restored database</summary>

```bash
# Check 2. Expect user_version 2 and the nine fence definitions.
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

</details>
