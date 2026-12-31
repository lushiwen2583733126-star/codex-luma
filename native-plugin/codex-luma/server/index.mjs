// Codex Luma MCP server: newline-delimited JSON-RPC over stdio, no dependencies.
// stdout carries protocol messages only. Diagnostics go to the plugin's server.log.
import {createInterface} from 'node:readline';
import {toolList,callTool} from './tools.mjs';
import {resourceList,readResource,iconData} from './ui.mjs';
import {log,version} from './paths.mjs';

const SUPPORTED=['2025-11-25','2025-06-18','2025-03-26','2024-11-05'];
const settingsCap={'openai/settings':{readTool:'luma_settings_read',updateTool:'luma_settings_update'}};
const capabilities={tools:{listChanged:false},resources:{listChanged:false,subscribe:false},logging:{},
  experimental:settingsCap,extensions:settingsCap};
function serverInfo(){
  const icon=iconData();
  return {name:'codex-luma',title:'Codex Luma',version,...(icon?{icons:[{src:icon,mimeType:'image/svg+xml',sizes:['any']}]}:{})};
}
const instructions='Codex Luma 只读本机 Codex 会话记录，提供额度与用量统计。回答额度、用量、费用或“够不够用”的问题时先调用 luma_quota；用户想看图表或面板时调用 luma_dashboard。金额是按 OpenAI API 价格折算的参考值，不是订阅扣费。';

const send=msg=>process.stdout.write(JSON.stringify(msg)+'\n');
const reply=(id,result)=>send({jsonrpc:'2.0',id,result});
const fail=(id,code,message)=>send({jsonrpc:'2.0',id,error:{code,message}});

async function handle(msg){
  const {id,method,params={}}=msg;
  switch(method){
    case 'initialize':{
      const asked=params.protocolVersion;
      const protocolVersion=SUPPORTED.includes(asked)?asked:SUPPORTED[0];
      log('initialize '+(params.clientInfo?.name||'?')+' '+(params.clientInfo?.version||'')+' asked '+asked+' -> '+protocolVersion);
      return {protocolVersion,capabilities,serverInfo:serverInfo(),instructions};
    }
    // server/discover (MCP 2026-07-28) is left unanswered on purpose: Codex then falls back to
    // initialize. A partial discover result makes Codex 26.1218 reject the server (missing ttlMs).
    case 'ping':return {};
    case 'logging/setLevel':return {};
    case 'tools/list':return {tools:toolList()};
    case 'tools/call':{
      const name=params.name;
      if(typeof name!=='string'){const e=Error('Missing tool name');e.code=-32602;throw e}
      const started=Date.now();
      try{
        const result=await callTool(name,params.arguments||{},params._meta);
        log('tool '+name+' '+(Date.now()-started)+'ms');
        return result;
      }catch(e){
        if(e.code===-32602)throw e;
        log('tool '+name+' failed '+e.message);
        return {content:[{type:'text',text:'Luma暂时读不到本机记录：'+String(e.message).slice(0,160)}],isError:true};
      }
    }
    case 'resources/list':return {resources:resourceList()};
    case 'resources/templates/list':return {resourceTemplates:[]};
    case 'resources/read':{
      const r=readResource(params.uri);
      if(!r){const e=Error('Unknown resource: '+params.uri);e.code=-32002;throw e}
      return r;
    }
    case 'prompts/list':return {prompts:[]};
    default:{const e=Error('Method not found: '+method);e.code=-32601;throw e}
  }
}

const input=createInterface({input:process.stdin,crlfDelay:Infinity});
let open=0,closing=false;
input.on('line',line=>{
  if(!line.trim())return;
  let msg;
  try{msg=JSON.parse(line)}catch{fail(null,-32700,'Parse error');return}
  // Notifications (initialized, cancelled, roots changed) need no answer.
  if(msg.id===undefined||msg.id===null)return;
  if(typeof msg.method!=='string')return;
  open++;
  handle(msg).then(result=>reply(msg.id,result),e=>fail(msg.id,Number.isInteger(e.code)?e.code:-32603,String(e.message||e).slice(0,300)))
    .finally(()=>{open--;if(closing&&!open)process.exit(0)});
});
input.on('close',()=>{closing=true;if(!open)process.exit(0)});
process.on('uncaughtException',e=>{log('uncaught '+(e.stack||e.message).slice(0,280))});
process.on('unhandledRejection',e=>{log('unhandled '+String(e?.message||e).slice(0,280))});
log('start node '+process.version);
