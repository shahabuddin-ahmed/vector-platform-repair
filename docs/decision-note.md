# Decision note

Repair of the supplied baseline `843b5df`. Detail: `docs/investigation/`, `docs/evidence/`.

## Diagnosis, by priority
Of 44 probes, 37 showed a defect. Causes: **(1)** no transaction: overspending, a changed wallet with no reservation, a
retry that debits then fails; **(2)** settle ignores state and key: it charges again; **(3)** global keys and request
IDs: a retry returns another tenant's result; **(4)** keys not bound to payloads, no stored grant: changed payloads and
grants succeed; **(5)** no validation: negative amounts create credits.

**Reproduced failure (C1):** two reserves of 70 against 100 (500 ms delay) both succeed, leaving available -40,
reserved 140 (20 of 20 runs). The regression test fails on the original and passes now.

## Decisions
- **`BEGIN IMMEDIATE` per changing command** takes the write lock before the first read, so no writer falls between
  check and update ([SQLite transactions](https://www.sqlite.org/lang_transaction.html)). A command waits 10 s, then
  answers `BUSY`. Tests: ten reserves of 70 at once give exactly one success; ten of 10 with a 200 ms delay take at
  least 2000 ms, so they queued. A refused command rolls back and leaves the file byte-identical.
- **In-place, one-way upgrade** inside the first accepted write. The books-balance rule is at
  `src/infra/migrations/20261202000001-scope-and-constrain-credit-tables.ts:101`:
  `CHECK(available + reserved + spent = granted)`. Two triggers fence writes, so the old command line cannot change an
  upgraded file.
- **Idempotency:** a key stores its payload. The same payload replays the stored answer; another is `CONFLICT`. The
  same request ID under a new key replays. A second settlement of the same usage replays with the same, a new or no
  key, so an optional settlement key never charges twice.

## Legacy data
*Can infer:* the stored result belongs to `legacy-job` and its account; `credits: 60` agrees with the balance. *Cannot
infer:* the original payload (so the amount), the original grant, or any history. The policy invents nothing: a grant
is `available + reserved + spent`, marked `derived_v1` (the original's updates never change that sum). An old result
replays only for its own reservation, scope and amount, marked `legacy_unverified`; a mismatch is `CONFLICT`; damaged
or ambiguous text, or a reservation settled before usage was recorded, is `UNVERIFIABLE`. Damaged data is refused at
the upgrade, file unchanged. Evidence (`docs/evidence/step7-final-verification.txt`): wallets 60/40/0 and 100/0/0
before and after the upgrade; settling 25 then gives 75/0/25; the supplied file's hash is unchanged.

## What this sample does not prove
Throughput, power loss, other OSes and network filesystems are untested; overlap tests are timing-based;
only Node 24.20.0 was run. A past error such as a negative usage hidden by other spending cannot be detected. Tenant
IDs are trusted input, not authentication. A refused database blocks every tenant in it.

AI conversation links (complete Claude Code export: docs/ai-conversation/claude-code-full-session.html): Claude Code https://claude.ai/code/cshk_01LMao9bP4Bu22WLEP1ZDKNn2oDYWWFKDUDREyze8Ypx26; Codex reviews https://chatgpt.com/s/cx_6b10ee162ae88191bfed930e2a1ed6df and https://chatgpt.com/s/cx_6b10ef2b961c8191b447805b8f696064
