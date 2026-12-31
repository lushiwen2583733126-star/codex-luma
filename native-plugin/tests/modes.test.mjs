// Tray mode vs plugin mode on the shared ledger LOCALAPPDATA\LumaSkin\stats\analytics.sqlite.
// One synthetic fixture; the scenarios build on each other and run in order.
import test from 'node:test';
import assert from 'node:assert/strict';
import {rmSync,existsSync,readFileSync,statSync} from 'node:fs';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {DatabaseSync} from 'node:sqlite';
import {startServer} from './mcp-client.mjs';
import {buildFixture,writeStatus,THREAD_A} from './fixture.mjs';

const MIN=60000;
const fx=buildFixture();
const servers=[];
const start=()=>{const s=startServer({env:fx.env});servers.push(s);return s};
const stop=s=>new Promise(resolve=>{
  if(s.child.exitCode!==null||s.child.signalCode!==null)return resolve();
  s.child.once('exit',resolve);s.close();
});
const call=async(s,name,args={})=>(await s.request('tools/call',{name,arguments:args})).structuredContent;
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
test.after(async()=>{
  await Promise.all(servers.map(stop));
  try{rmSync(fx.root,{recursive:true,force:true})}catch{}
});

// Everything a writer could change: row counts and the file bytes.
function ledger(){
  const db=new DatabaseSync(fx.ledger,{readOnly:true});
  try{
    const n=t=>db.prepare('SELECT count(*) AS n FROM '+t).get().n;
    return {cursors:n('cursors'),usage:n('usage'),samples:n('samples'),days:n('days'),size:statSync(fx.ledger).size,
      sha:createHash('sha256').update(readFileSync(fx.ledger)).digest('hex')};
  }finally{db.close()}
}
// status.json of a live tray worker (this test process stands in for it).
const status=(over={})=>({updated:Date.now(),worker:process.pid,phase:'attached',
  quota:{windows:[{minutes:300,used:41,remaining:59,resetsAt:fx.resetFive},{minutes:10080,used:57,remaining:43,resetsAt:fx.resetWeek}],
    checkedAt:Date.now(),source:'rollout',error:null,history:{analysis:{pending:false,missing:0}}},...over});
const windows=s=>s.quota.windows.map(w=>[w.key,w.used,w.stale]);

test('plugin mode: without status.json the plugin creates and fills the shared ledger',async()=>{
  assert.ok(!existsSync(fx.ledger));
  const srv=start();
  const s=await call(srv,'luma_snapshot',{view:'dashboard',range:'7d'});
  assert.equal(s.mode,'plugin');
  assert.equal(s.ledger,fx.ledger);
  assert.ok(existsSync(fx.ledger),'created under LOCALAPPDATA\\LumaSkin\\stats');
  assert.ok(!existsSync(join(fx.data,'analytics.sqlite')),'no private copy');
  assert.equal(s.agg.totals.count,6);
  await stop(srv);
});

let reader;
test('tray mode: live quota from status.json, the ledger is read-only and rollouts are not scanned',async()=>{
  const before=ledger();
  assert.equal(before.usage,6);
  fx.append({input:40000,cached:39000,output:500,five:21,week:31});
  writeStatus(fx,status());
  reader=start();
  const s=await call(reader,'luma_snapshot',{view:'dashboard',range:'7d'});
  assert.equal(s.mode,'tray');
  assert.deepEqual(s.quota.windows.map(w=>[w.key,w.used,w.remaining,w.resetsAt,w.stale]),
    [['five',41,59,fx.resetFive*1000,false],['week',57,43,fx.resetWeek*1000,false]]);
  assert.equal(s.agg.totals.count,6,'the appended rollout line is left to the tray');
  assert.ok(s.agg.projects.some(p=>p.name==='alpha'),'folder names through the stored salt');
  assert.equal(s.luma.running,true);
  const panel=await call(reader,'luma_snapshot',{view:'panel'});
  assert.equal(panel.session.id,THREAD_A,'thread hashes match the stored salt');
  assert.equal((await call(reader,'luma_requests',{range:'7d'})).total,6);
  const text=(await reader.request('tools/call',{name:'luma_quota',arguments:{}})).content[0].text;
  assert.match(text,/5 小时：剩余 59%（已用 41%）/);
  assert.deepEqual(ledger(),before,'no row, cursor or byte of the ledger changed');

  // A commit by the tray moves PRAGMA data_version, so the cached rows are reloaded.
  const db=new DatabaseSync(fx.ledger,{timeout:2500});
  db.prepare('INSERT INTO usage VALUES(?,?,?,?,?,?,?,?,?,?,?)').run('f'.repeat(64),1,Date.now()-MIN,'gpt-6.3-astra','未知',0,1000,0,10,0,1010);
  db.close();
  assert.equal((await call(reader,'luma_snapshot',{view:'dashboard',range:'30d'})).agg.totals.count,7);

  // An old tray reading is not live: the newest stored samples are shown as stale.
  writeStatus(fx,status({quota:{windows:[{minutes:300,used:41,remaining:59,resetsAt:fx.resetFive}],checkedAt:Date.now()-10*MIN,source:'rollout'}}));
  const old=await call(reader,'luma_snapshot',{view:'dashboard',range:'7d',force:true});
  assert.equal(old.mode,'tray');
  assert.deepEqual(windows(old),[['five',20,true],['week',30,true]]);
});

test('a stale, dead or idle tray means plugin mode, and a live one switches back',async()=>{
  // Stale status.json: picked up once the 3 s detection cache expires, without force.
  writeStatus(fx,status({updated:Date.now()-10*MIN}));
  await sleep(3200);
  const s=await call(reader,'luma_snapshot',{view:'dashboard',range:'7d'});
  assert.equal(s.mode,'plugin');
  assert.equal(s.agg.totals.count,8,'the plugin scans again: tray row + appended rollout line');
  assert.deepEqual(windows(s),[['five',21,false],['week',31,false]],'own rollout reading');
  const mode=async()=>(await call(reader,'luma_snapshot',{view:'panel',force:true})).mode;
  writeStatus(fx,status());
  assert.equal(await mode(),'tray');
  const dead=spawnSync(process.execPath,['-e','0'],{windowsHide:true}).pid;
  writeStatus(fx,status({worker:dead}));
  assert.equal(await mode(),'plugin');
  writeStatus(fx,status());
  assert.equal(await mode(),'tray');
  writeStatus(fx,status({phase:'waiting'}));
  assert.equal(await mode(),'plugin');
  assert.equal(reader.junk.length,0);
});
