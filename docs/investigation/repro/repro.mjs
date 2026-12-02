// Black-box reproduction against the UNMODIFIED baseline CLI.
// Usage: node repro.mjs <baseline-checkout> <scratch-db-dir>
// Every command runs in its own OS process. Verdicts come from assertions on durable state.
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, copyFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const repo = resolve(process.argv[2]);
const dir = mkdtempSync(join(resolve(process.argv[3]), 'run-'));
const cli = join(repo, 'src/cli.mjs');
const summary = [];
let seq = 0;
const newDb = () => join(dir, `case-${++seq}.sqlite`);

const A = { tenant_id: 'a', account_id: 'wallet' };
const B = { tenant_id: 'b', account_id: 'wallet' };
const init = (s, credits = 100) => ({ op: 'init', ...s, credits });
const reserve = (s, request_id, idempotency_key, amount) => ({ op: 'reserve', ...s, request_id, idempotency_key, amount });
const settle = (s, request_id, idempotency_key, actual_usage) => ({ op: 'settle', ...s, request_id, idempotency_key, actual_usage });

const envFor = (env) => ({ ...process.env, ASSESSMENT_DELAY_MS: '', ASSESSMENT_FAIL_AT: '', ...env });
const parse = (s) => { try { return JSON.parse(s); } catch { return null; } };
const pack = (status, stdout, stderr) => ({ status, stdout: stdout.trim(), stderr, json: parse(stdout) });

function show(cmd, r, env = {}) {
  const e = Object.entries(env).map(([k, v]) => `${k}=${v} `).join('');
  console.log(`  $ ${e}cli <<< '${typeof cmd === 'string' ? cmd : JSON.stringify(cmd)}'`);
  const errLine = r.stderr.split('\n').find((l) => /Error/.test(l));
  console.log(`    exit=${r.status} stdout=${r.stdout || '(empty)'}${!r.stdout && errLine ? ` stderr=${errLine.trim()}` : ''}`);
}
function call(db, cmd, env = {}, quiet = false) {
  const input = typeof cmd === 'string' ? cmd : JSON.stringify(cmd);
  const p = spawnSync(process.execPath, [cli, db], { input, encoding: 'utf8', env: envFor(env) });
  const r = pack(p.status, p.stdout, p.stderr);
  if (!quiet) show(cmd, r, env);
  return r;
}
function callAsync(db, cmd, env = {}) {
  return new Promise((done) => {
    const p = spawn(process.execPath, [cli, db], { env: envFor(env) });
    let out = '', err = '';
    p.stdout.on('data', (d) => (out += d));
    p.stderr.on('data', (d) => (err += d));
    p.on('close', (status) => done(pack(status, out, err)));
    p.stdin.end(JSON.stringify(cmd));
  });
}
function query(db, sql) {
  const h = new DatabaseSync(db, { readOnly: true });
  try { return h.prepare(sql).all(); } finally { h.close(); }
}
// quote() shows the stored SQLite value and type, including REAL and text.
function state(db) {
  return {
    accounts: query(db, 'SELECT tenant t, account a, quote(available) av, quote(reserved) rs, quote(spent) sp FROM accounts ORDER BY 1,2'),
    reservations: query(db, 'SELECT request_id id, tenant t, account a, quote(amount) amt, state st FROM reservations ORDER BY 1'),
    results: query(db, 'SELECT op_key k FROM results ORDER BY 1'),
  };
}
function dump(db) {
  const s = state(db);
  console.log('    db accounts     : ' + (s.accounts.map((x) => `${x.t}/${x.a} avail=${x.av} res=${x.rs} spent=${x.sp}`).join(' | ') || '(none)'));
  console.log('    db reservations : ' + (s.reservations.map((x) => `${x.id}@${x.t}/${x.a} ${x.amt} ${x.st}`).join(' | ') || '(none)'));
  console.log('    db result keys  : ' + (s.results.map((x) => x.k).join(', ') || '(none)'));
}
const acct = (db, s = A) => {
  const x = state(db).accounts.find((r) => r.t === s.tenant_id && r.a === s.account_id);
  return x && { available: Number(x.av), reserved: Number(x.rs), spent: Number(x.sp) };
};
const is = (db, available, reserved, spent, s = A) => {
  const x = acct(db, s);
  return !!x && x.available === available && x.reserved === reserved && x.spent === spent;
};
const openSum = (db, s = A) => state(db).reservations
  .filter((r) => r.st === 'reserved' && r.t === s.tenant_id && r.a === s.account_id)
  .reduce((n, r) => n + Number(r.amt), 0);

async function test(id, title, expected, body) {
  console.log(`\n=== ${id}  ${title}`);
  console.log(`  contract: ${expected}`);
  const holds = await body();
  const verdict = holds ? 'holds' : 'DEFECT REPRODUCED';
  console.log(`  verdict : ${verdict}`);
  summary.push({ id, verdict, title });
}
// Fresh database with tenant a (and optionally b) granted 100.
function fresh(...scopes) {
  const db = newDb();
  for (const s of scopes.length ? scopes : [A]) call(db, init(s), {}, true);
  return db;
}

console.log(`node ${process.version} | cli: ${cli}`);
console.log('Each case starts from a fresh database; the accounts shown were initialised with 100 credits.');

// ---------- concurrency ----------
await test('C1', 'two processes reserve 70 of 100 (delay widens the supplied race window)', 'only one succeeds; available never negative', async () => {
  const db = fresh(), env = { ASSESSMENT_DELAY_MS: '500' };
  const cmds = [reserve(A, 'r1', 'k1', 70), reserve(A, 'r2', 'k2', 70)];
  const rs = await Promise.all(cmds.map((c) => callAsync(db, c, env)));
  rs.forEach((r, i) => show(cmds[i], r, env));
  dump(db);
  return rs.filter((r) => r.json?.ok).length === 1 && is(db, 30, 70, 0);
});

await test('C2', 'C1 repeated 20 times', 'zero overspends', async () => {
  let bad = 0;
  for (let i = 0; i < 20; i++) {
    const db = fresh();
    await Promise.all([1, 2].map((n) => callAsync(db, reserve(A, `r${n}`, `k${n}`, 70), { ASSESSMENT_DELAY_MS: '300' })));
    if (acct(db).available < 0) bad++;
  }
  console.log(`    overspent in ${bad}/20 trials`);
  return bad === 0;
});

await test('C3', '10 processes x 30 trials, NO injected delay (natural timing)', 'at most one 70-credit reservation per wallet', async () => {
  let bad = 0; const errors = new Map();
  for (let i = 0; i < 30; i++) {
    const db = fresh();
    const rs = await Promise.all(Array.from({ length: 10 }, (_, n) => callAsync(db, reserve(A, `r${n}`, `k${n}`, 70))));
    if (rs.filter((r) => r.json?.ok).length > 1 || acct(db).available < 0 || acct(db).reserved !== openSum(db)) bad++;
    for (const r of rs) if (r.json?.code === 'ERROR') errors.set(r.json.detail, (errors.get(r.json.detail) || 0) + 1);
  }
  console.log(`    invariant broken in ${bad}/30 trials; process errors: ${JSON.stringify(Object.fromEntries(errors))}`);
  return bad === 0;
});

await test('C4', 'the SAME command sent by two processes at once', 'one effect; both get the same result', async () => {
  const db = fresh(), env = { ASSESSMENT_DELAY_MS: '500' }, c = reserve(A, 'r1', 'k1', 40);
  const rs = await Promise.all([callAsync(db, c, env), callAsync(db, c, env)]);
  rs.forEach((r) => show(c, r, env));
  dump(db);
  return rs.every((r) => r.json?.ok) && is(db, 60, 40, 0);
});

await test('C5', '8 processes init the same new account x 30 trials, no delay (hypothesis probe)', 'every identical init succeeds', async () => {
  let failed = 0; const errors = new Set();
  for (let i = 0; i < 30; i++) {
    const db = fresh(B);
    const rs = await Promise.all(Array.from({ length: 8 }, () => callAsync(db, init(A))));
    for (const r of rs) if (!r.json?.ok) { failed++; errors.add(r.json?.detail || r.stderr.split('\n')[0]); }
  }
  console.log(`    failed inits: ${failed}/240 ${JSON.stringify([...errors])}`);
  return failed === 0;
});

// ---------- atomicity and lost responses ----------
await test('A1', 'reserve fails after the account update, then is retried', 'failure leaves state unchanged', async () => {
  const db = fresh(), c = reserve(A, 'r1', 'k1', 40);
  call(db, c, { ASSESSMENT_FAIL_AT: 'after-account-update' }); dump(db);
  const unchanged = is(db, 100, 0, 0);
  console.log('  retry without the fault:'); call(db, c); dump(db);
  return unchanged && is(db, 60, 40, 0);
});

await test('A2', 'settle fails after the account update, then is retried', 'failure leaves state unchanged; retry charges once', async () => {
  const db = fresh(), c = settle(A, 'r1', 's1', 30);
  call(db, reserve(A, 'r1', 'k1', 70));
  call(db, c, { ASSESSMENT_FAIL_AT: 'after-account-update' }); dump(db);
  const unchanged = is(db, 30, 70, 0);
  console.log('  retry without the fault:'); call(db, c); dump(db);
  return unchanged && is(db, 70, 0, 30);
});

await test('A3', 'write of the stored result fails (trigger added to the TEST database only)', 'whole reserve rolls back; retry works', async () => {
  const db = fresh(), c = reserve(A, 'r1', 'k1', 40);
  let h = new DatabaseSync(db); h.exec("CREATE TRIGGER fail_result BEFORE INSERT ON results BEGIN SELECT RAISE(ABORT,'SIMULATED_RESULT_WRITE_FAILURE'); END"); h.close();
  call(db, c); dump(db);
  const unchanged = is(db, 100, 0, 0);
  h = new DatabaseSync(db); h.exec('DROP TRIGGER fail_result'); h.close();
  console.log('  trigger removed, retry:'); const r = call(db, c); dump(db);
  return unchanged && r.json?.ok === true && is(db, 60, 40, 0);
});

await test('A4', 'reserve commits, response is lost (exit 86), caller retries', 'retry replays without a second effect', async () => {
  const db = fresh(), c = reserve(A, 'r1', 'k1', 40);
  const lost = call(db, c, { ASSESSMENT_FAIL_AT: 'after-result-before-response' });
  const r = call(db, c); dump(db);
  return lost.status === 86 && r.json?.ok === true && is(db, 60, 40, 0);
});

await test('A5', 'settle commits, response is lost (exit 86), caller retries', 'retry replays without a second charge', async () => {
  const db = fresh(), c = settle(A, 'r1', 's1', 30);
  call(db, reserve(A, 'r1', 'k1', 70));
  call(db, c, { ASSESSMENT_FAIL_AT: 'after-result-before-response' }); dump(db);
  call(db, c); dump(db);
  return is(db, 70, 0, 30);
});

// ---------- settlement ----------
await test('S1', 'identical settle sent twice (same key)', 'charged once', async () => {
  const db = fresh();
  call(db, reserve(A, 'r1', 'k1', 70)); call(db, settle(A, 'r1', 's1', 30)); call(db, settle(A, 'r1', 's1', 30)); dump(db);
  return is(db, 70, 0, 30);
});

await test('S2', 'second settle with a new key and different usage', 'rejected', async () => {
  const db = fresh();
  call(db, reserve(A, 'r1', 'k1', 70)); call(db, settle(A, 'r1', 's1', 30));
  const r = call(db, settle(A, 'r1', 's2', 10)); dump(db);
  return r.json?.ok === false && is(db, 70, 0, 30);
});

await test('S3', 'double settle while another reservation is open (all balances stay non-negative)', 'open reservations keep their funds', async () => {
  const db = fresh();
  call(db, reserve(A, 'r1', 'k1', 40)); call(db, reserve(A, 'r2', 'k2', 40));
  call(db, settle(A, 'r1', 's1', 40)); call(db, settle(A, 'r1', 's1', 40)); dump(db);
  console.log(`    account reserved=${acct(db).reserved}, open reservations total=${openSum(db)}`);
  return acct(db).reserved === openSum(db) && is(db, 20, 40, 40);
});

// ---------- identity and tenant isolation ----------
await test('I1', 'tenant b reuses tenant a\'s idempotency key', 'b gets its own reservation, never a\'s result', async () => {
  const db = fresh(A, B);
  call(db, reserve(A, 'a-job', 'k1', 70));
  const r = call(db, reserve(B, 'b-job', 'k1', 10)); dump(db);
  return r.json?.request_id === 'b-job' && is(db, 90, 10, 0, B);
});

await test('I2', 'a tenant with no account replays a\'s key', 'NOT_FOUND', async () => {
  const db = fresh();
  call(db, reserve(A, 'a-job', 'k1', 70));
  const r = call(db, reserve({ tenant_id: 'nobody', account_id: 'x' }, 'z', 'k1', 1));
  return r.json?.ok === false;
});

await test('I3', 'same key, changed payload', 'conflict', async () => {
  const db = fresh();
  call(db, reserve(A, 'r1', 'k1', 10));
  const r = call(db, reserve(A, 'r9', 'k1', 99)); dump(db);
  return r.json?.ok === false;
});

await test('I4', 'identical replay with JSON keys reordered', 'same result, one effect', async () => {
  const db = fresh();
  const x = call(db, reserve(A, 'r1', 'k1', 10));
  const y = call(db, '{"amount":10,"idempotency_key":"k1","request_id":"r1","account_id":"wallet","tenant_id":"a","op":"reserve"}');
  return x.stdout === y.stdout && is(db, 90, 10, 0);
});

await test('I5', 'two tenants use the same request_id', 'both succeed independently', async () => {
  const db = fresh(A, B);
  call(db, reserve(A, 'job-1', 'ka', 10));
  const r = call(db, reserve(B, 'job-1', 'kb', 10)); dump(db);
  return r.json?.ok === true && is(db, 90, 10, 0, B);
});

await test('I6', 'same scoped request_id, different amount, new key', 'conflict with no mutation', async () => {
  const db = fresh();
  call(db, reserve(A, 'r1', 'k1', 10));
  const r = call(db, reserve(A, 'r1', 'k2', 50)); dump(db);
  return r.json?.ok === false && is(db, 90, 10, 0);
});

await test('I7', 'same request_id and data, new key', 'no second debit', async () => {
  const db = fresh();
  call(db, reserve(A, 'r1', 'k1', 10)); call(db, reserve(A, 'r1', 'k2', 10)); dump(db);
  return is(db, 90, 10, 0);
});

await test('I8', 'tenant b settles tenant a\'s reservation', 'NOT_FOUND; neither wallet changes', async () => {
  const db = fresh(A, B);
  call(db, reserve(A, 'a-job', 'k1', 70));
  const r = call(db, settle(B, 'a-job', 's1', 30)); dump(db);
  return r.json?.ok === false && is(db, 30, 70, 0, A) && is(db, 100, 0, 0, B);
});

await test('I9', 'a scope with no account settles a\'s reservation', 'NOT_FOUND; reservation stays open', async () => {
  const db = fresh();
  call(db, reserve(A, 'a-job', 'k1', 70));
  call(db, settle({ tenant_id: 'nobody', account_id: 'x' }, 'a-job', 's1', 30)); dump(db);
  return state(db).reservations[0].st === 'reserved' && is(db, 30, 70, 0);
});

// ---------- input validation and init ----------
for (const [id, title, setup, cmd] of [
  ['V1', 'reserve a negative amount', [], reserve(A, 'r1', 'k1', -50)],
  ['V2', 'reserve zero', [], reserve(A, 'r1', 'k1', 0)],
  ['V3', 'reserve a fraction', [], reserve(A, 'r1', 'k1', 0.5)],
  ['V4', 'reserve a numeric string', [], reserve(A, 'r1', 'k1', '70')],
  ['V5', 'settle more than reserved', [reserve(A, 'r1', 'k1', 70)], settle(A, 'r1', 's1', 150)],
  ['V6', 'settle negative usage', [reserve(A, 'r1', 'k1', 70)], settle(A, 'r1', 's1', -50)],
  ['V7', 'settle a fraction', [reserve(A, 'r1', 'k1', 70)], settle(A, 'r1', 's1', 0.5)],
  ['V8', 'settle with actual_usage missing', [reserve(A, 'r1', 'k1', 70)], { op: 'settle', ...A, request_id: 'r1', idempotency_key: 's1' }],
  ['V9', 'reserve without an idempotency_key', [], { op: 'reserve', ...A, request_id: 'r1', amount: 10 }],
]) {
  await test(id, title, 'rejected without mutation', async () => {
    const db = fresh();
    for (const s of setup) call(db, s, {}, true);
    const before = JSON.stringify(state(db));
    const r = call(db, cmd); dump(db);
    return r.json?.ok === false && JSON.stringify(state(db)) === before;
  });
}

await test('V15', 'two reserves with idempotency_key null', 'rejected without mutation', async () => {
  const db = fresh();
  const x = call(db, reserve(A, 'r1', null, 10)); const y = call(db, reserve(A, 'r2', null, 10)); dump(db);
  return x.json?.ok === false && y.json?.ok === false && is(db, 100, 0, 0);
});

await test('V16', 'settle without an idempotency_key', 'rejected without mutation', async () => {
  const db = fresh();
  call(db, reserve(A, 'r1', 'k1', 70), {}, true);
  const r = call(db, { op: 'settle', ...A, request_id: 'r1', actual_usage: 30 }); dump(db);
  return r.json?.ok === false && is(db, 30, 70, 0);
});

for (const [id, title, credits] of [['V10', 'init negative credits', -5], ['V11', 'init fractional credits', 10.5], ['V12', 'init text credits', 'lots']]) {
  await test(id, title, 'rejected without mutation', async () => {
    const db = newDb();
    const r = call(db, init(A, credits)); dump(db);
    return r.json?.ok === false && state(db).accounts.length === 0;
  });
}

await test('V13', 'init above Number.MAX_SAFE_INTEGER, then read balance', 'rejected without mutation', async () => {
  const db = newDb();
  const r = call(db, '{"op":"init","tenant_id":"a","account_id":"wallet","credits":9007199254740993}'); dump(db);
  call(db, { op: 'balance', ...A });
  return r.json?.ok === false && state(db).accounts.length === 0;
});

await test('V14', 'malformed JSON on stdin', 'one JSON result with ok:false', async () => {
  const r = call(newDb(), '{"op":');
  return r.json?.ok === false;
});

await test('N1', 'repeat init with the same grant after spending', 'succeeds; no reset', async () => {
  const db = fresh();
  call(db, reserve(A, 'r1', 'k1', 70));
  const r = call(db, init(A, 100)); dump(db);
  return r.json?.ok === true && is(db, 30, 70, 0);
});

await test('N2', 'repeat init with a conflicting grant', 'rejected', async () => {
  const db = fresh();
  const r = call(db, init(A, 500)); dump(db);
  return r.json?.ok === false && is(db, 100, 0, 0);
});

// ---------- legacy data (copies only) ----------
const legacy = () => { const db = newDb(); copyFileSync(join(repo, 'fixtures/legacy.sqlite'), db); return db; };
const LA = { tenant_id: 'legacy-a', account_id: 'wallet' };
const LB = { tenant_id: 'legacy-b', account_id: 'wallet' };

await test('L1', 'legacy reservation can be settled once (usage 25)', 'available 75, reserved 0, spent 25', async () => {
  const db = legacy();
  call(db, { op: 'balance', ...LA });
  call(db, settle(LA, 'legacy-job', 'legacy-settle-1', 25)); dump(db);
  return is(db, 75, 0, 25, LA) && is(db, 100, 0, 0, LB);
});

await test('L2', 'legacy-b replays the legacy key', 'must not receive legacy-a\'s result', async () => {
  const db = legacy();
  const r = call(db, reserve(LB, 'b-job', 'legacy-reserve-key', 10)); dump(db);
  return r.json?.request_id !== 'legacy-job';
});

await test('L3', 'legacy key replayed with a contradicting amount', 'conflict', async () => {
  const db = legacy();
  const r = call(db, reserve(LA, 'other-job', 'legacy-reserve-key', 999)); dump(db);
  return r.json?.ok === false;
});

await test('L4', 'legacy-b settles legacy-a\'s reservation', 'NOT_FOUND; neither wallet changes', async () => {
  const db = legacy();
  const r = call(db, settle(LB, 'legacy-job', 'x', 25)); dump(db);
  return r.json?.ok === false && is(db, 60, 40, 0, LA) && is(db, 100, 0, 0, LB);
});

console.log('\n=== SUMMARY');
for (const s of summary) console.log(`${s.id.padEnd(4)} ${s.verdict.padEnd(18)} ${s.title}`);
console.log(`defects reproduced: ${summary.filter((s) => s.verdict !== 'holds').length}/${summary.length} cases`);
