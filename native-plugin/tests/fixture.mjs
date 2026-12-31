// Synthetic CODEX_HOME and LOCALAPPDATA with two threads and rollouts, so tests never touch real data.
import {DatabaseSync} from 'node:sqlite';
import {mkdirSync,writeFileSync,appendFileSync,renameSync,mkdtempSync,realpathSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';

export const THREAD_A='01a30000-0000-7000-8000-00000000000a';
export const THREAD_B='01a30000-0000-7000-8000-00000000000b';
const MIN=60000;

export function buildFixture(now=Date.now()){
  const root=realpathSync.native(mkdtempSync(join(tmpdir(),'luma-test-')));
  const home=join(root,'codex'),local=join(root,'local'),data=join(root,'plugin-data');
  const d=new Date(now);
  const dir=join(home,'sessions',String(d.getFullYear()),String(d.getMonth()+1).padStart(2,'0'),String(d.getDate()).padStart(2,'0'));
  mkdirSync(dir,{recursive:true});mkdirSync(local,{recursive:true});
  writeFileSync(join(home,'config.toml'),'model = "gpt-6.3-astra"\nservice_tier = "default"\n');
  const resetFive=Math.floor((now+3*60*MIN)/1000),resetWeek=Math.floor((now+4*24*60*MIN)/1000);
  const tokenCount=(u,total,at)=>{
    const last={input_tokens:u.input,cached_input_tokens:u.cached,output_tokens:u.output,reasoning_output_tokens:u.reasoning||0,total_tokens:u.input+u.output};
    const sum={input_tokens:total.input_tokens+last.input_tokens,cached_input_tokens:total.cached_input_tokens+last.cached_input_tokens,
      output_tokens:total.output_tokens+last.output_tokens,reasoning_output_tokens:total.reasoning_output_tokens+last.reasoning_output_tokens,
      total_tokens:total.total_tokens+last.total_tokens};
    const line=JSON.stringify({timestamp:new Date(at).toISOString(),type:'event_msg',payload:{type:'token_count',
      info:{total_token_usage:sum,last_token_usage:last,model_context_window:400000},
      rate_limits:{limit_id:'codex',primary:{used_percent:u.five,window_minutes:300,resets_at:resetFive},
        secondary:{used_percent:u.week,window_minutes:10080,resets_at:resetWeek}}}});
    return {line,sum};
  };
  const rollout=(id,turns)=>{
    const file=join(dir,'rollout-test-'+id+'.jsonl');
    const lines=[JSON.stringify({timestamp:new Date(now-40*MIN).toISOString(),type:'session_meta',payload:{id}})];
    let total={input_tokens:0,cached_input_tokens:0,output_tokens:0,reasoning_output_tokens:0,total_tokens:0};
    lines.push(JSON.stringify({timestamp:new Date(now-39*MIN).toISOString(),type:'event_msg',payload:{type:'task_started',turn_id:'t1',model_context_window:400000}}));
    turns.forEach(u=>{
      const next=tokenCount(u,total,now-u.ago*MIN);
      lines.push(next.line);total=next.sum;
    });
    lines.push(JSON.stringify({timestamp:new Date(now-2*MIN).toISOString(),type:'event_msg',payload:{type:'task_complete',turn_id:'t1',time_to_first_token_ms:1500}}));
    writeFileSync(file,lines.join('\n')+'\n');
    return {file,total:total.total_tokens,usage:total};
  };
  // Thread A: steady requests, then a compaction (input drops from 120k to 20k).
  const a=rollout(THREAD_A,[
    {ago:30,input:60000,cached:50000,output:800,five:12,week:22},
    {ago:25,input:90000,cached:85000,output:900,five:14,week:24},
    {ago:20,input:120000,cached:115000,output:1200,reasoning:300,five:16,week:26},
    {ago:15,input:20000,cached:2000,output:600,five:18,week:28},
    {ago:3,input:30000,cached:25000,output:700,five:20,week:30}]);
  const b=rollout(THREAD_B,[{ago:35,input:10000,cached:5000,output:400,five:10,week:20}]);
  const state=new DatabaseSync(join(home,'state_5.sqlite'));
  state.exec(`CREATE TABLE threads(id TEXT PRIMARY KEY,rollout_path TEXT,created_at INTEGER,updated_at INTEGER,source TEXT,cwd TEXT,title TEXT,
    tokens_used INTEGER,has_user_event INTEGER,archived INTEGER,model TEXT,reasoning_effort TEXT,agent_role TEXT,agent_path TEXT,
    updated_at_ms INTEGER,git_branch TEXT,name TEXT,preview TEXT,project_id TEXT);CREATE TABLE projects(id TEXT,name TEXT);`);
  const put=state.prepare('INSERT INTO threads VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)');
  // Thread B has the newer updated_at, but thread A made the latest request.
  put.run(THREAD_A,a.file,Math.floor(now/1000)-3600,Math.floor(now/1000)-600,'vscode','C:\\work\\alpha','整理测试数据',a.total,1,0,'gpt-6.3-astra','medium',null,null,now-600000,'main',null,null,null);
  put.run(THREAD_B,b.file,Math.floor(now/1000)-3600,Math.floor(now/1000)-60,'vscode','C:\\work\\beta','另一个会话',b.total,1,0,'gpt-6.3-astra','high',null,null,now-60000,null,null,null,null);
  state.close();
  const hist=new DatabaseSync(join(home,'thread_history_1.sqlite'));
  hist.exec(`CREATE TABLE thread_turns(thread_id TEXT,turn_id TEXT,rollout_ordinal INTEGER,status TEXT,started_at INTEGER,completed_at INTEGER,duration_ms INTEGER);
    CREATE TABLE thread_items(thread_id TEXT,turn_id TEXT,item_id TEXT,item_json TEXT,item_type TEXT,started_at_ms INTEGER,completed_at_ms INTEGER);`);
  hist.prepare('INSERT INTO thread_turns VALUES(?,?,?,?,?,?,?)').run(THREAD_A,'t1',1,'completed',Math.floor(now/1000)-2400,Math.floor(now/1000)-120,2280000);
  hist.prepare('INSERT INTO thread_items VALUES(?,?,?,?,?,?,?)').run(THREAD_A,'t1','i1',JSON.stringify({text:'x'.repeat(500)}),'agentMessage',now-200000,now-190000);
  hist.close();
  // The ledger shared with the tray edition. Nothing creates it here; the plugin does in plugin mode.
  const stats=join(local,'LumaSkin','stats');
  let usageA=a.usage;
  // Appends one more request to thread A, as Codex would while the session runs.
  const append=(u,at=Date.now()-MIN)=>{
    const next=tokenCount(u,usageA,at);
    appendFileSync(a.file,next.line+'\n');usageA=next.sum;
  };
  return {root,home,local,data,stats,ledger:join(stats,'analytics.sqlite'),status:join(stats,'status.json'),resetFive,resetWeek,append,
    env:{CODEX_HOME:home,LOCALAPPDATA:local,LUMA_PLUGIN_DATA:data,CODEX_LUMA_NO_RPC:'1'}};
}

// status.json as the tray worker writes it (atomic replace). resetsAt is in seconds.
export function writeStatus(fx,status){
  mkdirSync(fx.stats,{recursive:true});
  writeFileSync(fx.status+'.tmp',JSON.stringify(status,null,2));
  renameSync(fx.status+'.tmp',fx.status);
}
