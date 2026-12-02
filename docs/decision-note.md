# Decision note

Repair of the supplied credit system (baseline `843b5df`). Detail: `docs/investigation/FINDINGS.md`, `docs/evidence/`.

## Diagnosis, by priority
Of 44 probes, 37 showed a defect, six held on weak guarantees, and one (`V16`, settle without a key) is allowed by the
contract. Causes: **(1)** no transaction: overspending, a changed wallet with no reservation, a retry that debits then
fails; **(2)** settle ignores state and key: it charges again; **(3)** global keys and request IDs: a retry returns another
tenant's result; **(4)** keys not bound to payloads, no stored grant: changed payloads and conflicting grants succeed;
**(5)** no validation or constraints: negative amounts create credits. Power loss, network filesystems and load are
untested hypotheses.

**Reproduced failure (C1):** two reserves of 70 against 100, with a 500 ms delay, both answer ok; the account ends at
available -40, reserved 140 (20 of 20 repeats). The regression test fails on the original and passes now.

## Decisions
- **`BEGIN IMMEDIATE` per changing command** takes the write lock before the first read, so no writer falls between
  check and update ([SQLite transactions](https://www.sqlite.org/lang_transaction.html)). A command waits 10 s, then
  answers `BUSY`. Tests: ten reserves of 70 at once give exactly one success; ten of 10 with a 200 ms delay take at least
  2000 ms, so they queued. Every refusal rolls back: a rejected command leaves the file byte-identical.
- **In-place, one-way upgrade** inside the first accepted changing command. The books-balance rule is at
  `src/infra/migrations/20261202000001-scope-and-constrain-credit-tables.ts:101`:
  `CHECK(available + reserved + spent = granted)`. Checks run in SQLite in exact 64-bit integers. Two triggers fence
  writes, so the old command line fails after the upgrade; without them it still changed data.
- **Idempotency:** a key stores its payload. The same payload replays the stored answer; another is `CONFLICT`. The same
  request ID under a new key replays. A second settlement of the same usage replays with the same, a new or no key. The
  settlement key is optional.
- **Exit statuses:** 86 is the contract's; new rejections exit 2; `NOT_FOUND`, `INSUFFICIENT` and `UNKNOWN_OPERATION`
  stay 0; unreadable input exits 1 with JSON.

## Legacy data
*Can infer:* the stored result belongs to `legacy-job` and its account; `credits: 60` agrees with the balance. *Cannot
infer:* the original payload (so the amount), the original grant, or any history. The policy invents nothing: a grant is
`available + reserved + spent`, marked `derived_v1` (the original's updates never change that sum). An old result
replays only for its own reservation, scope and amount, validated first and marked `legacy_unverified`; a mismatch is
`CONFLICT`; damaged or ambiguous text, or a reservation settled before usage was recorded, is `UNVERIFIABLE`. Damaged
data is refused at the upgrade with the rule named and the file unchanged. Evidence
(`docs/evidence/step7-final-verification.txt`): the wallets read 60/40/0 and 100/0/0 before and after the upgrade, which
the first accepted command (the old-result replay) performs; settling 25 then gives 75/0/25; the supplied file's hash is
unchanged.

## Reviews and limits
Independent reviews changed the work: three defects, each reproduced before its fix (rows of other tables deleted by the
upgrade, stranded reservations, rounded fractions), then numeric request IDs that refused the upgrade. Not covered: throughput, power loss, other
operating systems, network filesystems. Overlap tests are timing-based. A past error such as a negative usage hidden by
other spending cannot be detected. Tenant IDs are trusted input. A refused database blocks every tenant in it. Node
24.20.0 only.

AI conversation link: *to be added by the author.*
