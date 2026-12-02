# Baseline findings (no source changes made)

Baseline commit `843b5dfbd862c4db69875f045bdf627383ce786d`, Node v24.20.0, run on 29 November 2026 (UTC).
`git status` and `git diff` on the baseline checkout were empty after all runs.

## Evidence files

| File | Contents |
|---|---|
| `evidence/01-baseline.txt` | Bundle verification, history, ZIP/bundle comparison, smoke test |
| `evidence/02-legacy.txt` | Legacy database queries and balance before repair |
| `evidence/03-reproduction.txt` | Every command, exit code, stdout and resulting rows (run 1 of 3) |
| `evidence/04-stability.txt` | Three-run comparison and untouched-baseline check |
| `repro/repro.mjs` | Reproduction script |

Re-run against the supplied baseline, from the repository root:

```bash
d=$(mktemp -d) && git clone -q . "$d/baseline" && git -C "$d/baseline" checkout -q 843b5df && node docs/investigation/repro/repro.mjs "$d/baseline" "$d"
```

In `01-baseline.txt` and `03-reproduction.txt`, a temporary folder path was replaced with `<scratch>`. Nothing else
in the recorded output was edited.

The smoke test passes. Of 44 cases, 38 showed a defect in runs 1 and 3, and 37 in run 2. Six held.
(An earlier run had 42 cases; V15 and V16 were added after reviewing it. Its output file was overwritten.)
The recorded output counts V16 as a defect. A later check of the contract changed that; see "Correction: V16" below.
The saved evidence and `repro.mjs` are unchanged.

## Reported incidents

| Incident | Result | Cases | Evidence |
|---|---|---|---|
| Two workers overspend | Reproduced | C1-C3 | C1: both reserves of 70 succeed, available -40, reserved 140 |
| Retry returns another tenant's result | Reproduced | I1, I2, L2 | Tenant b receives `a-job`; b has no reservation |
| Settlement charges again | Reproduced | S1-S3, A5 | Same settle twice: available 110 of a 100 grant, reserved -70, spent 60 |
| Failed write leaves wallet changed | Reproduced | A1-A3 | A1: reserved 40 with no reservation row; retry makes it 80 |

## Found beyond the reports

| Finding | Cases |
|---|---|
| Reusing a request ID debits the wallet, then errors. Needs no fault or concurrency | I5, I6, I7 |
| One tenant can settle another's reservation; its own reserved balance goes negative | I8, L4 |
| A scope with no account marks a reservation settled, stranding the owner's funds | I9 |
| Negative reserve or negative usage creates credits | V1, V6 |
| Double settle can consume another reservation while every balance stays non-negative | S3 |
| A grant above the safe integer limit is stored, then the account cannot be read | V13 |
| The same command sent concurrently debits twice and keeps one reservation | C4 |

## Root causes

| # | Root cause | Code | Cases |
|---|---|---|---|
| R1 | No transaction; each statement commits alone, and reads precede writes without a lock | `cli.mjs:25-33`, `39-42`, `14-15`; no `BEGIN` anywhere | C1-C5, A1-A3, I5-I7 |
| R2 | Keys and request IDs are global; settle never checks the reservation's owner | `schema.sql:2-3`; `cli.mjs:23`, `37`, `41` | I1, I2, I5, I8, I9, L2, L4 |
| R3 | A key is not bound to its payload; only the result is stored | `schema.sql:3`; `cli.mjs:23-24`, `33` | I3, L3 |
| R4 | Settle ignores reservation state and key, and stores no result | `cli.mjs:36-42` | A5, S1-S3 (V16: see correction) |
| R5 | No input validation and no `CHECK` constraints; JSON parsed outside `try` | `cli.mjs:5`, `15`, `27`, `39`; `schema.sql:1-3` | V1-V7, V10-V15 |
| R6 | The grant is not stored, so conflicting grants and reconciliation cannot be checked | `schema.sql:1`; `cli.mjs:13-16` | N2 |

I5-I7 involve R1 together with the global primary key (R2) or a missing duplicate check: the debit at line 29
commits before the insert at line 31 fails.

## Priority

1. **Money wrong in normal use:** double settlement, request ID reuse, overspending (R1, R4).
2. **Tenant isolation:** result disclosure and cross-tenant settlement (R2).
3. **Credit creation and unreadable accounts:** invalid input (R5).
4. **Contract conflicts:** changed payload, conflicting grant (R3, R6).
5. **Error handling only:** concurrent identical init errors without damaging data (C5); malformed JSON (V14).

## What held, and why that is weak

| Case | Behaviour | Caveat |
|---|---|---|
| A4 | Reserve retry after lost response replays | Relies on the same global, payload-blind lookup |
| I4 | Reordered JSON replays correctly | Payload is never compared |
| V8, V9 | Missing usage or key is rejected | Only because SQLite cannot bind `undefined`; `null` key is accepted (V15) |
| N1 | Repeat init does not reset | Conflicting grant also "succeeds" (N2) |
| L1 | Legacy reservation settles once | A second settle would hit R4 |

## Legacy data

SHA-256 `c98d74ceae6f1bb8b57766090fc92e3092b1090ba1fe2e0ca7531d7ee8b73dbc`. `integrity_check` ok,
`user_version` 1, journal mode `delete`, 7 pages, 0 free pages.

| Account | Available | Reserved | Spent | Sum | Open reservations |
|---|---|---|---|---|---|
| legacy-a/wallet | 60 | 40 | 0 | 100 | 40 (`legacy-job`) |
| legacy-b/wallet | 100 | 0 | 0 | 100 | 0 |

One stored result: `legacy-reserve-key` → `{"ok":true,"request_id":"legacy-job","credits":60}`.
No orphan reservations, no negative or non-integer balances, reserved equals open reservations.
The logical dump equals the output of `fixtures/make-legacy.mjs`. The CLI `balance` calls left the copy's hash unchanged.

**Can infer**
- `legacy-reserve-key` relates to `legacy-job`, owned by `legacy-a/wallet` (match on request ID, unique in this schema).
- The stored `credits: 60` agrees with the current available balance.

**Cannot infer**
- The original payload, including the requested amount. The reservation's 40 is consistent with it, not proof of it.
- The original grant. 100 is `available + reserved + spent`; no grant record exists.
- Operation history or timing. A search of the file's strings found no request payload.
- The generator inserts rows directly, so it records no client request either.

**For the migration:** this fixture is consistent, but a database used by this code could already be corrupted.
The migration should check balances before adding constraints and stop without changing anything if they fail.

## Variability and limits

| Probe | Observed in the three saved runs |
|---|---|
| C2, 300 ms injected delay, 20 trials | 20, 20, 20 overspends |
| C3, 10 processes, no delay, 30 trials | 4, 0, 3 broken trials |
| C5, 8 concurrent inits, 30 trials | 5, 5, 5 failures of 240 |

- A zero result in C3 does not show safety.
- A3 uses a trigger added to a scratch database to fail the result write. Source is unchanged.
- Not tested: process kill mid-write, power loss, `SQLITE_BUSY` under heavy load (no such error seen), network filesystems.
- V14 depends on reading "emit one JSON result" as covering malformed input. No data changed.

## Correction: V16 (settle without an idempotency key)

The case was written with the expectation "rejected without mutation", and the saved output says `DEFECT REPRODUCED`.
Checking `contract.json` afterwards showed that expectation goes beyond the contract:

- The settle example sends `idempotency_key`, but no rule says a settlement must have one.
- The rule on keys is about an accepted key: it binds to the payload, an identical replay is safe, and "identical
  settlement must never charge twice even with a new key". That is a rule about the effect, not the key.
- The baseline settle never reads the key; it stores no result under it.

What V16 observed is real: the baseline settles without a key and exit 0. It is not a violation by itself.
The defect behind it is R4 (settlement is not tied to the reservation's state, so a second settle charges again:
S1-S3, A5).

**Decision:** the settlement key stays optional. A missing or `null` key is accepted. Any other value must be a
non-empty string and is bound to the payload. One settlement per reservation prevents a second charge, with a key,
a new key or none.

**Effect on counts:** without V16, 37 cases show a defect in runs 1 and 3 and 36 in run 2 (the 38 and 37 above, minus
one). V16 becomes accepted behaviour, with a test that settling twice without a key does not charge twice.
