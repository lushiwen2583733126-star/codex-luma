/* Codex Luma view runtime: MCP Apps host bridge (JSON-RPC over postMessage), DOM and SVG
   helpers, number formatting and small charts. No external code; every node is built with
   createElement and text nodes, never from HTML strings. */
(function(){
'use strict';
var assets={};
try{assets=JSON.parse(document.getElementById('luma-assets').textContent||'{}')}catch(e){assets={}}
var L=window.Luma={assets:assets};

/* ---------- DOM ---------- */
function append(el,kids){
  for(var i=0;i<kids.length;i++){
    var k=kids[i];
    if(k==null||k===false||k===true)continue;
    if(Array.isArray(k)){append(el,k);continue}
    el.append(k instanceof Node?k:document.createTextNode(String(k)));
  }
  return el;
}
function setProps(el,props,svg){
  if(!props)return;
  Object.keys(props).forEach(function(k){
    var v=props[k];
    if(v==null||v===false)return;
    if(k==='class'){svg?el.setAttribute('class',v):el.className=v}
    else if(k==='style'&&typeof v==='object'){Object.keys(v).forEach(function(sk){if(v[sk]==null)return;sk.indexOf('--')===0?el.style.setProperty(sk,v[sk]):el.style[sk]=v[sk]})}
    else if(k.indexOf('on')===0&&typeof v==='function')el.addEventListener(k.slice(2),v);
    else if(k==='text')el.textContent=v;
    else if(k==='value'&&!svg)el.value=v;
    else el.setAttribute(k,v===true?'':String(v));
  });
}
L.h=function(tag,props){var el=document.createElement(tag);setProps(el,props,false);return append(el,[].slice.call(arguments,2))};
var NS='http://www.w3.org/2000/svg';
L.s=function(tag,props){var el=document.createElementNS(NS,tag);setProps(el,props,true);return append(el,[].slice.call(arguments,2))};
var h=L.h,s=L.s;
// replaceChildren() would print null and false as text, so drop them first.
L.mount=function(el){var frag=document.createDocumentFragment();append(frag,[].slice.call(arguments,1));el.replaceChildren(frag)};

/* ---------- icons (16px line icons) ---------- */
var paths={
  refresh:'M13.5 8a5.5 5.5 0 1 1-1.6-3.9M13.5 2.5v3h-3',
  requests:'M2.5 5.5h9l-2.5-2.5M13.5 10.5h-9l2.5 2.5',
  layers:'M8 2l6 3.2-6 3.2-6-3.2L8 2zM2 8.6l6 3.2 6-3.2M2 11.6l6 3.2 6-3.2',
  receipt:'M4 1.8h8v12.4l-1.6-1-1.2 1-1.2-1-1.2 1-1.2-1-1.6 1V1.8zM6 5.5h4M6 8h4',
  gauge:'M2.5 11a5.5 5.5 0 1 1 11 0M8 11l3-3.6M5 13.5h6',
  expand:'M9.5 2.5h4v4M13.5 2.5 9 7M6.5 13.5h-4v-4M2.5 13.5 7 9',
  chat:'M2.5 3.5h11v7h-6l-3 2.5v-2.5h-2z'
};
L.icon=function(name){return s('svg',{viewBox:'0 0 16 16',fill:'none',stroke:'currentColor','stroke-width':'1.5','stroke-linecap':'round','stroke-linejoin':'round','aria-hidden':'true'},s('path',{d:paths[name]||''}))};
L.moon=function(size){
  return s('svg',{viewBox:'0 0 64 64',width:size,height:size,'aria-hidden':'true'},
    s('defs',null,s('mask',{id:'lm-'+size},s('rect',{width:64,height:64,fill:'#fff'}),s('circle',{cx:40.5,cy:24.5,r:14.5,fill:'#000'}))),
    s('circle',{cx:29,cy:34,r:17.5,fill:'#fff',mask:'url(#lm-'+size+')'}),
    s('path',{d:'M46 11.5l1.6 4.4 4.4 1.6-4.4 1.6L46 23.5l-1.6-4.4-4.4-1.6 4.4-1.6z',fill:'#fff'}));
};
L.logo=function(){
  var box=h('div',{class:'logo'});
  if(assets.avatar)box.append(h('img',{src:assets.avatar,alt:''}));else box.append(L.moon(26));
  return box;
};

/* ---------- formatting ---------- */
var F=L.fmt={settings:{units:'cn',currency:'USD',cnyRate:7.2}};
function trimZero(x){return x.replace(/\.0+$/,'').replace(/(\.\d*[1-9])0+$/,'$1')}
F.tok=function(n){
  if(n==null||!isFinite(n))return '—';
  var a=Math.abs(n);
  if(F.settings.units==='intl'){
    if(a>=1e9)return trimZero((n/1e9).toFixed(2))+'B';
    if(a>=1e6)return trimZero((n/1e6).toFixed(2))+'M';
    if(a>=1e3)return trimZero((n/1e3).toFixed(a>=1e5?0:1))+'K';
    return String(Math.round(n));
  }
  if(a>=1e8)return trimZero((n/1e8).toFixed(2))+'亿';
  if(a>=1e4)return trimZero((n/1e4).toFixed(a>=1e7?1:2))+'万';
  return String(Math.round(n));
};
F.int=function(n){return n==null||!isFinite(n)?'—':Math.round(n).toLocaleString('en-US')};
F.pct=function(n,d){if(n==null||!isFinite(n))return '—';d=d==null?1:d;return trimZero(n.toFixed(d))+'%'};
F.money=function(usd,opt){
  if(usd==null||!isFinite(usd))return '—';
  var cny=F.settings.currency==='CNY',v=cny?usd*F.settings.cnyRate:usd,sym=cny?'¥':'$';
  if(v>0&&v<0.01)return '<'+sym+'0.01';
  var d=opt&&opt.decimals!=null?opt.decimals:2;
  return sym+v.toLocaleString('en-US',{minimumFractionDigits:d,maximumFractionDigits:d});
};
F.span=function(ms){
  if(!(ms>0))return '不到 1 分钟';
  var m=Math.round(ms/60000),d=Math.floor(m/1440),hh=Math.floor(m%1440/60),mm=m%60;
  if(d)return d+'天'+(hh?hh+'小时':'');
  if(hh)return hh+'小时'+(mm?mm+'分':'');
  return Math.max(1,mm)+'分钟';
};
F.ago=function(t,now){
  if(!t)return '—';
  var d=(now||Date.now())-t;
  if(d<45000)return '刚刚';
  return F.span(d)+'前';
};
function p2(n){return String(n).padStart(2,'0')}
F.clock=function(t){var d=new Date(t);return p2(d.getHours())+':'+p2(d.getMinutes())};
F.clockS=function(t){var d=new Date(t);return F.clock(t)+':'+p2(d.getSeconds())};
F.date=function(t){var d=new Date(t);return (d.getMonth()+1)+'/'+d.getDate()};
F.dt=function(t){return t?F.date(t)+' '+F.clock(t):'—'};
F.full=function(t){var d=new Date(t);return d.getFullYear()+'-'+p2(d.getMonth()+1)+'-'+p2(d.getDate())+' '+F.clockS(t)};
F.week=function(t){return '周'+'日一二三四五六'[new Date(t).getDay()]};
L.level=function(remaining){return remaining==null?'mute':remaining>=50?'green':remaining>=20?'amber':'red'};
L.colorVar=function(level){return {green:'var(--green)',amber:'var(--amber)',red:'var(--red)',blue:'var(--blue)',violet:'var(--accent)'}[level]||'var(--ink-3)'};
L.paceInfo=function(p){
  if(!p)return null;
  var diff=Math.round(Math.abs(p.delta)*100);
  if(p.status==='untouched')return {chip:'未使用',tone:'blue',text:'本周期还没有用量'};
  if(p.status==='early')return {chip:'刚开始',tone:'blue',text:'周期前 6 小时不评估节奏'};
  if(p.delta<0)return {chip:(p.status==='fast'?'偏快 · ':'')+'少剩 '+diff+'%',tone:p.status==='fast'?'amber':'mute',text:'比匀速少剩 '+diff+' 个百分点'};
  return {chip:(p.status==='surplus'?'有余量 · ':'平稳 · ')+'多剩 '+diff+'%',tone:p.status==='surplus'?'green':'mute',text:'比匀速多剩 '+diff+' 个百分点'};
};
L.conf=function(c){return {medium:'中',low:'低'}[c]||'未知'};
// Readings are judged by age: Codex writes one with every request, so 5 minutes is fresh.
L.isOld=function(at,now){return !at||(now||Date.now())-at>5*60000};
L.freshness=function(at,now){
  if(!at)return {tone:'amber',label:'暂无读数'};
  var age=(now||Date.now())-at;
  if(age<=5*60000)return {tone:'green',label:'读数 · '+F.ago(at,now)};
  return {tone:age<=30*60000?'amber':'red',label:'最近读数 · '+F.ago(at,now)};
};

/* ---------- charts ---------- */
L.spark=function(values,opt){
  opt=opt||{};
  var W=300,H=opt.height||44,n=values.length,color=opt.color||'var(--blue)';
  var max=Math.max.apply(null,values.concat([0]));
  var svg=s('svg',{viewBox:'0 0 '+W+' '+H,preserveAspectRatio:'none','aria-hidden':'true'});
  if(n<2||max<=0){svg.append(s('line',{x1:0,y1:H-1,x2:W,y2:H-1,stroke:'var(--line-2)','stroke-width':1.5,'vector-effect':'non-scaling-stroke'}));return svg}
  var pts=values.map(function(v,i){return [i*W/(n-1),H-2-(H-6)*(v/max)]});
  var line=pts.map(function(p,i){return (i?'L':'M')+p[0].toFixed(1)+' '+p[1].toFixed(1)}).join(' ');
  var id='g'+Math.random().toString(36).slice(2,8);
  svg.append(s('defs',null,s('linearGradient',{id:id,x1:0,y1:0,x2:0,y2:1},
    s('stop',{offset:0,'stop-color':color,'stop-opacity':.22}),s('stop',{offset:1,'stop-color':color,'stop-opacity':0}))));
  svg.append(s('path',{d:line+' L'+W+' '+H+' L0 '+H+' Z',fill:'url(#'+id+')'}));
  svg.append(s('path',{d:line,fill:'none',stroke:color,'stroke-width':1.6,'stroke-linejoin':'round','vector-effect':'non-scaling-stroke'}));
  return svg;
};
// Concentric rings, outermost first. value is a percentage (0-100) or null.
L.rings=function(items,opt){
  opt=opt||{};
  var size=opt.size||124,stroke=opt.stroke||10,gap=opt.gap||5,c=size/2;
  var svg=s('svg',{width:size,height:size,viewBox:'0 0 '+size+' '+size,'aria-hidden':'true'});
  items.forEach(function(it,i){
    var r=c-stroke/2-i*(stroke+gap),len=2*Math.PI*r,v=it.value==null?0:Math.max(0,Math.min(100,it.value));
    svg.append(s('circle',{cx:c,cy:c,r:r,fill:'none',stroke:'var(--soft-2)','stroke-width':stroke}));
    if(v>0)svg.append(s('circle',{cx:c,cy:c,r:r,fill:'none',stroke:it.color,'stroke-width':stroke,'stroke-linecap':'round',
      'stroke-dasharray':(len*v/100).toFixed(2)+' '+len.toFixed(2),transform:'rotate(-90 '+c+' '+c+')',opacity:it.stale?.55:1}));
  });
  var box=h('div',{class:'ring',style:{width:size+'px',height:size+'px'}},svg);
  if(opt.center)box.append(h('div',{class:'center'},opt.center));
  return box;
};
// Remaining quota over a window, with the uniform-pace line and a projection to exhaustion.
L.curveChart=function(win,opt){
  opt=opt||{};
  var W=opt.width||680,H=opt.height||200,padL=34,padR=12,padT=10,padB=24,now=opt.now||Date.now();
  var svg=s('svg',{viewBox:'0 0 '+W+' '+H,role:'img','aria-label':opt.label||'额度走势'});
  if(!win||!win.end){svg.append(s('text',{x:W/2,y:H/2,'text-anchor':'middle'},'暂无周期读数'));return h('div',{class:'chart'},svg)}
  var x0=win.cycleStart||win.start,x1=win.end,span=Math.max(1,x1-x0),level=(win.level==null?1:win.level)*100;
  var X=function(t){return padL+(W-padL-padR)*Math.max(0,Math.min(1,(t-x0)/span))};
  var Y=function(v){return padT+(H-padT-padB)*(1-Math.max(0,Math.min(100,v))/100)};
  [0,25,50,75,100].forEach(function(v){
    svg.append(s('line',{x1:padL,x2:W-padR,y1:Y(v),y2:Y(v),class:'grid-line'}));
    svg.append(s('text',{x:padL-6,y:Y(v)+3.5,'text-anchor':'end'},v+'%'));
  });
  var weekly=span>2*86400000,steps=weekly?Math.round(span/86400000):6;
  for(var i=0;i<=steps;i++){
    var t=x0+span*i/steps;
    svg.append(s('text',{x:X(t),y:H-6,'text-anchor':i===0?'start':i===steps?'end':'middle'},weekly?F.date(t):F.clock(t)));
  }
  svg.append(s('line',{x1:X(x0),y1:Y(level),x2:X(x1),y2:Y(0),stroke:'var(--ink-3)','stroke-width':1.2,'stroke-dasharray':'4 4'}));
  var pts=(win.curve||[]).filter(function(p){return p[0]>=x0-60000}).map(function(p){return [p[0],100-p[1]]});
  if(pts.length){
    var d=pts.map(function(p,i){return (i?'L':'M')+X(p[0]).toFixed(1)+' '+Y(p[1]).toFixed(1)}).join(' ');
    var last=pts[pts.length-1],id='c'+Math.random().toString(36).slice(2,8);
    svg.append(s('defs',null,s('linearGradient',{id:id,x1:0,y1:0,x2:0,y2:1},
      s('stop',{offset:0,'stop-color':'var(--accent)','stop-opacity':.2}),s('stop',{offset:1,'stop-color':'var(--accent)','stop-opacity':0}))));
    svg.append(s('path',{d:d+' L'+X(last[0]).toFixed(1)+' '+Y(0)+' L'+X(pts[0][0]).toFixed(1)+' '+Y(0)+' Z',fill:'url(#'+id+')'}));
    svg.append(s('path',{d:d,fill:'none',stroke:'var(--accent)','stroke-width':2,'stroke-linejoin':'round'}));
    var p=win.pace;
    if(p&&p.exhaustAt&&now<x1){
      var endT=Math.min(p.exhaustAt,x1),endV=p.exhaustAt<=x1?0:Math.max(0,last[1]-(last[1])*(x1-now)/Math.max(1,p.exhaustAt-now));
      svg.append(s('line',{x1:X(now),y1:Y(last[1]),x2:X(endT),y2:Y(endV),stroke:p.willLast?'var(--green)':'var(--amber)','stroke-width':1.6,'stroke-dasharray':'2 4','stroke-linecap':'round'}));
    }
    svg.append(s('circle',{cx:X(last[0]),cy:Y(last[1]),r:4,fill:'var(--card)',stroke:'var(--accent)','stroke-width':2}));
  }
  if(now>x0&&now<x1)svg.append(s('line',{x1:X(now),x2:X(now),y1:padT,y2:H-padB,stroke:'var(--line-2)','stroke-width':1}));
  return h('div',{class:'chart'},svg);
};
// Quartile buckets of the non-zero values: 0 stays empty, the rest map to levels 1-4.
L.levels=function(flat){
  var nz=flat.filter(function(v){return v>0}).sort(function(a,b){return a-b});
  if(!nz.length)return function(){return 0};
  var q=function(f){return nz[Math.min(nz.length-1,Math.floor(f*nz.length))]};
  var a=q(.25),b=q(.5),c=q(.75);
  return function(v){return v<=0?0:v<=a?1:v<=b?2:v<=c?3:4};
};

/* ---------- host bridge (MCP Apps) ---------- */
var host=L.host={ctx:{},caps:{},info:{},ready:false};
var seq=0,pending={},handlers={};
function post(m){window.parent.postMessage(m,'*')}
host.on=function(method,fn){(handlers[method]=handlers[method]||[]).push(fn)};
function emit(method,params){(handlers[method]||[]).forEach(function(fn){try{fn(params)}catch(e){console.error(e)}})}
window.addEventListener('message',function(e){
  if(e.source!==window.parent)return;
  var m=e.data;
  if(!m||typeof m!=='object'||m.jsonrpc!=='2.0')return;
  if(typeof m.method==='string'){
    if(m.id!==undefined&&m.id!==null){
      if(m.method==='ui/resource-teardown'){emit('teardown',m.params);post({jsonrpc:'2.0',id:m.id,result:{}});return}
      if(m.method==='ping'){post({jsonrpc:'2.0',id:m.id,result:{}});return}
      post({jsonrpc:'2.0',id:m.id,error:{code:-32601,message:'Method not found'}});return;
    }
    if(m.method==='ui/notifications/host-context-changed'){host.ctx=Object.assign({},host.ctx,m.params||{});applyContext()}
    emit(m.method,m.params);
    return;
  }
  var p=pending[m.id];
  if(p){delete pending[m.id];clearTimeout(p.timer);m.error?p.reject(new Error(m.error.message||'请求失败')):p.resolve(m.result)}
});
function request(method,params,timeout){
  return new Promise(function(resolve,reject){
    var id=++seq;
    var timer=setTimeout(function(){delete pending[id];reject(new Error('请求超时'))},timeout||45000);
    pending[id]={resolve:resolve,reject:reject,timer:timer};
    post({jsonrpc:'2.0',id:id,method:method,params:params||{}});
  });
}
function notify(method,params){post({jsonrpc:'2.0',method:method,params:params||{}})}
var allowedVars=/^--(font-|color-background-primary$|color-text-primary$)/;
function applyContext(){
  var ctx=host.ctx||{},root=document.documentElement;
  var theme=ctx.theme||(window.matchMedia&&matchMedia('(prefers-color-scheme: dark)').matches?'dark':'light');
  root.dataset.theme=theme==='dark'?'dark':'light';
  root.dataset.mode=ctx.displayMode||'fullscreen';
  var vars=ctx.styles&&ctx.styles.variables;
  if(vars)Object.keys(vars).forEach(function(k){if(allowedVars.test(k)&&typeof vars[k]==='string')root.style.setProperty(k,vars[k])});
  var bottom=0;
  (ctx['openai/occludingRects']||[]).forEach(function(r){if(r&&r.y>window.innerHeight*0.5)bottom=Math.max(bottom,window.innerHeight-r.y)});
  if(ctx.safeAreaInsets&&ctx.safeAreaInsets.bottom)bottom=Math.max(bottom,ctx.safeAreaInsets.bottom);
  root.style.setProperty('--safe-bottom',Math.round(bottom)+'px');
  emit('context',ctx);
}
var lastSize='';
function watchSize(){
  if(!window.ResizeObserver)return;
  var queued=false;
  new ResizeObserver(function(){
    if(queued)return;queued=true;
    requestAnimationFrame(function(){
      queued=false;
      var el=document.documentElement,size=Math.ceil(el.scrollWidth)+'x'+Math.ceil(document.body.scrollHeight);
      if(size===lastSize)return;lastSize=size;
      notify('ui/notifications/size-changed',{width:Math.ceil(el.scrollWidth),height:Math.ceil(document.body.scrollHeight)});
    });
  }).observe(document.body);
}
host.init=function(appInfo){
  return request('ui/initialize',{appInfo:appInfo,appCapabilities:{availableDisplayModes:['inline','fullscreen']},protocolVersion:'2026-01-26'},8000)
    .then(function(r){host.ctx=(r&&r.hostContext)||{};host.caps=(r&&r.hostCapabilities)||{};host.info=(r&&r.hostInfo)||{}},
      function(){host.offline=true})
    .then(function(){applyContext();notify('ui/notifications/initialized',{});host.ready=true;watchSize();return host});
};
host.callTool=function(name,args){
  return request('tools/call',{name:name,arguments:args||{}},65000).then(function(r){
    if(r&&r.isError)throw new Error((r.content&&r.content[0]&&r.content[0].text)||'工具调用失败');
    return r;
  });
};
host.message=function(text){return request('ui/message',{role:'user',content:[{type:'text',text:text}]})};
host.openLink=function(url){return request('ui/open-link',{url:url})};
host.displayMode=function(mode){return request('ui/request-display-mode',{mode:mode}).catch(function(){return null})};
host.log=function(level,data){notify('notifications/message',{level:level,logger:'codex-luma',data:data})};
if(window.matchMedia)matchMedia('(prefers-color-scheme: dark)').addEventListener('change',function(){if(!host.ctx.theme)applyContext()});

/* ---------- poller (refresh only while the view is on screen) ---------- */
// Measured in Codex 26.1218: a sidebar app or side-panel tab that is not on screen sits in a
// display:none container, and its document then reports visibilityState 'hidden'.
// IntersectionObserver is not used: in Codex's nested sandbox frames it stopped delivering
// entries and left a visible panel without refreshes.
var view={subs:[]};
function isShown(){
  return document.visibilityState==='visible'&&window.innerWidth>0&&window.innerHeight>0;
}
function viewChanged(){view.subs.slice().forEach(function(fn){try{fn()}catch(e){console.error(e)}})}
document.addEventListener('visibilitychange',viewChanged);
window.addEventListener('resize',viewChanged);
window.addEventListener('pageshow',viewChanged);
// L.poller(run, getSeconds) -> {start, stop, kick}
//   run()        one refresh; may return a promise. The next tick is scheduled only after it
//                settles, so runs never overlap. Resolving to false or rejecting means no fresh
//                data; the next try still waits a full interval.
//   getSeconds() refresh interval in seconds, re-read on every tick, never below 10.
//   start()      enable and (re)arm, e.g. after the interval setting changed.
//   stop()       clear the timer and disable; start() or kick() resumes.
//   kick()       fresh data arrived another way (first load, manual refresh, pushed tool result):
//                the next run waits a full interval from now. Starts the poller if needed.
// No timer exists while the view is not shown. When it is shown again and the last fresh data
// is older than one interval, run() fires at once. The 'teardown' event stops it for good.
L.poller=function(run,getSeconds){
  var timer=0,on=false,dead=false,busy=false,last=0,tried=0;
  function interval(){var n=Number(getSeconds?getSeconds():0);return Math.min(86400,n>=10?n:10)*1000}
  function wait(){return Math.max(0,Math.max(last,tried)+interval()-Date.now())}
  function clear(){if(timer){clearTimeout(timer);timer=0}}
  function arm(){clear();if(on&&!dead&&!busy&&isShown())timer=setTimeout(tick,wait())}
  function tick(){
    timer=0;
    if(!on||dead||busy||!isShown())return;
    if(wait()>0){arm();return}
    busy=true;
    var ok=false;
    new Promise(function(res){res(run())})
      .then(function(r){ok=r!==false},function(e){console.error(e)})
      .then(function(){busy=false;tried=Date.now();if(ok)last=tried;arm()});
  }
  var api={
    start:function(){if(!dead){on=true;arm()}},
    stop:function(){on=false;clear()},
    kick:function(){last=Date.now();api.start()}
  };
  view.subs.push(arm);
  host.on('teardown',function(){
    dead=true;api.stop();
    var i=view.subs.indexOf(arm);if(i>=0)view.subs.splice(i,1);
  });
  return api;
};
})();
