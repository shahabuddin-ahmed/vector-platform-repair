import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
const db=new DatabaseSync(process.argv[2]);
db.exec(readFileSync(new URL('../src/schema.sql',import.meta.url),'utf8'));
db.exec("INSERT INTO accounts VALUES('legacy-a','wallet',60,40,0),('legacy-b','wallet',100,0,0)");
db.exec("INSERT INTO reservations VALUES('legacy-job','legacy-a','wallet',40,'reserved')");
db.prepare('INSERT INTO results VALUES(?,?)').run('legacy-reserve-key',JSON.stringify({ok:true,request_id:'legacy-job',credits:60}));
db.exec('PRAGMA user_version=1');db.close();
