// Multi-session pressure test for the Codex Luma MCP server.
// node tests/stress.mjs [--servers 6] [--seconds 60] [--interval 2] [--fixture] [--threads 40] [--requests 150]
//
// Starts N server processes (one per simulated Codex session). Every --interval seconds each server gets
// luma_snapshot {view:'panel'}; every 5th tick the snapshot is {view:'dashboard'} instead, and every 10th tick
// luma_requests {limit:50} follows the snapshot. All servers share one plugin data dir, as real sessions do.
//
// --fixture   synthetic CODEX_HOME (tests/fixture.mjs) grown to --threads threads; the added threads get
//             --requests token_count readings each. Nothing outside the temp dir is read or written.
// default     real CODEX_HOME, read-only: refuses to start unless the tray worker is active
//             (LumaSkin\stats\status.json updated within 45 s and phase !== 'waiting'), points LUMA_PLUGIN_DATA
//             at a temp dir, sets CODEX_LUMA_NO_RPC=1 and stops early if the tray worker goes inactive.
import {startServer} from './mcp-client.mjs';
import {buildFixture,THREAD_A,THREAD_B} from './fixture.mjs';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync,writeFileSync,mkdtempSync,rmSync,existsSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir,homedir} from 'node:os';
import {execFile} from 'node:child_process';
import {performance} from 'node:perf_hooks';
import {setTimeout as sleep} from 'node:timers/promises';

const MIN=60000;
const CALL_TIMEOUT=60000;
const TRAY_MAX_AGE=45000;

function parseArgs(argv){
  const o={servers:6,seconds:60,interval:2,fixture:false,threads:40,requests:150,help:false};
  for(let i=0;i<argv.length;i++){
    const a=argv[i];
    if(a==='--fixture'){o.fixture=true;continue}
    if(a==='--help'||a==='-h'){o.help=true;continue}
    const m=/^--(servers|seconds|interval|threads|requests)(?:=(.*))?$/.exec(a);
    if(!m)throw Error('unknown argument '+a);
    const v=Number(m[2]??argv[++i]);
    if(!Number.isFinite(v)||v<=0)throw Error('--'+m[1]+' needs a positive number');
    o[m[1]]=m[1]==='seconds'||m[1]==='interval'?v:Math.floor(v);
  }
  o.threads=Math.max(2,o.threads);
  return o;
}

function trayStatus(){
  const file=join(process.env.LOCALAPPDATA||join(homedir(),'AppData','Local'),'LumaSkin','stats','status.json');
  try{
    const s=JSON.parse(readFileSync(file,'utf8').replace(/^\uFEFF/,''));
    const age=Date.now()-s.updated;
    const ok=Number.isFinite(s.updated)&&age<TRAY_MAX_AGE&&age>-TRAY_MAX_AGE&&s.phase!=='waiting';
    return {ok,file,phase:s.phase??null,age,reason:ok?null:!Number.isFinite(s.updated)?'no updated stamp':s.phase==='waiting'?"phase is 'waiting'":'updated '+Math.round(age/1000)+' s ago'};
  }catch(e){return {ok:false,file,phase:null,age:null,reason:e.code==='ENOENT'?'status.json not found':'unreadable: '+e.message}}
}

// Deterministic data so runs are comparable.
function rng(seed){
  return ()=>{seed|=0;seed=seed+0x6D2B79F5|0;let t=Math.imul(seed^seed>>>15,1|seed);t=t+Math.imul(t^t>>>7,61|t)^t;return ((t^t>>>14)>>>0)/4294967296};
}
const pad=n=>String(n).padStart(2,'0');

// Adds threads 3..N to the fixture in the format fixture.mjs writes. Their readings end before the fixture's own
// (which start 40 min ago), so threads A and B keep the latest quota reading and the latest request.
function extendFixture(fx,now,threads,perThread){
  const extra=threads-2;
  const out={threads:2,requests:6,bytes:0};
  if(extra<=0)return out;
  const d=new Date(now);
  const dir=join(fx.home,'sessions',String(d.getFullYear()),pad(d.getMonth()+1),pad(d.getDate()));
  const midnight=new Date(d.getFullYear(),d.getMonth(),d.getDate()).getTime();
  let end=now-41*MIN,start=Math.max(midnight+MIN,now-8*60*MIN);
  if(end-start<30*MIN)start=end-60*MIN;
  const resetFive=Math.floor((now+3*60*MIN)/1000),resetWeek=Math.floor((now+4*24*60*MIN)/1000);
  const rand=rng(20261231);
  const state=new DatabaseSync(join(fx.home,'state_5.sqlite'));
  const put=state.prepare('INSERT INTO threads VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)');
  state.exec('BEGIN');
  try{
    for(let j=0;j<extra;j++){
      const id='01a30000-0000-7000-8000-'+(0x1000+j).toString(16).padStart(12,'0');
      if(id===THREAD_A||id===THREAD_B)throw Error('thread id clash');
      const file=join(dir,'rollout-test-'+id+'.jsonl');
      const span=(end-start)*(0.3+0.7*rand()),first=start+(end-start-span)*rand();
      const step=span/Math.max(1,perThread-1);
      const at=i=>Math.round(first+i*step);
      const lines=[JSON.stringify({timestamp:new Date(at(0)-MIN).toISOString(),type:'session_meta',payload:{id}})];
      const total={input_tokens:0,cached_input_tokens:0,output_tokens:0,reasoning_output_tokens:0,total_tokens:0};
      let context=8000+Math.floor(rand()*20000),turn=0;
      for(let i=0;i<perThread;i++){
        const t=at(i);
        if(i%10===0){
          if(turn)lines.push(JSON.stringify({timestamp:new Date(t-500).toISOString(),type:'event_msg',payload:{type:'task_complete',turn_id:'t'+turn,time_to_first_token_ms:900+Math.floor(rand()*2000)}}));
          turn++;
          lines.push(JSON.stringify({timestamp:new Date(t-400).toISOString(),type:'event_msg',payload:{type:'task_started',turn_id:'t'+turn,model_context_window:400000}}));
        }
        // Context grows each request; past ~300k Codex compacts it back down.
        let compacted=false;
        context+=1500+Math.floor(rand()*9000);
        if(context>300000){context=18000+Math.floor(rand()*8000);compacted=true}
        const input=context,cached=compacted?Math.floor(input*0.1):Math.floor(input*(0.82+0.15*rand()));
        const output=200+Math.floor(rand()*1800),reasoning=Math.floor(rand()*600);
        const last={input_tokens:input,cached_input_tokens:cached,output_tokens:output,reasoning_output_tokens:reasoning,total_tokens:input+output};
        for(const k of Object.keys(total))total[k]+=last[k];
        const frac=(t-start)/(end-start);
        lines.push(JSON.stringify({timestamp:new Date(t).toISOString(),type:'event_msg',payload:{type:'token_count',
          info:{total_token_usage:{...total},last_token_usage:last,model_context_window:400000},
          rate_limits:{limit_id:'codex',primary:{used_percent:Math.round(1+8*frac),window_minutes:300,resets_at:resetFive},
            secondary:{used_percent:Math.round(11+8*frac),window_minutes:10080,resets_at:resetWeek}}}}));
      }
      const lastAt=at(perThread-1);
      lines.push(JSON.stringify({timestamp:new Date(lastAt+1000).toISOString(),type:'event_msg',payload:{type:'task_complete',turn_id:'t'+turn,time_to_first_token_ms:1200}}));
      const text=lines.join('\n')+'\n';
      writeFileSync(file,text);
      out.bytes+=Buffer.byteLength(text);
      const sub=j%5===4;
      put.run(id,file,Math.floor((at(0)-MIN)/1000),Math.floor(lastAt/1000),'vscode','C:\\work\\stress-'+(j%6),'压力测试会话 '+(j+3),
        total.total_tokens,1,0,'gpt-6.3-astra',['low','medium','high'][j%3],sub?'worker':null,sub?'/root/worker-'+j:null,
        lastAt+1000,j%2?'main':null,null,null,null);
    }
    state.exec('COMMIT');
  }catch(e){state.exec('ROLLBACK');throw e}
  finally{state.close()}
  out.threads=threads;out.requests=6+extra*perThread;
  return out;
}

function percentile(sorted,q){
  if(!sorted.length)return 0;
  return sorted[Math.min(sorted.length-1,Math.max(0,Math.ceil(q*sorted.length)-1))];
}

// One PowerShell call per sample; only our own child pids are queried.
function sampleProcs(pids){
  const ids=pids.filter(Number.isInteger);
  if(process.platform!=='win32'||!ids.length)return Promise.resolve(new Map());
  const script="$ErrorActionPreference='SilentlyContinue';@(Get-Process -Id "+ids.join(',')+
    " | ForEach-Object {[pscustomobject]@{id=$_.Id;cpu=$_.TotalProcessorTime.TotalMilliseconds;ws=$_.WorkingSet64;peak=$_.PeakWorkingSet64}}) | ConvertTo-Json -Compress";
  return new Promise(resolve=>execFile('powershell.exe',['-NoProfile','-NonInteractive','-Command',script],{windowsHide:true,timeout:30000},(err,stdout)=>{
    const map=new Map();
    try{let v=JSON.parse(String(stdout).trim()||'[]');if(!Array.isArray(v))v=[v];for(const p of v)map.set(p.id,p)}catch{}
    resolve(map);
  }));
}

function removeDir(dir){
  if(!dir||!existsSync(dir))return null;
  try{rmSync(dir,{recursive:true,force:true,maxRetries:8,retryDelay:250});return null}
  catch(e){return dir+' ('+e.code+')'}
}

const fmt=n=>n==null?'-':n>=100?String(Math.round(n)):n.toFixed(1);
const mb=b=>b==null?'-':(b/1048576).toFixed(1);
const row=(cells,widths)=>cells.map((c,i)=>i?String(c).padStart(widths[i]):String(c).padEnd(widths[i])).join(' ');

async function main(){
  let opt;
  try{opt=parseArgs(process.argv.slice(2))}catch(e){console.error('stress: '+e.message);process.exitCode=64;return}
  if(opt.help){console.log('usage: node tests/stress.mjs [--servers 6] [--seconds 60] [--interval 2] [--fixture] [--threads 40] [--requests 150]');return}

  const temps=[];
  let env,dataInfo;
  if(opt.fixture){
    const t=performance.now(),now=Date.now();
    const fx=buildFixture(now);
    temps.push(fx.root);
    const grown=extendFixture(fx,now,opt.threads,opt.requests);
    env=fx.env;
    dataInfo='fixture '+fx.root+': '+grown.threads+' threads, '+grown.requests+' requests, '+mb(grown.bytes)+' MB of added rollouts, built in '+Math.round(performance.now()-t)+' ms';
  }else{
    const tray=trayStatus();
    if(!tray.ok){
      console.error('stress: refusing to run against real data: the tray worker is not active ('+tray.reason+', '+tray.file+').');
      console.error('Start Codex Luma (tray) first, or use --fixture.');
      process.exitCode=2;return;
    }
    const data=mkdtempSync(join(tmpdir(),'luma-stress-'));
    temps.push(data);
    env={LUMA_PLUGIN_DATA:data,CODEX_LUMA_NO_RPC:'1'};
    dataInfo='real CODEX_HOME ('+(process.env.CODEX_HOME||join(homedir(),'.codex'))+'), tray phase '+tray.phase+' updated '+Math.round(tray.age/1000)+' s ago, plugin data '+data;
  }

  const state={stopping:false,abort:null};
  process.on('SIGINT',()=>{state.stopping=true;state.abort=state.abort||'interrupted'});
  const lat=new Map(),errors=new Map(),modes=new Map(),counts=new Map();
  let errorCount=0;
  const addError=(key,server,message)=>{
    errorCount++;
    const m=String(message).replace(/\s+/g,' ').slice(0,200);
    const e=errors.get(m)||{key,count:0,servers:new Set()};
    e.count++;e.servers.add(server);errors.set(m,e);
  };
  const push=(key,ms)=>{if(!lat.has(key))lat.set(key,[]);lat.get(key).push(ms)};

  console.log('stress: '+opt.servers+' servers, '+opt.seconds+' s, every '+opt.interval+' s');
  console.log('data: '+dataInfo);
  const workers=[];
  for(let i=0;i<opt.servers;i++){
    const srv=startServer({env});
    const w={i:i+1,srv,pid:srv.child.pid,calls:0,errors:0,overruns:0,initMs:null,exit:null,ready:false};
    // mcp-client keeps waiting for replies from a dead server; this lets pending calls fail at once instead.
    w.gone=new Promise((_,reject)=>srv.child.once('exit',(code,signal)=>reject(Error('server exited ('+(signal||code)+')'))));
    w.gone.catch(()=>{});
    srv.child.on('exit',(code,signal)=>{w.exit=signal||code;if(!state.stopping)addError('process',w.i,'server exited early: '+(signal||code))});
    srv.child.on('error',e=>addError('process',w.i,'spawn failed: '+e.message));
    workers.push(w);
  }
  await Promise.all(workers.map(async w=>{
    const t=performance.now();
    try{
      await Promise.race([w.srv.request('initialize',{protocolVersion:'2025-11-25',capabilities:{},clientInfo:{name:'luma-stress',version:'1'}},CALL_TIMEOUT),w.gone]);
      w.srv.notify('notifications/initialized');
      w.initMs=performance.now()-t;w.ready=true;
    }catch(e){w.errors++;addError('initialize',w.i,e.message)}
  }));
  const ready=workers.filter(w=>w.ready);
  const before=await sampleProcs(workers.map(w=>w.pid));

  const intervalMs=opt.interval*1000;
  const t0=performance.now(),deadline=t0+opt.seconds*1000;
  const call=async(w,name,args,key)=>{
    const t=performance.now();
    let res,err=null;
    try{res=await Promise.race([w.srv.request('tools/call',{name,arguments:args},CALL_TIMEOUT),w.gone])}catch(e){err=e.message||String(e)}
    push(key,performance.now()-t);w.calls++;
    if(!err&&res?.isError)err=res.content?.[0]?.text||'isError result';
    if(err){w.errors++;addError(key,w.i,err);return}
    if(name==='luma_snapshot'){
      const m=res?.structuredContent?.mode;
      const k=m===undefined?'(absent)':typeof m==='object'?JSON.stringify(m):String(m);
      modes.set(k,(modes.get(k)||0)+1);
    }
    // Informational only: shows that the servers see the generated data.
    const seen=name==='luma_requests'?res?.structuredContent?.total:args.view==='dashboard'?res?.structuredContent?.agg?.totals?.count:undefined;
    if(Number.isFinite(seen))counts.set(key,seen);
  };
  const loop=async w=>{
    let tick=0,due=t0;
    while(!state.stopping&&performance.now()<deadline&&w.exit===null){
      tick++;
      await call(w,'luma_snapshot',{view:tick%5===0?'dashboard':'panel'},tick%5===0?'luma_snapshot dashboard':'luma_snapshot panel');
      if(tick%10===0&&!state.stopping&&performance.now()<deadline)await call(w,'luma_requests',{limit:50},'luma_requests');
      due+=intervalMs;
      if(due<performance.now()){w.overruns++;due=performance.now()}
      while(!state.stopping&&performance.now()<Math.min(due,deadline))await sleep(Math.min(250,Math.min(due,deadline)-performance.now()));
    }
  };
  let watchdog=null;
  if(!opt.fixture){
    let misses=0;
    watchdog=setInterval(()=>{
      const s=trayStatus();
      misses=s.ok?0:misses+1;
      if(misses>=2&&!state.stopping){state.stopping=true;state.abort='tray worker went inactive ('+s.reason+')'}
    },5000);
  }
  await Promise.all(ready.map(loop));
  if(watchdog)clearInterval(watchdog);
  const ran=(performance.now()-t0)/1000;
  const after=await sampleProcs(workers.map(w=>w.pid));

  state.stopping=true;
  await Promise.all(workers.map(w=>new Promise(resolve=>{
    if(w.exit!==null)return resolve();
    const timer=setTimeout(()=>{try{w.srv.child.kill()}catch{}w.killed=true;resolve()},10000);
    w.srv.child.once('exit',()=>{clearTimeout(timer);resolve()});
    w.srv.close();
  })));

  // Report.
  const totalCalls=workers.reduce((a,w)=>a+w.calls,0);
  console.log('');
  console.log('ran '+ran.toFixed(1)+' s'+(state.abort?' (stopped early: '+state.abort+')':'')+', '+ready.length+'/'+workers.length+' servers initialized, '+
    totalCalls+' calls, '+errorCount+' errors, '+(totalCalls/Math.max(ran,0.001)).toFixed(1)+' calls/s');
  console.log('');
  const lw=[26,7,9,9,9,9];
  console.log(row(['latency ms','calls','p50','p95','max','mean'],lw));
  const all=[];
  for(const key of ['luma_snapshot panel','luma_snapshot dashboard','luma_requests']){
    const v=(lat.get(key)||[]).slice().sort((a,b)=>a-b);
    all.push(...v);
    console.log(row([key,v.length,fmt(percentile(v,0.5)),fmt(percentile(v,0.95)),fmt(v[v.length-1]??0),fmt(v.length?v.reduce((a,b)=>a+b,0)/v.length:0)],lw));
  }
  all.sort((a,b)=>a-b);
  console.log(row(['all tools',all.length,fmt(percentile(all,0.5)),fmt(percentile(all,0.95)),fmt(all[all.length-1]??0),fmt(all.length?all.reduce((a,b)=>a+b,0)/all.length:0)],lw));
  console.log('');
  const sw=[7,6,8,6,7,9,10,8,8,9,7,6];
  console.log(row(['server','pid','init ms','calls','errors','overruns','cpu ms','load ms','core %','rss MB','peak MB','exit'],sw));
  let cpuSum=0,loadSum=0,peakMax=0;
  for(const w of workers){
    const a=after.get(w.pid),b=before.get(w.pid);
    const load=a&&b?a.cpu-b.cpu:null;
    if(a){cpuSum+=a.cpu;peakMax=Math.max(peakMax,a.peak)}
    if(load!=null)loadSum+=load;
    console.log(row(['#'+w.i,w.pid,w.initMs==null?'-':Math.round(w.initMs),w.calls,w.errors,w.overruns,a?Math.round(a.cpu):'-',load==null?'-':Math.round(load),
      load==null?'-':(load/(ran*10)).toFixed(1),a?mb(a.ws):'-',a?mb(a.peak):'-',w.killed?'killed':w.exit??'-'],sw));
  }
  console.log('total: '+Math.round(cpuSum)+' ms CPU incl. startup, '+Math.round(loadSum)+' ms during load ('+(loadSum/(ran*10)).toFixed(1)+
    '% of one core across all servers), highest peak RSS '+mb(peakMax)+' MB');
  console.log('');
  console.log('snapshot mode: '+([...modes].map(([k,n])=>k+' x'+n).join(', ')||'(no successful snapshots)'));
  if(counts.size)console.log('requests seen (last reply): '+[...counts].map(([k,n])=>k+' '+n).join(', '));
  const junk=workers.reduce((a,w)=>a+w.srv.junk.length,0),stderr=workers.reduce((a,w)=>a+w.srv.stderr.length,0);
  console.log('stdout junk lines: '+junk+', stderr bytes: '+stderr);
  if(errors.size){
    console.log('errors (first 5 distinct):');
    for(const [m,e] of [...errors].slice(0,5))console.log('  '+e.count+'x '+e.key+' on server '+[...e.servers].join(',')+': '+m);
  }

  const left=temps.map(removeDir).filter(Boolean);
  console.log(left.length?'cleanup: could not remove '+left.join(', '):'cleanup: removed '+temps.length+' temp dir(s)');
  process.exitCode=errorCount||ready.length<workers.length?1:0;
}

await main();
