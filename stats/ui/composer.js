// Adapted UI discovery and context meter from Codex Session Stats. See licenses/.
function installComposer({version,bundleHash,selectors:s}){
  if(window!==top||location.protocol!=='app:'||location.host!=='-'||location.pathname!=='/index.html')return;
  const key='__codexComposer';
  const old=window[key];
  if(old?.bundleHash===bundleHash&&old.version===version&&old.health?.().ok)return;
  old?.dispose?.();
  let node=null,root=null,id=null,quota=null,stats=null,context=null,anchor=null,style=null,mode='loading',timer=null;
  let stopped=false,expanded=false,tab='last',lastSync=0;
  let showHistory=false,range='day',historyKey='';
  const uuid=/^(?:local:)?([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/i;
  const match=x=>x?.match(uuid)?.[1]?.toLowerCase()||null;
  const visible=n=>n.getClientRects().length&&n.getBoundingClientRect().width>0&&!n.closest(s.inactive);
  const number=n=>Number.isFinite(n)?n.toLocaleString('zh-CN'):'—';
  const compact=n=>Number.isFinite(n)?new Intl.NumberFormat('en-US',{notation:'compact',maximumFractionDigits:1}).format(n):'—';
  const time=t=>new Date(t).toLocaleString('zh-CN',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
  const name=m=>m===10080?'每周':m===1440?'每天':m&&m%60===0?m/60+' 小时':m?m+' 分钟':'账户';
  function find(){
    const scope=document.querySelector(s.active)||document;
    const surface=scope.getAttribute?.(s.surface)||'';
    const box=[...scope.querySelectorAll(s.composer)].find(n=>visible(n)&&[...n.querySelectorAll(s.editor)].some(visible));
    let thread=null;
    if(!surface||surface==='local-thread'||surface==='thread'){
      for(const a of s.thread){
        const values=[...scope.querySelectorAll('['+a+']')].filter(n=>!n.closest(s.inactive)).map(n=>n.getAttribute(a));
        if(values.some(v=>/^chatgpt:|^remote:/i.test(v)))return {box,thread:null,ordinary:true};
        const ids=[...new Set(values.map(match).filter(Boolean))];
        if(ids.length===1){thread=ids[0];break}
      }
      if(!thread&&surface==='local-thread')thread=match(document.querySelector(s.selected)?.getAttribute('data-app-action-sidebar-thread-id'));
    }
    return {box,thread,ordinary:/^chatgpt|^remote-/.test(surface)};
  }
  function nativeMeter(box){
    if(!box)return null;
    const meter=[...box.querySelectorAll(s.meter)].find(n=>visible(n)&&/context usage|上下文.*(?:占用|使用)|(?:占用|使用).*上下文/i.test(n.ariaLabel||''));
    if(!meter)return null;
    const label=meter.ariaLabel?.match(/(\d+(?:[.,]\d+)?)\s*%/);
    const circle=meter.querySelector(s.ring);
    const len=parseFloat(circle?.getAttribute('stroke-dasharray')),offset=parseFloat(circle?.getAttribute('stroke-dashoffset'));
    const percent=len>0&&Number.isFinite(offset)?100*(1-offset/len):label?Number(label[1].replace(',','.')):null;
    return Number.isFinite(percent)&&percent>=0&&percent<=100?{percent}:null;
  }
  function release(){
    if(anchor&&style&&anchor.style.getPropertyValue('padding-bottom')===style.applied){
      if(style.prev)anchor.style.setProperty('padding-bottom',style.prev,style.priority);
      else anchor.style.removeProperty('padding-bottom');
    }
    anchor=null;style=null;
  }
  function mount(box){
    if(box!==anchor){
      release();anchor=box;
      if(box){
        const pad=parseFloat(getComputedStyle(box).paddingBottom)||0;
        style={prev:box.style.getPropertyValue('padding-bottom'),priority:box.style.getPropertyPriority('padding-bottom'),applied:pad+29+'px'};
        box.style.setProperty('padding-bottom',style.applied);
      }
    }
    const rect=box?.getBoundingClientRect();
    mode=rect?'composer':'floating';
    node.dataset.mode=mode;
    node.dataset.dark=String(document.documentElement.classList.contains('dark')||document.documentElement.dataset.theme==='dark'||getComputedStyle(document.documentElement).colorScheme==='dark');
    const width=rect?Math.max(80,rect.width-18):Math.min(465,innerWidth-24);
    node.dataset.narrow=String(width<515);node.dataset.tiny=String(width<335);
    Object.assign(node.style,{width:width+'px',left:rect?rect.left+9+'px':'auto',right:rect?'auto':'14px',top:rect?rect.bottom-28+'px':'auto',bottom:rect?'auto':'14px'});
    const panel=root.querySelector('section');
    panel.style.right=Math.min(0,node.getBoundingClientRect().right-Math.min(innerWidth-12,analysisOpen?592:376))+'px';
    const y=node.getBoundingClientRect().top;
    const below=y<270&&innerHeight-y>y+50;
    panel.style.top=below?'34px':'auto';panel.style.bottom=below?'auto':'34px';
    panel.style.maxHeight=Math.max(90,(below?innerHeight-y-53:y-20))+'px';
  }
  function detail(label,value){
    const row=document.createElement('div');
    row.className='detail';
    for(const text of [label,value]){const e=document.createElement('span');e.textContent=text;row.append(e)}
    return row;
  }
  const pc=n=>Number.isFinite(n)?n.toFixed(1).replace(/\.0$/,'')+'%':'—';
  const clock=ms=>new Date(ms).toLocaleTimeString('zh-CN',{hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'});
  function countdown(ms){
    if(ms<=0)return '等待刷新';
    const min=Math.ceil(ms/60000),days=Math.floor(min/1440),hours=Math.floor(min%1440/60);
    return (days?days+'天 ':'')+(hours?hours+'时 ':'')+min%60+'分';
  }
  function el(tag,cls,text){
    const x=document.createElement(tag);x.className=cls;if(text!=null)x.textContent=text;return x;
  }
  function meter(value,color,tick){
    const line=el('div','meter'),bar=el('i','');
    bar.style.background='var(--'+color+')';bar.style.width=Math.min(100,Math.max(0,value))+'%';
    line.append(bar);
    if(Number.isFinite(tick)){const t=el('b','tick');t.style.left=Math.min(100,Math.max(0,tick))+'%';t.title='匀速参考 · 此刻应剩 '+pc(tick);line.append(t)}
    return line;
  }
  // Estimates follow agy-powertools 2.20.23. See stats/quota/estimate.mjs.
  const paceName={untouched:'未使用',early:'刚开始',fast:'偏快',surplus:'有余量',steady:'平稳'};
  const confidenceName={medium:'中',low:'低'};
  // API list price for the same tokens. A ChatGPT plan is not billed this way.
  const usd=n=>Number.isFinite(n)?'$'+(n>=100?Math.round(n).toLocaleString('en-US'):n.toFixed(2)):'—';
  const tokens=n=>n>=1e8?(n/1e8).toFixed(2).replace(/\.?0+$/,'')+' 亿':n>=1e4?(n/1e4).toFixed(n>=1e6?0:1).replace(/\.0$/,'')+' 万':number(Math.round(n));
  function windowAnalysis(w){
    const a=quota?.history?.analysis,x=w.minutes===10080?a?.week:w.minutes===300?a?.five:null;
    return x&&w.resetsAt&&Math.abs(x.end-w.resetsAt*1000)<=60000&&!x.expired?x:null;
  }
  function renderHistory(offline){
    const h=quota?.history;
    const key=JSON.stringify([range,h,offline]);
    if(key===historyKey)return;
    historyKey=key;
    for(const t of root.querySelectorAll('.range')){
      const k=t.dataset.key;
      const n=h?.[k]?.total;
      t.setAttribute('aria-pressed',String(k===range));
      t.lastChild.textContent=n>=1e8?number(Math.round(n/1e6)/100)+' 亿':n>=1e4?number(Math.round(n/100)/100)+' 万':number(n);
      t.title=number(n)+' Token';
    }
    const items=[],p=h?.[range];
    if(offline)items.push(el('div','warn','统计离线 · 以下为最近记录'));
    if(p){
      const total=detail('合计 Token · '+p.sessions+' 个会话',number(p.total));
      total.classList.add('total');
      items.push(total,detail('输入 Token',number(p.input)),detail('缓存读取 · 命中 '+pc(p.hit),number(p.cached)),
        detail('新增输入',number(p.uncached)),detail('输出 Token',number(p.output)),detail('其中推理',number(p.reasoning)));
    }else items.push(el('div','sub',h?.error||(!h?'正在加载记录':'该范围暂无用量记录')));
    if(h?.pending)items.push(el('div','sub','正在补录历史，当前为部分数据'));
    if(h?.missing)items.push(el('div','warn',h.missing+' 个会话明细不完整，已知数据仍计入'));
    if(h?.undated)items.push(el('div','sub',number(h.undated)+' 个 Token 无法确定日期，仅计入全部'));
    if(h?.daily){
      const chart=el('div','daily'),max=Math.max(1,...h.daily.map(d=>d.total||0));
      items.push(el('div','kicker','近 7 天 · 每日 Token'),chart);
      for(const d of h.daily){
        const col=el('div','column'),bar=el('i','');
        col.title=d.date+'  '+(d.total?number(d.total)+' Token':'无记录');
        bar.style.height=(d.total?Math.max(3,42*d.total/max):1)+'px';
        if(!d.total)bar.className='empty';
        col.append(el('span','',compact(d.total)),bar,el('span','',d.date.slice(5).replace('-','/')));
        chart.append(col);
      }
    }
    root.querySelector('.records').replaceChildren(...items);
  }
  let analysisOpen=false,page=0,period='week',screenKey='';
  function drawAnalysis(offline){
    const h=quota?.history,d=h?.analysis,target=root.querySelector('.insights');
    const key=JSON.stringify([d,page,period,offline,Math.floor(Date.now()/60000)]);
    if(key===screenKey)return;
    screenKey=key;
    const tabs=el('div','tabs');
    function pick(parent,label,selected,action){
      const b=el('button','pick',label);b.type='button';
      b.setAttribute('aria-pressed',String(selected));
      b.onclick=()=>{action();render()};parent.append(b);
    }
    ['周期走势','用量分布','历史核对','模型价格'].forEach((t,i)=>pick(tabs,t,page===i,()=>{page=i}));
    target.replaceChildren(tabs);
    const hint=(x,w=false)=>el('div',w?'sub warn':'sub',x);
    const box=(title,parent=target)=>{
      const block=el('div','box');block.append(el('div','kicker',title));parent.append(block);return block;
    };
    if(!d||d.error){target.append(hint(d?.error||h?.error||'正在读取分析库'));return}
    const t=d.totals,now=Date.now();
    if(offline||d.pending||d.missing||!d.active)target.append(hint([offline?'离线快照':'',d.pending?'历史补录中':'',d.missing?d.missing+' 个会话明细不完整':'',!d.active?'未获得当前周窗口，明细按最近 168 小时统计':''].filter(Boolean).join(' · '),true));
    const summary=(k,v)=>detail(k,number(v));
    if(page===0){
      const duo=el('div','duo');target.append(duo);
      for(const [label,w] of [['5 小时',d.five],['每周',d.week]]){
        const card=box(label+' · 采样时剩余',duo);
        if(!w){card.append(hint('暂无读数'));continue}
        const row=el('div','wheelrow'),dial=el('div','wheel'),info=el('div','');
        dial.style.background='conic-gradient(var(--'+(w.last>=85?'warn':'accent')+') '+(100-w.last)+'%,var(--soft) 0)';
        dial.append(el('strong','',pc(100-w.last)));
        info.append(el('div','',time(w.end)+' 重置'),hint(now>=w.end?'已过期':countdown(w.end-now)),hint('采样 '+time(w.at),now-w.at>300000));
        row.append(dial,info);card.append(row);
      }
      const line=box('剩余额度 · 100% 至 0%'),switches=el('div','tabs');
      for(const [id,title] of [['week','每周'],['five','5 小时']])pick(switches,title,period===id,()=>period=id);
      line.append(switches);
      const w=d[period];
      if(w){
        const svg=tag=>document.createElementNS('http://www.w3.org/2000/svg',tag);
        const chart=svg('svg');chart.setAttribute('viewBox','0 0 500 100');chart.setAttribute('preserveAspectRatio','none');
        const x=a=>3+494*(a-w.start)/(w.end-w.start),y=u=>2+u*.96;
        let path='';
        for(let i=0;i<w.curve.length;i++){
          const [at,u]=w.curve[i],prev=w.curve[i-1];
          path+=prev&&prev[1]<=u&&at-prev[0]<=(period==='week'?7200000:900000)?'H'+x(at)+'V'+y(u):'M'+x(at)+' '+y(u);
        }
        const shape=svg('path');shape.setAttribute('d',path);shape.setAttribute('fill','none');shape.setAttribute('stroke','var(--blue)');shape.setAttribute('stroke-width','2');chart.append(shape);
        for(const [at,u] of w.curve){
          const c=svg('circle'),title=svg('title');title.textContent=time(at)+' 剩余 '+pc(100-u);
          c.setAttribute('cx',x(at));c.setAttribute('cy',y(u));c.setAttribute('r','2.1');c.setAttribute('fill','var(--blue)');c.append(title);chart.append(c);
        }
        // Even-pace reference from the measured cycle start to the reset.
        if(w.pace&&!w.expired){
          const ref=svg('path');
          ref.setAttribute('d','M'+x(w.cycleStart)+' '+y(100-100*w.level)+'L'+x(w.end)+' '+y(100));
          ref.setAttribute('fill','none');ref.setAttribute('stroke','var(--muted)');ref.setAttribute('stroke-width','1');ref.setAttribute('stroke-dasharray','4 3');
          chart.prepend(ref);
        }
        if(w.restoredAt){
          const mark=svg('path');mark.setAttribute('d','M'+x(w.restoredAt)+' 0V100');
          mark.setAttribute('stroke','var(--accent)');mark.setAttribute('stroke-width','1.5');chart.append(mark);
        }
        line.append(chart,detail(time(w.start),time(w.end)),hint('首个样本已用 '+pc(w.first)+' · 最长采样间隔 '+countdown(w.longest||1)+' · 虚线为匀速参考'));
        if(w.earlyReset)line.append(hint('上一周期提前重置，本周期从 '+time(w.cycleStart)+' 起算。'));
        if(w.restoredAt)line.append(hint(time(w.restoredAt)+' 检测到额度恢复'+(w.partialRestore?'，但未恢复满，只采用之后测到的本机用量。':'，之后重新计量。')));
        if(w.remoteGap&&w.remoteDrop)line.append(hint('约 '+pc(w.remoteDrop)+' 的下降没有对应的本机请求，可能来自其他设备、网页或共享用量，已分段估算。',true));
        if(w.priorSpend)line.append(hint('首个读数前已有未记录的用量，已分段估算。'));
        const p=w.pace,e=w.estimate,usable=!offline&&!d.pending&&!w.expired;
        const money=v=>v!=null?' · '+usd(v):'';
        line.append(detail('本周期本机 Token',number(w.total)+money(w.cost)),
          detail('100% 额度约合',usable&&e?.perFull?tokens(e.perFull)+' Token'+money(e.perFullUsd)+' · 置信度'+confidenceName[e.confidence]:'暂不估算'),
          detail('剩余额度约合',usable&&e?.perFull?tokens(e.remaining)+' Token'+money(e.remainingUsd):'—'));
        if(e?.perFull)line.append(hint('依据 '+pc(e.delta)+' 下降、'+number(e.requests)+' 条本机请求'+(e.segmented?'（分段）':'')+
          (e.perFullUsd==null&&e.unpriced?' · '+number(e.unpriced)+' 条请求的模型没有公开价格，不折算金额':'')));
        if(p){
          if(period==='week')line.append(detail('节奏',paceName[p.status]+(p.status==='untouched'||p.status==='early'?'':' · 比匀速'+(p.delta>=0?'多剩 ':'少剩 ')+pc(Math.abs(100*p.delta)))),
            detail('第 '+p.dayIndex+' / '+p.totalDays+' 天 · 每天可用',pc(100*p.dailyBudget)));
          line.append(detail('平均消耗',p.speed==null?'样本不足':p.speed.toFixed(2)+' 个百分点 / 小时'),
            detail('按平均速度',!usable||p.exhaustAt==null?'暂不预测':p.willLast?'可用到重置':time(p.exhaustAt)+' 用完'));
        }
        line.append(hint('估算方法参考 agy-powertools 2.20.23：周期中途恢复额度时从恢复点重新计量；请求结束后 10 分钟内的延迟扣减仍算本机用量；没有本机请求的下降视为其他来源，按分段估算。至少需要 1 个百分点下降和 3 条请求，仅供参考。'));
        if(d.pricing)line.append(hint('金额按'+d.pricing.source+'（'+(d.pricing.tier==='fast'?'Fast 模式':'标准模式')+'）折算。订阅没有长上下文加价，统一按 272K 以内的单价计，长上下文多出的花费体现在 Token 数上。只作参考，不是订阅的实际扣费。'));
      }
      const ref=box(d.active?'本周期 · 可核对 Token':'最近 168 小时 · 可核对 Token');
      ref.append(el('div','metric',number(t?.total)),hint(d.sessions+' 个会话 · '+number(t?.count)+' 条请求 · 子代理 '+number(d.sub)));
    }else if(page===3){
      const p=d.pricing;
      if(!p?.rows){target.append(hint('等待价格表更新'));return}
      const panel=box('模型价格对比 · '+(p.tier==='fast'?'Fast':'标准')+' · '+p.rows.length+' 款');
      panel.append(hint('美元 / 百万 Token · 按 272K 以内单价。末列用相同的'+(d.active?'本周期':'近 168 小时')+'本机用量估算，不代表订阅扣费。'));
      const scroll=el('div','');
      scroll.style.overflowX='auto';
      const table=el('table','');
      table.style.cssText='width:100%;border-collapse:collapse;font-size:11px;white-space:nowrap;font-variant-numeric:tabular-nums';
      function add(values,head=false){
        const line=el('tr','');
        values.forEach((v,i)=>{
          const cell=el(head?'th':'td','',String(v));
          cell.style.cssText='padding:6px 3px;border-bottom:1px solid var(--border);text-align:'+(i?'right':'left');
          if(i===4)cell.style.color='var(--blue)';
          line.append(cell);
        });
        table.append(line);
      }
      add(['模型','输入','缓存读','输出','同量估算'],true);
      for(const r of p.rows)add([r.model,r.input,r.cached,r.output,r.cost==null?'—':r.cost>0&&r.cost<0.01?'<$0.01':'$'+r.cost.toFixed(2)]);
      scroll.append(table);
      panel.append(scroll,hint(p.source+' · 用量明细不足时只显示单价。'));
    }else if(page===1){
      if(!t){target.append(hint('暂无可核对请求'));return}
      const main=box('本机请求 · '+number(t.count)+' 条');
      main.append(el('div','metric',number(t.total)+' Token'),detail('API 参考费用',usd(t.cost)+(t.unpriced?' · '+number(t.unpriced)+' 条未定价':'')),summary('输入',t.input),
        summary('非缓存输入',t.input!=null&&t.cached!=null?t.input-t.cached:null),summary('缓存输入',t.cached),
        detail('输入缓存命中率',t.input&&t.cached!=null?(100*t.cached/t.input).toFixed(2)+'%':'—'),
        summary('输出',t.output),summary('其中推理',t.reasoning),summary('子代理 · '+d.agents+' 个',d.sub));
      const grid=el('div','heatgrid'),days=Object.entries(d.heat),max=Math.max(1,...days.flatMap(x=>x[1]));
      grid.append(el('span','','时'));
      for(let i=0;i<24;i++)grid.append(el('span','',i%4?'':i));
      for(const [date,values] of days){
        grid.append(el('span','',date.slice(5)));
        values.forEach((v,i)=>{
          const dot=el('i','');dot.title=date+' '+i+' 时 · '+(v?number(v)+' Token':'无明细');
          if(v){dot.style.background='var(--blue)';dot.style.opacity=.18+.82*Math.sqrt(v/max)}
          grid.append(dot);
        });
      }
      box('活跃时段 · 本地时间').append(grid,hint('颜色越深，用量越高。悬停查看每小时明细。'));
      for(const [name,rows] of [['模型',d.models],['项目 · 匿名编号',d.projects],['会话 · 匿名编号',d.top]]){
        const group=box(name+' · 前 '+rows.length);
        for(const r of rows){
          const rank=el('div','rank'),pct=100*r.total/t.total;
          rank.append(detail((r.agent?'子代理 · ':'')+r.id,number(r.total)+' · '+pc(pct)),meter(pct,'blue'),
            hint(r.count+' 条请求 · 输入 '+number(r.input)+' · 缓存 '+number(r.cached)+' · 输出 '+number(r.output)+' · '+usd(r.cost)+(r.unpriced?'（部分未定价）':'')));
          group.append(rank);
        }
      }
    }else{
      function row(parent,values){
        const line=el('div','compare');for(const v of values)line.append(el('span','',v));parent.append(line);
      }
      const cycles=box('最近周窗口 · 按重置日比较');
      row(cycles,['重置','首个已用','末次已用','明细 Token','API 参考']);
      for(const r of d.cycles)row(cycles,[time(r.end)+(r.closed?' *':''),pc(r.first),pc(r.last),number(r.total),usd(r.cost)]);
      cycles.append(hint('各行按服务端重置时间倒推一周。带星号的周期提前重置，明细截至下一周期的首个读数。只比较观测到的用量，缺失时段不补零。'));
      const audit=box('近 7 个自然日 · 本机核对');
      row(audit,['日期','周期明细','历史汇总','汇总减明细']);
      for(const r of d.audit)row(audit,[r.date.slice(5)+(r.partial?' *':''),number(r.detail),number(r.total),r.detail!=null&&r.total!=null?number(r.total-r.detail):'—']);
      audit.append(hint('星号为周期起始日，可能只覆盖部分时段。历史按整日汇总，包含旧记录。两列不能相加。'));
      if(d.undated)audit.append(hint(number(d.undated)+' Token 未知日期，未并入周期。',true));
      box('统计范围').append(hint('记录本机索引中的活动和归档会话。按会话累计量新高去重，缓存属于输入，推理属于输出。缺少明细的增量不推测到具体小时。'),
        hint('额度按窗口分钟数和重置时间识别，允许 60 秒偏差。切换账号、其他设备或共享用量均可能造成差异。子代理标记不能证明技能归属。'));
    }
  }


  function render(){
    if(!root)return;
    const now=Date.now(),offline=lastSync>0&&now-lastSync>35000;
    const rows=(quota?.windows||[]).filter(w=>now-quota.checkedAt<300000&&(!w.resetsAt||now<w.resetsAt*1000));
    const u=stats?.usage,active=u?.[tab];
    const ctx=u?.context??context;
    const status=({inProgress:'生成中',completed:'已完成',interrupted:'已中断',failed:'出错'})[stats?.status]||stats?.status;
    const label=root.querySelector('.quota');
    const qtext=rows.map(w=>(w.minutes===300?'5h':name(w.minutes))+'剩余 '+pc(w.remaining)).join(' · ');
    label.textContent=offline?'统计离线':quota?.blocked?'用量受限':qtext?(quota?.error?'缓存 · ':'')+qtext:quota?.error==='loading'?'查询额度…':'额度待更新';
    label.classList.toggle('warn',!!(offline||quota?.blocked||quota?.error||rows.some(w=>w.remaining<=15)));
    const hit=root.querySelector('.hit');
    hit.textContent=id?'命中 '+pc(u?.last?.hit):'';
    hit.title='最近请求的缓存命中率  '+pc(u?.last?.hit)+'\n本轮  '+pc(u?.turn?.hit)+'\n会话  '+pc(u?.sum?.hit);
    const space=root.querySelector('.space');
    space.textContent=ctx?.percent!=null?'上下文 '+pc(ctx.percent):'';
    space.classList.toggle('warn',ctx?.percent>=80);
    root.querySelector('.stats').textContent=[stats?.total!=null?'会话 '+compact(stats.total):'',stats?.charsPerSec?stats.charsPerSec+' 字/秒':''].filter(Boolean).join('   ');
    root.querySelector('.dot').hidden=stats?.status!=='inProgress';
    const btn=root.querySelector('button.toggle');
    btn.title=rows.map(w=>name(w.minutes)+'剩余 '+pc(w.remaining)+(w.resetsAt?' · '+time(w.resetsAt*1000)+' 重置':'')).join('\n')||quota?.reason||'会话统计';
    btn.setAttribute('aria-expanded',String(expanded));
    const panel=root.querySelector('section');panel.hidden=!expanded;
    if(!expanded)return;
    panel.classList.toggle('explore',analysisOpen);
    root.querySelector('.insights').hidden=!analysisOpen;
    root.querySelector('.overview').hidden=showHistory||analysisOpen;
    root.querySelector('.history').hidden=!showHistory||analysisOpen;
    for(const b of root.querySelectorAll('.view'))b.setAttribute('aria-pressed',String(b.dataset.history===(analysisOpen?"analysis":String(showHistory))));
    if(analysisOpen){
      drawAnalysis(offline);
      root.querySelector('footer').textContent='本机跨账户明细 · 额度取自服务端快照 · 本地记录无法精确归因';
      return;
    }
    if(showHistory){
      renderHistory(offline);
      root.querySelector('footer').textContent='汇总本机各账户的已记录会话。近 7 天含今天，按本地日期统计。缓存已计入输入，推理已计入输出。';
      return;
    }
    const a=[],b=[],c=[];
    const account=el('div','kicker','账户额度'+(quota?.plan?'  ·  '+quota.plan.toUpperCase():''));
    account.append(el('span','muted',quota?.checkedAt?(quota.error?'缓存 ':'更新 ')+clock(quota.checkedAt):'读取中'));
    a.push(account);
    for(const w of rows){
      const caption=detail(name(w.minutes)+'剩余 '+pc(w.remaining),'已用 '+pc(w.used??100-w.remaining));
      caption.classList.add('highlight');
      const x=windowAnalysis(w),p=x?.pace,weekly=w.minutes===10080;
      a.push(caption,meter(w.remaining,w.remaining<=15?'warn':'accent',weekly&&p?100*p.expected:null));
      if(w.resetsAt)a.push(el('div','sub',time(w.resetsAt*1000)+' 重置  ·  还有 '+countdown(w.resetsAt*1000-now)));
      if(weekly&&p&&p.status!=='untouched'){
        const line=el('div','sub'+(p.status==='fast'?' warn':''),'节奏'+paceName[p.status]+' · 匀速应剩 '+pc(100*p.expected)+
          (p.dailyBudget!=null?' · 每天可用 '+pc(100*p.dailyBudget):''));
        a.push(line);
      }
      const e=x?.estimate;
      if(e?.perFull){
        const money=e.perFullUsd!=null?' ≈ '+usd(e.remainingUsd):'';
        a.push(el('div','sub','剩余约 '+tokens(e.remaining)+' Token'+money+' · 100% ≈ '+tokens(e.perFull)+(e.perFullUsd!=null?' / '+usd(e.perFullUsd):'')+' · 置信度'+confidenceName[e.confidence]));
      }
    }
    if(rows.length){
      const missing=[300,10080].filter(m=>!rows.some(w=>w.minutes===m));
      if(missing.length)a.push(el('div','sub',missing.map(name).join('、')+'额度未提供'));
    }
    if(quota?.blocked)a.push(el('div','warn','普通用量受限'));
    if(!rows.length||quota?.reason||offline)a.push(detail('额度状态',offline?'监视器离线':quota?.reason||(quota?'等待刷新':'查询中')));
    const sky=now>=quota?.sky?.promoEnd?null:quota?.sky;
    if(sky?.state==='trial'){
      if(offline||now-sky.checkedAt>150000||now<sky.checkedAt||sky.reset&&sky.reset*1000<=now){
        a.push(detail('Skydive 试用','等待刷新'));
      }else{
        const left=100-sky.used;
        const mins=left===0?'0 分钟':sky.estimate<1?'不足 1 分钟':'约 '+sky.estimate+' 分钟';
        const amount=sky.blocked?'当前受限':'剩余 '+pc(left)+' · '+mins;
        const reset=!sky.willReset||(!sky.reset&&now+604800000>=sky.promoEnd)
          ?time(sky.promoEnd)+' 活动结束'
          :sky.reset?time(sky.reset*1000)+' 重置 · '+countdown(sky.reset*1000-now):'重置时间待确定';
        a.push(detail('Skydive 试用',amount),meter(left,sky.blocked||left<=15?'warn':'accent'),
          el('div','sub',reset+'  ·  '+clock(sky.checkedAt)+' 更新'));
      }
    }else if(sky&&sky.state!=='unavailable'){
      a.push(detail('Skydive',({auth:'请检查登录',loading:'查询中',offline:'暂时无法查询',invalid:'数据异常'})[sky.state]||'等待刷新'));
    }
    root.querySelector('.account').replaceChildren(...a);
    root.querySelector('.session').hidden=!id;
    root.querySelector('.no-session').hidden=!!id;
    if(id){
      const top=el('div','kicker','缓存命中率');
      top.append(el('span','muted',u?.at?'采样 '+clock(u.at):''));
      root.querySelector('.cache-head').replaceChildren(top);
      for(const t of root.querySelectorAll('.tab')){
        const k=t.dataset.key;t.setAttribute('aria-pressed',String(k===tab));
        t.lastChild.textContent=pc(u?.[k]?.hit);
      }
      if(active){
        const pair=detail('输入 Token',number(active.input));pair.classList.add('bold');
        b.push(pair,detail('缓存读取',number(active.cached)),detail('新增输入',number(active.uncached)));
        b.push(detail('输出 Token',number(active.output)),detail('其中推理',number(active.reasoning)),detail('合计 Token',number(active.total)));
      }else b.push(el('div','sub',u?.notice||stats?.error||'没有该范围的用量明细'));
      root.querySelector('.breakdown').replaceChildren(...b);
      c.push(detail('上下文占用',ctx?.percent!=null?pc(ctx.percent):'无读数'));
      if(Number.isFinite(ctx?.percent))c.push(meter(ctx.percent,ctx.percent>=80?'warn':'blue'));
      if(ctx?.limit)c.push(el('div','sub','最近输入 '+number(ctx.used)+' / '+number(ctx.limit)+'  ·  余 '+number(ctx.remaining)));
      if(stats?.model)c.push(detail(stats.model,status||''));
      if(stats?.charsPerSec)c.push(detail('本轮文本速度',stats.charsPerSec+' 字/秒'));
      if(u?.ttft!=null)c.push(detail('上次完成回合首 Token',(u.ttft/1000).toFixed(2)+' 秒'));
      if(stats?.duration!=null)c.push(detail('回合用时',(stats.duration/1000).toFixed(1)+' 秒'));
      if(stats?.error)c.push(detail('状态',stats.error));
      if(u?.notice&&active)c.push(el('div','sub',u.notice));
      root.querySelector('.context').replaceChildren(...c);
    }
    root.querySelector('footer').textContent=(mode==='floating'?'悬浮显示 · ':'')+(id?'命中率 = 缓存读取 ÷ 输入。上下文按最近请求估算。':'额度取自本机会话的最新读数，空闲时约每 3 分钟向 Codex 查询。');
  }
  function sync(){
    if(!root||stopped)return;
    const {box,thread,ordinary}=find();
    if(thread!==id){id=thread;stats=null;expanded=false;tab='last'}
    node.hidden=ordinary;
    if(ordinary){mode='ordinary-chat';release();return}
    mount(box);context=nativeMeter(box);render();
  }
  function tick(){
    if(stopped)return;
    try{sync()}catch(e){console.error('Codex Composer UI',e);mode='error'}
    timer=setTimeout(tick,document.hidden?8000:1300);
  }
  const outside=e=>{if(expanded&&!e.composedPath().includes(node)){expanded=false;render()}};
  const keydown=e=>{if(e.key==='Escape'&&expanded){expanded=false;render()}};
  function boot(){
    if(stopped||root)return;
    node=document.createElement('div');node.id='codex-composer-stats';
    node.style.cssText='position:fixed;z-index:1010;pointer-events:none;height:27px;display:flex;justify-content:flex-end';
    document.body.append(node);root=node.attachShadow({mode:'open'});
    const css=document.createElement('style');css.textContent=__STYLE__;
    root.append(css);
    const toggle=document.createElement('button');toggle.type='button';toggle.className='toggle';
    for(const cls of ['dot','stats','space','hit','quota']){const part=document.createElement('span');part.className=cls;toggle.append(part)}
    root.append(toggle);
    const panel=document.createElement('section');panel.hidden=true;panel.setAttribute('role','dialog');panel.setAttribute('aria-label','额度与会话');
    const head=document.createElement('header'),nav=el('div','nav');
    for(const [title,history] of [['额度与会话',false],['总消耗记录',true],['额度分析','analysis']]){
      const b=el('button','view',title);b.type='button';b.dataset.history=String(history);
      b.onclick=()=>{analysisOpen=history==='analysis';showHistory=history===true;panel.scrollTop=0;sync()};nav.append(b);
    }
    head.append(nav);
    const exit=document.createElement('button');exit.type='button';exit.textContent='×';exit.setAttribute('aria-label','关闭');head.append(exit);
    const tabs=el('div','tabs');
    for(const [k,title] of [['last','最近请求'],['turn','本轮'],['sum','整段会话']]){
      const b=el('button','tab');b.type='button';b.dataset.key=k;
      b.append(el('span','',title),el('strong','','—'));b.onclick=()=>{tab=k;render()};tabs.append(b);
    }
    const session=el('div','session');
    session.append(el('div','cache-head'),tabs,el('div','breakdown'),el('div','context'));
    const overview=el('div','overview'),history=el('div','history'),ranges=el('div','tabs');
    overview.append(el('div','account'),session,el('div','no-session','打开本地会话后可查看命中率和 Token 明细。'));
    for(const [k,title] of [['day','今天'],['week','近 7 天'],['all','全部']]){
      const b=el('button','range');b.type='button';b.dataset.key=k;
      b.append(el('span','',title),el('strong','','—'));b.onclick=()=>{range=k;render()};ranges.append(b);
    }
    history.append(el('div','sub','本机跨会话 · Token'),ranges,el('div','records'));
    panel.append(head,overview,history,el('div','insights'),el('footer',''));root.append(panel);
    toggle.onclick=()=>{expanded=!expanded;render()};
    exit.onclick=()=>{expanded=false;render();toggle.focus()};
    document.addEventListener('pointerdown',outside,true);document.addEventListener('keydown',keydown,true);
    window.addEventListener('resize',sync);document.addEventListener('visibilitychange',sync);
    tick();
  }
  window[key]={version,bundleHash,health(){
    return {ok:!stopped&&(!root?document.readyState==='loading':node.isConnected&&mode!=='error'&&!!root.querySelector('.quota')),mode,threadId:id,windowCount:quota?.windows?.length??0,contextWindow:stats?.usage?.context?.limit??null,withUsage:stats?.usage?.last?.hit!=null};
  },update(data){
    if(stopped)return;
    quota=data.quota;lastSync=Date.now();sync();
    if(data.id===id){stats=data.stats;render()}
    return this.health();
  },dispose(){
    stopped=true;clearTimeout(timer);release();node?.remove();
    document.removeEventListener('DOMContentLoaded',boot);document.removeEventListener('pointerdown',outside,true);document.removeEventListener('keydown',keydown,true);
    window.removeEventListener('resize',sync);document.removeEventListener('visibilitychange',sync);delete window[key];
  }};
  if(document.body)boot();else document.addEventListener('DOMContentLoaded',boot,{once:true});
}
