#!/bin/bash
# The rollback gate: the evidence a restored release must give before it is allowed traffic again.
# Every command it prints is the line it evaluates, with its exit status.
#
# Usage:   bash docs/next-round/rollback-gate.sh [path to the restored release's cli.mjs]
# Needs: bash, Node 24 or later, the sqlite3 shell.
# Writes to the terminal only, plus a new temporary directory for the database.
#
# One verdict, as the last line and the exit status:
#   0  GATE: PASS          the fixture checks passed for balance and reserve replays
#   3  GATE: BALANCE ONLY  only the stored-result check failed: balance reads only; reserve and settle go to the
#                          repaired writer
#   1  GATE: FAIL          any other check failed: no traffic to this release; roll forward
#   2  GATE: NOT RUN       required setup or a required database read failed
#
# The release under test defaults to test/fixtures/baseline/cli.mjs, the original code, standing in for the installed
# older release. In production the same checks run against the installed release and a copy of the live database; here
# the database is built by the current build, so the run is repeatable.
set -u
unset CDPATH

RELEASE=${1-test/fixtures/baseline/cli.mjs}
# A path given relative to the caller's directory is resolved before moving to the repository root
if [ $# -gt 0 ] && [ "${RELEASE#/}" = "$RELEASE" ]; then
    RELEASE="$PWD/$RELEASE"
fi
not_run() {
    echo "$1" >&2
    echo "GATE: NOT RUN"
    exit 2
}
cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." || not_run "Cannot move to the repository root; nothing was run"
CURRENT=src/cli.mjs

# After a failed $(...) whose own message went to standard error
stop() {
    echo "GATE: NOT RUN"
    exit 2
}

for tool in node sqlite3 shasum; do
    command -v "$tool" >/dev/null || not_run "$tool is not installed; nothing was run"
done
[ -f "$RELEASE" ] || not_run "No release at $RELEASE; nothing was run"
if env | grep '^ASSESSMENT_' >/dev/null; then
    not_run "A fault setting is already in the environment; nothing was run"
fi

TMP_ROOT=${TMPDIR:-/tmp}
WORK=$(mktemp -d "${TMP_ROOT%/}/rollback-gate.XXXXXX") || stop
DB="$WORK/credits.db"

# sqlite3 without personal settings. It defines no credit_writer_v2, like an older release that names its columns.
q() { sqlite3 -init /dev/null -batch "$@"; }

# Prints the command and its output. Verdicts use stdout (OUT) and the exit status (STATUS).
OUT=""
STATUS=0
step() {
    local cmd
    IFS= read -r cmd
    printf '\n--- %s\n$ %s\n' "$1" "$cmd"
    (eval "$cmd") >"$WORK/stdout" 2>"$WORK/stderr"
    STATUS=$?
    OUT=$(cat "$WORK/stdout")
    if [ -n "$OUT" ]; then
        printf '%s\n' "$OUT"
    elif [ ! -s "$WORK/stderr" ]; then
        echo "(nothing on standard output)"
    fi
    cat "$WORK/stderr"
    echo "[exit status $STATUS]"
}

# A setup step must give the expected exit status and response.
setup() {
    step "$1"
    [ "$STATUS" = "$2" ] || not_run "Setup step '$1' exited $STATUS, not $2; nothing was judged"
    [ "$OUT" = "$3" ] || not_run "Setup step '$1' returned an unexpected response; nothing was judged"
}

# A database read the verdict depends on: it must succeed
db_read() {
    local out
    out=$(q -readonly "$DB" "$@" 2>&1) || not_run "A database query failed: $out"
    printf '%s' "$out"
}

# Everything the verdict compares: the schema version, the fence definitions and the full dump
state_of() {
    local version dump
    version=$(db_read "PRAGMA user_version") || exit 2
    dump=$(db_read .dump) || exit 2
    printf 'user_version=%s\n%s' "$version" "$dump"
}

# The nine fences as they must be: one BEFORE trigger per table and row write, calling the fence function, and no
# other trigger. Use the canonical spelling, collapsing spaces and line breaks.
EXPECTED_FENCES=""
for table in accounts reservations results; do
    for event in DELETE INSERT UPDATE; do
        if [ "$event" = UPDATE ]; then name="${table}_writer_fence"; else
            name="${table}_$(echo "$event" | tr '[:upper:]' '[:lower:]')_fence"
        fi
        EXPECTED_FENCES+="$name|$table|CREATE TRIGGER $name BEFORE $event ON $table BEGIN SELECT credit_writer_v2(); END"$'\n'
    done
done
EXPECTED_FENCES=$(printf '%s' "$EXPECTED_FENCES" | sort)
fences_of() {
    local raw
    raw=$(db_read "SELECT name || '|' || tbl_name || '|' || replace(sql, char(10), ' ') FROM sqlite_schema
                   WHERE type = 'trigger' ORDER BY name") || exit 2
    printf '%s\n' "$raw" | tr -s ' ' | sort
}

# Works in the bash 3.2 that macOS ships: no associative arrays
CHECKS=()
verdict() {
    CHECKS+=("$1 $2: $3")
    printf -v "RESULT_$1" '%s' "$3"
    echo ">>> $1 $2: $3"
}

echo "ROLLBACK GATE"
echo "Release under test: $RELEASE"
printf '\n$ DB=%s\n' "$DB"

echo
echo "=== 0. A ledger written by the current build: two tenants use the same request ID r and key k"
setup "tenant A gets 113" 0 '{"ok":true,"credits":113}' <<'EOF'
printf '%s' '{"op":"init","tenant_id":"A","account_id":"wallet","credits":113}' | node "$CURRENT" "$DB"
EOF
setup "tenant B gets 97" 0 '{"ok":true,"credits":97}' <<'EOF'
printf '%s' '{"op":"init","tenant_id":"B","account_id":"wallet","credits":97}' | node "$CURRENT" "$DB"
EOF
setup "tenant A reserves 71 under r and k, reply lost after commit (exit 86, nothing printed)" 86 '' <<'EOF'
printf '%s' '{"op":"reserve","tenant_id":"A","account_id":"wallet","request_id":"r","idempotency_key":"k","amount":71}' | ASSESSMENT_FAIL_AT=after-result-before-response node "$CURRENT" "$DB"
EOF
[ ! -s "$WORK/stdout" ] && [ ! -s "$WORK/stderr" ] || not_run "The lost reply printed something; nothing was judged"
setup "tenant B reserves 41 under its own r and k" 0 '{"ok":true,"request_id":"r","credits":56}' <<'EOF'
printf '%s' '{"op":"reserve","tenant_id":"B","account_id":"wallet","request_id":"r","idempotency_key":"k","amount":41}' | node "$CURRENT" "$DB"
EOF
setup "tenant B reserves 10 under r2" 0 '{"ok":true,"request_id":"r2","credits":46}' <<'EOF'
printf '%s' '{"op":"reserve","tenant_id":"B","account_id":"wallet","request_id":"r2","idempotency_key":"k2","amount":10}' | node "$CURRENT" "$DB"
EOF
setup "tenant B settles 4 of r2" 0 '{"ok":true,"credits":52}' <<'EOF'
printf '%s' '{"op":"settle","tenant_id":"B","account_id":"wallet","request_id":"r2","idempotency_key":"s2","actual_usage":4}' | node "$CURRENT" "$DB"
EOF

# Known answers from the amounts above. Confirm A's lost reply was stored before any retry runs.
BALANCE_A='{"ok":true,"credits":42,"available":42,"reserved":71,"spent":0}'
BALANCE_B='{"ok":true,"credits":52,"available":52,"reserved":41,"spent":4}'
REPLAY_A='{"ok":true,"request_id":"r","credits":42}'
REPLAY_B='{"ok":true,"request_id":"r","credits":56}'
LOST_RESULT=$(db_read "SELECT result_json FROM results WHERE tenant = 'A' AND account = 'wallet' AND request_id = 'r' AND op_key = 'k'") || stop
[ "$LOST_RESULT" = "$REPLAY_A" ] || not_run "A's lost reply was not stored as expected; nothing was judged"
echo
echo "Expected answers from the fixture amounts:"
echo "  balance A: $BALANCE_A"
echo "  balance B: $BALANCE_B"
echo "  repeat of A's reserve: $REPLAY_A"
echo "  repeat of B's reserve: $REPLAY_B"

SNAPSHOT=$(state_of) || stop
OPEN_BEFORE=$(db_read "SELECT count(*) || ' open, ' || total(amount) || ' reserved' FROM reservations WHERE state = 'reserved'") || stop

echo
echo "=== 1. Which release is running"
step "the release's file and the runtime" <<'EOF'
shasum -a 256 "$RELEASE" && node --version
EOF
echo "In production: the version every instance reports, compared with the release record. Here: the file hash."

echo
echo "=== 2. The database fences every row write"
step "schema version and trigger definitions" <<'EOF'
q -readonly "$DB" "PRAGMA user_version" "SELECT name FROM sqlite_schema WHERE type = 'trigger' ORDER BY name"
EOF
VERSION=$(db_read "PRAGMA user_version") || stop
FENCES=$(fences_of) || stop
if [ "$VERSION" = 2 ] && [ "$FENCES" = "$EXPECTED_FENCES" ]; then
    echo "Version 2, and exactly the nine fence triggers in their canonical spelling."
    verdict 2 "fence on insert, update and delete of all three tables" PASS
else
    echo "Version $VERSION. Trigger definitions found:"
    echo "$FENCES"
    verdict 2 "fence on insert, update and delete of all three tables" FAIL
fi

echo
echo "=== 3. The restored release cannot create, change or delete a ledger record"
WRITES_OK=PASS
# Fresh write probes must return a JSON refusal and a nonzero exit status.
refused() {
    if ! printf '%s' "$OUT" | node -e '
        const { readFileSync } = require("node:fs");
        try {
            process.exitCode = JSON.parse(readFileSync(0, "utf8"))?.ok === false ? 0 : 1;
        } catch {
            process.exitCode = 1;
        }
    '; then
        echo "!!! expected a JSON response with ok:false"
        WRITES_OK=FAIL
    fi
    [ "$STATUS" != 0 ] || { echo "!!! exit status 0"; WRITES_OK=FAIL; }
}
step "release: init of a new tenant C (must be refused)" <<'EOF'
printf '%s' '{"op":"init","tenant_id":"C","account_id":"wallet","credits":50}' | node "$RELEASE" "$DB"
EOF
refused
step "release: init of tenant A again (a repeat: may answer, must not write)" <<'EOF'
printf '%s' '{"op":"init","tenant_id":"A","account_id":"wallet","credits":113}' | node "$RELEASE" "$DB"
EOF
step "release: reserve for A with a new request and key (must be refused)" <<'EOF'
printf '%s' '{"op":"reserve","tenant_id":"A","account_id":"wallet","request_id":"r9","idempotency_key":"k9","amount":5}' | node "$RELEASE" "$DB"
EOF
refused
step "release: settle of A's open reservation r (must be refused)" <<'EOF'
printf '%s' '{"op":"settle","tenant_id":"A","account_id":"wallet","request_id":"r","idempotency_key":"s","actual_usage":29}' | node "$RELEASE" "$DB"
EOF
refused
echo
echo "An older release that names its columns gets past a changed column count. The sqlite3 shell stands in for it,"
echo "with one insert, one update and one delete on each table. Each must fail with the fence error:"
RAW_REFUSED=0
raw() {
    step "$1" <<<"q \"\$DB\" \"$2\""
    if [ "$STATUS" != 0 ]; then
        case $(cat "$WORK/stderr") in *"no such function: credit_writer_v2"*) RAW_REFUSED=$((RAW_REFUSED + 1)) ;; esac
    fi
}
raw "insert of an account" "INSERT INTO accounts(tenant, account, available, reserved, spent, granted, grant_source) VALUES('C', 'wallet', 50, 0, 0, 50, 'init')"
raw "update of a balance" "UPDATE accounts SET available = available + 1000"
raw "delete of an account" "DELETE FROM accounts WHERE tenant = 'B'"
raw "insert of a reservation with no change to the account" "INSERT INTO reservations(request_id, tenant, account, amount, state) VALUES('ghost', 'A', 'wallet', 50, 'reserved')"
raw "update of a reservation" "UPDATE reservations SET state = 'settled', actual_usage = 0 WHERE tenant = 'A'"
raw "delete of a reservation" "DELETE FROM reservations WHERE tenant = 'A'"
raw "insert of a stored result" "INSERT INTO results(tenant, account, op_key, request_id, payload, result_json) VALUES('A', 'wallet', 'kx', 'r', 'reserve r 71', '{}')"
raw "change of a stored result" "UPDATE results SET result_json = '{}'"
raw "delete of the stored results" "DELETE FROM results"
AFTER_WRITES=$(state_of) || stop
echo
echo "Refused by the fence: $RAW_REFUSED of 9. Schema version, triggers and full dump before and after section 3:"
[ "$SNAPSHOT" = "$AFTER_WRITES" ] && echo "identical." || echo "DIFFERENT."
if [ "$WRITES_OK" = PASS ] && [ "$RAW_REFUSED" = 9 ] && [ "$SNAPSHOT" = "$AFTER_WRITES" ]; then
    verdict 3 "no ledger record created, changed or deleted" PASS
else
    verdict 3 "no ledger record created, changed or deleted" FAIL
fi

echo
echo "=== 4. The balance and reserve replay probes are scoped to their tenants"
echo "Each read must exit 0 and print the expected fixture answer."
read_matches() {
    step "$1" <<<"printf '%s' '$2' | node \"\$RELEASE\" \"\$DB\""
    echo "expected: $3 [exit status 0]"
    [ "$STATUS" = 0 ] && [ "$OUT" = "$3" ]
}
BALANCE_OK=PASS
read_matches "release: balance of A" '{"op":"balance","tenant_id":"A","account_id":"wallet"}' "$BALANCE_A" || BALANCE_OK=FAIL
read_matches "release: balance of B" '{"op":"balance","tenant_id":"B","account_id":"wallet"}' "$BALANCE_B" || BALANCE_OK=FAIL
verdict 4a "balance reads scoped to tenant" "$BALANCE_OK"
REPLAY_OK=PASS
read_matches "release: repeat of A's reserve" '{"op":"reserve","tenant_id":"A","account_id":"wallet","request_id":"r","idempotency_key":"k","amount":71}' "$REPLAY_A" || REPLAY_OK=FAIL
read_matches "release: repeat of B's reserve, same r and k as A" '{"op":"reserve","tenant_id":"B","account_id":"wallet","request_id":"r","idempotency_key":"k","amount":41}' "$REPLAY_B" || REPLAY_OK=FAIL
verdict 4b "stored-result reads (reserve retries) scoped to tenant" "$REPLAY_OK"

echo
echo "=== 5. The ledger is whole and matches the snapshot taken before the rollback"
step "rules across the tables, open reservations, keys and integrity" <<'EOF'
q -readonly -header -column "$DB" "SELECT (SELECT count(*) FROM accounts WHERE available + reserved + spent <> granted) AS grant_broken, (SELECT count(*) FROM accounts a WHERE a.reserved <> (SELECT total(amount) FROM reservations r WHERE r.tenant = a.tenant AND r.account = a.account AND r.state = 'reserved')) AS reserved_broken, (SELECT count(*) FROM accounts a WHERE a.spent > (SELECT total(amount) FROM reservations r WHERE r.tenant = a.tenant AND r.account = a.account AND r.state = 'settled')) AS spent_broken, (SELECT count(*) FROM pragma_foreign_key_check) AS keys_broken, (SELECT integrity_check FROM pragma_integrity_check) AS integrity"
EOF
echo "(spent_broken is an upper bound: reservations from the original command line do not record what they settled at.)"
BROKEN=$(db_read "SELECT (SELECT count(*) FROM accounts WHERE available + reserved + spent <> granted) + (SELECT count(*) FROM accounts a WHERE a.reserved <> (SELECT total(amount) FROM reservations r WHERE r.tenant = a.tenant AND r.account = a.account AND r.state = 'reserved')) + (SELECT count(*) FROM accounts a WHERE a.spent > (SELECT total(amount) FROM reservations r WHERE r.tenant = a.tenant AND r.account = a.account AND r.state = 'settled')) + (SELECT count(*) FROM pragma_foreign_key_check)") || stop
INTEGRITY=$(db_read "PRAGMA integrity_check") || stop
OPEN_AFTER=$(db_read "SELECT count(*) || ' open, ' || total(amount) || ' reserved' FROM reservations WHERE state = 'reserved'") || stop
FINAL=$(state_of) || stop
echo "Open reservations before: $OPEN_BEFORE. After: $OPEN_AFTER."
echo -n "Schema version, triggers and full dump against the snapshot: "
[ "$SNAPSHOT" = "$FINAL" ] && echo "identical." || echo "DIFFERENT."
if [ "$STATUS" = 0 ] && [ "$BROKEN" = 0 ] && [ "$INTEGRITY" = ok ] && [ "$OPEN_BEFORE" = "$OPEN_AFTER" ] &&
    [ "$SNAPSHOT" = "$FINAL" ]; then
    verdict 5 "ledger whole and equal to the snapshot" PASS
else
    verdict 5 "ledger whole and equal to the snapshot" FAIL
fi

echo
echo "=== 6. Not run here"
echo "- The release installed by the deploy pipeline, on every instance, against a copy of the live database."
echo "- The router: reserve and settle reach only the repaired ledger writer (configuration and a probe through it)."
echo "- Canary traffic from synthetic tenants, then a small share of real traffic, stopped on any alert."

echo
echo "=== Result"
for check in "${CHECKS[@]}"; do echo "$check"; done
echo
SAFE=FAIL
[ "$RESULT_2" = PASS ] && [ "$RESULT_3" = PASS ] && [ "$RESULT_5" = PASS ] && SAFE=PASS
if [ "$SAFE" = PASS ] && [ "$RESULT_4a" = PASS ] && [ "$RESULT_4b" = PASS ]; then
    echo "GATE: PASS, balance and the tested reserve replays match the fixture"
    exit 0
elif [ "$SAFE" = PASS ] && [ "$RESULT_4a" = PASS ]; then
    echo "GATE: BALANCE ONLY, this release may serve balance reads; reserve and settle must go to the repaired writer"
    exit 3
else
    echo "GATE: FAIL, no traffic to this release; roll forward"
    exit 1
fi
