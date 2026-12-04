# Follow-up predictions

Recorded on 4 December 2026, before the trace was run. Base: submitted commit
`611186460a0e832e68b428a0b547cc11602057b9`.

## My predictions

I reviewed the requirements and calculated these results with AI assistance. Balances are written as
available/reserved/spent.

-   Tenant A initializes with 113 credits.
-   Reserving 71 commits but loses the response with exit 86. The balance becomes 42/71/0.
-   Retrying with reordered JSON returns credits 42 without another deduction.
-   Changing the amount to 72 with the same key returns CONFLICT.
-   Tenant B initializes with 97 and reserves 41 independently, leaving 56/41/0.
-   Settling tenant A with usage 29 commits but loses the response with exit 86.
-   Retrying with the original key and then a new key `s2` returns credits 84 without another charge.
-   Changing the usage to 30 with a fresh key `s3` returns CONFLICT.

Expected final balances:

| Tenant | Available | Reserved | Spent |
| ------ | --------- | -------- | ----- |
| A      | 84        | 0        | 29    |
| B      | 56        | 41       | 0     |

## Expected output of each command

Added by Claude Code while checking the predictions above against the source code. Nothing was executed. All commands use
account `wallet`, one fresh database and a new CLI process each. "Lost" means the command runs with
`ASSESSMENT_FAIL_AT=after-result-before-response`.

| #   | Command                                         | Exit | Standard output                                                                                          |
| --- | ----------------------------------------------- | ---- | -------------------------------------------------------------------------------------------------------- |
| 1   | A: init 113                                     | 0    | `{"ok":true,"credits":113}`                                                                              |
| 2   | A: reserve 71, request `r`, key `k`, lost       | 86   | none                                                                                                     |
| 3   | A: command 2 with its fields reordered          | 0    | `{"ok":true,"request_id":"r","credits":42}`                                                              |
| 4   | A: reserve 72, request `r`, key `k`             | 2    | `{"ok":false,"code":"CONFLICT","detail":"The idempotency key was already used for a different command"}` |
| 5   | B: init 97                                      | 0    | `{"ok":true,"credits":97}`                                                                               |
| 6   | B: reserve 41, request `r`, key `k`             | 0    | `{"ok":true,"request_id":"r","credits":56}`                                                              |
| 7   | A: settle usage 29, request `r`, key `s`, lost  | 86   | none                                                                                                     |
| 8   | A: command 7 again                              | 0    | `{"ok":true,"credits":84}`                                                                               |
| 9   | A: settle usage 29, request `r`, new key `s2`   | 0    | `{"ok":true,"credits":84}`                                                                               |
| 10  | A: settle usage 30, request `r`, fresh key `s3` | 2    | `{"ok":false,"code":"CONFLICT","detail":"The reservation was already settled with different usage"}`     |

The assessment does not name a key for the usage-30 attempt. A fresh key, `s3`, is used here, so the refusal comes from
the usage recorded on the reservation.
