// Builds the data that the views and the text tool show. Everything is read from local files:
// rollouts under ~/.codex/sessions, the thread index (state_5.sqlite, thread_history_1.sqlite),
// the service_tier line of config.toml and the tray edition's LumaSkin\stats folder.
//
// There is one ledger, LumaSkin\stats\analytics.sqlite, shared with the tray edition:
// - tray mode: the tray's worker is alive and keeps the ledger and quota readings current. The
//   plugin opens the ledger read-only, takes the live quota from status.json, and neither scans
//   rollouts nor starts the local app-server.
// - plugin mode: no live tray. The plugin scans rollouts into the same ledger and reads quota itself.
import {join,basename} from 'node:path';
import {existsSync,readFileSync,statSync,openSync,readSync,closeSync,mkdirSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import {Store} from './lib/store.mjs';
import {dayKey} from './lib/history.mjs';
import {createCodexQuotaReader,messages as quotaMessages} from './lib/reader.mjs';
import {estimateWindow,cycles as windowCycles} from './lib/estimate.mjs';
import {configuredTier,comparePrices,pricingSource} from './lib/pricing.mjs';
import {snapshot as sessionSnapshot,isThread} from './lib/session.mjs';
import {codexHome,lumaRoot,statsDir,ledgerFile,statusFile,log,version} from './paths.mjs';
import {loadSettings} from './settings.mjs';

const MIN=60000,HOUR=60*MIN,DAY=24*HOUR;
// TRAY_CHECK: how long a tray detection is reused. TRAY_FRESH: max age of status.json `updated`.
// LIVE: quota freshness, as in lib/reader.mjs. REFRESH: plugin-mode scan gap. META: reader-mode
// thread index reload gap. BASE: max age of the cached ledger rows. RESULT: whole-result cache.
const TRAY_CHECK=3000,TRAY_FRESH=45000,LIVE=5*MIN,REFRESH=8000,META=30000,BASE=30000,RESULT=3000;
let store=null,storeMode=null,storeError=null,lastRefresh=-Infinity,lastMeta=-Infinity,lastState=null,base=null;
// CODEX_LUMA_NO_RPC=1 keeps tests from starting a second local app-server.
const quotaReader=createCodexQuotaReader(process.env.CODEX_LUMA_NO_RPC==='1'?{query:async()=>{throw Error('client')}}:{});

// ---------- tray detection ----------
// null: no usable status file. undefined: a transient read error, keep the previous reading.
function readStatus(){
  try{
    if(!existsSync(statusFile)||statSync(statusFile).size>=4e6)return null;
    const s=JSON.parse(readFileSync(statusFile,'utf8'));
    return s&&typeof s==='object'&&!Array.isArray(s)?s:null;
  }catch(e){return e instanceof SyntaxError||e.code==='ENOENT'?null:undefined}
}
function alive(pid){
  if(!Number.isSafeInteger(pid)||pid<=0)return false;
  // EPERM: the process exists but belongs to another user or integrity level.
  try{process.kill(pid,0);return true}catch(e){return e.code==='EPERM'}
}
function trayActive(s,now){
  return !!s&&Number.isFinite(s.updated)&&Math.abs(now-s.updated)<TRAY_FRESH&&s.phase!=='waiting'&&alive(s.worker);
}
let tray={at:-Infinity,status:null,active:false,mode:null};
function trayState(force=false){
  const now=Date.now();
  if(!force&&now>=tray.at&&now-tray.at<TRAY_CHECK)return tray;
  let status=readStatus();
  if(status===undefined)status=tray.status;
  const active=trayActive(status,now),mode=active?'tray':'plugin';
  if(mode!==tray.mode)log('mode '+mode);
  tray={at:now,status,active,mode};
  return tray;
}
// The tray's live reading in the shape of quotaReader.current(), with the same freshness rule.
const num=v=>typeof v==='number'&&Number.isFinite(v);
const pct=v=>Math.round(Math.max(0,Math.min(100,v))*10)/10;
const str=(v,n)=>typeof v==='string'&&v?v.slice(0,n):null;
function trayQuota(s,now){
  const q=s?.quota&&typeof s.quota==='object'?s.quota:{};
  const fresh=num(q.checkedAt)&&now>=q.checkedAt-5000&&now-q.checkedAt<LIVE;
  const windows=fresh&&Array.isArray(q.windows)?q.windows
    .filter(w=>w&&num(w.used)&&(w.minutes==null||num(w.minutes))&&(!w.resetsAt||num(w.resetsAt)&&w.resetsAt*1000>now)).slice(0,4)
    .map(w=>({minutes:w.minutes>0?w.minutes:null,used:pct(w.used),remaining:num(w.remaining)?pct(w.remaining):pct(100-w.used),
      resetsAt:w.resetsAt>0?w.resetsAt:null})):[];
  const code=windows.length?null:Object.hasOwn(quotaMessages,q.error)?q.error:'expired';
  return {windows,checkedAt:windows.length?q.checkedAt:null,error:code,source:fresh?str(q.source,16):null,
    allowed:fresh&&typeof q.allowed==='boolean'?q.allowed:null,plan:fresh?str(q.plan,32):null,creditState:fresh?str(q.creditState,24):null,
    reason:quotaMessages[code]||null,blocked:!!(fresh&&q.blocked===true)};
}
// Backlog markers of the tray's ledger scan (status.quota.history.analysis).
function trayLedgerState(s){
  const a=s?.quota?.history?.analysis;
  return {pending:a?.pending===true,missing:Number.isSafeInteger(a?.missing)&&a.missing>0?a.missing:0};
}

// ---------- ledger ----------
const storeMessage=e=>/busy|locked/i.test(e.message)?'统计库正忙，稍后自动重试':
  e.code==='ENOENT'?'托盘版尚未建立统计库，稍后自动重试':'本机记录暂不可读';
function closeStore(){
  if(store){try{store.close()}catch(e){log('close '+e.message)}}
  store=null;storeMode=null;base=null;lastRefresh=-Infinity;lastMeta=-Infinity;lastState=null;
}
// One connection per process, reopened when the mode changes.
function openStore(mode){
  if(store&&storeMode===mode)return store;
  closeStore();
  if(mode==='plugin')mkdirSync(statsDir,{recursive:true});
  store=new Store(ledgerFile,codexHome,{readOnly:mode==='tray'});
  storeMode=mode;
  log('ledger '+(mode==='tray'?'read-only':'read-write'));
  return store;
}
const sleep=ms=>new Promise(r=>setTimeout(r,ms).unref?.());
async function ensureFresh({force=false,state=trayState(force)}={}){
  if(state.active){
    const now=Date.now();
    try{
      // The tray creates the ledger on its first scan; until then there is nothing to show.
      if(!existsSync(ledgerFile)){closeStore();throw Object.assign(Error('tray ledger not created yet'),{code:'ENOENT'})}
      const st=openStore('tray');
      if(force||now-lastMeta>=META||now<lastMeta){lastMeta=now;st.loadMeta()}
      storeError=null;
    }catch(e){storeError=storeMessage(e);log('ledger '+(e.code||'')+' '+e.message)}
    lastState=trayLedgerState(state.status);
    return {mode:'tray',live:trayQuota(state.status,now)};
  }
  // The reader limits itself: rollouts every 60 s, the local app-server at most every 3 min.
  // A slow app-server probe finishes in the background; the next refresh picks it up.
  const pending=quotaReader.read({force}).catch(e=>{log('quota '+e.message);return quotaReader.current()});
  await Promise.race([pending,sleep(force?6000:1500)]);
  const live=quotaReader.current();
  const now=Date.now();
  let st=null;
  try{st=openStore('plugin')}catch(e){storeError=storeMessage(e);log('ledger '+(e.code||'')+' '+e.message)}
  if(st&&(force||now-lastRefresh>=REFRESH||now<lastRefresh)){
    lastRefresh=now;
    try{
      const before=st.changes();
      lastState=st.refresh(now,live);
      // Own commits do not move PRAGMA data_version, so drop the cached rows explicitly.
      if(st.changes()!==before)base=null;
      storeError=null;
    }catch(e){
      storeError=storeMessage(e);
      log('refresh '+(e.code||'')+' '+e.message);
    }
  }
  return {mode:'plugin',live};
}

// ---------- caches ----------
// Ledger rows of the last 70 days with their cost, the quota samples and both window estimates.
// Reused while nobody committed to the ledger (data_version, own changes) and for at most BASE ms.
function loadBase(tier,now,force){
  const st=store,dataVersion=st.dataVersion(),changes=st.changes();
  if(!force&&base&&base.store===st&&base.mode===storeMode&&base.tier===tier&&base.dataVersion===dataVersion&&
    base.changes===changes&&now>=base.at&&now-base.at<BASE)return base;
  const rows=st.rows(now-70*DAY,now,tier),samples=st.samples(now);
  const weeks=samples.filter(s=>s.minutes===10080),short=samples.filter(s=>s.minutes===300);
  base={store:st,mode:storeMode,tier,dataVersion,changes,at:now,rows,samples,weeks,
    week:estimateWindow(weeks,rows,10080,now),five:estimateWindow(short,rows,300,now)};
  return base;
}
// Whole results per argument set, so several open views in one process share the work.
// The promise is stored, so concurrent identical calls wait for one computation.
const results=new Map();
function remember(key,force,make){
  const now=Date.now();
  for(const [k,v] of results)if(!(now>=v.at&&now-v.at<RESULT))results.delete(k);
  const hit=!force&&results.get(key);
  if(hit)return hit.value;
  const entry={at:now,value:make()};
  results.set(key,entry);
  entry.value.catch(()=>{if(results.get(key)===entry)results.delete(key)});
  return entry.value;
}

// ---------- time helpers (local time) ----------
function startOfDay(t){const d=new Date(t);d.setHours(0,0,0,0);return +d}
function addDays(t,n){const d=new Date(t);d.setDate(d.getDate()+n);return +d}
function floorHours(t,size){const d=new Date(t);d.setMinutes(0,0,0);d.setHours(Math.floor(d.getHours()/size)*size);return +d}

function resolveRange(key,week,now){
  const today=startOfDay(now);
  if(key==='today')return {key,from:today,to:now,label:'今天'};
  if(key==='30d')return {key,from:addDays(today,-29),to:now,label:'近 30 天'};
  if(key==='cycle'&&week&&week.end>now&&!week.expired)
    return {key,from:week.cycleStart,to:now,end:week.end,label:'本轮周限额'};
  return {key:key==='cycle'?'7d':key,from:addDays(today,-6),to:now,label:key==='cycle'?'近 7 天（暂无周期读数）':'近 7 天'};
}
function bucketPlan(from,to){
  const span=to-from;
  if(span<=36*HOUR)return {hours:1};
  if(span<=8*DAY)return {hours:3};
  return {days:1};
}
function makeBuckets(from,to,plan){
  const out=[];
  let t=plan.days?startOfDay(from):floorHours(from,plan.hours);
  for(let guard=0;t<=to&&guard<400;guard++){
    out.push({t,tokens:0,requests:0,cost:0});
    t=plan.days?addDays(t,1):t+plan.hours*HOUR;
  }
  return out;
}
const share=(a,b)=>b>0?Math.round(1000*a/b)/10:0;
const hitRate=(cached,input)=>input>0&&cached!=null?Math.round(1000*cached/input)/10:null;

function group(map,id,r){
  let a=map.get(id);
  if(!a){a={id,count:0,total:0,input:0,cached:0,output:0,reasoning:0,cost:0,unpriced:0};map.set(id,a)}
  a.count++;
  for(const k of ['total','input','cached','output','reasoning'])a[k]+=r[k]||0;
  if(r.cost==null)a.unpriced++;else a.cost+=r.cost;
  return a;
}
function aggregate(rows,from,to,st,settings,{heat=true,models=true}={}){
  const totals={count:0,input:0,cached:0,output:0,reasoning:0,total:0,cost:0,unpriced:0,
    main:{count:0,total:0},sub:{count:0,total:0}};
  const sessions=new Set();
  const plan=bucketPlan(from,to),series=makeBuckets(from,to,plan);
  const first=series[0]?.t??from;
  const indexOf=t=>{
    if(plan.days){
      // Day buckets: walk from the end, the arrays are short.
      for(let i=series.length-1;i>=0;i--)if(t>=series[i].t)return i;
      return -1;
    }
    return Math.floor((t-first)/(plan.hours*HOUR));
  };
  const byModel=new Map(),byProject=new Map();
  // Heat map: one row per local day, 48 half-hour columns.
  const dayList=[];
  for(let d=startOfDay(from);d<=to;d=addDays(d,1))dayList.push(d);
  const days=dayList.slice(-14);
  const dayIndex=new Map(days.map((d,i)=>[dayKey(d),i]));
  const grid=k=>days.map(()=>Array(48).fill(0));
  const heatTokens=grid(),heatRequests=grid(),heatCost=grid();
  const timelineBuckets=new Map();
  for(const r of rows){
    totals.count++;
    for(const k of ['total','input','cached','output','reasoning'])totals[k]+=r[k]||0;
    if(r.cost==null)totals.unpriced++;else totals.cost+=r.cost;
    const side=r.agent?totals.sub:totals.main;side.count++;side.total+=r.total||0;
    sessions.add(r.k);
    const i=indexOf(r.at);
    if(i>=0&&i<series.length){const b=series[i];b.tokens+=r.total||0;b.requests++;b.cost+=r.cost||0}
    if(models){
      group(byModel,r.model,r);
      group(byProject,r.project,r);
      let line=timelineBuckets.get(r.model);
      if(!line){line=Array(series.length).fill(0);timelineBuckets.set(r.model,line)}
      if(i>=0&&i<series.length)line[i]+=r.total||0;
    }
    if(heat){
      const d=new Date(r.at),row=dayIndex.get(dayKey(r.at));
      if(row!==undefined){
        const col=d.getHours()*2+(d.getMinutes()>=30?1:0);
        heatTokens[row][col]+=r.total||0;heatRequests[row][col]++;heatCost[row][col]+=r.cost||0;
      }
    }
  }
  totals.hit=hitRate(totals.cached,totals.input);
  totals.sessions=sessions.size;
  const shape=a=>({...a,hit:hitRate(a.cached,a.input),share:share(a.total,totals.total),costShare:share(a.cost,totals.cost)});
  const out={from,to,plan,totals,series};
  if(models){
    out.models=[...byModel.values()].sort((a,b)=>b.total-a.total).slice(0,12).map(shape);
    out.projects=[...byProject.values()].sort((a,b)=>b.total-a.total).slice(0,12).map(a=>({...shape(a),
      name:settings.projectNames&&st?st.projectName(a.id):'项目 '+a.id}));
    out.timeline=out.models.slice(0,6).map(m=>({id:m.id,cells:timelineBuckets.get(m.id)||[]}));
  }
  if(heat)out.heat={days,tokens:heatTokens,requests:heatRequests,cost:heatCost};
  return out;
}

// Readings: the reader's fresh value, else the newest stored sample marked as stale.
function quotaView(live,st,now){
  const out={source:live.source,plan:live.plan,blocked:live.blocked,allowed:live.allowed,creditState:live.creditState,
    error:live.error,reason:live.reason,windows:[]};
  const fresh=new Map((live.windows||[]).filter(w=>w.minutes).map(w=>[w.minutes,w]));
  for(const [key,minutes,label] of [['five',300,'5 小时'],['week',10080,'每周']]){
    const w=fresh.get(minutes);
    if(w){out.windows.push({key,minutes,label,used:w.used,remaining:w.remaining,resetsAt:w.resetsAt?w.resetsAt*1000:null,stale:false,at:live.checkedAt});continue}
    let s=null;
    try{s=st?.latest(minutes,now)}catch{}
    if(!s)continue;
    if(s.end>now)out.windows.push({key,minutes,label,used:Math.round(s.used*10)/10,remaining:Math.round((100-s.used)*10)/10,resetsAt:s.end,stale:true,at:s.at});
    else out.windows.push({key,minutes,label,used:null,remaining:null,resetsAt:null,stale:true,reset:true,at:s.at});
  }
  out.at=Math.max(0,...out.windows.map(w=>w.at||0))||null;
  out.stale=out.windows.length>0&&out.windows.every(w=>w.stale);
  return out;
}
function trimWindow(e){
  if(!e)return null;
  const keep=['start','end','cycleStart','expired','earlyReset','restoredAt','partialRestore','level','total','requests','cost',
    'pace','estimate','remoteGap','remoteDrop','priorSpend','curve','first','last','at','from'];
  const out={};
  for(const k of keep)if(e[k]!==undefined)out[k]=e[k];
  return out;
}
function cyclesView(weeks,rows){
  const found=windowCycles(weeks,10080);
  return found.map((g,i)=>{
    const from=Math.max(g.end-10080*MIN,found[i-1]?.lastAt??0),to=Math.min(g.end,found[i+1]?.firstAt??Infinity);
    let total=0,cost=0,priced=true,requests=0;
    for(const r of rows)if(r.at>from&&r.at<=to){total+=r.total||0;requests++;if(r.cost==null)priced=false;else cost+=r.cost}
    return {end:g.end,closed:to<g.end?to:null,first:g.items[0].used,last:g.items.at(-1).used,total,requests,cost:priced?cost:null};
  }).slice(-8).reverse();
}
const clip=(s,n)=>typeof s==='string'?(s.length>n?s.slice(0,n-1)+'…':s):'';
const folder=p=>typeof p==='string'&&p?basename(p.replace(/^\\\\\?\\/,'').replace(/[\\/]+$/,''))||p:null;

// When Codex does not say which thread the panel belongs to, use the thread of the latest
// recorded request, then the most recently updated thread.
function sessionView(threadId,st){
  let row=null,inferred=false;
  try{
    const db=new DatabaseSync(join(codexHome,'state_5.sqlite'),{readOnly:true,timeout:800});
    try{
      const cols=new Set(db.prepare('pragma table_info(threads)').all().map(c=>c.name));
      const pick=['id','name','title','preview','cwd','git_branch','reasoning_effort','model','updated_at_ms','updated_at','tokens_used','agent_role']
        .filter(c=>cols.has(c)).join(',');
      const one=id=>db.prepare('SELECT '+pick+' FROM threads WHERE id=?').get(id)??null;
      if(isThread(threadId))row=one(threadId);
      if(!row){
        inferred=true;
        const where=['archived=0',cols.has('agent_role')?'agent_role IS NULL':null,'(has_user_event=1 OR tokens_used>0)'].filter(Boolean).join(' AND ');
        const order=' ORDER BY '+(cols.has('updated_at_ms')?'updated_at_ms DESC,':'')+'updated_at DESC';
        const ids=db.prepare('SELECT id FROM threads WHERE '+where+order+' LIMIT 60').all().map(r=>r.id);
        let latest=null;
        try{latest=st?.latestThread(ids)}catch{}
        row=one(latest||ids[0]);
      }
    }finally{db.close()}
  }catch(e){return {error:/locked|busy/i.test(e.message)?'本机会话库正忙':'无法读取本机会话库'}}
  if(!row)return {error:'暂无本地会话'};
  const out={id:row.id,inferred,title:clip(row.name||row.title||row.preview||'',90),folder:folder(row.cwd),branch:row.git_branch||null,
    effort:row.reasoning_effort||null,model:row.model||null,updatedAt:row.updated_at_ms||(row.updated_at?row.updated_at*1000:null)};
  try{
    const db=new DatabaseSync(join(codexHome,'thread_history_1.sqlite'),{readOnly:true,timeout:800});
    try{
      const t=db.prepare('SELECT count(*) AS n, sum(duration_ms) AS ms FROM thread_turns WHERE thread_id=?').get(row.id);
      out.turns=t?.n??null;out.turnMs=t?.ms??null;
    }finally{db.close()}
  }catch{}
  // Counters and lengths only; snapshot() never returns message text.
  out.stats=sessionSnapshot(row.id);
  return out;
}

function readHead(file,bytes){
  const fd=openSync(file,'r');
  try{const b=Buffer.alloc(bytes);const n=readSync(fd,b,0,bytes,0);return b.toString('utf8',0,n)}finally{closeSync(fd)}
}
const phases={attached:'已接入壁纸和输入框统计',standalone:'独立模式（不换肤）',ordinary:'普通启动（仅托盘统计）',
  attaching:'正在连接 Codex 窗口','waiting-page':'等待 Codex 窗口',reconnecting:'正在重新连接',waiting:'等待 Codex 启动'};
// Status of the tray edition (CodexLuma.exe), from status.json (parsed by trayState) and its files.
function lumaStatus(now,s){
  const out={installed:existsSync(lumaRoot),running:false,phase:null,label:'未检测到托盘版',theme:null,skinOff:false};
  try{
    if(s){
      const fresh=Number.isFinite(s.updated)&&now-s.updated<3*MIN;
      out.phase=s.phase||null;out.updated=s.updated||null;
      out.running=fresh&&s.phase!=='waiting';
      out.label=fresh?phases[s.phase]||s.phase:'托盘版未运行';
      out.pages=Array.isArray(s.ui?.pages)?s.ui.pages.length:0;
      out.wallpaper=Array.isArray(s.ui?.pages)&&s.ui.pages.some(p=>p.wallpaper==='applied'||p.wallpaper==='present');
    }
  }catch{}
  out.skinOff=existsSync(join(lumaRoot,'disabled'));
  try{
    const current=join(lumaRoot,'current.json');
    if(existsSync(current)){
      const m=/"name"\s*:\s*"((?:[^"\\]|\\.){1,80})"/.exec(readHead(current,4096));
      if(m)out.theme=JSON.parse('"'+m[1]+'"');
    }else if(out.installed&&!out.skinOff)out.theme='默认主题';
  }catch{}
  return out;
}
const filterSource=(rows,source)=>source==='main'?rows.filter(r=>!r.agent):source==='sub'?rows.filter(r=>r.agent):rows;

const tierOf=settings=>settings.tier==='auto'?configuredTier(codexHome):settings.tier;
// Cached base for this call, or null when the ledger is not readable. While a writer holds the
// ledger lock past the busy timeout, the previous rows of the same connection are reused.
function baseFor(tier,now,force){
  if(!store)return null;
  try{return loadBase(tier,now,force)}
  catch(e){
    log('read '+(e.code||'')+' '+e.message);
    if(base&&base.store===store&&base.tier===tier)return base;
    storeError=storeMessage(e);
    return null;
  }
}

// force:true re-reads status.json, bypasses both caches and, in plugin mode, asks for a new quota reading.
export async function snapshot({view='dashboard',range,source='all',threadId=null,force=false}={}){
  const settings=loadSettings(),state=trayState(force);
  const panel=view==='panel';
  const key=JSON.stringify(['snapshot',state.mode,view,panel?threadId:null,panel?null:range||settings.range,panel?null:source,settings]);
  return remember(key,force,()=>buildSnapshot({view,range,source,threadId,force},settings,state));
}
async function buildSnapshot({view,range,source,threadId,force},settings,state){
  const {mode,live}=await ensureFresh({force,state});
  const now=Date.now();
  const tier=tierOf(settings);
  const b=baseFor(tier,now,force);
  const rows=b?.rows??[];
  const out={v:1,view,version,generatedAt:now,mode,ledger:ledgerFile,settings,tier,quota:quotaView(live,store,now),
    week:trimWindow(b?.week),five:trimWindow(b?.five),luma:lumaStatus(now,state.status),
    error:storeError,pending:!!lastState?.pending,missing:lastState?.missing||0};
  if(view==='panel'){
    const from=startOfDay(now);
    out.today=aggregate(rows.filter(r=>r.at>=from),from,now,store,settings,{heat:false,models:false});
    out.session=sessionView(threadId,store);
    return out;
  }
  const r=resolveRange(range||settings.range,b?.week,now);
  const picked=filterSource(rows.filter(x=>x.at>=r.from&&x.at<=r.to),source);
  out.range={...r,source};
  out.agg=aggregate(picked,r.from,r.to,store,settings);
  try{out.summary=store?store.summary(now):null}catch{out.summary=null}
  out.cycles=b?(b.cycles??=cyclesView(b.weeks,b.rows)):[];
  out.prices={source:pricingSource,tier,rows:comparePrices(out.agg.totals.count?out.agg.totals:null,tier)};
  return out;
}

// Request records with Powertools-style markers: a short-gap cache drop, or a compaction.
export async function requests(args={}){
  const settings=loadSettings(),state=trayState();
  const {range,source='all',model='',project='',flag='',offset=0,limit=50}=args;
  const key=JSON.stringify(['requests',state.mode,range||settings.range,source,model,project,flag,offset|0,limit|0,settings]);
  return remember(key,false,()=>buildRequests({range,source,model,project,flag,offset,limit},settings,state));
}
async function buildRequests({range,source,model,project,flag,offset,limit},settings,state){
  await ensureFresh({state});
  const now=Date.now();
  const b=baseFor(tierOf(settings),now,false);
  const rows=b?.rows??[];
  const r=resolveRange(range||settings.range,b?.week,now);
  const inRange=filterSource(rows.filter(x=>x.at>=r.from&&x.at<=r.to),source);
  // Flags live beside the rows: the row objects are shared through the base cache.
  const prev=new Map(),flags=new Map();
  for(const x of inRange){
    const p=prev.get(x.k),f=[];
    if(p){
      if(p.input>=80000&&x.input<p.input*0.45)f.push('compact');
      else{
        const h=x.input>0?x.cached/x.input:null,ph=p.input>0?p.cached/p.input:null;
        if(x.at-p.at<=5*MIN&&h!=null&&ph!=null&&ph>=0.6&&h<0.3&&x.input>=20000)f.push('cache-drop');
      }
    }
    flags.set(x,f);
    prev.set(x.k,x);
  }
  const models=[...new Set(inRange.map(x=>x.model))].sort();
  const projectIds=[...new Set(inRange.map(x=>x.project))];
  const name=id=>settings.projectNames&&store?store.projectName(id):'项目 '+id;
  let list=inRange;
  if(model)list=list.filter(x=>x.model===model);
  if(project)list=list.filter(x=>x.project===project);
  if(flag)list=list.filter(x=>flags.get(x).includes(flag));
  list=list.slice().reverse();
  const sum={tokens:0,cost:0,unpriced:0,flagged:0};
  for(const x of list){sum.tokens+=x.total||0;if(x.cost==null)sum.unpriced++;else sum.cost+=x.cost;if(flags.get(x).length)sum.flagged++}
  const start=Math.max(0,Math.min(offset|0,list.length)),size=Math.max(1,Math.min(limit|0||50,200));
  return {range:{...r,source},total:list.length,offset:start,limit:size,sum,models,
    projects:projectIds.map(id=>({id,name:name(id)})).sort((a,b)=>a.name.localeCompare(b.name,'zh')),
    rows:list.slice(start,start+size).map(x=>({at:x.at,model:x.model,project:x.project,projectName:name(x.project),agent:!!x.agent,
      session:x.k.slice(0,6),input:x.input,cached:x.cached,output:x.output,reasoning:x.reasoning,total:x.total,cost:x.cost,
      hit:hitRate(x.cached,x.input),flags:flags.get(x)})),settings};
}

// ---------- text for the model ----------
function tok(n,units){
  if(!Number.isFinite(n))return '—';
  const a=Math.abs(n);
  if(units==='intl'){
    if(a>=1e9)return (n/1e9).toFixed(2)+'B';
    if(a>=1e6)return (n/1e6).toFixed(2)+'M';
    if(a>=1e3)return (n/1e3).toFixed(1)+'K';
    return String(Math.round(n));
  }
  if(a>=1e8)return (n/1e8).toFixed(2)+' 亿';
  if(a>=1e4)return (n/1e4).toFixed(a>=1e7?0:a>=1e6?1:2)+' 万';
  return String(Math.round(n));
}
function money(usd,s){
  if(usd==null||!Number.isFinite(usd))return '—';
  if(s.currency==='CNY')return '¥'+(usd*s.cnyRate).toFixed(2);
  return '$'+usd.toFixed(2);
}
function span(ms){
  if(!(ms>0))return '不到 1 分钟';
  const m=Math.round(ms/MIN),d=Math.floor(m/1440),h=Math.floor(m%1440/60),mm=m%60;
  if(d)return d+' 天'+(h?' '+h+' 小时':'');
  if(h)return h+' 小时'+(mm?' '+mm+' 分钟':'');
  return Math.max(1,mm)+' 分钟';
}
const when=t=>{const d=new Date(t);return (d.getMonth()+1)+'/'+d.getDate()+' '+String(d.getHours()).padStart(2,'0')+':'+String(d.getMinutes()).padStart(2,'0')};
function paceText(p){
  const diff=Math.round(Math.abs(p.delta)*100);
  if(p.status==='untouched')return '本周期尚未使用';
  if(p.status==='early')return '周期刚开始，节奏暂不评估';
  if(p.delta<0)return '比匀速少剩 '+diff+' 个百分点'+(p.status==='fast'?'（偏快）':'');
  return '比匀速多剩 '+diff+' 个百分点'+(p.status==='surplus'?'（有余量）':'（平稳）');
}
export function quotaText(s){
  const now=s.generatedAt,set=s.settings,q=s.quota,lines=[];
  const age=q.at?span(now-q.at)+'前':'时间未知';
  lines.push('Codex 额度（'+(q.stale?'最近一次读数，':'')+age+'，来源：'+(q.source==='app-server'?'本机 Codex 接口':'本机会话记录')+'）');
  if(!q.windows.length)lines.push('- 暂无额度读数：'+(q.reason||'等待 Codex 写入新的会话记录'));
  for(const w of q.windows){
    if(w.reset){lines.push('- '+w.label+'：上次读数之后已到重置时间，等待新读数');continue}
    lines.push('- '+w.label+'：剩余 '+w.remaining+'%（已用 '+w.used+'%），'+(w.resetsAt?span(w.resetsAt-now)+'后重置（'+when(w.resetsAt)+'）':'重置时间未知'));
  }
  if(q.blocked)lines.push('- 当前已触发用量限制');
  const p=s.week?.pace;
  if(p){
    let t='- 每周节奏：第 '+p.dayIndex+'/'+p.totalDays+' 天，'+paceText(p);
    if(p.dailyBudget!=null)t+='；后续每天约可用 '+(p.dailyBudget*100).toFixed(1)+'%';
    if(p.exhaustAt&&p.willLast===false)t+='；按平均速度约 '+when(p.exhaustAt)+' 用完';
    else if(p.willLast)t+='；按平均速度可以撑到重置';
    lines.push(t);
  }
  const e=s.week?.estimate;
  if(e?.perFull){
    const conf={medium:'中',low:'低'}[e.confidence]||'未知';
    lines.push('- 估算：100% 周额度约 '+tok(e.perFull,set.units)+' Token（置信度 '+conf+(e.segmented?'，已分段估算':'')+'），剩余约 '+tok(e.remaining,set.units)+' Token'+
      (e.remainingUsd!=null?'，约合 API 价 '+money(e.remainingUsd,set):''));
  }
  const t=s.agg?.totals;
  if(t)lines.push('- '+s.range.label+'本机用量：'+t.count+' 次请求，'+tok(t.total,set.units)+' Token，缓存命中 '+(t.hit??'—')+'%，API 参考价 '+money(t.cost,set)+
    (t.unpriced?'（'+t.unpriced+' 次请求的模型未定价）':''));
  if(s.error)lines.push('- 注意：'+s.error);
  lines.push('说明：金额是同样的 Token 按 OpenAI API 价格折算的参考值，不是订阅扣费。估算只用本机记录，切换账号或多台设备共用额度时会有偏差。');
  return lines.join('\n');
}
export function shortSummary(s){
  const w=new Map(s.quota.windows.map(x=>[x.key,x]));
  const part=k=>{const x=w.get(k);return x&&x.remaining!=null?x.label+'剩余 '+x.remaining+'%':null};
  return ['已打开Luma用量面板',part('five'),part('week')].filter(Boolean).join('，')+'。';
}
