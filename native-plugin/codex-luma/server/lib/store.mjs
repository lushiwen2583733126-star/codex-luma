// Request-level ledger, adapted from Codex Luma stats/quota/analytics.mjs.
// Rate-limit samples and per-request token counts come from the local rollouts only.
import {History} from './history.mjs';
import {breakdown} from './usage.mjs';
import {DatabaseSync} from 'node:sqlite';
import {join,basename} from 'node:path';
import {requestCost} from './pricing.mjs';
const minute=60000;
const valid=n=>Number.isSafeInteger(n)&&n>=0;
export const cleanModel=m=>typeof m==='string'&&/^(gpt|o[1-9]|codex)[a-z0-9._-]{0,48}$/i.test(m)?m:'未知';
const folder=p=>{
  if(typeof p!=='string'||!p)return null;
  const clean=p.replace(/^\\\\\?\\/,'').replace(/[\\/]+$/,'');
  return basename(clean).slice(0,60)||clean.slice(0,60);
};
export class Store extends History{
  // {readOnly:true} reads the ledger the tray edition writes: no tables, no inserts, no scans.
  constructor(file,home,options={}){
    super(file,home,options);
    if(!this.readOnly){
      this.db.exec(`CREATE TABLE IF NOT EXISTS usage(k TEXT,high INTEGER,at INTEGER,model TEXT,project TEXT,agent INTEGER,input INTEGER,cached INTEGER,output INTEGER,reasoning INTEGER,total INTEGER,PRIMARY KEY(k,high));
      CREATE INDEX IF NOT EXISTS usage_at ON usage(at);
      CREATE TABLE IF NOT EXISTS samples(minutes INTEGER,at INTEGER,end INTEGER,used REAL,PRIMARY KEY(minutes,at));`);
      this.put=this.db.prepare('INSERT OR IGNORE INTO usage VALUES(?,?,?,?,?,?,?,?,?,?,?)');
      this.point=this.db.prepare('INSERT OR IGNORE INTO samples VALUES(?,?,?,?)');
    }
    this.meta=new Map();
    // Anonymous project id -> folder name, rebuilt from the local thread index.
    this.names=new Map();
  }
  sample(m,at,end,used){
    this.writable();
    if([300,10080].includes(m)&&valid(at)&&valid(end)&&end>at&&end-at<=m*minute+minute&&Number.isFinite(used)&&used>=0&&used<=100)this.point.run(m,at,end,used);
  }
  ingest(s,row,e){
    const p=e.payload,at=Date.parse(e.timestamp);
    if(!p||!valid(at))return;
    const meta=this.meta.get(row.id)||{};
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
    this.put.run(s.k,high,at,cleanModel(p.model||meta.model),meta.project||'未知',meta.agent||0,u.input,u.cached,u.output,u.reasoning,u.total);
  }
  loadMeta(){
    const db=new DatabaseSync(join(this.home,'state_5.sqlite'),{readOnly:true,timeout:800});
    try{
      const names=db.prepare('pragma table_info(threads)').all().map(x=>x.name);
      const fields=['cwd','project_id','model','agent_path','agent_role','source'].filter(x=>names.includes(x));
      let projects=new Map();
      try{projects=new Map(db.prepare('select id,name from projects').all().map(r=>[r.id,r.name]))}catch{}
      const meta=new Map();
      for(const r of db.prepare('select '+['id',...fields].join(',')+' from threads').all()){
        const key=r.project_id||r.cwd;
        const project=key?this.hash('project:'+key).slice(0,6):'未知';
        if(key&&!this.names.has(project))this.names.set(project,(r.project_id&&projects.get(r.project_id))||folder(r.cwd)||project);
        meta.set(r.id,{model:cleanModel(r.model),project,agent:Number(!!(r.agent_path||r.agent_role||/subagent/i.test(r.source)))});
      }
      this.meta=meta;
    }finally{db.close()}
  }
  // Scans new rollout lines, then records the live reading if the caller has one.
  refresh(now,quota){
    this.writable();
    this.loadMeta();
    const state=super.update(now);
    if(valid(quota?.checkedAt))for(const w of quota.windows||[])if(w.resetsAt)this.sample(w.minutes,quota.checkedAt,w.resetsAt*1000,w.used);
    return state;
  }
  rows(from,to,tier){
    return this.db.prepare('SELECT * FROM usage WHERE at>=? AND at<=? ORDER BY at').all(from,to).map(r=>({...r,cost:requestCost(r,tier)}));
  }
  samples(now){return this.db.prepare('SELECT * FROM samples WHERE at<=? ORDER BY at').all(now)}
  latest(minutes,now){
    return this.db.prepare('SELECT * FROM samples WHERE minutes=? AND at<=? ORDER BY at DESC LIMIT 1').get(minutes,now)??null;
  }
  // Threads deleted from Codex keep their usage rows but lose the folder name.
  projectName(id){return this.names.get(id)||(id&&id!=='未知'?'项目 '+id:'未知项目')}
  // Thread whose request was recorded last, matched through the salted thread hash.
  latestThread(ids){
    const row=this.db.prepare('SELECT k FROM usage ORDER BY at DESC LIMIT 1').get();
    if(!row)return null;
    return ids.find(id=>this.hash('thread:'+id)===row.k)??null;
  }
}
