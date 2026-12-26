// Cycle start, mid-cycle restore, late settlement, remote-gap segmentation and weekly pace
// ported from agy-powertools 2.20.23 (lib/quota.mjs, lib/account-helpers.mjs weeklyPaceSummary).
// Copyright (c) 2026 WhiteBr1ck and contributors. MIT, see licenses/Powertools-2.20.23-MIT.txt.
//
// Powertools keeps sparse checkpoints because it samples every few minutes. Codex writes a
// quota reading with every request, so the whole cycle is recomputed from stored samples.
const MIN=60000,HOUR=60*MIN,DAY=24*HOUR;
const RESET_JITTER=MIN;               // RESET_TIME_JITTER_MS
const CYCLE_OVERLAP=15*MIN;           // CYCLE_START_OVERLAP_MS
const WEEKLY_DRIFT=6*HOUR;            // WEEKLY_SAME_CYCLE_DRIFT_MS
const REBOUND=0.01;                   // RESET_REBOUND_THRESHOLD
const RESTORE=0.05;                   // QUOTA_RESTORE_THRESHOLD
const RESTORE_FULL=0.95;              // QUOTA_RESTORE_FULL
const SETTLE=10*MIN;                  // SETTLEMENT_DELAY_MS
const MIN_DELTA=0.01,MIN_REQUESTS=3;  // MIN_ESTIMATE_DELTA, MIN_ESTIMATE_REQUESTS
const EPS=1e-9;

const clamp=f=>Math.max(0,Math.min(1,f));
// An untouched window reports a reset time that moves with the clock.
const floating=(s,windowMs)=>s.used===0&&Math.abs(s.end-s.at-windowMs)<=2*MIN;

// Groups readings by reset time. Weekly reset times that drift by less than six hours
// without a quota rebound stay in one cycle, as in Powertools isSameCycleDrift.
export function cycles(samples,minutes){
  const windowMs=minutes*MIN,weekly=minutes===10080;
  const real=samples.filter(s=>s.end>s.at&&!floating(s,windowMs)).sort((a,b)=>a.end-b.end||a.at-b.at);
  let groups=[];
  for(const s of real){
    const g=groups.at(-1);
    if(g&&s.end-g.end<=RESET_JITTER){g.items.push(s);g.end=s.end}
    else groups.push({end:s.end,items:[s]});
  }
  for(const g of groups){g.items.sort((a,b)=>a.at-b.at);g.firstAt=g.items[0].at;g.lastAt=g.items.at(-1).at}
  groups.sort((a,b)=>a.firstAt-b.firstAt);
  if(weekly){
    const merged=[];
    for(const g of groups){
      const p=merged.at(-1);
      if(p&&Math.abs(g.end-p.end)<WEEKLY_DRIFT&&g.items[0].used>=p.items.at(-1).used-REBOUND*100){
        p.items.push(...g.items);p.end=g.end;p.lastAt=g.lastAt;
      }else merged.push(g);
    }
    groups=merged;
  }
  return groups;
}

function usageIndex(rows){
  const at=rows.map(r=>r.at),sum=[0],usd=[0],unpriced=[0];
  for(const r of rows){
    sum.push(sum.at(-1)+(r.total||0));
    usd.push(usd.at(-1)+(Number.isFinite(r.cost)?r.cost:0));
    unpriced.push(unpriced.at(-1)+(Number.isFinite(r.cost)?0:1));
  }
  const upTo=t=>{let lo=0,hi=at.length;while(lo<hi){const m=(lo+hi)>>1;if(at[m]<=t)lo=m+1;else hi=m}return lo};
  return {
    tokens:(a,b)=>b>a?sum[upTo(b)]-sum[upTo(a)]:0,
    cost:(a,b)=>b>a?usd[upTo(b)]-usd[upTo(a)]:0,
    unpriced:(a,b)=>b>a?unpriced[upTo(b)]-unpriced[upTo(a)]:0,
    requests:(a,b)=>b>a?upTo(b)-upTo(a):0,
    lastAt:(a,b)=>{const i=upTo(b)-1;return i>=0&&at[i]>a?at[i]:0}
  };
}

// Latest server-side restore. A jump that falls back without matching local usage was a
// stale or bad reading and is ignored (Powertools findQuotaRestore).
function findRestore(points,tokens,cycleStart){
  for(let i=points.length-1;i>0;i--){
    const from=points[i-1],to=points[i];
    if(to.f-from.f<RESTORE)continue;
    const perFraction=from.f<1?tokens(cycleStart,from.at)/(1-from.f):0;
    const back=points.slice(i+1).find(p=>p.f<=from.f+REBOUND);
    if(back&&tokens(from.at,back.at)<perFraction*(to.f-back.f)*0.25)continue;
    const partial=to.f<RESTORE_FULL&&tokens(from.at,to.at)<perFraction*(1-to.f)*0.5;
    return {at:from.at+1,partial,level:to.f};
  }
  return null;
}

function pace({cycleStart,end,level,f,now,weekly}){
  if(!(end>now))return null;
  const duration=Math.max(weekly?DAY:30*MIN,end-cycleStart);
  const elapsed=Math.max(0,Math.min(duration,now-cycleStart)),remainingMs=end-now;
  const early=weekly?6*HOUR:30*MIN;
  const expected=clamp(level*remainingMs/duration),used=Math.max(0,level-f),delta=f-expected;
  let status='steady';
  if(f>=level-0.001)status='untouched';
  else if(elapsed<early)status='early';
  else if(delta<=-0.10+EPS)status='fast';
  else if(delta>=0.05-EPS)status='surplus';
  const remainingDays=remainingMs/DAY;
  let exhaustAt=null;
  if(elapsed>=early&&used>=0.02-EPS&&elapsed>0)exhaustAt=now+f*elapsed/used;
  return {expected,delta,status,elapsed,duration,
    dayIndex:weekly?Math.min(Math.max(1,Math.round(duration/DAY)),Math.floor(elapsed/DAY)+1):null,
    totalDays:weekly?Math.max(1,Math.round(duration/DAY)):null,
    dailyBudget:weekly?(remainingDays>=1?f/remainingDays:f):null,
    exhaustAt,willLast:exhaustAt==null?null:exhaustAt>=end-EPS,
    speed:elapsed>=30*MIN?used*HOUR/elapsed*100:null};
}

function reduceCurve(pts,threshold){
  const stride=Math.max(1,Math.ceil(pts.length/160)),curve=[];
  for(let i=0;i<pts.length;i++){
    const p=pts[i],a=pts[i-1],b=pts[i+1];
    if(!a||!b||i%stride===0||p.at-a.at>threshold||b.at-p.at>threshold||p.used<a.used||b.used<p.used)curve.push([p.at,p.used]);
  }
  return curve;
}

// samples: {at,end,used} of one window length. rows: {at,total} local requests sorted by time.
export function estimateWindow(samples,rows,minutes,now){
  const windowMs=minutes*MIN,weekly=minutes===10080;
  const groups=cycles(samples.filter(s=>s.at<=now),minutes);
  if(!groups.length)return null;
  const current=groups.reduce((a,b)=>b.lastAt>a.lastAt?b:a);
  const end=current.end,start=end-windowMs;
  const usage=usageIndex(rows);
  let cycleStart=start;
  // A small overlap with the nominal start can be old-cycle data (an early reset).
  const previous=groups.filter(g=>g!==current&&g.end<end-RESET_JITTER&&g.end>start+CYCLE_OVERLAP&&
    g.lastAt>start&&g.lastAt<g.end&&g.lastAt<=now&&g.items.at(-1).used>0).sort((a,b)=>b.end-a.end)[0];
  if(previous)cycleStart=previous.lastAt;
  const raw=current.items.filter(s=>s.at>cycleStart).map(s=>({at:s.at,f:clamp(1-s.used/100),used:s.used}));
  const base={start,end,cycleStart,expired:end<=now,curve:reduceCurve(current.items,weekly?2*HOUR:15*MIN),
    first:current.items[0].used,last:current.items.at(-1).used,at:current.lastAt,from:current.firstAt,
    longest:current.items.reduce((m,p,i,a)=>i?Math.max(m,p.at-a[i-1].at):0,0),earlyReset:!!previous};
  if(!raw.length)return {...base,total:0,requests:0};

  // The server can restore quota without changing the reset time. Measure from that moment on.
  const restore=findRestore(raw,usage.tokens,cycleStart);
  let level=1,restoredAt=0,partialRestore=false;
  if(restore&&restore.at>cycleStart){cycleStart=restore.at;restoredAt=restore.at;partialRestore=restore.partial;level=restore.level}
  // Parallel sessions report readings a few seconds stale. Without a restore, remaining quota
  // can only fall, so smaller rises are treated as stale and held at the lowest level seen.
  const points=[];
  let low=level;
  for(const r of raw){
    if(r.at<cycleStart)continue;
    low=Math.min(low,r.f);
    const p={at:r.at,f:low,tok:usage.tokens(cycleStart,r.at),req:usage.requests(cycleStart,r.at),
      usd:usage.cost(cycleStart,r.at),unpriced:usage.unpriced(cycleStart,r.at)};
    const prev=points.at(-1);
    // Repeated identical readings keep the original timestamp for the gap threshold.
    if(prev&&prev.f===p.f&&prev.req===p.req)continue;
    points.push(p);
  }
  const total=usage.tokens(cycleStart,Math.min(now,end)),requests=usage.requests(cycleStart,Math.min(now,end));
  const until=Math.min(now,end),cost=usage.unpriced(cycleStart,until)?null:usage.cost(cycleStart,until);
  const result={...base,cycleStart,restoredAt,partialRestore,level,total,requests,cost,
    pace:pace({cycleStart,end,level,f:low,now,weekly})};
  if(!points.length)return result;

  const hasUnmeasuredDrop=(prev,cur)=>{
    if(cur.req!==prev.req||cur.tok<prev.tok)return false;
    const drop=prev.f-cur.f;
    return (drop>0.005&&cur.req===0)||(drop>=0.02&&cur.at-prev.at>=MIN);
  };
  // Usage can be charged a few minutes after a request ends. A drop without new requests is
  // local when recent usage has not been charged in full yet, judged by the rate so far.
  // Codex attaches a reading to each response, so every reading can trail by a request. The
  // late drop alone is compared with the requests of the last 10 minutes at the cycle's rate,
  // plus one point for the whole-percent rounding of the readings.
  const settles=(prev,cur)=>{
    const drop=prev.f-cur.f;
    if(!(drop>0)||cur.at-prev.at>SETTLE)return false;
    const used=level-prev.f;
    if(!(used>0)||!(prev.tok>0))return false;
    const recent=prev.tok-usage.tokens(cycleStart,prev.at-SETTLE);
    if(!(recent>0)||cur.at-usage.lastAt(cycleStart,prev.at)>SETTLE)return false;
    return drop<=recent/prev.tok*used*1.05+0.01+EPS;
  };
  const remoteDrop=(prev,cur)=>hasUnmeasuredDrop(prev,cur)&&!settles(prev,cur);

  const last=points.at(-1),delta=level-last.f,tokens=last.tok,count=last.req;
  let remoteGap=partialRestore||(points[0].f<level-0.005&&points[0].req===0);
  let remoteDropFraction=0;
  for(let i=1;i<points.length;i++)if(remoteDrop(points[i-1],points[i])){remoteGap=true;remoteDropFraction+=points[i-1].f-points[i].f}

  // Net each run so intermediate bounces cancel. Split on every unexplained drop.
  let segDelta=0,segTokens=0,segReqs=0,segUsd=0,segUsdComplete=true,runStart=points[0];
  for(let i=1;i<=points.length;i++){
    const runEnd=points[i-1],next=points[i];
    if(next&&next.req>=runEnd.req&&next.tok>=runEnd.tok&&(next.req>runEnd.req||next.f>=runEnd.f||settles(runEnd,next)))continue;
    const dF=runStart.f-runEnd.f,dT=runEnd.tok-runStart.tok,dR=runEnd.req-runStart.req,dU=runEnd.usd-runStart.usd;
    if(dF>0&&dR>0&&dT>0){
      segDelta+=dF;segTokens+=dT;segReqs+=dR;segUsd+=dU;
      // A change in pricing coverage makes the cost delta unsafe to extrapolate.
      if(runEnd.unpriced!==runStart.unpriced||dU<0)segUsdComplete=false;
    }
    runStart=next;
  }
  const validSegment=segDelta>=MIN_DELTA&&segReqs>=MIN_REQUESTS&&segTokens>0;
  const covers=(part,whole)=>part*delta>=whole*segDelta*(1-1e-12);
  const segmentCovers=validSegment&&covers(segTokens,tokens);
  const segmentUsd=validSegment&&segUsdComplete&&segUsd>0&&covers(segUsd,last.usd);
  // A spent reading with too few local requests can hide usage from before tracking.
  const priorSpend=!restoredAt&&points[0].req<MIN_REQUESTS&&level-points[0].f>=MIN_DELTA&&segmentCovers;
  const needsSegment=remoteGap||priorSpend;
  let perFull=null,perFullUsd=null,effDelta=delta,effReqs=count,effTokens=tokens,effUsd=last.usd;
  if(!needsSegment&&delta>=MIN_DELTA&&count>=MIN_REQUESTS&&tokens>0){
    perFull=tokens/delta;
    if(last.unpriced===0&&last.usd>0)perFullUsd=last.usd/delta;
  }
  if(needsSegment||(perFullUsd==null&&segmentUsd)){
    if(perFullUsd==null&&segmentUsd)perFullUsd=segUsd/segDelta;
    if(needsSegment&&segmentCovers){perFull=segTokens/segDelta;effDelta=segDelta;effReqs=segReqs;effTokens=segTokens;effUsd=segUsd}
  }
  const confidence=perFull==null?'unknown':effDelta>=0.05&&effReqs>=8?'medium':'low';
  return {...result,remoteGap,remoteDrop:Math.round(remoteDropFraction*1000)/10,priorSpend,
    estimate:{perFull,remaining:perFull==null?null:perFull*last.f,
      perFullUsd,remainingUsd:perFullUsd==null?null:perFullUsd*last.f,unpriced:last.unpriced,
      confidence,segmented:needsSegment&&perFull!=null,
      delta:Math.round(effDelta*1000)/10,requests:effReqs,tokens:effTokens,usd:effUsd,readings:points.length}};
}
