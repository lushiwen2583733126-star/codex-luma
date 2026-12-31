/* Luma · 会话面板 (thread entrypoint): quota rings, weekly pace, latest session, today. */
(function(){
'use strict';
const {h,fmt:F,host,icon,assets}=window.Luma;
const L=window.Luma;
const st={snap:null,busy:false,error:null,threadId:null};
document.documentElement.classList.add('panel');

function setSnap(snap){
  if(!snap||snap.v!==1)return false;
  st.snap=snap;st.error=null;F.settings=snap.settings;
  if(snap.session&&!snap.session.inferred)st.threadId=snap.session.id;
  render();poll.kick();
  return true;
}
// Resolves true when a new snapshot was applied, false when busy or failed.
function refresh(force){
  if(st.busy)return Promise.resolve(false);
  st.busy=true;mark(true);
  return host.callTool('luma_snapshot',{view:'panel',threadId:st.threadId||undefined,force:!!force})
    .then(r=>setSnap(r.structuredContent),e=>{st.error=e.message;render();return false})
    .finally(()=>{st.busy=false;mark(false)});
}
// Auto refresh only while the panel is on screen.
const poll=L.poller(()=>refresh(false),()=>st.snap?.settings?.refresh||20);
function mark(on){const b=document.getElementById('luma-refresh');if(b)b.classList.toggle('busy',on)}
const chip=(t,tone)=>h('span',{class:'chip'+(tone?' '+tone:'')},t);
const win=k=>st.snap?.quota?.windows?.find(w=>w.key===k)||null;
const row=(k,v,cls)=>v==null?null:h('div',{class:'r'},h('span',null,k),h('span',{class:cls||null},v));

function quotaRow(w,label,est){
  if(!w)return h('div',{class:'quota-row'},h('div',{class:'top'},h('span',{class:'name'},label),h('span',{class:'when'},'暂无读数')));
  const color=L.colorVar(L.level(w.remaining)),p=est?.pace;
  const tick=p&&p.expected!=null&&!w.reset?h('i',{class:'tick',style:{left:(p.expected*100).toFixed(1)+'%'},title:'匀速应剩 '+F.pct(p.expected*100)}):null;
  return h('div',{class:'quota-row'},
    h('div',{class:'top'},h('span',{class:'name'},label),
      h('span',{class:'when'},w.reset?'等待新读数':w.resetsAt?F.span(w.resetsAt-st.snap.generatedAt)+'后 · '+F.clock(w.resetsAt):''),
      h('span',{class:'pct',style:{color}},w.remaining!=null?F.pct(w.remaining,0):'—')),
    h('div',{class:'bar'},h('i',{style:{width:(w.remaining||0)+'%',background:color,opacity:L.isOld(w.at,st.snap.generatedAt)?.6:1}}),tick));
}
function quotaSection(){
  const s=st.snap,q=s.quota,five=win('five'),week=win('week'),p=s.week?.pace,info=L.paceInfo(p),e=s.week?.estimate;
  const lines=[];
  if(p&&p.status!=='untouched'){
    lines.push(h('div',{class:'quota-row'},h('div',{class:'foot'},
      h('span',null,p.dayIndex?'第 '+p.dayIndex+' / '+p.totalDays+' 天':''),
      h('span',{class:info.tone==='amber'?'t-amber':info.tone==='green'?'t-green':''},info.text))));
  }
  const kv=h('div',{class:'kv'},
    p&&p.dailyBudget!=null&&p.status!=='untouched'?row('后续日均可用',F.pct(p.dailyBudget*100)+' / 天'):null,
    p&&p.exhaustAt?row('按平均速度',p.willLast?'可撑到重置':F.dt(p.exhaustAt)+' 用完',p.willLast?'t-green':'t-amber'):null,
    e?.perFull?row('100% 周额度约合',F.tok(e.perFull)+' Token'):null,
    e?.perFull?row('剩余约合',F.tok(e.remaining)+' Token · 置信度 '+L.conf(e.confidence)):null);
  const fresh=L.freshness(q.at,s.generatedAt);
  return h('section',{class:'p-sec'},
    h('h4',null,'当前额度',chip(fresh.label,fresh.tone)),
    h('div',{style:{display:'flex',gap:'14px',alignItems:'center'}},
      L.rings([{value:five?.remaining,color:L.colorVar(L.level(five?.remaining)),stale:L.isOld(five?.at,s.generatedAt)},
        {value:week?.remaining,color:L.colorVar(L.level(week?.remaining)),stale:L.isOld(week?.at,s.generatedAt)}],
        {size:84,stroke:7,gap:4,center:[h('b',{style:{fontSize:'16px'}},week?.remaining!=null?F.pct(week.remaining,0):'—'),h('span',null,'每周')]}),
      h('div',{style:{flex:'1',minWidth:'0'}},quotaRow(five,'5 小时',s.five),quotaRow(week,'每周',s.week))),
    lines,kv);
}
function sessionSection(){
  const s=st.snap,se=s.session;
  if(!se||se.error)return h('section',{class:'p-sec'},h('h4',null,'会话'),h('div',{class:'empty'},se?.error||'暂无本地会话'));
  const u=se.stats?.usage||{},ctx=u.context,last=u.last,turn=u.turn,sum=u.sum;
  const pct=ctx?.percent;
  const ctxColor=pct==null?'var(--ink-3)':pct>=85?'var(--red)':pct>=65?'var(--amber)':'var(--blue)';
  return h('section',{class:'p-sec'},
    h('h4',null,se.inferred?'最近活动的会话':'本会话',se.inferred?chip('可能不是当前标签页',''):null),
    se.title?h('div',{class:'p-title',title:se.title},se.title):null,
    h('div',{class:'p-chips'},se.model?chip(se.model,'violet'):null,se.effort?chip('推理 '+se.effort):null,
      se.folder?chip(se.folder,'outline'):null,se.branch?chip('⎇ '+se.branch,'outline'):null),
    ctx?h('div',{class:'ctx'},
      L.rings([{value:pct,color:ctxColor}],{size:58,stroke:7,center:h('b',{style:{fontSize:'13px'}},F.pct(pct,0))}),
      h('div',{class:'txt'},h('b',null,F.tok(ctx.used)),h('span',null,'上下文 / '+F.tok(ctx.limit)+' · 剩余 '+F.tok(ctx.remaining)))):
      h('div',{class:'note'},u.notice||'暂无上下文读数'),
    h('div',{class:'kv'},
      last?row('最近请求缓存命中',F.pct(last.hit),last.hit>=90?'t-green':last.hit<60?'t-amber':''):null,
      last?row('最近请求',F.tok(last.input)+' 输入 · '+F.tok(last.output)+' 输出'):null,
      turn?.total!=null?row('本轮 Token',F.tok(turn.total)):null,
      sum?.total!=null?row('整段会话 Token',F.tok(sum.total)+(sum.hit!=null?' · 命中 '+F.pct(sum.hit):'')):null,
      se.stats?.charsPerSec?row('回复速度','约 '+F.int(se.stats.charsPerSec)+' 字 / 秒'):null,
      u.ttft!=null?row('首 Token 延迟',(u.ttft/1000).toFixed(1)+' 秒'):null,
      se.turns!=null?row('回合',F.int(se.turns)+' 轮'+(se.turnMs?' · 共 '+F.span(se.turnMs):'')):null));
}
function todaySection(){
  const t=st.snap.today?.totals,ser=st.snap.today?.series||[];
  if(!t)return null;
  return h('section',{class:'p-sec'},h('h4',null,'今日本机'),
    h('div',{class:'mini-kpis'},
      h('div',null,h('b',null,F.int(t.count)),h('span',null,'次请求')),
      h('div',null,h('b',null,F.tok(t.total)),h('span',null,'Token')),
      h('div',null,h('b',{class:'t-green'},F.pct(t.hit)),h('span',null,'缓存命中')),
      h('div',null,h('b',null,F.money(t.cost)),h('span',null,'API 参考价'))),
    h('div',{class:'p-spark'},L.spark(ser.map(b=>b.tokens),{color:'var(--accent)',height:40})));
}
function render(){
  const app=document.getElementById('app');
  app.classList.add('narrow');
  if(!st.snap){
    L.mount(app,st.error?h('div',{class:'boot'},'读取失败：'+st.error):h('div',{class:'boot'},h('span',{class:'spin'}),'Luma正在整理本机记录…'));
    return;
  }
  const s=st.snap;
  L.mount(app,
    h('header',{class:'p-head'},L.logo(),h('div',{class:'t'},h('b',null,'Luma · 会话'),h('span',null,'更新于 '+F.clockS(s.generatedAt))),
      h('button',{class:'icon-btn',id:'luma-refresh',type:'button',title:'刷新',onclick:()=>refresh(true)},icon('refresh'))),
    st.error?h('div',{class:'notice'},'刷新失败：'+st.error):null,
    s.error?h('div',{class:'notice'},s.error):null,
    quotaSection(),sessionSection(),todaySection(),
    h('div',{class:'foot-note'},'只读本机会话记录 · '+(s.luma?.running?'托盘版'+(s.luma.wallpaper?'已接入壁纸':'运行中'):'托盘版未运行')));
}
host.on('ui/notifications/tool-result',r=>{
  const snap=r?._meta?.['codex-luma/snapshot'];
  if(r?.structuredContent?.threadId)st.threadId=r.structuredContent.threadId;
  if(snap?.v===1)setSnap(snap);else refresh(false);
});
host.on('context',()=>{if(st.snap)render()});
host.init({name:'codex-luma-panel',version:assets.version||'0'}).then(()=>{setTimeout(()=>{if(!st.snap&&!st.busy)refresh(false)},1200)});
})();
