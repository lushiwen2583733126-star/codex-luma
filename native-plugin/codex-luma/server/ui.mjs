import {readFileSync,existsSync,statSync} from 'node:fs';
import {join} from 'node:path';
import {pluginRoot,version} from './paths.mjs';

export const UI={dashboard:'ui://codex-luma/dashboard-v1',panel:'ui://codex-luma/panel-v1'};
export const MIME='text/html;profile=mcp-app';
const read=f=>readFileSync(join(pluginRoot,'ui',f),'utf8');
// Optional art made by install.ps1 from the tray edition's wallpaper. Kept small on purpose.
function asset(name,mime,limit=900*1024){
  const p=join(pluginRoot,'assets',name);
  if(!existsSync(p)||statSync(p).size>limit)return null;
  return 'data:'+mime+';base64,'+readFileSync(p).toString('base64');
}
export const iconData=()=>asset('icon.svg','image/svg+xml');
const cache=new Map();
export function viewHtml(view){
  if(cache.has(view))return cache.get(view);
  const icon=iconData();
  const assets={view,version,icon,avatar:asset('avatar.png','image/png'),hero:view==='dashboard'?asset('hero.jpg','image/jpeg'):null};
  const html=read('view.html')
    .replace('__TITLE__',()=>view==='panel'?'Luma · 会话':'Luma · 用量')
    .replace('__ICON__',()=>icon||'data:,')
    .replace('/*__STYLE__*/',()=>read('base.css'))
    .replace('/*__RUNTIME__*/',()=>read('bridge.js'))
    .replace('/*__VIEW__*/',()=>read(view+'.js'))
    .replace('__ASSETS__',()=>JSON.stringify(assets).replace(/</g,'\\u003c'));
  cache.set(view,html);
  return html;
}
export function resourceList(){
  return [
    {uri:UI.dashboard,name:'luma-dashboard',title:'Luma · 用量总览',description:'Codex 本机额度、用量、缓存命中与参考费用总览',mimeType:MIME,
      _meta:{ui:{prefersBorder:false}}},
    {uri:UI.panel,name:'luma-panel',title:'Luma · 会话面板',description:'额度双环、每周节奏与最近会话统计',mimeType:MIME,
      _meta:{ui:{prefersBorder:false}}}
  ];
}
export function readResource(uri){
  const view=uri===UI.dashboard?'dashboard':uri===UI.panel?'panel':null;
  if(!view)return null;
  return {contents:[{uri,mimeType:MIME,text:viewHtml(view),
    _meta:{ui:{prefersBorder:false},
      'openai/ui':{availableDisplayModes:['inline','fullscreen'],preferredDisplayMode:view==='dashboard'?'fullscreen':'inline'}}}]};
}
