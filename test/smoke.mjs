import {spawnSync} from 'node:child_process';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import assert from 'node:assert/strict';
const dir=mkdtempSync(join(tmpdir(),'vector-smoke-')),db=join(dir,'test.sqlite'),cli=resolve(import.meta.dirname,'../src/cli.mjs');
function call(c){const r=spawnSync(process.execPath,[cli,db],{input:JSON.stringify(c),encoding:'utf8'});assert.equal(r.status,0,r.stderr+r.stdout);return JSON.parse(r.stdout)}
const scope={tenant_id:'a',account_id:'wallet'};
try{
 assert.equal(call({op:'init',...scope,credits:100}).credits,100);
 assert.equal(call({op:'reserve',...scope,request_id:'r1',idempotency_key:'k1',amount:70}).ok,true);
 assert.equal(call({op:'settle',...scope,request_id:'r1',idempotency_key:'s1',actual_usage:30}).ok,true);
 assert.deepEqual(call({op:'balance',...scope}),{ok:true,credits:70,available:70,reserved:0,spent:30});
 console.log('Happy path smoke passed. This is not a release acceptance suite.');
}finally{rmSync(dir,{recursive:true,force:true})}
