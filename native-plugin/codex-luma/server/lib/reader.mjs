// Rate window normalization adapted from agy-powertools 2.20.4, rollout-first reading from 2.20.23.
// Copyright (c) 2026 WhiteBr1ck and contributors. See licenses/Powertools-2.20.23-MIT.txt.
import {execFile,spawn} from 'node:child_process';
import {promisify} from 'node:util';
import {createInterface} from 'node:readline';
import {join,basename,relative,isAbsolute} from 'node:path';
import {homedir} from 'node:os';
import {openSync,closeSync,readSync,fstatSync,readdirSync,existsSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
// Only the signed Microsoft Store build of Codex is trusted as the app-server binary.
const storeCli=/^[A-Z]:\\[^\r\n]+\\OpenAI\.Codex_[^\\]+\\app\\resources\\codex\.exe$/i;
export async function detectCodexBinary(){
  // Codex desktop passes the path of its bundled CLI to MCP servers that ask for it.
  const passed=process.env.CODEX_CLI_PATH;
  if(passed&&storeCli.test(passed)&&existsSync(passed))return passed;
  const ps=join(process.env.SystemRoot||'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe');
  const script="$p=Get-AppxPackage -Name OpenAI.Codex|Sort-Object Version -Descending|Select-Object -First 1;"+
    "if($p -and $p.PackageFamilyName -eq 'OpenAI.Codex_2p2nqsd0c76g0'){Join-Path $p.InstallLocation 'app\\resources\\codex.exe'}";
  const {stdout}=await promisify(execFile)(ps,['-NoProfile','-NonInteractive','-Command',script],
    {windowsHide:true,timeout:12000,encoding:'utf8'});
  const path=stdout.trim();
  if(!storeCli.test(path)||!existsSync(path)) throw Error('client');
  return path;
}
export function normalizeCodexRateLimits(data){
  const legacy=data?.rateLimits??data?.rate_limits;
  const id=legacy?.limitId??legacy?.limit_id;
  const limits=data?.rateLimitsByLimitId?.codex??data?.rate_limits_by_limit_id?.codex??(id==null||id==='codex'?legacy:null);
  const windows=[];
  for(const w of [limits?.primary,limits?.secondary]){
    const used=w?.usedPercent??w?.used_percent;
    const minutes=w?.windowDurationMins??w?.window_minutes??w?.window_duration_mins;
    const reset=w?.resetsAt??w?.resets_at;
    if(!Number.isFinite(used))continue;
    windows.push({minutes:minutes>0&&Number.isFinite(minutes)?minutes:null,used:Math.round(Math.max(0,Math.min(100,used))*10)/10,
      remaining:Math.round(Math.max(0,Math.min(100,100-used))*10)/10,
      resetsAt:Number.isFinite(reset)&&reset>0?reset:null});
  }
  const allowed=data?.ordinaryUsageAllowed??data?.ordinary_usage_allowed;
  const credits=limits?.credits;
  return {windows,blocked:allowed===false,allowed:typeof allowed==='boolean'?allowed:null,
    plan:typeof (limits?.planType??limits?.plan_type)==='string'?(limits.planType??limits.plan_type).slice(0,32):null,
    creditState:credits?.unlimited===true?'不限额':(credits?.hasCredits??credits?.has_credits)===true?'有可用点数':
      (credits?.hasCredits??credits?.has_credits)===false?'无可用点数':null};
}
function reason(message){
  return /auth|login|sign.in|api.key|401|403/i.test(message)?'auth':
    /network|connect|timeout|socket|dns|request|sending|offline/i.test(message)?'network':'service';
}
export function queryCodexAppServer(exe){
  return new Promise((resolve,reject)=>{
    const client=spawn(exe,['app-server','--listen','stdio://'],{
      stdio:['pipe','pipe','ignore'],windowsHide:true,shell:false});
    const lines=createInterface({input:client.stdout});
    let done=false;
    const timer=setTimeout(()=>finish('timeout'),18000);
    function finish(error,value){
      if(done)return;
      done=true;clearTimeout(timer);lines.close();client.stdin.end();
      // Only our private, short-lived stdio probe can be terminated.
      setTimeout(()=>{if(client.pid&&client.exitCode===null&&!client.killed)client.kill()},1800).unref();
      if(error)reject(Error(error));else resolve(value);
    }
    const send=data=>client.stdin.write(JSON.stringify(data)+'\n');
    client.once('error',()=>finish('client'));client.once('exit',()=>finish('client'));
    client.stdin.on('error',()=>finish('client'));
    lines.on('line',line=>{
      if(done||!line.trim())return;
      let data;
      try{data=JSON.parse(line)}catch(e){return finish('protocol')}
      if(data.id===1){
        if(data.error)return finish('client');
        send({method:'initialized'});
        send({id:2,method:'account/rateLimits/read',params:{}});
      }else if(data.id===2){
        if(data.error)return finish(reason(data.error.message||''));
        finish(null,normalizeCodexRateLimits(data.result));
      }
    });
    send({method:'initialize',id:1,params:{clientInfo:{name:'codex_luma',version:'2.0.0'}}});
  });
}
export const messages={client:'无法启动本机 Codex 接口',protocol:'接口响应格式已改变',timeout:'查询超时',network:'网络连接失败',auth:'请检查 Codex 登录状态',service:'额度服务暂不可用',empty:'账户没有返回额度窗口',expired:'等待刷新额度',loading:'正在读取额度'};

// Every Codex response writes the account's rate limits into the session rollout. Reading the
// newest one costs no request, so the app-server is only asked when no recent reading exists
// (agy-powertools 2.20.23 createCodexQuotaReader: 60 s scans, 5 min freshness, 3 min RPC gap).
const TAIL=256*1024,SCAN=60000,STALE=300000,RPC=180000;
const home=()=>process.env.CODEX_HOME||join(homedir(),'.codex');
export function parseRolloutQuota(text){
  let latest=null;
  for(const line of text.split(/\r?\n/)){
    if(!line.includes('"rate_limits"'))continue;
    try{
      const e=JSON.parse(line),limits=e?.payload?.rate_limits,at=Date.parse(e?.timestamp);
      if(!limits||(limits.limit_id!=null&&limits.limit_id!=='codex')||!Number.isFinite(at)||at<(latest?.checkedAt??0))continue;
      const q=normalizeCodexRateLimits({rate_limits:limits});
      if(!q.windows.length)continue;
      q.blocked=!!limits.rate_limit_reached_type||q.windows.some(w=>w.used>=100);
      latest={...q,checkedAt:at,source:'rollout'};
    }catch{/* The last line can still be partially written. */}
  }
  return latest;
}
function inside(root,file){
  const sub=relative(root,file);
  return sub&&!isAbsolute(sub)&&!sub.startsWith('..')&&!sub.includes(':');
}
// Active rollouts, newest first. A long session keeps writing to the folder of the day it began.
function rolloutFiles(now){
  const root=join(home(),'sessions'),files=new Set();
  try{
    const db=new DatabaseSync(join(home(),'state_5.sqlite'),{readOnly:true,timeout:350});
    try{
      for(const r of db.prepare('SELECT rollout_path AS p FROM threads WHERE archived=0 ORDER BY updated_at_ms DESC, updated_at DESC LIMIT 8').all()){
        const file=typeof r.p==='string'?r.p.replace(/^\\\\\?\\(?=[a-z]:\\)/i,''):'';
        if(isAbsolute(file)&&/^rollout-.*\.jsonl$/i.test(basename(file))&&inside(root,file))files.add(file);
      }
    }finally{db.close()}
  }catch{}
  const date=new Date(now);
  for(let day=0;day<2;day++){
    const dir=join(root,String(date.getFullYear()),String(date.getMonth()+1).padStart(2,'0'),String(date.getDate()).padStart(2,'0'));
    try{for(const name of readdirSync(dir).filter(n=>/^rollout-.*\.jsonl$/.test(n)).sort().reverse().slice(0,6))files.add(join(dir,name))}catch{}
    date.setDate(date.getDate()-1);
  }
  return [...files].slice(0,12);
}
export function createRolloutQuotaScanner({now=Date.now,list=rolloutFiles}={}){
  const seen=new Map();
  return function scan(){
    let latest=null;
    const files=list(now());
    for(const file of files){
      let fd;
      try{
        fd=openSync(file,'r');
        const {size}=fstatSync(fd);
        let entry=seen.get(file);
        if(!entry||entry.size!==size){
          const start=Math.max(0,size-TAIL),buf=Buffer.alloc(size-start);
          const n=readSync(fd,buf,0,buf.length,start);
          let text=buf.toString('utf8',0,n);
          if(start>0)text=text.slice(text.indexOf('\n')+1);
          entry={size,sample:parseRolloutQuota(text)};seen.set(file,entry);
        }
        if(entry.sample&&entry.sample.checkedAt>(latest?.checkedAt??0))latest=entry.sample;
      }catch{}finally{if(fd!==undefined)closeSync(fd)}
    }
    for(const k of seen.keys())if(!files.includes(k))seen.delete(k);
    return latest;
  };
}
export function createCodexQuotaReader({now=Date.now,query=async()=>queryCodexAppServer(await detectCodexBinary()),scan=createRolloutQuotaScanner({now})}={}){
  let lastScan=-Infinity,lastRpc=-Infinity,sample=null,inFlight=null,error='loading';
  function current(){
    const time=now();
    const fresh=sample&&time>=sample.checkedAt-5000&&time-sample.checkedAt<STALE;
    const windows=fresh?sample.windows.filter(w=>!w.resetsAt||w.resetsAt*1000>time):[];
    const code=windows.length?null:error||'expired';
    return {windows,checkedAt:windows.length?sample.checkedAt:null,error:code,source:fresh?sample.source:null,
      allowed:fresh?sample.allowed:null,plan:fresh?sample.plan:null,creditState:fresh?sample.creditState:null,
      reason:messages[code]||null,blocked:!!(fresh&&sample.blocked),
      nextAt:Math.max(lastScan+SCAN,fresh?Math.min(sample.checkedAt+STALE,lastRpc+RPC):lastRpc+RPC)};
  }
  function adopt(s){if(s&&s.checkedAt>(sample?.checkedAt??0)){sample=s;error=null}}
  function read({force=false}={}){
    if(inFlight)return inFlight;
    inFlight=(async()=>{
      const t=now();
      if(force||t-lastScan>=SCAN||t<lastScan){lastScan=t;try{adopt(scan())}catch{}}
      const live=current();
      const expired=sample&&live.windows.length<sample.windows.length;
      if((force||!live.windows.length||expired)&&(t-lastRpc>=RPC||t<lastRpc)){
        lastRpc=t;
        try{
          const result=await query();
          if(result.windows.length)adopt({...result,checkedAt:now(),source:'app-server'});
          else if(!live.windows.length)error='empty';
        }catch(e){
          const code=Object.hasOwn(messages,e.message)?e.message:'client';
          if(code==='auth'){sample=null;error=code}
          else if(!current().windows.length)error=code;
        }
      }
      return current();
    })().finally(()=>{inFlight=null});
    return inFlight;
  }
  return {read,current};
}
