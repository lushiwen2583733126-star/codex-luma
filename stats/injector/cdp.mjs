import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {snapshot,isThread} from '../quota/session.mjs';
import {apply as applySkin} from '../../skin.mjs';
const read=file=>readFileSync(new URL('../'+file,import.meta.url),'utf8').replace(/^\uFEFF/,'');
export function bundle(){
  const {version}=JSON.parse(read('../version.json'));
  const selectors=JSON.parse(read('ui/selectors.json'));
  const code=read('ui/composer.js').replace('__STYLE__',()=>JSON.stringify(read('ui/composer.css')));
  const bundleHash=createHash('sha256').update(JSON.stringify({code,selectors,version})).digest('hex').slice(0,20);
  return {version,bundleHash,source:'('+code+')('+JSON.stringify({version,bundleHash,selectors})+')'};
}
export function trustedPage(t,port){
  let url='';
  try{url=decodeURIComponent(t.url)}catch{return false}
  return t.type==='page'&&/^app:\/\/-\/index\.html(?:[?#].*)?$/.test(t.url)&&!url.includes('avatar-overlay')&&/^[a-f0-9]{16,64}$/i.test(t.id)&&
    t.webSocketDebuggerUrl==='ws://127.0.0.1:'+port+'/devtools/page/'+t.id;
}
const needsSkin="document.readyState!=='loading'&&!!document.querySelector('#root main')&&document.documentElement.dataset.dreamSkin!=='active'";
export class Client{
  constructor(endpoint){
    this.endpoint=endpoint;this.ws=new WebSocket(endpoint);this.seq=0;this.pending=new Map();
    this.ready=new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>{reject(Error('connect-timeout'));this.close()},4000);
      this.ws.onopen=()=>{clearTimeout(timer);resolve()};
      this.ws.onerror=()=>{clearTimeout(timer);reject(Error('socket-error'))};
      this.ws.onclose=()=>{
        clearTimeout(timer);reject(Error('socket-closed'));
        for(const x of this.pending.values()){clearTimeout(x.timer);x.reject(Error('socket-closed'))}
        this.pending.clear();
      };
    });
    this.ws.onmessage=({data})=>{
      let msg;
      try{msg=JSON.parse(data)}catch(e){console.error('invalid CDP response');this.close();return}
      const x=this.pending.get(msg.id);
      if(!x)return;
      clearTimeout(x.timer);this.pending.delete(msg.id);
      if(msg.error)x.reject(Error(x.method+'-failed'));else x.resolve(msg.result);
    };
  }
  async send(method,params={},timeout=5000){
    await this.ready;
    if(this.ws.readyState!==WebSocket.OPEN)throw Error('socket-not-open');
    const id=++this.seq;
    return new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>{this.pending.delete(id);reject(Error(method+'-timeout'))},timeout);
      this.pending.set(id,{timer,resolve,reject,method});this.ws.send(JSON.stringify({method,params,id}));
    });
  }
  async evaluate(expression){
    const r=await this.send('Runtime.evaluate',{expression,returnByValue:true});
    if(r.exceptionDetails)throw Error('renderer-script-error');
    return r.result?.value;
  }
  // Wallpaper scripts are large and may wait for video metadata.
  async run(expression){
    const r=await this.send('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true},15000);
    if(r.exceptionDetails)throw Error(r.exceptionDetails.exception?.description?.split('\n')[0]||'renderer-script-error');
    return r.result?.value;
  }
  close(){this.ws.close()}
}
const guard="window===top&&location.protocol==='app:'&&location.host==='-'&&location.pathname==='/index.html'";
export class Injector{
  clients=new Map();
  constructor(log){this.log=log}
  drop(id){this.clients.get(id)?.close();this.clients.delete(id)}
  async stop(dispose=true){
    await Promise.all([...this.clients].map(async([id,c])=>{
      try{
        if(dispose&&c.scriptId){
          await c.send('Page.removeScriptToEvaluateOnNewDocument',{identifier:c.scriptId});
          await c.evaluate(guard+'&&globalThis.__codexComposer?.dispose?.()');
        }
      }catch(e){this.log('dispose '+e.message)}finally{this.drop(id)}
    }));
  }
  async wallpaper(c,skin){
    if(!skin?.enabled()||Date.now()<(c.skinRetryAt||0))return c.skin||'off';
    if(!await c.evaluate(guard+'&&('+needsSkin+')'))return c.skin=(c.skin==='applied'?'applied':'present');
    try{
      await applySkin(x=>c.run(x),skin.theme());
      this.log('wallpaper applied');
      return c.skin='applied';
    }catch(e){
      // Leave the native look in place and retry later instead of every poll.
      c.skinRetryAt=Date.now()+30000;
      this.log('wallpaper '+e.message.slice(0,120));
      return c.skin='error';
    }
  }
  async sync(target,b,quota,skin){
    let c=this.clients.get(target.id);
    if(c&&(c.endpoint!==target.webSocketDebuggerUrl||c.ws.readyState!==WebSocket.OPEN)){this.drop(target.id);c=null}
    if(!c){
      c=new Client(target.webSocketDebuggerUrl);this.clients.set(target.id,c);
      await c.send('Page.enable');
    }
    const wallpaper=await this.wallpaper(c,skin);
    const check=await c.evaluate(guard+'?(()=>{const x=globalThis.__codexComposer;return {v:x?.version,h:x?.bundleHash,state:x?.health?.(),loading:document.readyState==="loading"}})():null');
    if(!check)throw Error('invalid-page');
    if(c.hash!==b.bundleHash){
      if(c.scriptId)await c.send('Page.removeScriptToEvaluateOnNewDocument',{identifier:c.scriptId});
      const {identifier}=await c.send('Page.addScriptToEvaluateOnNewDocument',{source:b.source});
      c.scriptId=identifier;c.hash=b.bundleHash;
      this.log('registered '+b.version+' '+b.bundleHash);
    }
    if(check.v!==b.version||check.h!==b.bundleHash||(!check.loading&&!check.state?.ok)){
      await c.evaluate(b.source);this.log('restored '+b.version);
    }
    const state=await c.evaluate(guard+'&&globalThis.__codexComposer?.health?.()');
    const id=isThread(state?.threadId)?state.threadId:null;
    const payload={id,stats:id?snapshot(id):null,quota};
    const fresh=await c.evaluate(guard+'&&globalThis.__codexComposer?.update?.('+JSON.stringify(payload)+')');
    if(!fresh?.ok)throw Error('unhealthy-ui');
    return {mode:fresh.mode,wallpaper,hasThread:!!fresh.threadId,windowCount:fresh.windowCount,contextWindow:fresh.contextWindow,withUsage:fresh.withUsage};
  }
  // Caller supplies only ports validated by the signed Store path and TCP ownership check.
  async poll(port,quota,skin){
    if(!Number.isInteger(port)||port<=0||port>65535)throw Error('bad-port');
    const r=await fetch('http://127.0.0.1:'+port+'/json/list',{redirect:'error',signal:AbortSignal.timeout(2800)});
    if(!r.ok)throw Error('target-list-failed');
    const pages=(await r.json()).filter(t=>trustedPage(t,port));
    const active=new Set(pages.map(p=>p.id));
    for(const id of this.clients.keys())if(!active.has(id))this.drop(id);
    const b=bundle();
    const results=await Promise.all(pages.map(async p=>{
      try{return await this.sync(p,b,quota,skin)}catch(e){this.log('page '+e.message);this.drop(p.id);return {mode:'error'}}
    }));
    return {pages:results,version:b.version,hash:b.bundleHash};
  }
}
