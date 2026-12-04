# Follow-up assessment: retries, tenant isolation and settlement

A short trace against the submitted commit `6111864`, using a fresh SQLite database and a separate CLI process for each
command.

**Result:** the run matched the predictions (15 checks, 0 differences). The existing implementation handled all three
scenarios, so no application code was changed.

**Independent reproduction:** I independently reproduced the results by running the portable script from my own terminal
on 4 December 2026 ([rerun.txt](rerun.txt)). All 15 checks passed with 0 differences, and the database dumps taken before
and after the usage-30 attempt were identical. Apart from the date and database path, the output matches the raw trace
(without the commit time added to it afterwards).

| Document                                          | Contents                                                            |
| ------------------------------------------------- | ------------------------------------------------------------------- |
| [Predictions](predictions.md)                     | Written and committed before the run                                |
| [Verification report](verification.md)            | **Start here:** the three scenarios, outputs, balances and readback |
| [Technical explanation](#technical-explanation)   | Why the results are what they are, with the code responsible        |
| [Production limitations](#production-limitations) | What this SQLite fixture does not establish                         |
| [Raw trace](trace.txt)                            | Original run output, plus the predictions' commit time added after  |
| [Original script](trace-original.sh)              | Produced the raw trace; kept unedited as evidence, not for reruns   |
| [Portable script](trace.sh)                       | The same trace, runnable from any checkout                          |
| [My rerun](rerun.txt)                             | Output of my manual run of the portable script                      |
| [AI conversation][ai]                             | Shared Claude Code conversation for this follow-up                  |

[ai]: https://claude.ai/code/cshk_01LMao9bP4Bu22WLEP1ZDKNn2oDYWWFKDUDREyze8Ypx26

## Run the trace again

From the repository root, with bash, git, Node 24 or later and the `sqlite3` shell:

```bash
bash docs/follow-up/trace.sh
```

-   It uses a new database in the system's temporary directory and does not write into the repository.
-   Near the end it should report `Checks against the predictions: 15, differences: 0`, then that the database dumps are
    `identical.` Read those lines: the script's exit status does not report differences.
-   The date, commit, database path and `sqlite3` table layout may differ from the raw trace.
-   To keep the output, save it to a new file, never over `trace.txt`.

Compared with the original, the portable script finds the repository from its own location, uses the system's temporary
directory, checks that its tools exist, turns off the Git pager and ignores personal `sqlite3` settings in the balance
checks. The ten commands and the comparison are the same.

## Technical explanation

-   **One transaction per changing command.** `BEGIN IMMEDIATE` takes the write lock before the first read; the checks,
    balance update, reservation and stored result commit together or not at all
    ([transaction.ts](../../src/repo/transaction.ts#L6-L21)).
-   **The response comes after the commit** ([app.ts](../../src/app.ts#L49-L54)). Losing it leaves the work saved, so a
    retry has a stored result to find.
-   **A key remembers its command.** The stored payload holds the operation, request ID and amount or usage, built from
    parsed values, so JSON field order does not matter. The same key and payload return the stored answer; another
    payload is `CONFLICT` ([reserve](../../src/service/credit.ts#L115-L119),
    [settle](../../src/service/credit.ts#L169-L179)).
-   **A settled reservation is not charged again.** The same usage under a new key returns the first answer and stores
    the new key; a different usage is `CONFLICT` ([replaySettlement](../../src/service/credit.ts#L232-L258)).
-   **Tenant and account scope every lookup** ([repo](../../src/repo/credit.ts#L42-L68)) and every primary or unique key
    ([migration](../../src/infra/migrations/20261202000001-scope-and-constrain-credit-tables.ts#L100-L121)), so `r` and
    `k` mean different things for tenants A and B.

A replayed answer is the one stored at the time, not the current balance.

## Production limitations

### Authenticated tenant authorization is not established

-   `tenant_id` and `account_id` come from the command itself ([command.ts](../../src/controller/command.ts#L72-L114)).
    Nothing identifies the caller or checks which tenant they may use. Scenario 2 shows that two tenants' records stay
    apart, not that a caller is prevented from naming another tenant.
-   Anyone who can open the database file can read or change it directly. The
    [write fence](../../src/infra/migrations/20261202000001-scope-and-constrain-credit-tables.ts#L161-L162) stops the old
    CLI from updating an upgraded file. It is not access control: it covers updates only, and any program can define the
    function it calls.
-   A service would need to authenticate callers, take the tenant from verified credentials rather than the request,
    check access to the account, enforce the boundary in the database as well, and keep an audit trail.

### A production PostgreSQL service is not established

Nothing was run on PostgreSQL. From reading the code, the same logic would not be safe there without changes:

-   **Locking.** `BEGIN IMMEDIATE` admits one writer for the whole database. PostgreSQL writers run concurrently, and at
    its default `READ COMMITTED` level two transactions can both act on what they read before either committed.
-   **Reservations.** The [balance check](../../src/service/credit.ts#L141) and the
    [update](../../src/repo/credit.ts#L28-L32) are separate. A `CHECK` constraint could still reject an overdraft, but as
    an error rather than `INSUFFICIENT`.
-   **Settlements.** The [reservation update](../../src/repo/credit.ts#L56-L60) does not require the state to be
    `reserved`. Two concurrent settlements under different keys could both charge, unnoticed by the balance constraints
    if other open reservations cover the amount.
-   **Needed instead:** row locks, conditional updates or `SERIALIZABLE` with retries, and handling a duplicate key as a
    replay rather than an error.
-   **Not covered at all:** a PostgreSQL schema and migration, connection pooling and asynchronous transactions,
    deadlocks and lock timeouts, failover, replication, backups and load.

The trace also ran its commands one at a time, so it says nothing about concurrency. Its lost response was a deliberate
process exit after commit, not a network failure, a crash during commit or a power loss.

The first submission's [decision note](../decision-note.md) covers the original diagnosis and design.

**AI use:** the predictions were calculated with AI assistance. Claude Code checked them against the code, wrote both
scripts, ran the original trace and prepared these documents, including the explanation and limitations above.
