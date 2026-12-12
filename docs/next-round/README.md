# Production recovery and reconciliation: a lost reply during a rollback

This answers the shortlist brief with two diagrams drawn from the submission. **S** marks what was implemented and
tested. **D** marks a proposed production design that is **not built**: authentication, native execution and
receipts, the operation map, the reconciler and a deployment-level rollback. The evidence is the follow-up trace
([trace.txt](../follow-up/trace.txt)) and one extra run ([restored-build.txt](restored-build.txt)).

**After the review:** the deployment boundary, the evidence a rollback must give before traffic returns, is answered in
[deployment-boundary.md](deployment-boundary.md), with a runnable gate ([rollback-gate.sh](rollback-gate.sh)). It also
closes a gap found while testing inserts: the fence now covers insert, update and delete of all three tables.

**Short answers.** The platform trusts a native completion only as a receipt it fetches itself from the native system
by `op-001` and matches against the operation map saved with the reservation, never the lost reply (section 5). What
survives an application rollback is what was committed: the reservation, its stored result and the balances in the
ledger, the operation map (design), and the receipt kept by the native system (section 7).

**Video walkthrough** (two parts, because the recording limit is five minutes):

-   [Part 1: the request and the lost reply, steps 1-9](https://www.loom.com/share/451fa828be564ff68db202c37f3b8a95)
-   [Part 2: recovery after the rollback, steps 10-21](https://www.loom.com/share/46af772c5dd447e796b3f98b7f145009)

## 1. The five identifiers

| ID                  | Example  | Meaning                           | Created by                                            | Scope                | Stored in                                           | Status                    |
| ------------------- | -------- | --------------------------------- | ----------------------------------------------------- | -------------------- | --------------------------------------------------- | ------------------------- |
| Tenant ID           | `A`      | Owner of the funds                | Backend service, from the credential                  | Every lookup         | `accounts`, `reservations`, `results` keys          | S scoping; D credential   |
| Request ID          | `r`      | One reservation                   | Caller                                                | Tenant and account   | `reservations`                                      | S                         |
| Reservation key     | `k`      | Retry identity of the reserve     | Caller                                                | Tenant and account   | `results`, with the payload `["reserve","r",71]`    | S                         |
| Native operation ID | `op-001` | Retry identity of the native edit | The ledger side, at reservation                       | Tenant, account, `r` | Operation map (same transaction) and native receipt | D                         |
| Settlement key      | `s`      | Retry identity of the settle      | Reconciler, derived from `op-001` so retries reuse it | Tenant and account   | `results`, with the payload `["settle","r",29]`     | S mechanism; D derivation |

In the sample, `k` and `s` are the `idempotency_key` of two different commands. `op-001` exists only in the design.

## 2. The diagrams

Two short diagrams, numbered 1-21 as one trace. Balances read available/reserved/spent. The older build is the original
code, `test/fixtures/baseline/cli.mjs`, run by hand. It stands in for the restored build.

The boxes: the **client** is the user's app. The **backend service** takes the request and calls the other parts. The
**ledger writer** is the repaired credit code, the only code that changes balances. The **database** is the SQLite file
that holds the ledger. The **native edit system** runs the edit. The **reconciler** is a background job.

The same two diagrams on an editable board: [Excalidraw](https://excalidraw.com/#json=Z-LeggyiKkmbiRRqPKPOg,DWTOyoUc_u_SuZMzJJliwA). Press Shift + 1 to see the
whole board.

### 2a. The request and the failure (steps 1-9)

![The request and the failure, steps 1-9](diagram-1-request-and-lost-reply.png)

<details>
<summary>Mermaid source</summary>

```mermaid
sequenceDiagram
    participant C as Client - user app
    participant A as Backend service (D)
    participant W as Ledger writer - credit code (S)
    participant D as Database - SQLite ledger (S)
    participant N as Native edit system (D)
    Note over C,N: IDs - tenant A, request r, reservation key k, native op-001, settlement key s
    Note over C,N: S = shipped and tested, D = proposed design, not built
    C->>A: 1 request r with credential (D)
    Note over A: 2 authenticate, tenant A comes from the credential (D)
    A->>W: 3 reserve 71 for tenant A, request r, key k - command shipped (S), caller proposed (D)
    W->>D: 4 one transaction, reservation r, result k (S), map r to op-001 saved before step 6 (D)
    Note over D: 5 balance 113/0/0 becomes 42/71/0 (S)
    A->>N: 6 execute edit, native operation op-001 (D)
    Note over N: 7 edit completes, receipt kept, needs guarantees G1 and G2 (D)
    N--xA: 8 reply lost
    Note over A,N: 9 backend service rolled back (D). Survive - reservation r (S), result k (S), map to op-001 (D), receipt at native (D)
```

</details>

### 2b. After the rollback (steps 10-21)

![After the rollback, steps 10-21](diagram-2-rollback-and-reconciliation.png)

<details>
<summary>Mermaid source</summary>

```mermaid
sequenceDiagram
    participant O as Old code after rollback - original CLI (S)
    participant D as Database - SQLite ledger (S)
    participant W as Ledger writer - repaired credit code (S)
    participant R as Reconciler - background job (D)
    participant N as Native edit system (D)
    Note over O,N: S = shipped and tested, D = proposed design, not built
    O->>D: 10 old code reads balance 42/71/0, one read, not proof of compatibility (S)
    O--xD: 11 its write is refused by the write fence (S)
    Note over R: 12 reconciler sweeps every 5 min (D). ALERT if r is open after 900 s - oldest_open_reservation_age_seconds (D)
    R->>W: 13 ask the writer for open reservation r and its op-001 (D)
    R->>N: 14 get receipt for op-001, not the lost reply (D)
    N-->>R: 15 receipt - op-001, COMPLETED means edit committed, tenant A, request r, usage 29 (D)
    Note over R: 16 check op-001 against the saved map, then authenticated source (G4), tenant, request, usage within 71 - unknown means keep reserved (D)
    R->>W: 17 settle r, key s, usage 29 - command shipped (S), reconciler-to-writer link proposed (D)
    W->>D: 18 one transaction, 42/71/0 becomes 84/0/29 (S)
    R->>W: 19 retry settle with key s or new key s2 - command shipped (S), caller proposed (D)
    W-->>R: 20 stored answer, no second charge (S)
    Note over R,N: 21 confirmed edit is never sent again, a client retry of r and k gets the stored answer and op-001 - G1 dedupe only guards a legitimate retry (D)
```

</details>

## 3. Implemented and tested, and not built

| Item                                                                         | Status          | Evidence                                                  |
| ---------------------------------------------------------------------------- | --------------- | --------------------------------------------------------- |
| Reserve in one transaction, result stored under key `k`                      | Shipped, tested | Follow-up trace, step 1                                   |
| Reply lost after the commit, retry answered from the stored result           | Shipped, tested | Exit 86 is simulated; follow-up trace, steps 1 and 3      |
| Settle once; same or new key returns the first answer; other usage conflicts | Shipped, tested | Follow-up trace, step 3                                   |
| Balances 113/0/0, 42/71/0, 84/0/29                                           | Shipped, tested | Follow-up trace; [restored-build.txt](restored-build.txt) |
| Older build reads, and the fence refuses its write                           | Shipped, tested | [restored-build.txt](restored-build.txt)                  |
| Authentication                                                               | Not built       | Tenant IDs are trusted input                              |
| Native execution, receipt, operation map                                     | Not built       | Design only                                               |
| Reconciler and its alert                                                     | Not built       | Needs a `reserved_at` column the schema lacks             |
| Deployment rollback                                                          | Not built       | The older build was run by hand                           |

## 4. What the restored build can read, and the write fence

After the reserve of 71 the file held `42/71/0` for tenant A and `97/0/0` for tenant B.

| Older-build command                   | Answer                                       | Verdict                                      |
| ------------------------------------- | -------------------------------------------- | -------------------------------------------- |
| `balance` for A                       | `credits` 42, reserved 71, spent 0           | Safe: scoped to tenant and account           |
| Repeat the reserve for A, `r` and `k` | `{"ok":true,"request_id":"r","credits":42}`  | Correct for A                                |
| Tenant B's `r` and `k`, asked for 41  | The same answer, `r` and `credits` 42        | **Unsafe**: A's result, not scoped by tenant |
| Settle for A                          | `no such function: credit_writer_v2`, exit 2 | Refused by the write fence                   |

At the time of this run, two triggers called `credit_writer_v2` before any update of `accounts` or `reservations`
([migration](../../src/infra/migrations/20261202000001-scope-and-constrain-credit-tables.ts#L161-L162)). The original
build lacked that function, so the triggers refused its updates. The current fence covers inserts, updates and deletes
on all three credit tables. See [deployment-boundary.md](deployment-boundary.md). A dump before and after these four
commands was identical. The unsafe row comes from an unscoped key lookup
([baseline cli.mjs:23](../../test/fixtures/baseline/cli.mjs#L23)). In the design, `reserve` and `settle` go only to the
repaired writer during a rollback, so the older ledger code serves no ledger command. Tenant B's reply above shows why:
it said `ok:true` with no reservation for B, so B's native edit could have run uncharged.

**What the restored build uses.** In the run it used two durable records: tenant A's `accounts` row (the balance read)
and the stored result under key `k` (the repeated reserve). In the design, the restored app sends tenant, account, `r`
and `k` to the repaired writer, and never settles. On a client retry it gets back the stored answer and the saved
`op-001`, and calls the native system only with that ID, so G1 makes the call harmless. A restored app that cannot
pass `op-001` must not run native edits until it is rolled forward, because a new operation ID would mean a second
edit.

**Limit of this evidence.** One correct balance read does not show that the older build is backward compatible or safe
for production traffic. Its key lookup is not scoped by tenant, so it can return another tenant's stored result.

## 5. How the reconciler gets and verifies the receipt (design)

The reconciler gets the open reservation and its `op-001` through the ledger writer, then asks the native system for
that operation directly over an authenticated channel. It never uses the lost reply. It accepts a receipt only when the
operation ID matches the one saved in the ledger's operation map, tenant and request ID match, and the usage is not more
than the reserved 71 ([the ledger already refuses more](../../src/service/credit.ts#L187)). `COMPLETED` must mean the
edit is committed, not only accepted (G2).

| Native answer                  | Is it proof? | Ledger action                                                                                                                         |
| ------------------------------ | ------------ | ------------------------------------------------------------------------------------------------------------------------------------- |
| `COMPLETED`, usage 29          | Yes          | Settle with the receipt's usage                                                                                                       |
| `FAILED`, final                | Yes          | Settle with usage 0, which returns the 71                                                                                             |
| Not found                      | No           | Ask native to cancel `op-001` (G3). Settle with usage 0 only once the cancel is confirmed; if native says completed, use that receipt |
| Unknown, or native unreachable | No           | Leave it reserved, retry, alert. Never assume it failed                                                                               |

## 6. No duplicate edit, no duplicate settlement

Reconciliation and settlement go only through the ledger writer, using the same `settle` command as any client. The
reconciler has no database access, and nothing drops the fence triggers. The writer must be the repaired build, because
only it defines `credit_writer_v2`. A restored older build cannot settle (section 4), so in the design the ledger writer
stays on the repaired version while the rest of the application rolls back. If the writer itself were rolled back,
nothing could settle until it is rolled forward again, and the reservation would stay open and trigger the alert. Not
built.

| What repeats                    | What stops it                                                         | Status                        |
| ------------------------------- | --------------------------------------------------------------------- | ----------------------------- |
| Reserve with key `k`            | The stored result is returned; another amount is `CONFLICT`           | S                             |
| Settle, key `s` or `s2`         | The first answer is returned and nothing more is charged              | S                             |
| Settle with other usage         | `CONFLICT`                                                            | S                             |
| Client retries `r` with key `k` | The stored answer and saved `op-001` come back, so no new edit starts | S answer; D reuse of `op-001` |
| Native edit                     | Not sent again once confirmed; native dedupe guards a retry           | D, requires G1                |

Shipped code: [reserve](../../src/service/credit.ts#L115-L119), [settle](../../src/service/credit.ts#L169-L179),
[repeat settlement](../../src/service/credit.ts#L232-L258).

**Native guarantees required.** Without G1 no retry of the edit is safe, so each unknown outcome would need manual
review.

-   **G1.** Executing the same operation ID twice has the effect of once and returns the same receipt.
-   **G2.** A durable receipt can be fetched by operation ID: status, tenant, request ID and usage, kept at least as
    long as the reconciliation window. `COMPLETED` is recorded only after the edit is committed.
-   **G3.** An unexecuted operation ID can be cancelled so it cannot run later.
-   **G4.** The receipt is fetched over an authenticated channel, or is signed.

## 7. What survives an application rollback

| Record                        | Where         | Survives                                      | Status              |
| ----------------------------- | ------------- | --------------------------------------------- | ------------------- |
| Reservation `r` (reserved)    | Ledger file   | Yes                                           | S                   |
| Result under key `k`          | Ledger file   | Yes                                           | S                   |
| Balances 42/71/0              | Ledger file   | Yes                                           | S                   |
| Operation map `r` to `op-001` | Ledger file   | Yes, written in the reservation's transaction | D                   |
| Native completion receipt     | Native system | Yes, if the native system keeps it (G2)       | D                   |
| The lost reply                | Nowhere       | No                                            | -                   |
| Writes after a backup         | Ledger file   | No: restoring a backup loses them             | Documented, not run |

The platform trusts committed ledger rows, and a receipt only as section 5 describes. It does not trust a reply, a
client's claim, or a stored result whose scope cannot be verified. The submission applies the same rule to legacy
results: replayed only when the reservation and scope match, marked `legacy_unverified`, otherwise `UNVERIFIABLE`
([credit.ts](../../src/service/credit.ts#L260-L310)).

## 8. The monitoring signal

**Signal:** `oldest_open_reservation_age_seconds`, the age of the oldest reservation still `reserved`
(now minus its `reserved_at`). **Alert** when it is above the native timeout plus two reconciliation intervals, for
example 5 + 2 × 5 = 15 minutes. It catches a completed edit that was never settled. The submission cannot compute it
today: the schema has no `reserved_at` column ([migration](../../src/infra/migrations/20261202000001-scope-and-constrain-credit-tables.ts#L103-L113)).

## What this does not show

-   **Rollback by backup.** The documented rollback restores the backup and loses later writes
    ([README](../../README.md#upgrading-an-existing-database)). That would discard reservation `r` and leave a completed
    edit with no ledger record. The designed reconciler starts from open ledger reservations, so it would not find that
    edit. This is a known gap.
-   **Release tooling.** The restored build is the original code run by hand, not an installed release.
-   **Concurrency.** The traces ran one command at a time.

Output: [restored-build.txt](restored-build.txt). Script: [restored-build.sh](restored-build.sh), run with
`bash docs/next-round/restored-build.sh`.
