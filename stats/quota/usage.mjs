// The last-request denominator matches agy-powertools 2.20.4 buildRolloutContextResult.
// Copyright (c) 2026 WhiteBr1ck and contributors. MIT, see licenses/Powertools-MIT.txt.
import {openSync,closeSync,readSync,fstatSync,realpathSync} from 'node:fs';
import {basename,relative,resolve,isAbsolute,join} from 'node:path';
const num=n=>Number.isSafeInteger(n)&&n>=0?n:null;
const pct=(a,b)=>a!==null&&b>0&&a<=b?Math.round(1000*a/b)/10:null;
export function breakdown(raw){
  if(!raw)return null;
  const input=num(raw.input_tokens??raw.inputTokens);
  const cached=num(raw.cached_input_tokens??raw.cachedInputTokens);
  const output=num(raw.output_tokens??raw.outputTokens);
  const reasoning=num(raw.reasoning_output_tokens??raw.reasoningOutputTokens);
  const total=num(raw.total_tokens??raw.totalTokens);
  if(input===null&&output===null&&total===null)return null;
  const valid=cached!==null&&input!==null&&cached<=input;
  return {input,cached:valid?cached:null,uncached:valid?input-cached:null,hit:pct(cached,input),output,reasoning,total};
}
export function applyEvent(state,e,thread){
  const p=e.payload;
  const at=Date.parse(e.timestamp);
  if(!p||!Number.isFinite(at))return;
  if(e.type==='token_usage_record'){
    if(p.thread_id!==thread)return;
    const last=breakdown(p.usage),sum=breakdown(p.thread_token_usage);
    if(!last||!sum)return;
    if(state.currentTurn&&p.turn_id!==state.currentTurn)state.limit=null;
    state.currentTurn=p.turn_id;
    state.last=last;state.turn=breakdown(p.turn_token_usage);state.sum=sum;
    state.at=at;
  }else if(e.type==='event_msg'){
    if(p.type==='task_started'){
      state.currentTurn=p.turn_id;state.turn=null;
      state.last=null;state.at=null;state.limit=num(p.model_context_window);
    }else if(p.type==='token_count'&&p.info){
      const info=p.info;
      const last=breakdown(info.last_token_usage??info.lastTokenUsage);
      const sum=breakdown(info.total_token_usage??info.totalTokenUsage);
      if(!last||!sum)return;
      if(state.sum?.total!=null&&sum.total!=null&&sum.total<state.sum.total)return;
      if(sum.total!==state.sum?.total){state.turn=null;state.at=at}
      state.last=last;state.sum=sum;state.at??=at;
      state.limit=num(info.model_context_window??info.modelContextWindow)??state.limit;
    }else if(p.type==='task_complete'){
      state.ttft=num(p.time_to_first_token_ms);
    }
  }
}
function inside(root,file){
  const sub=relative(root,file);
  return sub&&!isAbsolute(sub)&&!sub.startsWith('..')&&!sub.includes(':');
}
const memo=new Map();
const MAX=2*1024*1024;
function collect(state,buf,id){
  let i=0,end;
  while((end=buf.indexOf(10,i))!==-1){
    const head=buf.toString('utf8',i,Math.min(i+200,end));
    const type=/^\s*\{[^{}]{0,150}?"type"\s*:\s*"(token_usage_record|event_msg)"/.exec(head)?.[1];
    if(type==='token_usage_record'||(type==='event_msg'&&/"payload"\s*:\s*\{\s*"type"\s*:\s*"(token_count|task_started|task_complete)"/.test(head))){
      if(end-i<65536){
        try{applyEvent(state,JSON.parse(buf.toString('utf8',i,end)),id)}
        catch(err){if(!(err instanceof SyntaxError))throw err;state.damaged=true}
      }
    }
    i=end+1;
  }
  return i;
}
// Optional, bounded supplement. Never glob all sessions, parse conversations, or store text.
// A read always starts at the last complete line. Counters are snapshots, not increments.
export function usageFor(home,id,file,turnId,storedTotal){
  if(typeof file==='string'&&/^\\\\\?\\[a-z]:\\/i.test(file))file=file.slice(4);
  if(!file||!isAbsolute(file)||!basename(file).toLowerCase().endsWith('-'+id+'.jsonl'))return {notice:'暂无本地用量明细'};
  const root=resolve(home,'sessions');
  if(!inside(root,file))return {notice:'用量记录路径不匹配'};
  let fd;
  try{
    const actual=realpathSync.native(file);
    if(!inside(realpathSync.native(root),actual)||basename(actual).toLowerCase()!==basename(file).toLowerCase())return {notice:'用量记录路径不匹配'};
    fd=openSync(actual,'r');
    const st=fstatSync(fd);
    if(!st.isFile())return {notice:'用量记录不可用'};
    let state=memo.get(id);
    if(!state||state.actual!==actual||state.ino!==st.ino||state.size>st.size||st.size-state.offset>MAX||
        (state.size===st.size&&state.mtime!==st.mtimeMs)){
      state={actual,ino:st.ino,offset:Math.max(0,st.size-MAX)};
      if(memo.size>=10)memo.delete(memo.keys().next().value);
      memo.set(id,state);
    }
    if(state.offset<st.size&&(state.size!==st.size||state.mtime!==st.mtimeMs)){
      const buf=Buffer.alloc(st.size-state.offset);
      const n=readSync(fd,buf,0,buf.length,state.offset);
      state.offset+=collect(state,buf.subarray(0,n),id);
    }
    state.size=st.size;state.mtime=st.mtimeMs;
    const {sum,turn,last,limit,at,ttft}=state;
    if(!sum&&!last)return {notice:state.damaged?'用量记录不完整':'等待首条用量记录'};
    if(sum?.total!=null&&storedTotal>sum.total)return {notice:'用量明细正在同步'};
    const matching=!turnId||!state.currentTurn||state.currentTurn===turnId;
    const context=matching&&limit>0&&last?.input!=null?{
      used:last.input,limit,percent:pct(last.input,limit),remaining:Math.max(0,limit-last.input)
    }:null;
    return {last:matching?last:null,turn:matching?turn:null,sum,context,at:matching?at:null,ttft,
      notice:!matching?'等待本轮的用量记录':!last?'等待下一次请求':null};
  }catch(e){
    return {notice:e.code==='ENOENT'?'此会话没有本地用量明细':'用量明细暂不可读'};
  }finally{if(fd!==undefined)closeSync(fd)}
}
