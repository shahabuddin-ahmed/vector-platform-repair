# Verification report

Based on [trace.txt](trace.txt), the original output of one run on 4 December 2026 at 11:31:42 (+06:00). Predictions are
in [predictions.md](predictions.md), committed at 11:27:36 the same day.

-   **Code:** commit `89fff55`, which adds only the predictions to the submitted commit `6111864`. `src` and
    `package.json` are identical to it.
-   **Tools:** Node v24.20.0; sqlite3 3.54.0 for readbacks, opened read only, without the application code.
-   **Database:** a new file in a temporary directory, written as `"$DB"` below. Its full path is in the trace.
-   **Processes:** every command is a separate Node process. A "lost response" is simulated with
    `ASSESSMENT_FAIL_AT=after-result-before-response`, which exits with 86 after the commit and prints nothing.
-   **Balances:** written as available/reserved/spent.

## Scenario 1: tenant A reserves 71 and loses the response

**Objective:** a retry of a committed reservation must not deduct again, whatever the order of its JSON fields, and the
same key must not accept a different amount.

### Command 1: initialize with 113 (exit status 0)

```bash
printf '%s' '{"op":"init","tenant_id":"A","account_id":"wallet","credits":113}' | node src/cli.mjs "$DB"
```

```text
{"ok":true,"credits":113}
```

### Command 2: reserve 71, response lost (exit status 86)

```bash
printf '%s' '{"op":"reserve","tenant_id":"A","account_id":"wallet","request_id":"r","idempotency_key":"k","amount":71}' | ASSESSMENT_FAIL_AT=after-result-before-response node src/cli.mjs "$DB"
```

No standard output.

Direct readback:

```bash
sqlite3 -readonly -header -column "$DB" "SELECT tenant, account, available, reserved, spent, granted FROM accounts ORDER BY tenant" "SELECT count(*) AS result_rows FROM results"
```

```text
tenant  account  available  reserved  spent  granted
------  -------  ---------  --------  -----  -------
A       wallet          42        71      0      113
result_rows
-----------
          1
```

### Command 3: the same command, fields reordered (exit status 0)

```bash
printf '%s' '{"amount":71,"idempotency_key":"k","request_id":"r","account_id":"wallet","tenant_id":"A","op":"reserve"}' | node src/cli.mjs "$DB"
```

```text
{"ok":true,"request_id":"r","credits":42}
```

### Command 4: key `k` with amount 72 (exit status 2)

```bash
printf '%s' '{"op":"reserve","tenant_id":"A","account_id":"wallet","request_id":"r","idempotency_key":"k","amount":72}' | node src/cli.mjs "$DB"
```

```text
{"ok":false,"code":"CONFLICT","detail":"The idempotency key was already used for a different command"}
```

Direct readback, using the same query as above:

```text
tenant  account  available  reserved  spent  granted
------  -------  ---------  --------  -----  -------
A       wallet          42        71      0      113
result_rows
-----------
          1
```

| Tenant A               | Predicted | Actual  | Match |
| ---------------------- | --------- | ------- | ----- |
| After command 2        | 42/71/0   | 42/71/0 | Yes   |
| After commands 3 and 4 | 42/71/0   | 42/71/0 | Yes   |

**Observations**

-   The reservation was committed although no response was sent: the commit
    ([transaction.ts](../../src/repo/transaction.ts#L11)) comes before the simulated loss
    ([app.ts](../../src/app.ts#L49-L53)).
-   Field order has no effect, because the stored payload is built from the parsed values
    ([credit.ts](../../src/service/credit.ts#L115-L119)), not from the received text.
-   Amount 72 gives a different payload under a used key, so it is refused
    ([credit.ts](../../src/service/credit.ts#L269-L277)). Balances and the result count did not change.

## Scenario 2: tenant B uses the same request ID and key

**Objective:** tenant B's `r` and `k` must be independent of tenant A's.

### Command 5: initialize with 97 (exit status 0)

```bash
printf '%s' '{"op":"init","tenant_id":"B","account_id":"wallet","credits":97}' | node src/cli.mjs "$DB"
```

```text
{"ok":true,"credits":97}
```

### Command 6: reserve 41 with request `r` and key `k` (exit status 0)

```bash
printf '%s' '{"op":"reserve","tenant_id":"B","account_id":"wallet","request_id":"r","idempotency_key":"k","amount":41}' | node src/cli.mjs "$DB"
```

```text
{"ok":true,"request_id":"r","credits":56}
```

Direct readback:

```text
tenant  account  available  reserved  spent  granted
------  -------  ---------  --------  -----  -------
A       wallet          42        71      0      113
B       wallet          56        41      0       97
result_rows
-----------
          2
```

| After command 6 | Predicted | Actual  | Match |
| --------------- | --------- | ------- | ----- |
| Tenant B        | 56/41/0   | 56/41/0 | Yes   |
| Tenant A        | 42/71/0   | 42/71/0 | Yes   |

**Observations**

-   B received its own result, not A's stored answer, and A's balances did not change.
-   Keys and reservations are looked up by tenant and account as well
    ([repo/credit.ts](../../src/repo/credit.ts#L42-L68)), and the tables are unique per tenant and account
    ([migration](../../src/infra/migrations/20261202000001-scope-and-constrain-credit-tables.ts#L100-L121)).

## Scenario 3: tenant A settles 29 and loses the response

**Objective:** the settlement must charge once, through a restart and a new key, and must refuse a changed usage.

### Command 7: settle 29 with key `s`, response lost (exit status 86)

```bash
printf '%s' '{"op":"settle","tenant_id":"A","account_id":"wallet","request_id":"r","idempotency_key":"s","actual_usage":29}' | ASSESSMENT_FAIL_AT=after-result-before-response node src/cli.mjs "$DB"
```

No standard output.

Direct readback:

```text
tenant  account  available  reserved  spent  granted
------  -------  ---------  --------  -----  -------
A       wallet          84         0     29      113
B       wallet          56        41      0       97
result_rows
-----------
          3
```

### Command 8: the same settlement in a new process (exit status 0)

```bash
printf '%s' '{"op":"settle","tenant_id":"A","account_id":"wallet","request_id":"r","idempotency_key":"s","actual_usage":29}' | node src/cli.mjs "$DB"
```

```text
{"ok":true,"credits":84}
```

### Command 9: the same settlement with new key `s2` (exit status 0)

```bash
printf '%s' '{"op":"settle","tenant_id":"A","account_id":"wallet","request_id":"r","idempotency_key":"s2","actual_usage":29}' | node src/cli.mjs "$DB"
```

```text
{"ok":true,"credits":84}
```

Direct readback:

```text
tenant  account  available  reserved  spent  granted
------  -------  ---------  --------  -----  -------
A       wallet          84         0     29      113
B       wallet          56        41      0       97
result_rows
-----------
          4
```

### Command 10: usage changed to 30 with fresh key `s3` (exit status 2)

```bash
printf '%s' '{"op":"settle","tenant_id":"A","account_id":"wallet","request_id":"r","idempotency_key":"s3","actual_usage":30}' | node src/cli.mjs "$DB"
```

```text
{"ok":false,"code":"CONFLICT","detail":"The reservation was already settled with different usage"}
```

| Final balances | Predicted | Actual  | Match |
| -------------- | --------- | ------- | ----- |
| Tenant A       | 84/0/29   | 84/0/29 | Yes   |
| Tenant B       | 56/41/0   | 56/41/0 | Yes   |

**Observations**

-   The settlement was committed by command 7; the account, reservation and result are written in one transaction
    ([credit.ts](../../src/service/credit.ts#L190-L214)).
-   Command 8 was answered from the result stored under `s`
    ([credit.ts](../../src/service/credit.ts#L169-L179)).
-   Command 9 charged nothing but did add a result row under `s2`
    ([credit.ts](../../src/service/credit.ts#L232-L258)).
-   Command 10 was refused because the recorded usage is 29
    ([credit.ts](../../src/service/credit.ts#L238-L240)). A full database dump taken before and after it was identical.

## Final database readback

```bash
sqlite3 -readonly -header -column "$DB" "SELECT * FROM accounts ORDER BY tenant, account"
```

```text
tenant  account  available  reserved  spent  granted  grant_source
------  -------  ---------  --------  -----  -------  ------------
A       wallet          84         0     29      113  init
B       wallet          56        41      0       97  init
```

```bash
sqlite3 -readonly -header -column -nullvalue NULL "$DB" "SELECT * FROM reservations ORDER BY tenant, account, request_id"
```

```text
request_id  tenant  account  amount   state    actual_usage
----------  ------  -------  ------  --------  ------------
r           A       wallet       71  settled             29
r           B       wallet       41  reserved  NULL
```

```bash
sqlite3 -readonly -header -column "$DB" "SELECT tenant, account, op_key, request_id, payload, result_json FROM results ORDER BY rowid"
```

```text
tenant  account  op_key  request_id       payload                       result_json
------  -------  ------  ----------  ------------------  -----------------------------------------
A       wallet   k       r           ["reserve","r",71]  {"ok":true,"request_id":"r","credits":42}
B       wallet   k       r           ["reserve","r",41]  {"ok":true,"request_id":"r","credits":56}
A       wallet   s       r           ["settle","r",29]   {"ok":true,"credits":84}
A       wallet   s2      r           ["settle","r",29]   {"ok":true,"credits":84}
```

## Verification summary

| Command | What it does              | Predicted exit | Actual exit | Standard output |
| ------- | ------------------------- | -------------- | ----------- | --------------- |
| 1       | A: init 113               | 0              | 0           | Match           |
| 2       | A: reserve 71, lost       | 86             | 86          | Match (none)    |
| 3       | A: reordered retry        | 0              | 0           | Match           |
| 4       | A: key `k`, amount 72     | 2              | 2           | Match           |
| 5       | B: init 97                | 0              | 0           | Match           |
| 6       | B: reserve 41             | 0              | 0           | Match           |
| 7       | A: settle 29, lost        | 86             | 86          | Match (none)    |
| 8       | A: settle retry, key `s`  | 0              | 0           | Match           |
| 9       | A: settle retry, key `s2` | 0              | 0           | Match           |
| 10      | A: settle 30, key `s3`    | 2              | 2           | Match           |

**15 checks (10 command results and 5 balances), 0 differences.** Nothing was written to standard error, and no
application code was changed.

How to read this result:

-   The exact output and exit status of each command were added to the predictions by Claude Code from reading the code,
    before the run, as that file says. The author's own predictions in the same file also held.
-   The comparison was done by [trace-original.sh](trace-original.sh). The last section of the trace, the predictions'
    commit time, was added right after the script finished.
