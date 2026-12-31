import test from 'node:test';
import assert from 'node:assert/strict';
import {estimateWindow,cycles} from '../codex-luma/server/lib/estimate.mjs';
const MIN=60000,HOUR=60*MIN,DAY=24*HOUR,WEEK=7*DAY;
const end=Date.UTC(2027,0,8),start=end-WEEK;
// One request of `tokens` every `step` ms at 1e6 tokens per percentage point (1e8 per full quota).
// Readings are whole percents, like Codex. With `lag`, a reading omits the request it belongs to.
function steady({from,to,step=10*MIN,tokens=2e5,used0=0,lag=false}){
  const rows=[],samples=[];let used=used0;
  for(let at=from;at<=to;at+=step){
    rows.push({at,total:tokens});
    const before=used;used+=tokens/1e6;
    samples.push({at,end,used:Math.min(100,Math.round(lag?before:used))});
  }
  return {rows,samples,used};
}
const near=(a,b,tol=0.08)=>assert.ok(Math.abs(a/b-1)<=tol,`${a} not within ${tol*100}% of ${b}`);

test('plain cycle estimates tokens per full quota',()=>{
  const {rows,samples}=steady({from:start+HOUR,to:start+2*DAY});
  const r=estimateWindow(samples,rows,10080,start+2*DAY+MIN);
  near(r.estimate.perFull,100e6);
  assert.equal(r.remoteGap,false);
  assert.equal(r.estimate.segmented,false);
  assert.equal(r.estimate.confidence,'medium');
});

test('mid-cycle restore measures from the restore (#862, #865)',()=>{
  const a=steady({from:start+HOUR,to:start+3*DAY});
  const at=start+3*DAY+30*MIN;
  // The server restores quota to 100% without changing the reset time.
  const b=steady({from:at+5*MIN,to:at+DAY});
  const samples=[...a.samples,{at,end,used:0},...b.samples],rows=[...a.rows,...b.rows];
  const r=estimateWindow(samples,rows,10080,at+DAY+MIN);
  assert.ok(r.restoredAt>start+3*DAY&&r.restoredAt<=at);
  assert.equal(r.partialRestore,false);
  near(r.estimate.perFull,100e6);
  assert.equal(r.total,b.rows.length*2e5);
  // Pace is measured over the time left after the restore.
  assert.equal(r.pace.duration,end-r.restoredAt);
});

test('partial restore only trusts usage measured afterwards',()=>{
  const a=steady({from:start+HOUR,to:start+3*DAY});
  const at=start+3*DAY+30*MIN;
  const b=steady({from:at+5*MIN,to:at+DAY,used0:40});
  const r=estimateWindow([...a.samples,{at,end,used:40},...b.samples],[...a.rows,...b.rows],10080,at+DAY+MIN);
  assert.equal(r.partialRestore,true);
  assert.equal(r.estimate.segmented,true);
  near(r.estimate.perFull,100e6,0.15);
});

test('quota charged a few minutes late is local usage (#857)',()=>{
  const a=steady({from:start+HOUR,to:start+6*HOUR,tokens:2e6,lag:true});
  // The last request reaches the quota 4 minutes later, in a reading without new requests.
  const last=a.samples.at(-1);
  const samples=[...a.samples,{at:last.at+4*MIN,end,used:Math.round(a.used)}];
  const r=estimateWindow(samples,a.rows,10080,last.at+5*MIN);
  assert.equal(r.remoteGap,false);
  assert.equal(r.estimate.segmented,false);
  near(r.estimate.perFull,100e6);
});

test('drop without local requests is treated as another device',()=>{
  const a=steady({from:start+HOUR,to:start+DAY});
  const idle=start+DAY+2*HOUR;
  // 20 points used elsewhere while this machine was idle.
  const b=steady({from:idle+HOUR,to:idle+DAY,used0:a.used+20});
  const samples=[...a.samples,{at:idle,end,used:Math.round(a.used)},{at:idle+30*MIN,end,used:Math.round(a.used+20)},...b.samples];
  const r=estimateWindow(samples,[...a.rows,...b.rows],10080,idle+DAY+MIN);
  assert.equal(r.remoteGap,true);
  assert.equal(r.estimate.segmented,true);
  near(r.estimate.perFull,100e6);
  assert.ok(r.remoteDrop>=19,String(r.remoteDrop));
});

test('stale readings from parallel sessions do not count as restores',()=>{
  const a=steady({from:start+HOUR,to:start+DAY,step:2*MIN,tokens:1e5});
  const samples=a.samples.flatMap(s=>[s,{at:s.at+500,end,used:Math.max(0,s.used-1)}]);
  const r=estimateWindow(samples,a.rows,10080,start+DAY+MIN);
  assert.equal(r.restoredAt,0);
  assert.equal(r.remoteGap,false);
  near(r.estimate.perFull,100e6);
});

test('early reset starts the next cycle after the last old reading',()=>{
  const oldEnd=start+2*DAY;
  const old=[{at:start-3*DAY,end:oldEnd,used:40},{at:start+HOUR,end:oldEnd,used:90}];
  const oldRows=[{at:start+30*MIN,total:50e6}];
  const a=steady({from:start+2*HOUR,to:start+DAY});
  const r=estimateWindow([...old,...a.samples],[...oldRows,...a.rows],10080,start+DAY+MIN);
  assert.equal(r.earlyReset,true);
  assert.equal(r.cycleStart,start+HOUR);
  near(r.estimate.perFull,100e6);
});

test('untouched windows with floating reset times are ignored',()=>{
  const samples=[0,1,2].map(i=>({at:start+i*MIN,end:start+i*MIN+WEEK,used:0}));
  assert.equal(cycles(samples,10080).length,0);
});

test('weekly pace marks fast usage and projects exhaustion',()=>{
  const {rows,samples}=steady({from:start+HOUR,to:start+DAY,step:5*MIN});
  const r=estimateWindow(samples,rows,10080,start+DAY);
  assert.equal(r.pace.status,'fast');
  assert.equal(r.pace.willLast,false);
  assert.ok(r.pace.exhaustAt>start+DAY&&r.pace.exhaustAt<end);
});

test('API cost per full quota follows the token estimate',()=>{
  const {rows,samples}=steady({from:start+HOUR,to:start+2*DAY});
  const priced=rows.map(r=>({...r,cost:0.5}));
  const r=estimateWindow(samples,priced,10080,start+2*DAY+MIN);
  near(r.estimate.perFullUsd,0.5*100e6/2e5);
  assert.equal(r.cost,0.5*rows.length);
  // One request without a listed price leaves the cost estimate empty.
  priced[5]={...priced[5],cost:null};
  const s=estimateWindow(samples,priced,10080,start+2*DAY+MIN);
  assert.equal(s.estimate.perFullUsd,null);
  assert.equal(s.cost,null);
  assert.ok(s.estimate.perFull>0);
});

test('few requests give no estimate or a low-confidence one',()=>{
  const two=steady({from:start+HOUR,to:start+HOUR+10*MIN,tokens:1e6});
  const r=estimateWindow(two.samples,two.rows,10080,start+2*HOUR);
  assert.equal(r.estimate.perFull,null);
  assert.equal(r.estimate.confidence,'unknown');
  const three=steady({from:start+HOUR,to:start+HOUR+20*MIN,tokens:1e6});
  assert.equal(estimateWindow(three.samples,three.rows,10080,start+2*HOUR).estimate.confidence,'low');
});
