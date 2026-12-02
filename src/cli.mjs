import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
const dbPath=process.argv[2];
if(!dbPath) throw new Error('Usage: node src/cli.mjs <db-path>; JSON command on stdin');
const cmd=JSON.parse(readFileSync(0,'utf8'));
const db=new DatabaseSync(dbPath);
db.exec('PRAGMA busy_timeout=10000');
const readAccount=(t,a)=>db.prepare('SELECT * FROM accounts WHERE tenant=? AND account=?').get(t,a);
function injected(point){if(process.env.ASSESSMENT_FAIL_AT===point)throw new Error('INJECTED_FAILURE:'+point)}
function pause(){const ms=Number(process.env.ASSESSMENT_DELAY_MS||0);if(ms>0)Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,ms)}
function run(c){
 if(c.op==='init'){
  const a=readAccount(c.tenant_id,c.account_id);
  if(!a)db.prepare('INSERT INTO accounts VALUES(?,?,?,?,?)').run(c.tenant_id,c.account_id,c.credits,0,0);
  return {ok:true,credits:readAccount(c.tenant_id,c.account_id).available};
 }
 if(c.op==='balance'){
  const a=readAccount(c.tenant_id,c.account_id);
  return a?{ok:true,credits:a.available,available:a.available,reserved:a.reserved,spent:a.spent}:{ok:false,code:'NOT_FOUND'};
 }
 if(c.op==='reserve'){
  const old=db.prepare('SELECT * FROM results WHERE op_key=?').get(c.idempotency_key);
  if(old)return JSON.parse(old.result_json);
  const a=readAccount(c.tenant_id,c.account_id);
  if(!a)return {ok:false,code:'NOT_FOUND'};
  if(a.available<c.amount)return {ok:false,code:'INSUFFICIENT'};
  pause();
  db.prepare('UPDATE accounts SET available=available-?,reserved=reserved+? WHERE tenant=? AND account=?').run(c.amount,c.amount,c.tenant_id,c.account_id);
  injected('after-account-update');
  db.prepare('INSERT INTO reservations VALUES(?,?,?,?,?)').run(c.request_id,c.tenant_id,c.account_id,c.amount,'reserved');
  const out={ok:true,request_id:c.request_id,credits:readAccount(c.tenant_id,c.account_id).available};
  db.prepare('INSERT INTO results VALUES(?,?)').run(c.idempotency_key,JSON.stringify(out));
  return out;
 }
 if(c.op==='settle'){
  const r=db.prepare('SELECT * FROM reservations WHERE request_id=?').get(c.request_id);
  if(!r)return {ok:false,code:'NOT_FOUND'};
  db.prepare('UPDATE accounts SET available=available+?,reserved=reserved-?,spent=spent+? WHERE tenant=? AND account=?').run(r.amount-c.actual_usage,r.amount,c.actual_usage,c.tenant_id,c.account_id);
  injected('after-account-update');
  db.prepare("UPDATE reservations SET state='settled' WHERE request_id=?").run(c.request_id);
  return {ok:true,credits:readAccount(c.tenant_id,c.account_id).available};
 }
 return {ok:false,code:'UNKNOWN_OPERATION'};
}
// One transaction per changing command. BEGIN IMMEDIATE takes the write lock before the first read, so two commands
// cannot both read the same balance. An error or a refusal (ok:false) undoes everything, so a rejected command keeps
// nothing; the commit of a successful one comes before the response is sent.
function inTransaction(work){
 db.exec('BEGIN IMMEDIATE');
 try{const result=work();db.exec(result.ok===true?'COMMIT':'ROLLBACK');return result}
 catch(e){try{db.exec('ROLLBACK')}catch{}throw e}
}
try{
 // Inside the try, so a lock timeout while creating the tables is answered as BUSY too
 db.exec(readFileSync(new URL('./schema.sql',import.meta.url),'utf8'));
 const result=['init','reserve','settle'].includes(cmd.op)?inTransaction(()=>run(cmd)):run(cmd);
 if(process.env.ASSESSMENT_FAIL_AT==='after-result-before-response'&&result.ok&&['reserve','settle'].includes(cmd.op)){db.close();process.exit(86)}
 console.log(JSON.stringify(result));db.close();
}catch(e){
 // errcode 5 is SQLITE_BUSY: the lock was not free within busy_timeout
 console.log(JSON.stringify((e.errcode&255)===5?{ok:false,code:'BUSY'}:{ok:false,code:'ERROR',detail:e.message}));
 try{db.close()}catch{}process.exitCode=2
}
