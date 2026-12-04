#!/bin/bash
# Runs the follow-up trace once. Every command it prints is the line it evaluates.
#
# Usage, from any directory:   bash docs/follow-up/trace.sh
# Needs: bash, git, Node 24 or later, the sqlite3 shell.
# Writes to the terminal only, plus a new temporary directory for the database. It never changes trace.txt.
# This is the portable copy of trace-original.sh, which produced trace.txt.
set -u
unset CDPATH
cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." || exit 1
export GIT_PAGER=cat

for tool in git node sqlite3; do
    if ! command -v "$tool" >/dev/null; then
        echo "$tool is not installed; nothing was run" >&2
        exit 1
    fi
done

if env | grep -q '^ASSESSMENT_'; then
    echo "A fault setting is already in the environment; nothing was run" >&2
    exit 1
fi

TMP_ROOT=${TMPDIR:-/tmp}
WORK=$(mktemp -d "${TMP_ROOT%/}/follow-up.XXXXXX") || exit 1
OUT="$WORK/out"
mkdir "$OUT" || exit 1
DB="$WORK/credits.db"

# Prints a command, then runs it
show() {
    local cmd
    IFS= read -r cmd
    printf '$ %s\n' "$cmd"
    eval "$cmd" 2>&1
}

# One numbered command of the trace: standard output, standard error and exit status are kept apart
n=0
step() {
    n=$((n + 1))
    local cmd status
    IFS= read -r cmd
    printf '\n--- Command %s: %s\n$ %s\n' "$n" "$1" "$cmd"
    eval "$cmd" >"$OUT/$n.out" 2>"$OUT/$n.err"
    status=$?
    echo "$status" >"$OUT/$n.status"
    if [ -s "$OUT/$n.out" ]; then cat "$OUT/$n.out"; else echo "(nothing on standard output)"; fi
    if [ -s "$OUT/$n.err" ]; then
        echo "[standard error]"
        cat "$OUT/$n.err"
    fi
    echo "[exit status $status]"
}

balances_of() {
    # -list -noheader: a personal ~/.sqliterc must not change what is compared
    sqlite3 -readonly -list -noheader "$DB" "SELECT available || '/' || reserved || '/' || spent FROM accounts WHERE tenant='$1'"
}

checkpoint() {
    printf '\n--- Direct readback %s\n' "$1"
    show <<'EOF'
sqlite3 -readonly -header -column "$DB" "SELECT tenant, account, available, reserved, spent, granted FROM accounts ORDER BY tenant" "SELECT count(*) AS result_rows FROM results"
EOF
}

echo "FOLLOW-UP TRACE"
echo "Each numbered command is its own Node process, so every retry is a retry after a process restart."
echo "Readbacks use the sqlite3 shell, read only, without the application code."
echo
echo "=== Setup"
show <<'EOF'
date '+%Y-%m-%dT%H:%M:%S%z'
EOF
show <<'EOF'
git rev-parse --abbrev-ref HEAD && git rev-parse HEAD
EOF
echo "# No output below means the code is the same as in the submitted commit"
show <<'EOF'
git diff --stat 611186460a0e832e68b428a0b547cc11602057b9 -- src package.json
EOF
show <<'EOF'
node -v && sqlite3 --version
EOF
printf '$ DB=%s\n' "$DB"
show <<'EOF'
test -e "$DB" && echo "database exists" || echo "database does not exist yet"
EOF

echo
echo "=== Step 1: tenant A reserves 71 and loses the response"
step "initialize tenant A with 113" <<'EOF'
printf '%s' '{"op":"init","tenant_id":"A","account_id":"wallet","credits":113}' | node src/cli.mjs "$DB"
EOF
step "reserve 71, response lost after commit" <<'EOF'
printf '%s' '{"op":"reserve","tenant_id":"A","account_id":"wallet","request_id":"r","idempotency_key":"k","amount":71}' | ASSESSMENT_FAIL_AT=after-result-before-response node src/cli.mjs "$DB"
EOF
checkpoint "after command 2"
a_after_2=$(balances_of A)
step "the same command with its fields in another order" <<'EOF'
printf '%s' '{"amount":71,"idempotency_key":"k","request_id":"r","account_id":"wallet","tenant_id":"A","op":"reserve"}' | node src/cli.mjs "$DB"
EOF
step "key k again with amount 72" <<'EOF'
printf '%s' '{"op":"reserve","tenant_id":"A","account_id":"wallet","request_id":"r","idempotency_key":"k","amount":72}' | node src/cli.mjs "$DB"
EOF
checkpoint "after command 4"
a_after_4=$(balances_of A)

echo
echo "=== Step 2: tenant B uses the same request ID and key"
step "initialize tenant B with 97" <<'EOF'
printf '%s' '{"op":"init","tenant_id":"B","account_id":"wallet","credits":97}' | node src/cli.mjs "$DB"
EOF
step "reserve 41 with request r and key k" <<'EOF'
printf '%s' '{"op":"reserve","tenant_id":"B","account_id":"wallet","request_id":"r","idempotency_key":"k","amount":41}' | node src/cli.mjs "$DB"
EOF
checkpoint "after command 6"
b_after_6=$(balances_of B)

echo
echo "=== Step 3: tenant A settles 29 and loses the response"
step "settle usage 29 with key s, response lost after commit" <<'EOF'
printf '%s' '{"op":"settle","tenant_id":"A","account_id":"wallet","request_id":"r","idempotency_key":"s","actual_usage":29}' | ASSESSMENT_FAIL_AT=after-result-before-response node src/cli.mjs "$DB"
EOF
checkpoint "after command 7"
step "the same settlement again, in a new process" <<'EOF'
printf '%s' '{"op":"settle","tenant_id":"A","account_id":"wallet","request_id":"r","idempotency_key":"s","actual_usage":29}' | node src/cli.mjs "$DB"
EOF
step "the same settlement with new key s2" <<'EOF'
printf '%s' '{"op":"settle","tenant_id":"A","account_id":"wallet","request_id":"r","idempotency_key":"s2","actual_usage":29}' | node src/cli.mjs "$DB"
EOF
checkpoint "after command 9"
before_10=$(sqlite3 -readonly "$DB" .dump)
step "usage changed to 30, fresh key s3" <<'EOF'
printf '%s' '{"op":"settle","tenant_id":"A","account_id":"wallet","request_id":"r","idempotency_key":"s3","actual_usage":30}' | node src/cli.mjs "$DB"
EOF
after_10=$(sqlite3 -readonly "$DB" .dump)

echo
echo "=== Final state, read directly from the database"
show <<'EOF'
sqlite3 -readonly -header -column "$DB" "SELECT * FROM accounts ORDER BY tenant, account"
EOF
echo
show <<'EOF'
sqlite3 -readonly -header -column -nullvalue NULL "$DB" "SELECT * FROM reservations ORDER BY tenant, account, request_id"
EOF
echo
show <<'EOF'
sqlite3 -readonly -header -column "$DB" "SELECT tenant, account, op_key, request_id, payload, result_json FROM results ORDER BY rowid"
EOF

echo
echo "=== Comparison with docs/follow-up/predictions.md"
echo "Exit status and exact standard output of each command, against the table in that file:"
compared=0
differences=0
while IFS='|' read -r _ number _ expected_exit expected_out _; do
    number=$(echo "$number" | xargs)
    expected_exit=$(echo "$expected_exit" | xargs)
    # Trim spaces and the backticks; xargs would remove the quotes inside the JSON
    expected_out=$(printf '%s' "$expected_out" | sed -e 's/^ *//' -e 's/ *$//' -e 's/^`//' -e 's/`$//')
    [ "$expected_out" = "none" ] && expected_out=""
    actual_exit=$(cat "$OUT/$number.status")
    actual_out=$(cat "$OUT/$number.out")
    compared=$((compared + 1))
    if [ "$expected_exit" = "$actual_exit" ] && [ "$expected_out" = "$actual_out" ]; then
        echo "  command $number: match"
    else
        differences=$((differences + 1))
        echo "  command $number: DIFFERENT (predicted exit $expected_exit '$expected_out', got exit $actual_exit '$actual_out')"
    fi
done < <(grep -E '^\| [0-9]+ ' docs/follow-up/predictions.md)

echo "Balances (available/reserved/spent):"
balance_check() {
    compared=$((compared + 1))
    if [ "$2" = "$3" ]; then
        echo "  $1: predicted $2, actual $3, match"
    else
        differences=$((differences + 1))
        echo "  $1: predicted $2, actual $3, DIFFERENT"
    fi
}
final_prediction() {
    awk -F'|' -v tenant="$1" '{ gsub(/ /, "") } $2 == tenant { print $3 "/" $4 "/" $5 }' docs/follow-up/predictions.md
}
balance_check "A after the lost reservation" "42/71/0" "$a_after_2"
balance_check "A after the retry and the conflict" "42/71/0" "$a_after_4"
balance_check "B after its reservation" "56/41/0" "$b_after_6"
balance_check "A final" "$(final_prediction A)" "$(balances_of A)"
balance_check "B final" "$(final_prediction B)" "$(balances_of B)"
echo
echo "Checks against the predictions: $compared, differences: $differences"
echo
echo "Also checked, beyond the predictions: a full database dump taken before and after command 10 is"
[ "$before_10" = "$after_10" ] && echo "identical." || echo "DIFFERENT."
