import {createInterface} from 'node:readline';
import {existsSync,statSync,appendFileSync,renameSync,writeFileSync,mkdirSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {join} from 'node:path';
import {createCodexQuotaReader} from './quota/reader.mjs';
import {queryTrial,promoEnd} from './quota/skydive.mjs';
import {activity,recentSnapshot} from './quota/session.mjs';
import {History,dayKey} from './quota/history.mjs';
import {Analytics} from './quota/analytics.mjs';
import {Injector} from './injector/cdp.mjs';
import {current as themeFile,disabled,dragon} from '../codex.mjs';
import {readFileSync} from 'node:fs';
// Statistics state lives next to the wallpaper settings of 龙娘版.
const dir=join(process.env.LOCALAPPDATA,'LumaSkin','stats');
mkdirSync(dir,{recursive:true});
// Wallpaper: re-applied to every new or reloaded window unless restored to the native look.
const skin={
  enabled:()=>!existsSync(disabled),
  theme(){
    if(existsSync(themeFile)){try{return JSON.parse(readFileSync(themeFile,'utf8'))}catch(e){log('theme '+e.name)}}
    return dragon();
  }
};
const path=join(dir,'watchdog.log'),status=join(dir,'status.json');
function log(event){
  const msg=String(event).replace(/[\r\n]/g,' ').slice(0,180);
  if(existsSync(path)&&statSync(path).size>=256*1024)renameSync(path,path+'.1');
  appendFileSync(path,new Date().toISOString()+' '+msg+'\n');
}
const quota=createCodexQuotaReader(),injector=new Injector(log);
let analytics,ledger,history,lastScan=0;
function refreshHistory(){
  const now=Date.now();
  if(history&&now>=lastScan&&now-lastScan<(history.pending?4000:15000)&&dayKey(now)===dayKey(lastScan))return;
  lastScan=now;
  try{
    ledger??=new History(join(dir,'history.sqlite'));
    history=ledger.update(now);
    try{
      analytics??=new Analytics(join(dir,'analytics.sqlite'));
      history.analysis=analytics.collect(now,quota.current(),history);
    }catch(e){
      log('analytics '+(e.code||e.name));
      history.analysis={error:'分析库暂不可读，原统计仍可用'};
    }
  }catch(e){
    log('history '+(e.code||e.name));
    history={error:'本机历史暂不可读'};
  }
}
let sky={state:'loading'},checking=false,nextSky=0;
function refreshSky(){
  if(Date.now()>=promoEnd){sky={state:'unavailable'};return}
  if(checking||Date.now()<nextSky)return;
  checking=true;
  queryTrial().then(result=>{sky=result},()=>{sky={state:'offline'}}).finally(()=>{
    checking=false;
    nextSky=Date.now()+(sky.state==='trial'?60000:300000);
  });
}
function current(){return {...quota.current(),history,sky}}
let latest=null,signature='',stopped=false,pending=null,working=false,wasActive=false,port=0;
let lastWrite=0,previousPayload='';
function report(data){
  latest=data;
  const key=JSON.stringify([data.phase,data.port,data.ui,data.quota?.error,data.busy?.error]);
  if(signature!==key){signature=key;log(key)}
  const payload=JSON.stringify(data),time=Date.now();
  if(payload===previousPayload&&time>=lastWrite&&time-lastWrite<20000&&existsSync(status))return;
  writeFileSync(status+'.tmp',JSON.stringify({...data,worker:process.pid,updated:Date.now()},null,2));
  for(let retry=0;;retry++){
    try{renameSync(status+'.tmp',status);break}
    catch(e){
      if(!['EPERM','EACCES','EBUSY'].includes(e.code)||retry===5)throw e;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,20*(retry+1));
    }
  }
  lastWrite=time;previousPayload=payload;
}
async function handle(m){
  if(m.standalone)m.port=0;
  if(m.port!==port||!m.active){await injector.stop(!!m.standalone);port=m.port||0}
  if(!m.active){
    wasActive=false;
    sky={state:'loading'};nextSky=0;
    if(latest?.phase!=='waiting'||Date.now()-latest.updated>60000)report({phase:'waiting',port:0,updated:Date.now()});
    return;
  }
  refreshSky();
  refreshHistory();
  const state={port,phase:m.standalone?'standalone':port?'attaching':'ordinary',busy:activity(),quota:current()};
  if(!port)state.recent=recentSnapshot();
  // The reader rate-limits itself: rollout scans every 60 s, app-server at most every 3 min.
  if(!wasActive||Date.now()>=state.quota.nextAt){
    quota.read().then(value=>{
      if(!stopped&&latest?.quota&&wasActive)report({...latest,quota:{...value,history,sky}});
    }).catch(e=>log('refresh '+e.message));
  }
  wasActive=true;
  if(port){
    try{
      state.ui=await injector.poll(port,state.quota,skin);
      state.phase=state.ui.pages.some(p=>p.mode!=='error')?'attached':'waiting-page';
    }catch(e){state.phase='reconnecting';log('poll '+e.message);await injector.stop(false)}
  }
  state.quota=current();report(state);
}
async function cycle(){
  if(working)return;
  working=true;
  try{
    while(pending&&!stopped){
      const m=pending;pending=null;
      try{await handle(m)}catch(e){log('worker '+e.message)}
    }
  }finally{working=false}
  if(stopped){await injector.stop();analytics?.close();ledger?.close();log('stopped');process.exit(0)}
}
const input=createInterface({input:process.stdin});
input.on('line',line=>{
  try{pending=JSON.parse(line)}catch(e){log('bad-host-message');return}
  void cycle();
});
input.on('close',()=>{stopped=true;void cycle()});
log('worker-started');
