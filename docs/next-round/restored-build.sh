#!/bin/bash
# A reply is lost after a commit, an older build is put back, then the current build settles.
# Every command it prints is the line it evaluates.
#
# Usage, from any directory:   bash docs/next-round/restored-build.sh
# Needs: bash, Node 24 or later, the sqlite3 shell.
# Writes to the terminal only, plus a new temporary directory for the database.
#
# "Current build" is src/cli.mjs. "Restored build" is test/fixtures/baseline/cli.mjs, the original code the
# submission repaired, standing in for the release that is put back.
set -u
unset CDPATH
cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." || exit 1

for tool in node sqlite3; do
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
WORK=$(mktemp -d "${TMP_ROOT%/}/next-round.XXXXXX") || exit 1
DB="$WORK/credits.db"

# Prints a title and one command, then runs it with standard output and error together
step() {
    local cmd output status
    IFS= read -r cmd
    printf '\n--- %s\n$ %s\n' "$1" "$cmd"
    output=$(eval "$cmd" 2>&1)
    status=$?
    if [ -n "$output" ]; then echo "$output"; else echo "(nothing on standard output)"; fi
    echo "[exit status $status]"
}

echo "LOST REPLY, THEN A RESTORED BUILD"
echo "Every command is its own process. Readbacks use the sqlite3 shell, read only, without either build."
printf '\n$ DB=%s\n' "$DB"

echo
echo "=== 1. Current build: the reservation commits and the reply is lost"
step "initialize tenant A with 113" <<'EOF'
printf '%s' '{"op":"init","tenant_id":"A","account_id":"wallet","credits":113}' | node src/cli.mjs "$DB"
EOF
step "initialize tenant B with 97" <<'EOF'
printf '%s' '{"op":"init","tenant_id":"B","account_id":"wallet","credits":97}' | node src/cli.mjs "$DB"
EOF
step "reserve 71 for request r under reservation key k, reply lost after commit" <<'EOF'
printf '%s' '{"op":"reserve","tenant_id":"A","account_id":"wallet","request_id":"r","idempotency_key":"k","amount":71}' | ASSESSMENT_FAIL_AT=after-result-before-response node src/cli.mjs "$DB"
EOF

readback() {
    step "direct readback: $1" <<'EOF'
sqlite3 -readonly -header -column -nullvalue NULL "$DB" "PRAGMA user_version" "SELECT tenant, account, available, reserved, spent FROM accounts ORDER BY tenant" "SELECT tenant, account, request_id, amount, state, actual_usage FROM reservations ORDER BY tenant" "SELECT tenant, account, op_key, request_id, payload, result_json FROM results ORDER BY rowid"
EOF
}
readback "the committed reservation"
before=$(sqlite3 -readonly "$DB" .dump)

echo
echo "=== 2. The release is rolled back: the restored build reads the same file"
step "restored build reads the balance of tenant A" <<'EOF'
printf '%s' '{"op":"balance","tenant_id":"A","account_id":"wallet"}' | node test/fixtures/baseline/cli.mjs "$DB"
EOF
step "restored build repeats the reserve of tenant A" <<'EOF'
printf '%s' '{"op":"reserve","tenant_id":"A","account_id":"wallet","request_id":"r","idempotency_key":"k","amount":71}' | node test/fixtures/baseline/cli.mjs "$DB"
EOF
step "restored build: tenant B sends its own request r under key k" <<'EOF'
printf '%s' '{"op":"reserve","tenant_id":"B","account_id":"wallet","request_id":"r","idempotency_key":"k","amount":41}' | node test/fixtures/baseline/cli.mjs "$DB"
EOF
step "restored build tries to settle tenant A" <<'EOF'
printf '%s' '{"op":"settle","tenant_id":"A","account_id":"wallet","request_id":"r","idempotency_key":"s","actual_usage":29}' | node test/fixtures/baseline/cli.mjs "$DB"
EOF
after=$(sqlite3 -readonly "$DB" .dump)
echo
echo "Database dump before and after the four restored-build commands:"
[ "$before" = "$after" ] && echo "identical." || echo "DIFFERENT."

echo
echo "=== 3. The current build settles once"
step "settle usage 29 under settlement key s, reply lost after commit" <<'EOF'
printf '%s' '{"op":"settle","tenant_id":"A","account_id":"wallet","request_id":"r","idempotency_key":"s","actual_usage":29}' | ASSESSMENT_FAIL_AT=after-result-before-response node src/cli.mjs "$DB"
EOF
step "the same settlement again, in a new process" <<'EOF'
printf '%s' '{"op":"settle","tenant_id":"A","account_id":"wallet","request_id":"r","idempotency_key":"s","actual_usage":29}' | node src/cli.mjs "$DB"
EOF
step "the same settlement under new settlement key s2" <<'EOF'
printf '%s' '{"op":"settle","tenant_id":"A","account_id":"wallet","request_id":"r","idempotency_key":"s2","actual_usage":29}' | node src/cli.mjs "$DB"
EOF
readback "the final state"
