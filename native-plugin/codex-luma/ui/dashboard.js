/* Luma · 用量总览 (global entrypoint). Tabs: 概览 / 请求记录 / 额度 / 价格 / 设置. */
(function(){
'use strict';
const {h,s,fmt:F,host,icon,assets}=window.Luma;
const L=window.Luma;
const st={snap:null,tab:'overview',range:null,source:'all',heat:'tokens',busy:false,error:null,saved:'',
  req:{data:null,rows:[],loading:false,model:'',project:'',flag:'',error:null}};
const RANGES=[['cycle','本轮周限额'],['today','今天'],['7d','近 7 天'],['30d','近 30 天']];
const SOURCES=[['all','全部来源'],['main','主会话'],['sub','子智能体']];
const TABS=[['overview','概览'],['requests','请求记录'],['quota','额度'],['prices','价格'],['settings','设置']];
const PALETTE=['var(--blue)','var(--accent)','var(--green)','var(--amber)','#14a3b8','#d9468f'];
const tierName=t=>t==='fast'?'Fast 价':'标准价';

/* ---------- data ---------- */
function setSnap(snap){
  if(!snap||snap.v!==1)return false;
  st.snap=snap;st.error=null;
  F.settings=snap.settings;
  if(snap.range)st.range=snap.range.key;
  render();poll.kick();
  return true;
}
// Resolves true when a new snapshot was applied, false when busy or failed.
function refresh(force){
  if(st.busy)return Promise.resolve(false);
  st.busy=true;markBusy(true);
  return host.callTool('luma_snapshot',{view:'dashboard',range:st.range||undefined,source:st.source,force:!!force})
    .then(r=>setSnap(r.structuredContent),e=>{st.error=e.message;render();return false})
    .finally(()=>{st.busy=false;markBusy(false)});
}
// Auto refresh only while the view is on screen, and only on the tabs that show live quota.
const poll=L.poller(()=>st.tab==='overview'||st.tab==='quota'?refresh(false):false,()=>st.snap?.settings?.refresh||20);
function loadRequests(reset){
  const r=st.req;
  if(r.loading)return;
  r.loading=true;r.error=null;
  if(reset){r.rows=[];r.data=null}
  render();
  host.callTool('luma_requests',{range:st.range||undefined,source:st.source,model:r.model,project:r.project,flag:r.flag,offset:reset?0:r.rows.length,limit:50})
    .then(res=>{const d=res.structuredContent;r.data=d;r.rows=reset?d.rows:r.rows.concat(d.rows)},e=>{r.error=e.message})
    .finally(()=>{r.loading=false;render()});
}
const win=key=>st.snap?.quota?.windows?.find(w=>w.key===key)||null;

/* ---------- small builders ---------- */
const chip=(text,tone)=>h('span',{class:'chip'+(tone?' '+tone:'')},text);
const dot=tone=>h('i',{class:'dot '+(tone||'')});
function card(title,meta,...body){
  return h('section',{class:'card'},h('div',{class:'card-head'},h('h2',null,title),meta?h('div',{class:'meta'},meta):null),...body);
}
function select(value,options,onchange,label){
  return h('label',{class:'select','aria-label':label||''},h('select',{onchange:e=>onchange(e.target.value)},
    options.map(([v,t])=>h('option',{value:v,selected:v===value?'selected':null},t))));
}
function seg(value,options,onchange,cls){
  return h('div',{class:'seg'+(cls?' '+cls:''),role:'group'},options.map(([v,t])=>
    h('button',{type:'button','aria-pressed':String(v===value),onclick:()=>onchange(v)},t)));
}
function markBusy(on){const b=document.getElementById('luma-refresh');if(b)b.classList.toggle('busy',on)}

/* ---------- top bar ---------- */
function topbar(){
  const s=st.snap;
  const sub=s?('本机 Codex 用量 · 更新于 '+F.clockS(s.generatedAt)):'本机 Codex 用量';
  return h('header',{class:'topbar'},
    h('div',{class:'brand'},L.logo(),h('div',null,h('h1',null,'Codex Luma'),h('div',{class:'sub'},sub))),
    seg(st.tab,TABS,v=>{st.tab=v;if(v==='requests'&&!st.req.data)loadRequests(true);render();window.scrollTo(0,0)}),
    h('button',{class:'icon-btn'+(st.busy?' busy':''),id:'luma-refresh',type:'button',title:'刷新（读数过旧时向本机 Codex 查询一次）',
      onclick:()=>{if(st.tab==='requests')loadRequests(true);refresh(true)}},icon('refresh')));
}
function notices(){
  const s=st.snap,out=[];
  if(st.error)out.push(h('div',{class:'notice'},'刷新失败：'+st.error));
  if(s.error)out.push(h('div',{class:'notice'},s.error));
  if(!s.quota.windows.length)out.push(h('div',{class:'notice'},'暂无额度读数：'+(s.quota.reason||'Codex 下一次请求后会写入新的读数')));
  if(s.quota.blocked)out.push(h('div',{class:'notice'},'当前已触发 Codex 用量限制。'));
  if(s.pending)out.push(h('div',{class:'notice info'},'正在补录历史记录，数字会继续增加。'));
  return out;
}
function filters(withSource){
  const r=st.snap.range;
  const text=r?(F.dt(r.from)+' – 现在'+(r.end?' · '+F.dt(r.end)+' 重置':'')):'';
  return h('div',{class:'filters'},
    select(st.range||'cycle',RANGES,v=>{st.range=v;st.req.data=null;st.tab==='requests'?loadRequests(true):refresh(false)},'统计范围'),
    withSource!==false?select(st.source,SOURCES,v=>{st.source=v;st.req.data=null;st.tab==='requests'?loadRequests(true):refresh(false)},'来源'):null,
    h('span',{class:'range-text'},text));
}

/* ---------- overview ---------- */
function headline(five,week){
  const s=st.snap,p=s.week?.pace;
  if(s.quota.blocked)return '已触发用量限制，等待额度恢复';
  if(five&&five.remaining!=null&&five.remaining<20&&five.resetsAt)return '5 小时额度只剩 '+F.pct(five.remaining,0)+'，'+F.clock(five.resetsAt)+' 恢复';
  if(!week||week.remaining==null)return '等待新的额度读数';
  if(p?.status==='untouched')return '本周期还没有用量';
  if(p?.exhaustAt&&p.willLast===false)return '按现在的速度，约 '+F.dt(p.exhaustAt)+' 用完每周额度';
  if(p?.willLast)return '按现在的速度，每周额度能撑到 '+F.date(week.resetsAt)+' 重置';
  return '每周额度剩余 '+F.pct(week.remaining,0);
}
function legendItem(w,label){
  if(!w)return h('div',{class:'item'},h('div',{class:'name'},label),h('div',{class:'when'},'暂无读数'),h('div'));
  const color=L.colorVar(L.level(w.remaining));
  const when=w.reset?'已过重置时间，等待新读数':(w.resetsAt?F.span(w.resetsAt-st.snap.generatedAt)+'后重置 · '+F.dt(w.resetsAt):'');
  return h('div',{class:'item'},
    h('div',{class:'name'},h('span',{class:'swatch',style:{background:color}}),label),
    h('div',{class:'when'},w.used!=null?'已用 '+F.pct(w.used)+(when?' · '+when:''):when),
    h('div',{class:'val',style:{color}},w.remaining!=null?[F.pct(w.remaining,0).replace('%',''),h('small',null,'%')]:'—'));
}
function paceLine(){
  const p=st.snap.week?.pace;
  if(!p)return null;
  const info=L.paceInfo(p);
  const parts=[chip(info.chip,info.tone==='mute'?'':info.tone)];
  if(p.dayIndex)parts.push(h('span',null,'第 '+p.dayIndex+' / '+p.totalDays+' 天'));
  if(p.dailyBudget!=null&&p.status!=='untouched')parts.push(h('span',{class:'t-mute'},'·'),h('span',null,'后续日均 '+F.pct(p.dailyBudget*100)+' / 天'));
  if(p.exhaustAt&&p.willLast===false)parts.push(h('span',{class:'t-mute'},'·'),h('span',{class:'t-amber'},'预计 '+F.dt(p.exhaustAt)+' 用完'));
  else if(p.willLast)parts.push(h('span',{class:'t-mute'},'·'),h('span',{class:'t-green'},'可撑到重置'));
  return h('div',{class:'pace-line'},parts);
}
function hero(){
  const s=st.snap,q=s.quota,five=win('five'),week=win('week');
  const art=s.settings.hero&&assets.hero?h('div',{class:'hero-art',style:{backgroundImage:'url("'+assets.hero+'")'}}):
    s.settings.hero?h('div',{class:'hero-moon'},L.moon(190)):null;
  const rings=L.rings([
    {value:five?.remaining,color:L.colorVar(L.level(five?.remaining)),stale:L.isOld(five?.at,s.generatedAt)},
    {value:week?.remaining,color:L.colorVar(L.level(week?.remaining)),stale:L.isOld(week?.at,s.generatedAt)}],
    {size:132,stroke:11,gap:6,center:[h('b',null,week?.remaining!=null?F.pct(week.remaining,0):'—'),h('span',null,'每周剩余')]});
  const fresh=L.freshness(q.at,s.generatedAt);
  const kick=h('div',{class:'kicker'},
    chip(fresh.label,fresh.tone),
    h('span',null,q.source==='app-server'?'来自本机 Codex 接口':'来自本机会话记录'),
    q.plan?chip(String(q.plan).toUpperCase(),'outline'):null);
  return h('section',{class:'hero'+(art&&assets.hero?'':' plain')},art,
    h('div',{class:'hero-body'},rings,h('div',{class:'hero-text'},kick,h('h3',null,headline(five,week)),
      h('div',{class:'legend'},legendItem(five,'5 小时'),legendItem(week,'每周')),paceLine())));
}
function kpi(label,ic,value,small,lines,spark,color,tone){
  return h('section',{class:'card kpi'},
    h('div',{class:'row1'},h('div',{class:'label'},label),h('div',{class:'badge-ico'+(tone?' '+tone:'')},icon(ic))),
    h('div',{class:'value',title:typeof value==='string'?value:''},value,small?h('small',null,small):null),
    h('div',{class:'lines'},lines),
    spark?h('div',{class:'spark'},L.spark(spark,{color})):null);
}
function kpis(){
  const s=st.snap,t=s.agg.totals,ser=s.agg.series,e=s.week?.estimate,e5=s.five?.estimate;
  const priced=t.count-t.unpriced;
  return h('div',{class:'grid g4'},
    kpi('请求次数','requests',F.int(t.count),null,[
      h('div',null,dot('blue'),'主会话 '+F.int(t.main.count),'　',dot('violet'),'子智能体 '+F.int(t.sub.count)),
      h('div',null,F.int(t.sessions)+' 个会话')],ser.map(b=>b.requests),'var(--blue)'),
    kpi('累计 Token','layers',F.tok(t.total),null,[
      h('div',null,F.tok(t.input)+' 输入 / '+F.tok(t.output)+' 输出'),
      h('div',null,'缓存命中 ',h('span',{class:'strong t-green'},F.pct(t.hit)),' ('+F.tok(t.cached)+')')],ser.map(b=>b.tokens),'var(--blue)'),
    kpi('API 参考费用','receipt',F.money(t.cost),t.unpriced?'部分未定价':null,[
      h('div',null,'单次均价 '+(priced>0?F.money(t.cost/priced,{decimals:3}):'—')),
      h('div',{class:'t-mute'},'按 OpenAI API '+tierName(s.tier)+'折算')],ser.map(b=>b.cost),'var(--accent)'),
    kpi('100% 周额度约合','gauge',e?.perFull?F.tok(e.perFull):'—',e?.perFull?'Token':null,[
      h('div',null,e?.perFull?'剩余约 '+F.tok(e.remaining)+(e.remainingUsd!=null?' · '+F.money(e.remainingUsd):''):'至少需要 1 个百分点下降和 3 次本机请求'),
      h('div',{class:'t-mute'},e?.perFull?('置信度 '+L.conf(e.confidence)+' · '+F.int(e.requests)+' 次请求'+(e.segmented?' · 分段估算':'')):(e5?.perFull?'5 小时 100% 约合 '+F.tok(e5.perFull):''))],
      null,null,'violet'));
}
function curveCard(){
  const s=st.snap,w=s.week;
  return card('额度走势 · 每周',w?F.dt(w.cycleStart)+' – '+F.dt(w.end):'',
    L.curveChart(w,{now:s.generatedAt,label:'每周额度剩余走势'}),
    h('div',{class:'chart-legend'},
      h('span',{class:'t-violet'},h('i'),'实际剩余'),
      h('span',null,h('i',{class:'dash'}),'匀速参考'),
      h('span',{class:w?.pace?.willLast===false?'t-amber':'t-green'},h('i',{class:'dash'}),'按平均速度预测')));
}
function shareList(items,kind){
  if(!items.length)return h('div',{class:'empty'},'该范围暂无用量记录');
  return h('div',{class:'share'},items.slice(0,kind==='project'?8:6).map((m,i)=>h('div',{class:'item'},
    h('div',{class:'name'},h('span',{class:'swatch',style:{background:PALETTE[i%PALETTE.length]}}),h('span',{title:kind==='project'?m.name:m.id},kind==='project'?m.name:m.id)),
    h('div',{class:'nums'},F.tok(m.total),h('b',null,F.pct(m.share))),
    h('div',{class:'bar thin'},h('i',{style:{width:Math.max(1.5,m.share)+'%',background:PALETTE[i%PALETTE.length]}})),
    h('div',{class:'sub'},h('span',null,F.int(m.count)+' 次请求'),h('span',null,'缓存命中 '+F.pct(m.hit)),
      h('span',null,'费用 '+F.money(m.cost)+(m.costShare?' ('+F.pct(m.costShare)+')':''))))));
}
function heatCard(){
  const s=st.snap,heat=s.agg.heat;
  const metric=st.heat,data=heat[metric==='requests'?'requests':metric==='cost'?'cost':'tokens'];
  const level=L.levels([].concat(...data));
  const cols='64px repeat(48,minmax(0,1fr))';
  const rows=heat.days.map((d,i)=>[h('div',{class:'lbl'},F.date(d)+' '+F.week(d)),
    data[i].map((v,c)=>{
      const hh=String(Math.floor(c/2)).padStart(2,'0')+':'+(c%2?'30':'00');
      const tip=F.date(d)+' '+hh+' · '+(metric==='cost'?F.money(v):metric==='requests'?F.int(v)+' 次请求':F.tok(v)+' Token');
      return h('i',{class:'cell l'+level(v),title:tip});
    })]);
  return h('div',{class:'stack'},card('用量热力图',null,
    h('div',{class:'heat',style:{gridTemplateColumns:cols}},rows),
    h('div',{class:'heat-axis',style:{paddingLeft:'64px'}},['00:00','06:00','12:00','18:00','24:00'].map(t=>h('span',null,t))),
    h('div',{class:'chart-legend',style:{justifyContent:'space-between'}},
      seg(metric,[['tokens','Token'],['requests','请求'],['cost','费用']],v=>{st.heat=v;render()},'small'),
      h('div',{class:'heat-scale'},'少',[0,1,2,3,4].map(i=>h('i',{class:'cell l'+i})),'多'))));
}
function timelineCard(){
  const a=st.snap.agg,size=a.plan.days?'每格 1 天':'每格 '+a.plan.hours+' 小时';
  const rows=(a.timeline||[]).map(t=>{
    const m=a.models.find(x=>x.id===t.id),level=L.levels(t.cells);
    return h('div',{class:'row'},h('div',{class:'lbl',title:t.id},t.id),
      h('div',{class:'cells',style:{gridTemplateColumns:'repeat('+Math.max(1,t.cells.length)+',minmax(0,1fr))'}},
        t.cells.map((v,i)=>h('i',{class:'cell l'+level(v),style:{background:level(v)?'var(--heat-'+level(v)+')':null},
          title:F.dt(a.series[i]?.t)+' · '+F.tok(v)+' Token'}))),
      h('div',{class:'pct'},F.pct(m?.share)));
  });
  return card('模型时间线',size,rows.length?h('div',{class:'timeline'},rows):h('div',{class:'empty'},'该范围暂无用量记录'));
}
function dailyCard(){
  const d=st.snap.summary?.daily||[];
  const max=Math.max(1,...d.map(x=>x.total||0));
  const today=d.length?d[d.length-1].date:'';
  return card('近 7 天 · 每日 Token','本地日期',d.length?h('div',{class:'bars'},d.map(x=>{
    const [y,m,dd]=x.date.split('-');
    return h('div',{class:'col'+(x.date===today?' today':'')},h('div',{class:'v'},x.total?F.tok(x.total):'—'),
      h('div',{class:'stem'},h('i',{style:{height:Math.max(2,100*(x.total||0)/max)+'%'}})),
      h('div',{class:'d'},x.date===today?'今天':(+m)+'/'+(+dd)));
  })):h('div',{class:'empty'},'暂无记录'));
}
function totalsCard(){
  const s=st.snap,sum=s.summary;
  if(!sum)return card('本机累计',null,h('div',{class:'empty'},'统计库暂不可读'));
  const cell=(k,v,sub)=>h('div',{class:'stat'},h('span',null,k),h('b',null,v),sub?h('em',null,sub):null);
  return card('本机累计','含已归档会话'+(sum.undated?' · '+F.tok(sum.undated)+' Token 无法确定日期，只计入全部':''),
    h('div',{class:'stats'},
      cell('今天',F.tok(sum.day?.total),sum.day?.sessions?F.int(sum.day.sessions)+' 个会话':null),
      cell('近 7 天',F.tok(sum.week?.total),F.int(sum.week?.sessions)+' 个会话'),
      cell('全部记录',F.tok(sum.all?.total),F.int(sum.all?.sessions)+' 个会话'),
      cell('全部缓存命中',F.pct(sum.all?.hit),s.missing?F.int(s.missing)+' 个会话明细不完整':null)));
}
function foot(){
  return h('div',{class:'foot-note'},'数据只来自本机 ~/.codex 会话记录 · 额度估算方法参考 agy-powertools 2.20.23（MIT） · 金额是按 OpenAI API 价折算的参考值，不是订阅扣费');
}
// Per-request averages fill the model card the way Powertools' composer stats do.
function averages(){
  const t=st.snap.agg.totals,n=t.count||0,avg=v=>n?v/n:null;
  return h('div',{class:'mini-kpis',style:{marginTop:'16px'}},
    h('div',null,h('b',null,F.tok(avg(t.total))),h('span',null,'平均每次 Token')),
    h('div',null,h('b',null,F.tok(avg(t.input-t.cached))),h('span',null,'平均未缓存输入')),
    h('div',null,h('b',null,F.tok(avg(t.output))),h('span',null,'平均输出')),
    h('div',null,h('b',null,t.output?F.pct(100*t.reasoning/t.output):'—'),h('span',null,'推理占输出')));
}
function overview(){
  const a=st.snap.agg;
  return [filters(),hero(),kpis(),
    h('div',{class:'grid g32 stack'},curveCard(),card('模型分布',F.int(a.models.length)+' 个模型',shareList(a.models,'model'),averages())),
    heatCard(),
    h('div',{class:'stack'},timelineCard()),
    h('div',{class:'grid g2 stack'},card('项目分布',F.int(a.projects.length)+' 个项目',shareList(a.projects,'project')),dailyCard()),
    h('div',{class:'stack'},totalsCard()),foot()];
}

/* ---------- quota tab ---------- */
function windowCard(key){
  const s=st.snap,w=win(key),e=key==='week'?s.week:s.five,p=e?.pace,label=key==='week'?'每周窗口':'5 小时窗口';
  if(!w)return card(label,null,h('div',{class:'empty'},'暂无读数'));
  const color=L.colorVar(L.level(w.remaining));
  const r=(k,v)=>v==null?null:h('div',{class:'r'},h('span',null,k),h('span',null,v));
  const tick=p&&p.expected!=null&&!w.reset?h('i',{class:'tick',style:{left:(p.expected*100).toFixed(1)+'%'},title:'匀速应剩 '+F.pct(p.expected*100)}):null;
  const info=L.paceInfo(p);
  const fresh=L.freshness(w.at,s.generatedAt);
  return card(label,chip(fresh.label,fresh.tone),
    h('div',{class:'quota-row'},
      h('div',{class:'top'},h('span',{class:'name',style:{fontSize:'28px',fontWeight:650,color}},w.remaining!=null?F.pct(w.remaining):'—'),
        h('span',{class:'t-mute'},'剩余'),h('span',{class:'when'},w.resetsAt?F.span(w.resetsAt-s.generatedAt)+'后重置':'')),
      h('div',{class:'bar'},h('i',{style:{width:(w.remaining||0)+'%',background:color}}),tick),
      info&&p.status!=='untouched'?h('div',{class:'foot'},h('span',null,p.dayIndex?'第 '+p.dayIndex+' / '+p.totalDays+' 天':'周期内 '+F.span(p.elapsed)),
        h('span',{class:info.tone==='amber'?'t-amber':info.tone==='green'?'t-green':''},info.text)):null),
    h('div',{class:'kv'},
      r('已用',w.used!=null?F.pct(w.used):null),
      r('重置时间',w.resetsAt?F.full(w.resetsAt).slice(0,16):null),
      r('读数时间',w.at?F.dt(w.at)+'（'+F.ago(w.at,s.generatedAt)+'）':null),
      e?r('本周期本机',F.int(e.requests)+' 次请求 · '+F.tok(e.total)+' Token'+(e.cost!=null?' · '+F.money(e.cost):'')):null,
      p&&p.dailyBudget!=null?r('后续日均可用',F.pct(p.dailyBudget*100)+' / 天'):null,
      p&&p.speed!=null?r('平均消耗',F.pct(p.speed,2)+' / 小时'):null,
      p&&p.exhaustAt?r('按平均速度',p.willLast?'可撑到重置':F.dt(p.exhaustAt)+' 用完'):null,
      e?.estimate?.perFull?h('div',{class:'r sep'},h('span',null,'100% 约合'),h('span',null,F.tok(e.estimate.perFull)+' Token · 置信度 '+L.conf(e.estimate.confidence))):null));
}
function estimateCard(){
  const w=st.snap.week,e=w?.estimate;
  const notes=[];
  if(w?.restoredAt)notes.push('周期中途额度恢复，从 '+F.dt(w.restoredAt)+' 起重新计量'+(w.partialRestore?'（未恢复满，只采用之后的本机用量）':''));
  if(w?.earlyReset)notes.push('上一周期提前重置，本周期从上一周期最后一个读数起算');
  if(w?.remoteGap)notes.push('有 '+F.pct(w.remoteDrop||0)+' 的下降没有对应的本机请求，可能来自其他设备、网页或共享用量，已按本机请求期间分段估算');
  if(w?.priorSpend)notes.push('首个读数前已有未记录的用量，已分段估算');
  const r=(k,v)=>h('div',{class:'r'},h('span',null,k),h('span',null,v));
  return card('额度估算',e?.perFull?chip('置信度 '+L.conf(e.confidence),e.confidence==='medium'?'green':'amber'):null,
    e?.perFull?[h('div',{style:{fontSize:'26px',fontWeight:650,margin:'2px 0 2px'}},F.tok(e.perFull),h('span',{class:'t-mute',style:{fontSize:'12.5px',fontWeight:500,marginLeft:'6px'}},'Token ≈ 100% 周额度')),
      h('div',{class:'kv'},
        r('剩余约合',F.tok(e.remaining)+' Token'+(e.remainingUsd!=null?' · '+F.money(e.remainingUsd):'')),
        e.perFullUsd!=null?r('100% 约合 API 价',F.money(e.perFullUsd)):null,
        r('依据',F.int(e.requests)+' 次本机请求 · 下降 '+F.pct(e.delta)+' · '+F.int(e.readings)+' 个读数'),
        e.segmented?r('方式','分段估算'):r('方式','整段估算'))]:h('div',{class:'note'},'至少需要 1 个百分点下降和 3 次本机请求才能估算。'),
    notes.length?h('ul',{class:'plain'},notes.map(n=>h('li',null,n))):null);
}
function cyclesCard(){
  const c=st.snap.cycles||[];
  return h('div',{class:'stack'},card('周期记录','近 '+c.length+' 轮 · 按服务端重置时间',
    c.length?h('div',{class:'table-wrap',style:{border:'0'}},h('table',{style:{minWidth:'640px'}},
      h('thead',null,h('tr',null,['重置时间','已用（首个 → 末个读数）','本机请求','本机 Token','参考费用','备注'].map((t,i)=>h('th',{class:i?null:'l'},t)))),
      h('tbody',null,c.map(x=>h('tr',null,
        h('td',{class:'l'},x.closed?[F.dt(x.closed),h('span',{class:'tsub'},'原定 '+F.dt(x.end))]:F.dt(x.end)),
        h('td',null,F.pct(x.first)+' → '+F.pct(x.last)),h('td',null,F.int(x.requests)),
        h('td',null,F.tok(x.total)),h('td',null,F.money(x.cost)),
        h('td',null,x.closed?chip('提前重置','amber'):x.end>st.snap.generatedAt?chip('进行中','blue'):'')))))):
      h('div',{class:'empty'},'暂无周期读数')));
}
function quotaTab(){
  const s=st.snap;
  return [h('div',{class:'grid g2'},windowCard('five'),windowCard('week')),
    h('div',{class:'grid g32 stack'},curveCard(),estimateCard()),
    cyclesCard(),
    h('div',{class:'stack'},card('估算方法',null,h('div',{class:'note'},
      h('p',null,'额度读数取自每次请求写入本机会话记录的 rate_limits；读数超过 5 分钟且面板打开时，最多每 3 分钟向本机 Codex 接口查询一次。'),
      h('p',null,'周期起点、中途恢复、10 分钟内的延迟扣减、其他来源的下降分段和每周节奏，沿用Luma 托盘版移植自 agy-powertools 2.20.23 的规则（Powertools #857、#862、#865）。'),
      h('p',null,'本机记录不含账户标识。切换账号或多台设备共用额度时，估算会有偏差。'))))];
}

/* ---------- requests tab ---------- */
function requestsTab(){
  const r=st.req,d=r.data;
  const flagOptions=[['','全部请求'],['compact','上下文压缩'],['cache-drop','短间隔掉缓存']];
  const models=[['','全部模型'],...(d?.models||[]).map(m=>[m,m])];
  const projects=[['','全部项目'],...(d?.projects||[]).map(p=>[p.id,p.name])];
  const head=h('div',{class:'filters'},
    select(st.range||'cycle',RANGES,v=>{st.range=v;loadRequests(true)},'统计范围'),
    select(st.source,SOURCES,v=>{st.source=v;loadRequests(true)},'来源'),
    select(r.model,models,v=>{r.model=v;loadRequests(true)},'模型'),
    select(r.project,projects,v=>{r.project=v;loadRequests(true)},'项目'),
    select(r.flag,flagOptions,v=>{r.flag=v;loadRequests(true)},'标记'),
    d?h('span',{class:'range-text'},'共 '+F.int(d.total)+' 条 · '+F.tok(d.sum.tokens)+' Token · '+F.money(d.sum.cost)+(d.sum.flagged?' · 标记 '+F.int(d.sum.flagged)+' 条':'')):null);
  if(r.error)return [head,h('div',{class:'notice'},'读取失败：'+r.error)];
  if(!d)return [head,h('div',{class:'boot'},h('span',{class:'spin'}),'正在读取请求记录…')];
  const hitTone=v=>v==null?'':v>=90?'t-green':v<60?'t-amber':'';
  const rows=r.rows.map(x=>h('tr',null,
    h('td',{class:'l time'},F.full(x.at).slice(5)),
    h('td',{class:'l'},x.model,' ',x.agent?chip('子智能体','violet'):null,' ',
      x.flags.includes('compact')?chip('压缩','blue'):null,x.flags.includes('cache-drop')?chip('掉缓存','amber'):null),
    h('td',{class:'l',title:x.projectName},x.projectName,h('span',{class:'tsub mono'},'会话 '+x.session)),
    h('td',null,F.tok(x.input)),h('td',null,F.tok(x.cached)),
    h('td',{class:hitTone(x.hit)},F.pct(x.hit)),
    h('td',null,F.tok(x.output),x.reasoning?h('span',{class:'tsub'},'推理 '+F.tok(x.reasoning)):null),
    h('td',null,F.tok(x.total)),h('td',null,F.money(x.cost,{decimals:3}))));
  return [head,
    h('div',{class:'table-wrap'},h('table',null,
      h('thead',null,h('tr',null,[['时间','l'],['模型','l'],['项目','l'],['输入'],['缓存读取'],['命中率'],['输出'],['合计'],['参考费用']].map(([t,c])=>h('th',{class:c||null},t)))),
      h('tbody',null,rows.length?rows:h('tr',null,h('td',{colspan:9,class:'l'},h('div',{class:'empty'},'没有符合条件的请求')))))),
    r.rows.length<d.total?h('div',{class:'more'},h('button',{class:'btn',type:'button',disabled:r.loading?'disabled':null,onclick:()=>loadRequests(false)},
      r.loading?'读取中…':'再加载 '+Math.min(50,d.total-r.rows.length)+' 条（已显示 '+r.rows.length+' / '+d.total+'）')):null,
    h('div',{class:'note',style:{marginTop:'10px'}},'“压缩”：同一会话输入 Token 骤降，多为上下文压缩；“掉缓存”：5 分钟内缓存命中率从 60% 以上跌到 30% 以下。输入已包含缓存读取，输出已包含推理。')];
}

/* ---------- prices tab ---------- */
function pricesTab(){
  const s=st.snap,used=new Set(s.agg.models.map(m=>m.id));
  const rows=(s.prices.rows||[]).map(p=>h('tr',null,h('td',{class:'l'},p.model,used.has(p.model)?[' ',chip('在用','green')]:null),
    h('td',null,'$'+p.input),h('td',null,'$'+p.cached),h('td',null,'$'+p.output),h('td',null,F.money(p.cost))));
  return [filters(),h('div',{class:'table-wrap'},h('table',{style:{minWidth:'620px'}},
    h('thead',null,h('tr',null,[['模型','l'],['输入 / 百万'],['缓存输入 / 百万'],['输出 / 百万'],[s.range.label+'用量按此价']].map(([t,c])=>h('th',{class:c||null},t)))),
    h('tbody',null,rows))),
    h('div',{class:'note',style:{marginTop:'10px'}},s.prices.source+' · 当前按'+tierName(s.tier)+'。订阅没有长上下文加价，统一按 272K 以内的单价计算。末列表示同样的 Token 换成该模型的参考价，几列不能相加。')];
}

/* ---------- settings tab ---------- */
function save(set){
  host.callTool('luma_settings_update',{set}).then(r=>{
    const next=r.structuredContent?.settings;
    if(next){st.snap.settings=next;F.settings=next;st.saved='已保存';poll.start();render();setTimeout(()=>{st.saved='';render()},1600)}
    if(set.range||set.tier||set.projectNames!=null)refresh(false);
  },e=>{st.saved='保存失败：'+e.message;render()});
}
function setRow(title,desc,control){return h('div',{class:'set-row'},h('div',{class:'txt'},h('b',null,title),desc?h('span',null,desc):null),control)}
function sw(value,onchange){return h('button',{class:'switch',type:'button',role:'switch','aria-checked':String(!!value),onclick:()=>onchange(!value)})}
function settingsTab(){
  const s=st.snap,v=s.settings,luma=s.luma;
  const rate=h('input',{class:'num',type:'number',min:'1',max:'20',step:'0.01',value:String(v.cnyRate),
    onchange:e=>{const n=Number(e.target.value);if(n>=1&&n<=20)save({cnyRate:Math.round(n*100)/100})}});
  return [h('div',{class:'grid g2'},
    card('显示',st.saved?h('span',{class:'saved'},st.saved):null,
      setRow('显示币种','参考费用的币种',seg(v.currency,[['USD','美元'],['CNY','人民币']],x=>save({currency:x}),'small')),
      v.currency==='CNY'?setRow('人民币汇率','1 美元折合多少人民币。插件不联网取汇率',rate):null,
      setRow('数字单位','中文单位或国际单位',seg(v.units,[['cn','万 / 亿'],['intl','K / M / B']],x=>save({units:x}),'small')),
      setRow('自定义横幅','总览顶部的Luma 托盘版壁纸横幅',sw(v.hero,x=>save({hero:x})))),
    card('统计',null,
      setRow('默认统计范围','打开总览时的范围',select(v.range,RANGES,x=>save({range:x}),'默认统计范围')),
      setRow('计价档位','跟随 config.toml 时，service_tier 为 fast 或 priority 按 Fast 价',
        select(v.tier,[['auto','跟随 config.toml'],['standard','标准价'],['fast','Fast 价']],x=>save({tier:x}),'计价档位')),
      setRow('显示项目文件夹名','关闭后只显示匿名项目编号',sw(v.projectNames,x=>save({projectNames:x}))),
      setRow('自动刷新间隔','面板打开时',select(String(v.refresh),[10,20,30,60,120,300].map(n=>[String(n),n+' 秒']),x=>save({refresh:Number(x)}),'刷新间隔')))),
    h('div',{class:'grid g2 stack'},
      card('Luma托盘版',luma.running?chip('运行中','green'):chip(luma.installed?'未运行':'未安装',''),
        h('div',{class:'kv'},
          h('div',{class:'r'},h('span',null,'状态'),h('span',null,luma.label||'—')),
          luma.theme?h('div',{class:'r'},h('span',null,'壁纸'),h('span',null,luma.skinOff?'已恢复原生界面':luma.theme)):null),
        h('div',{class:'note',style:{marginTop:'8px'}},'壁纸和输入框统计条要改动 Codex 自身界面，插件接口不提供这种能力，仍由托盘版 CodexLuma.exe 通过本机调试端口完成。这个插件不修改 Codex 界面，两者可以同时使用。')),
      card('数据与隐私',null,h('ul',{class:'plain'},
        h('li',null,'只读：~/.codex/sessions 与 archived_sessions 中的 rollout 记录、state_5.sqlite、thread_history_1.sqlite、config.toml 的 service_tier'),
        h('li',null,'统计库：与托盘版共用 %LOCALAPPDATA%\\LumaSkin\\stats\\analytics.sqlite。托盘版运行时插件只读它和 status.json，不扫描日志、不写库'),
        h('li',null,'只写：%LOCALAPPDATA%\\LumaSkin\\plugin（设置、日志）；托盘版不在时才增量更新共用统计库'),
        h('li',null,'网络：无。只有托盘版不在且额度读数过旧时，才最多每 3 分钟启动一次本机 codex app-server 读取额度'),
        h('li',null,'不读取、不保存对话正文和登录令牌'),
        h('li',null,'版本 '+(s.version||assets.version)+' · MIT · 额度估算规则来自 agy-powertools 2.20.23（MIT）')))),
    foot()];
}

/* ---------- inline (inside a conversation) ---------- */
function inlineView(){
  const s=st.snap,t=s.agg.totals,five=win('five'),week=win('week');
  return h('div',{class:'inline-card'},
    L.rings([{value:five?.remaining,color:L.colorVar(L.level(five?.remaining)),stale:L.isOld(five?.at,s.generatedAt)},
      {value:week?.remaining,color:L.colorVar(L.level(week?.remaining)),stale:L.isOld(week?.at,s.generatedAt)}],
      {size:92,stroke:8,gap:4,center:[h('b',{style:{fontSize:'17px'}},week?.remaining!=null?F.pct(week.remaining,0):'—'),h('span',null,'每周')]}),
    h('div',{style:{minWidth:'200px',flex:'1'}},h('div',{style:{fontWeight:650,fontSize:'15px',marginBottom:'6px'}},headline(five,week)),
      h('div',{class:'legend'},legendItem(five,'5 小时'),legendItem(week,'每周'))),
    h('div',{class:'inline-kpis'},
      h('div',null,h('b',null,F.int(t.count)),h('span',null,s.range.label+'请求')),
      h('div',null,h('b',null,F.tok(t.total)),h('span',null,'Token · 命中 '+F.pct(t.hit))),
      h('div',null,h('b',null,F.money(t.cost)),h('span',null,'API 参考价'))),
    h('button',{class:'btn primary',type:'button',onclick:()=>host.displayMode('fullscreen')},'展开总览'));
}

/* ---------- render ---------- */
function render(){
  const app=document.getElementById('app');
  if(!st.snap){
    L.mount(app,st.error?h('div',{class:'boot'},'读取失败：'+st.error,' ',h('button',{class:'btn',type:'button',onclick:()=>{st.error=null;render();refresh(true)}},'重试')):
      h('div',{class:'boot'},h('span',{class:'spin'}),'Luma正在整理本机记录…'));
    return;
  }
  if(document.documentElement.dataset.mode==='inline'){L.mount(app,inlineView());return}
  const body=st.tab==='requests'?requestsTab():st.tab==='quota'?quotaTab():st.tab==='prices'?pricesTab():st.tab==='settings'?settingsTab():overview();
  L.mount(app,topbar(),notices(),body);
}

host.on('ui/notifications/tool-input',p=>{const r=p?.arguments?.range;if(RANGES.some(x=>x[0]===r))st.range=r});
host.on('ui/notifications/tool-result',r=>{
  const snap=r?._meta?.['codex-luma/snapshot'];
  if(snap?.v===1)setSnap(snap);else refresh(false);
});
host.on('ui/notifications/tool-cancelled',()=>{if(!st.snap)refresh(false)});
host.on('context',()=>{if(st.snap)render()});
host.init({name:'codex-luma-dashboard',version:assets.version||'0'}).then(()=>{
  // Fallback when the host opens the view without forwarding the tool result.
  setTimeout(()=>{if(!st.snap&&!st.busy)refresh(false)},1200);
});
})();
