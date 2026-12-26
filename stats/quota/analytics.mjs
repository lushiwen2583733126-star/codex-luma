import {History,dayKey} from './history.mjs';
import {breakdown} from './usage.mjs';
import {DatabaseSync} from 'node:sqlite';
import {join} from 'node:path';
import {estimateWindow,cycles as windowCycles} from './estimate.mjs';
import {requestCost,configuredTier,pricingSource,comparePrices} from './pricing.mjs';
const minute=60000, hour=60*minute;
const valid=n=>Number.isSafeInteger(n)&&n>=0;
const clean=m=>typeof m==='string'&&/^(gpt|o[1-9]|codex)[a-z0-9._-]{0,48}$/i.test(m)?m:'未知';
const sum=(rows,k='total')=>rows.reduce((n,r)=>n+r[k],0);
function groups(rows,key){
 const map=new Map();
 for(const r of rows){
  const id=r[key];
  let a=map.get(id);
  if(!a){a={id,total:0,count:0,cached:0,input:0,output:0,reasoning:0,cost:0,unpriced:0};map.set(id,a)}
  a.count++;
  for(const k of ['total','cached','input','output','reasoning'])a[k]=a[k]==null||r[k]==null?null:a[k]+r[k];
  if(r.cost==null)a.unpriced++;else a.cost+=r.cost;
 }
 return [...map.values()].sort((a,b)=>b.total-a.total);
}
export class Analytics extends History{
 constructor(file,home){
  super(file,home);
  this.db.exec(`CREATE TABLE IF NOT EXISTS usage(k TEXT,high INTEGER,at INTEGER,model TEXT,project TEXT,agent INTEGER,input INTEGER,cached INTEGER,output INTEGER,reasoning INTEGER,total INTEGER,PRIMARY KEY(k,high));
  CREATE INDEX IF NOT EXISTS usage_at ON usage(at);
  CREATE TABLE IF NOT EXISTS samples(minutes INTEGER,at INTEGER,end INTEGER,used REAL,PRIMARY KEY(minutes,at));
  `);
  this.put=this.db.prepare('INSERT OR IGNORE INTO usage VALUES(?,?,?,?,?,?,?,?,?,?,?)');
  this.point=this.db.prepare('INSERT OR IGNORE INTO samples VALUES(?,?,?,?)');
 }
 sample(m,at,end,used){
  if([300,10080].includes(m)&&valid(at)&&valid(end)&&end>at&&end-at<=m*minute+minute&&Number.isFinite(used)&&used>=0&&used<=100)this.point.run(m,at,end,used);
 }
 ingest(s,row,e){
  const p=e.payload,at=Date.parse(e.timestamp);
  if(!p||!valid(at))return;
  const meta=this.meta?.get(row.id)||{};
  if(e.type==='event_msg'&&p.type==='token_count'){
   const r=p.rate_limits;
   if(r&&(!r.limit_id||r.limit_id==='codex'))for(const w of [r.primary,r.secondary])if(w)this.sample(w.window_minutes,at,w.resets_at*1000,w.used_percent);
  }
  const before=s.high?.total||0;
  super.ingest(s,row,e);
  const high=s.high?.total;
  if(!high||high<=before)return;
  const u=breakdown(p.usage??p.info?.last_token_usage??p.info?.lastTokenUsage);
  if(!valid(u?.total)||!u.total||u.total>high-before)return;
  this.put.run(s.k,high,at,clean(p.model||meta.model),meta.project||'未知',meta.agent||0,u.input,u.cached,u.output,u.reasoning,u.total);
 }
 collect(now,quota,history){
  const db=new DatabaseSync(join(this.home,'state_5.sqlite'),{readOnly:true,timeout:350});
  try{
   const names=db.prepare('pragma table_info(threads)').all().map(x=>x.name);
   const fields=['cwd','project_id','model','agent_path','agent_role','source'].filter(x=>names.includes(x));
   this.meta=new Map(db.prepare('select '+['id',...fields].join(',')+' from threads').all().map(r=>{
    const project=r.project_id||r.cwd;
    return [r.id,{model:clean(r.model),project:project?this.hash('project:'+project).slice(0,6):'未知',agent:Number(!!(r.agent_path||r.agent_role||/subagent/i.test(r.source)))}];
   }));
  }finally{db.close()}
  const state=super.update(now);
  if(valid(quota?.checkedAt))for(const w of quota.windows||[])this.sample(w.minutes,quota.checkedAt,w.resetsAt*1000,w.used);
  const points=this.db.prepare('SELECT * FROM samples WHERE at<=? ORDER BY at');
  const samples=points.all(now);
  const windows=m=>samples.filter(r=>r.minutes===m);
  const weeks=windows(10080),short=windows(300);
  const tier=configuredTier(this.home);
  const rows=this.db.prepare('SELECT * FROM usage WHERE at>=? AND at<=? ORDER BY at').all(now-9*7*24*hour,now)
   .map(r=>({...r,cost:requestCost(r,tier)}));
  const week=estimateWindow(weeks,rows,10080,now),five=estimateWindow(short,rows,300,now);
  const active=week&&week.end>now?week:null;
  const start=active?.cycleStart??now-7*24*hour;
  const recent=rows.filter(r=>r.at>=start&&r.at<(active?.end??now+1));
  const heat={},daily={};
  for(const r of recent){
   const d=dayKey(r.at);(heat[d]??=Array(24).fill(0))[new Date(r.at).getHours()]+=r.total;
   daily[d]=(daily[d]||0)+r.total;
  }
  const totals=groups(recent.map(r=>({...r,all:1})),'all')[0];
  const sub=recent.filter(r=>r.agent);
  const sessions=groups(recent,'k');
  const agents=new Set(sub.map(r=>r.k));
  // An early reset ends a cycle at the first reading of the next one.
  const found=windowCycles(weeks,10080);
  const cycles=found.map((g,i)=>{
   const from=Math.max(g.end-10080*minute,found[i-1]?.lastAt??0),to=Math.min(g.end,found[i+1]?.firstAt??Infinity);
   const inside=rows.filter(r=>r.at>from&&r.at<=to);
   return {end:g.end,closed:to<g.end?to:null,first:g.items[0].used,last:g.items.at(-1).used,
    total:sum(inside),cost:inside.some(r=>r.cost==null)?null:inside.reduce((n,r)=>n+r.cost,0)};
  }).slice(-8).reverse();
  const audit=(history?.daily||[]).map(d=>({...d,detail:daily[d.date]??null,partial:d.date===dayKey(start)}));
  return {week,five,cycles,heat,audit,totals,active:!!active,pricing:{tier,source:pricingSource,rows:comparePrices(totals,tier)},sub:sum(sub),agents:agents.size,sessions:sessions.length,
   models:groups(recent,'model').slice(0,20),projects:groups(recent,'project').slice(0,20),
   top:sessions.slice(0,25).map(r=>({...r,agent:agents.has(r.id),id:r.id.slice(0,6)})),
   pending:state.pending,missing:state.missing,undated:state.undated};
 }
}
