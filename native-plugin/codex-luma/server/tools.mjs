import {snapshot,requests,quotaText,shortSummary} from './data.mjs';
import {loadSettings,updateSettings,displayValues,settingsSchema,settingsLayout} from './settings.mjs';
import {isThread} from './lib/session.mjs';
import {UI,iconData} from './ui.mjs';
import {log} from './paths.mjs';

const ranges=['cycle','today','7d','30d'];
const readOnly={readOnlyHint:true,destructiveHint:false,idempotentHint:true,openWorldHint:false};
const icons=()=>{const src=iconData();return src?[{src,mimeType:'image/svg+xml',sizes:['any']}]:undefined};
const appOnly={ui:{visibility:['app']}};

export function toolList(){
  const list=[
    {name:'luma_dashboard',title:'Luma · 用量总览',
      description:'打开Luma用量总览：Codex 5 小时与每周额度、每周节奏、本机请求数、Token、缓存命中、API 参考费用、热力图和模型分布。用户想看面板、图表或总览时调用。只读本机记录。',
      inputSchema:{type:'object',properties:{range:{type:'string',enum:ranges,description:'统计范围：cycle 本轮周限额（默认）、today、7d、30d'}},additionalProperties:false},
      annotations:{...readOnly,title:'Luma · 用量总览'},
      _meta:{ui:{resourceUri:UI.dashboard},'ui/resourceUri':UI.dashboard,'openai/ui':{entrypoints:[{type:'global'}]}}},
    {name:'luma_panel',title:'Luma · 会话面板',
      description:'在会话旁打开Luma面板：额度双环、每周节奏、最近会话的上下文占用和缓存命中、今日用量。',
      inputSchema:{type:'object',properties:{},additionalProperties:false},
      annotations:{...readOnly,title:'Luma · 会话面板'},
      _meta:{ui:{resourceUri:UI.panel},'ui/resourceUri':UI.panel,'openai/ui':{entrypoints:[{type:'thread'}]}}},
    {name:'luma_quota',title:'查询 Codex 额度',
      description:'返回文字版额度报告：5 小时和每周剩余百分比、重置时间、每周节奏、按本机记录估算的剩余 Token、本周期本机用量和 API 参考价。回答额度、用量、花费、够不够用这类问题时先调用它。',
      inputSchema:{type:'object',properties:{refresh:{type:'boolean',description:'为 true 时，若读数已过旧，向本机 Codex 接口刷新一次'},
        range:{type:'string',enum:ranges,description:'用量统计范围，默认本轮周限额'}},additionalProperties:false},
      annotations:{...readOnly,title:'查询 Codex 额度'}},
    {name:'luma_snapshot',title:'刷新Luma数据',description:'供Luma面板刷新数据。',
      inputSchema:{type:'object',properties:{view:{type:'string',enum:['dashboard','panel']},range:{type:'string',enum:ranges},
        source:{type:'string',enum:['all','main','sub']},threadId:{type:'string'},force:{type:'boolean'}},additionalProperties:false},
      annotations:{...readOnly,title:'刷新Luma数据'},_meta:appOnly},
    {name:'luma_requests',title:'Luma请求记录',description:'供Luma面板分页读取本机请求记录。',
      inputSchema:{type:'object',properties:{range:{type:'string',enum:ranges},source:{type:'string',enum:['all','main','sub']},
        model:{type:'string',maxLength:80},project:{type:'string',maxLength:16},flag:{type:'string',enum:['','compact','cache-drop']},
        offset:{type:'integer',minimum:0},limit:{type:'integer',minimum:1,maximum:200}},additionalProperties:false},
      annotations:{...readOnly,title:'Luma请求记录'},_meta:appOnly},
    {name:'luma_settings_read',title:'读取Luma设置',description:'返回Luma插件的设置项、当前值和分组。',
      inputSchema:{type:'object',properties:{},additionalProperties:false},
      outputSchema:{type:'object',properties:{schema:{type:'object'},values:{type:'object'},layout:{type:'array',items:{type:'object'}}},required:['schema','values']},
      annotations:{...readOnly,title:'读取Luma设置'},_meta:appOnly},
    {name:'luma_settings_update',title:'保存Luma设置',description:'保存Luma插件的设置，只写插件自己的数据目录。',
      // Enum settings accept the label shown by Codex or the stored key; the server validates both.
      inputSchema:{type:'object',properties:{set:{type:'object',minProperties:1,additionalProperties:false,
        properties:Object.fromEntries(Object.entries(settingsSchema().properties).map(([k,v])=>[k,
          v.enum?{type:'string',maxLength:40}:{type:v.type,...(v.minimum!=null?{minimum:v.minimum,maximum:v.maximum}:{})}]))}},
        required:['set'],additionalProperties:false},
      outputSchema:{type:'object',properties:{values:{type:'object'}},required:['values']},
      annotations:{readOnlyHint:false,destructiveHint:false,idempotentHint:true,openWorldHint:false,title:'保存Luma设置'},_meta:appOnly}
  ];
  const ic=icons();
  if(ic)for(const t of list)if(t.name==='luma_dashboard'||t.name==='luma_panel')t.icons=ic;
  return list;
}

// Codex can attach turn metadata to MCP requests. Accept a UUID-shaped thread or session id.
function threadFrom(meta){
  let found=null;
  const walk=(v,key,depth)=>{
    if(found||depth>5||v==null)return;
    if(typeof v==='string'){
      if(v.startsWith('{')&&depth<5){try{walk(JSON.parse(v),key,depth+1)}catch{}return}
      if(/thread|session|conversation/i.test(key)&&isThread(v))found=v;
      return;
    }
    if(typeof v==='object')for(const [k,x] of Object.entries(v))walk(x,k,depth+1);
  };
  walk(meta,'',0);
  return found;
}
const text=t=>({type:'text',text:t});
const pick=(v,list,fallback)=>list.includes(v)?v:fallback;
const loggedMeta=new Set();

export async function callTool(name,args={},meta){
  if(meta&&!loggedMeta.has(name)){loggedMeta.add(name);log('meta keys '+name+': '+Object.keys(meta).join(',').slice(0,200))}
  switch(name){
    case 'luma_dashboard':{
      const s=await snapshot({view:'dashboard',range:pick(args.range,ranges,undefined)});
      // The full data rides in _meta for the view; the model only sees the short text.
      return {content:[text(shortSummary(s))],structuredContent:{kind:'luma-dashboard',v:1,generatedAt:s.generatedAt},_meta:{'codex-luma/snapshot':s}};
    }
    case 'luma_panel':{
      const threadId=threadFrom(meta);
      const s=await snapshot({view:'panel',threadId});
      return {content:[text(shortSummary(s))],structuredContent:{kind:'luma-panel',v:1,generatedAt:s.generatedAt,threadId:threadId||null},_meta:{'codex-luma/snapshot':s}};
    }
    case 'luma_quota':{
      const s=await snapshot({view:'dashboard',range:pick(args.range,ranges,undefined),force:args.refresh===true});
      return {content:[text(quotaText(s))]};
    }
    case 'luma_snapshot':{
      const view=pick(args.view,['dashboard','panel'],'dashboard');
      const s=await snapshot({view,range:pick(args.range,ranges,undefined),source:pick(args.source,['all','main','sub'],'all'),
        threadId:isThread(args.threadId)?args.threadId:threadFrom(meta),force:args.force===true});
      return {content:[text('ok')],structuredContent:s};
    }
    case 'luma_requests':{
      const r=await requests({range:pick(args.range,ranges,undefined),source:pick(args.source,['all','main','sub'],'all'),
        model:typeof args.model==='string'?args.model:'',project:typeof args.project==='string'?args.project:'',
        flag:pick(args.flag,['','compact','cache-drop'],''),offset:args.offset,limit:args.limit});
      return {content:[text(r.total+' 条请求')],structuredContent:r};
    }
    case 'luma_settings_read':
      return {content:[],structuredContent:{schema:settingsSchema(),values:displayValues(loadSettings()),layout:settingsLayout()}};
    case 'luma_settings_update':{
      const next=updateSettings(args.set);
      return {content:[],structuredContent:{values:displayValues(next),settings:next}};
    }
    default:{
      const e=Error('Unknown tool: '+name);e.code=-32602;throw e;
    }
  }
}
