# Decision note

Assessment: repair the credit system (supplied baseline `843b5df`). Full detail: `docs/investigation/FINDINGS.md`.

## Diagnosis, in order of priority

Of 44 probes on the baseline, 37 showed a defect (36 in one of three runs), six held on weak guarantees, and one
(`V16`, a settlement without a key) turned out to be allowed by the contract. The causes are six, in code and schema:

1. **No transaction** (R1). A command reads the balance, then writes in separate statements. This explains overspending,
   a changed wallet with no reservation, and a retry that debits before it fails.
2. **Settle ignores the reservation's state and key** (R4). The same settlement charges again.
3. **Keys and request IDs are global** (R2). A retry can return another tenant's result, and one tenant can settle
   another's reservation.
4. **A key is not bound to its payload** (R3) and **the grant is not stored** (R6). A changed payload or a conflicting
   grant "succeeds".
5. **No input validation or constraints** (R5). Negative amounts create credits.

*Hypotheses, not defects:* power loss, network filesystems and heavy load were not tested and are not claimed.

**One reproduced failure** (`docs/investigation/evidence/03-reproduction.txt`, C1): two processes reserve 70 of 100 with a
500 ms delay. Both answer `ok`; the account ends at available -40, reserved 140. Repeated 20 times with a 300 ms delay: 20 overspends.
Regression: `concurrency.integ.test.ts`, which failed on the baseline (`docs/evidence/step1-failing-test.txt`) and passes
on the repair, as do the ten-process and queueing variants.

## Decisions

- **`BEGIN IMMEDIATE` per changing command.** It takes the write lock before the first read, so no other writer can
  fall between the balance check and the update ([SQLite transactions](https://www.sqlite.org/lang_transaction.html);
  a deferred transaction takes the write lock only at its first write, after the read). A command waits up to 10 s, then answers `BUSY`.
  The test: ten processes reserve 70 of 100 at once with a 1000 ms delay and exactly one succeeds; ten reserves of 10 with
  a 200 ms delay take at least 2000 ms, so they queued.
- **Rollback covers every refusal.** Refusals are exceptions, so a rejected command, a failed write or a conflict leaves
  the file byte-identical, including the database version.
- **In-place upgrade, one-way**, inside the first accepted changing command. The new tables carry `PRIMARY KEY(tenant,
  account, request_id)`, foreign keys, and the rule that the books balance, at
  `src/infra/migrations/20261202000001-scope-and-constrain-credit-tables.ts:93`:
  `CHECK(available + reserved + spent = granted)`. Checks and sums run in SQLite in exact 64-bit integers, never as
  JavaScript numbers, so no valid old number is rounded away.
- **Write fence.** Two triggers call a function only this program defines. The old command line fails at them after the
  upgrade; without them it still changed data (an old `reserve` debited and then failed, an old `settle` bypassed scoping).
- **Idempotency.** A key stores its payload (`["reserve", request_id, amount]`). The same payload replays the stored answer;
  another payload is `CONFLICT`. The same request ID under a new key replays and binds the new key. A second settlement
  of the same usage replays with the same, a new or no key; other usage is `CONFLICT`. The settlement key is optional.
- **Exit statuses.** The contract fixes only 86 (lost response). New rejections exit 2; `NOT_FOUND`, `INSUFFICIENT` and
  `UNKNOWN_OPERATION` stay exit 0 as before; unreadable input exits 1 with JSON.

## Legacy data and its ambiguity

`fixtures/legacy.sqlite` holds two accounts, one open reservation and one stored result. **Can infer:** the result belongs
to `legacy-job` and its account (the request ID is unique in the old schema); `credits: 60` agrees with the balance.
**Cannot infer:** the original payload (so the amount), the original grant, or the history; no file in the repository
records them. The policy is conservative and invents nothing:

- Each old grant is taken as `available + reserved + spent` and marked `derived_v1`.
- An old result is replayed only for its own reservation, in the same scope, with the reservation's amount, and carries
  `legacy_unverified: true`. Its text is validated first. Anything else is `CONFLICT`; damaged or ambiguous text, two
  old results for one reservation, or a reservation settled before usage was recorded is `UNVERIFIABLE`. The old row is
  never rewritten and its payload stays empty.
- Damaged old data is not repaired and not guessed: the upgrade refuses it with the rule named, the file unchanged, so
  writes stop and `balance` still works. Before and after: `docs/evidence/step7-final-verification.txt` (legacy-a 60/40/0
  becomes 75/0/25 after a settlement of 25; legacy-b 100/0/0 stays; the supplied file's SHA-256 is unchanged).

## Reviews

Two independent reviews (Codex) changed the work. The first: roll back on refusals, overflow-safe migration, validation
of old results, settlement retries, documentation. The second found three defects, each reproduced before the fix:
the upgrade silently deleted rows of other tables linked to the old ones, reservations under IDs no command can name
were stranded, and `JSON.parse` rounded `10.0000000000000001` to 10 (`docs/evidence/step6-review-three-defects.txt`).

## Limits

One writer per file; throughput untested. No test covers power loss, other operating systems or network filesystems.
Overlap tests are timing-based. Checks cannot detect every past error, such as a negative usage hidden by other spending
or a wrong original grant. Tenant IDs are trusted input, not authentication. A refused database blocks all tenants in
it until fixed. Only Node 24.20.0 was tested.

AI conversation link: *to be added by the author before sending (check it for private or unrelated content).*
