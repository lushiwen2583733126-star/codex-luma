// Minimal stdio MCP client for local checks: node dev/mcp-client.mjs [dataDir]
import {spawn} from 'node:child_process';
import {createInterface} from 'node:readline';
import {fileURLToPath} from 'node:url';
import {join} from 'node:path';

const root=fileURLToPath(new URL('../codex-luma/',import.meta.url));
export function startServer({dataDir,env={}}={}){
  const child=spawn(process.execPath,[join(root,'server','index.mjs')],{cwd:root,windowsHide:true,
    env:{...process.env,...(dataDir?{LUMA_PLUGIN_DATA:dataDir}:{}),NODE_NO_WARNINGS:'1',...env},stdio:['pipe','pipe','pipe']});
  const lines=createInterface({input:child.stdout});
  const waiting=new Map(),junk=[];
  let seq=0,stderr='';
  child.stderr.on('data',d=>{stderr+=d});
  lines.on('line',line=>{
    let m;
    try{m=JSON.parse(line)}catch{junk.push(line);return}
    const w=waiting.get(m.id);
    if(w){waiting.delete(m.id);m.error?w.reject(Object.assign(Error(m.error.message),{code:m.error.code})):w.resolve(m.result)}
  });
  const request=(method,params={},timeout=60000)=>new Promise((resolve,reject)=>{
    const id=++seq;
    const timer=setTimeout(()=>{waiting.delete(id);reject(Error('timeout '+method))},timeout);
    waiting.set(id,{resolve:v=>{clearTimeout(timer);resolve(v)},reject:e=>{clearTimeout(timer);reject(e)}});
    child.stdin.write(JSON.stringify({jsonrpc:'2.0',id,method,params})+'\n');
  });
  const notify=(method,params={})=>child.stdin.write(JSON.stringify({jsonrpc:'2.0',method,params})+'\n');
  return {child,request,notify,junk,get stderr(){return stderr},close(){child.stdin.end()}};
}

if(process.argv[1]===fileURLToPath(import.meta.url)){
  const s=startServer({dataDir:process.argv[2]});
  const init=await s.request('initialize',{protocolVersion:'2025-11-25',capabilities:{},clientInfo:{name:'dev',version:'0'}});
  s.notify('notifications/initialized');
  console.log('init',init.protocolVersion,JSON.stringify(init.capabilities));
  const {tools}=await s.request('tools/list');
  console.log('tools',tools.map(t=>t.name+(t._meta?.['openai/ui']?'['+t._meta['openai/ui'].entrypoints.map(e=>e.type)+']':'')).join(', '));
  let t=Date.now();
  const q=await s.request('tools/call',{name:'luma_quota',arguments:{}});
  console.log('--- luma_quota ('+(Date.now()-t)+'ms)\n'+q.content[0].text);
  t=Date.now();
  const snap=await s.request('tools/call',{name:'luma_snapshot',arguments:{view:'dashboard'}});
  const d=snap.structuredContent;
  console.log('--- snapshot ('+(Date.now()-t)+'ms) bytes',JSON.stringify(d).length,'range',d.range.label,'rows',d.agg.totals.count,'models',d.agg.models.length,
    'heat days',d.agg.heat.days.length,'series',d.agg.series.length,'cycles',d.cycles.length,'mode',d.mode,'error',d.error,'luma',JSON.stringify(d.luma));
  t=Date.now();
  const p=await s.request('tools/call',{name:'luma_snapshot',arguments:{view:'panel'}});
  const ps=p.structuredContent;
  console.log('--- panel ('+(Date.now()-t)+'ms) session',JSON.stringify({id:ps.session.id?.slice(0,8),inferred:ps.session.inferred,turns:ps.session.turns,model:ps.session.model,
    context:ps.session.stats?.usage?.context,notice:ps.session.stats?.usage?.notice}),'today',ps.today.totals.count);
  const r=await s.request('tools/call',{name:'luma_requests',arguments:{limit:5}});
  console.log('--- requests total',r.structuredContent.total,'flagged',r.structuredContent.sum.flagged,'first',JSON.stringify(r.structuredContent.rows[0]));
  const st=await s.request('tools/call',{name:'luma_settings_read',arguments:{}});
  console.log('--- settings values',JSON.stringify(st.structuredContent.values));
  console.log('junk on stdout:',s.junk.length,'stderr bytes:',s.stderr.length);
  s.close();
}
