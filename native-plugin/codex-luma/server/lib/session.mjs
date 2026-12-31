import {DatabaseSync} from 'node:sqlite';
import {join} from 'node:path';
import {homedir} from 'node:os';
import {usageFor} from './usage.mjs';
export const isThread=id=>typeof id==='string'&&/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id);
const home=process.env.CODEX_HOME||join(homedir(),'.codex');
function read(name,fn){
  const db=new DatabaseSync(join(home,name+'.sqlite'),{readOnly:true,timeout:350});
  try{db.exec('PRAGMA query_only=ON; PRAGMA busy_timeout=350;');return fn(db)}finally{db.close()}
}
function message(e){
  return /locked|busy/i.test(e.message)?'本机会话库正忙':/no such (column|table)/i.test(e.message)?'会话库结构已更新':'无法读取本机会话库';
}
export function activity(){
  try{
    return read('thread_history_1',db=>{
      const r=db.prepare("SELECT count(*) AS n FROM thread_turns WHERE status IN ('inProgress','in_progress','running') OR (completed_at IS NULL AND status NOT IN ('completed','interrupted','failed','cancelled'))").get();
      return {running:r.n};
    });
  }catch(e){return {running:null,error:message(e)}}
}
export function recentSnapshot(){
  try{
    const row=read('state_5',db=>db.prepare("SELECT id FROM threads WHERE archived=0 AND agent_role IS NULL AND (has_user_event=1 OR tokens_used>0) ORDER BY updated_at_ms DESC, updated_at DESC LIMIT 1").get());
    if(!row)return {error:'暂无最近使用的本地会话'};
    return snapshot(row.id);
  }catch(e){return {error:message(e)}}
}
export function snapshot(id){
  if(!isThread(id))return {error:'未选中本地 Codex 会话'};
  const out={};const errors=[];let file,turnId;
  try{
    // Optional columns are probed so a schema change in Codex only drops that field.
    const row=read('state_5',db=>{
      const cols=new Set(db.prepare('pragma table_info(threads)').all().map(c=>c.name));
      const pick=['model','tokens_used AS total',cols.has('history_mode')?'history_mode AS history':null,'rollout_path AS file'].filter(Boolean).join(', ');
      return db.prepare('SELECT '+pick+' FROM threads WHERE id=?').get(id);
    });
    if(row){file=row.file;delete row.file;Object.assign(out,row)}else errors.push('本地没有该会话的统计');
  }catch(e){errors.push(message(e))}
  try{
    read('thread_history_1',db=>{
      const turn=db.prepare('SELECT turn_id,status,started_at AS startedAt,duration_ms AS duration FROM thread_turns WHERE thread_id=? ORDER BY started_at DESC,rollout_ordinal DESC LIMIT 1').get(id);
      if(!turn){errors.push('暂无已记录的回合');return}
      const {turn_id,...meta}=turn;turnId=turn_id;Object.assign(out,meta);
      // Only lengths and timestamps reach JS. Never export messages, prompts or tool output.
      const row=db.prepare("SELECT sum(length(json_extract(item_json,'$.text'))) AS chars, sum(completed_at_ms-started_at_ms) AS ms FROM thread_items WHERE thread_id=? AND turn_id=? AND item_type='agentMessage' AND completed_at_ms>started_at_ms AND json_valid(item_json)").get(id,turn_id);
      if(row.ms>0&&row.chars>0){out.chars=row.chars;out.charsPerSec=Math.round(row.chars*10000/row.ms)/10}
    });
  }catch(e){errors.push(message(e))}
  if(file){
    out.usage=usageFor(home,id,file,turnId,out.total);
    if(out.usage.sum?.total!=null)out.total=out.usage.sum.total;
  }
  if(errors.length)out.error=[...new Set(errors)].join(' · ');
  return out;
}
if(import.meta.main&&process.argv[2]==='--guard'){
  const a=activity();
  console.log(JSON.stringify(a));process.exitCode=a.running===0?0:a.running>0?2:3;
}
