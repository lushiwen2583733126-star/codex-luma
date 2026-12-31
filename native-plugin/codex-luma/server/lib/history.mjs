import {DatabaseSync} from 'node:sqlite';
import {createHmac,randomBytes} from 'node:crypto';
import {openSync,readSync,closeSync,realpathSync,fstatSync} from 'node:fs';
import {join,basename,isAbsolute,relative} from 'node:path';
import {homedir} from 'node:os';
import {isThread} from './session.mjs';
import {breakdown} from './usage.mjs';

export function dayKey(ms,offset=0){
  const d=new Date(ms);
  d.setDate(d.getDate()+offset);
  return d.getFullYear()+'-'+String(d.getMonth()+1).padStart(2,'0')+'-'+String(d.getDate()).padStart(2,'0');
}
const fields=['input','cached','output','reasoning','total'];
const count=n=>Number.isSafeInteger(n)&&n>=0;
function safePath(home,row){
  const file=row.rollout_path?.replace(/^\\\\\?\\(?=[a-z]:\\)/i,'');
  if(!isThread(row.id)||!file||!isAbsolute(file)||!basename(file).toLowerCase().endsWith('-'+row.id.toLowerCase()+'.jsonl'))return;
  for(const folder of ['sessions','archived_sessions']){
    const root=join(home,folder),sub=relative(root,file);
    if(!sub||isAbsolute(sub)||sub.startsWith('..')||sub.includes(':'))continue;
    const actual=realpathSync.native(file),real=realpathSync.native(root);
    if(relative(realpathSync.native(home),real)===folder&&relative(real,actual)===sub)return actual;
  }
}
function index(home){
  const db=new DatabaseSync(join(home,'state_5.sqlite'),{readOnly:true,timeout:350});
  try{
    return db.prepare('SELECT id,rollout_path,tokens_used FROM threads ORDER BY updated_at DESC').all();
  }finally{db.close()}
}
function delta(sum,prev,last){
  const values=fields.map(k=>{
    const a=sum[k],b=prev?prev[k]:0;
    if(count(a)&&count(b)&&a>=b)return a-b;
    return last?.total===sum.total-(prev?.total||0)?last[k]??null:null;
  });
  return values;
}
function shape(row){
  if(!row?.total)return null;
  const {input,cached,output,reasoning,total,sessions}=row;
  return {...breakdown({input_tokens:input,cached_input_tokens:cached,output_tokens:output,
    reasoning_output_tokens:reasoning,total_tokens:total}),sessions};
}
const cols=fields.map(f=>'CASE WHEN count('+f+')=count(*) THEN sum('+f+') END AS '+f).join(',');
const merge=fields.map(f=>f+'='+f+'+excluded.'+f).join(',');
const chunkSize=512*1024;
export class History{
  // readOnly: open a ledger that another process keeps up to date (the tray edition). Nothing is
  // created or written; only the TEMP view is added, which lives in the connection's temp schema.
  constructor(file,home=process.env.CODEX_HOME||join(homedir(),'.codex'),{readOnly=false}={}){
    this.home=home;
    this.readOnly=!!readOnly;
    // Codex may run one plugin server per thread, so writers wait for each other a little longer.
    this.db=new DatabaseSync(file,this.readOnly?{readOnly:true,timeout:2500}:{timeout:2500});
    if(!this.readOnly)this.db.exec('CREATE TABLE IF NOT EXISTS meta(salt TEXT NOT NULL);'+
      'CREATE TABLE IF NOT EXISTS cursors(k TEXT PRIMARY KEY,pos INTEGER,high TEXT,bad INTEGER,skipping INTEGER,stamp TEXT);'+
      'CREATE TABLE IF NOT EXISTS days(k TEXT,day TEXT,input INTEGER,cached INTEGER,output INTEGER,reasoning INTEGER,total INTEGER,PRIMARY KEY(k,day));'+
      'CREATE TABLE IF NOT EXISTS indexed_totals(k TEXT PRIMARY KEY,total INTEGER);');
    this.db.exec("CREATE TEMP VIEW counted AS SELECT * FROM days UNION ALL SELECT t.k,'',NULL,NULL,NULL,NULL,t.total-coalesce(sum(d.total),0) "+
      'FROM indexed_totals t LEFT JOIN days d ON t.k=d.k GROUP BY t.k HAVING t.total>coalesce(sum(d.total),0);');
    let salt=null;
    try{salt=this.db.prepare('SELECT salt FROM meta LIMIT 1').get()?.salt??null}catch(e){if(!this.readOnly)throw e}
    // A reader without a stored salt matches no thread or project id; names fall back to ids.
    salt??=randomBytes(32).toString('hex');
    if(!this.readOnly)this.db.prepare('INSERT INTO meta SELECT ? WHERE NOT EXISTS(SELECT 1 FROM meta)').run(salt);
    this.hash=s=>createHmac('sha256',salt).update(s).digest('hex');
    if(!this.readOnly){
      this.cursor=this.db.prepare('SELECT * FROM cursors WHERE k=?');
      this.save=this.db.prepare('INSERT OR REPLACE INTO cursors VALUES(?,?,?,?,?,?)');
      this.add=this.db.prepare('INSERT INTO days VALUES(?,?,?,?,?,?,?) ON CONFLICT(k,day) DO UPDATE SET '+merge);
      this.indexed=this.db.prepare('INSERT INTO indexed_totals VALUES(?,?) ON CONFLICT(k) DO UPDATE SET total=excluded.total WHERE total<excluded.total');
    }
    this.versionQuery=this.db.prepare('PRAGMA data_version');
    this.changesQuery=this.db.prepare('SELECT total_changes() AS n');
    this.buf=Buffer.alloc(chunkSize);
  }
  close(){this.db.close()}
  writable(){if(this.readOnly)throw Error('ledger is open read-only')}
  // Changes when another connection commits. Own writes show up in changes() instead.
  dataVersion(){return this.versionQuery.get().data_version}
  changes(){return this.changesQuery.get().n}
  ingest(s,row,e){
    const p=e.payload,at=Date.parse(e.timestamp);
    if(!p||!Number.isFinite(at))return;
    let sum,last;
    if(e.type==='token_usage_record'){
      if(p.thread_id!==row.id)return;
      sum=breakdown(p.thread_token_usage);last=breakdown(p.usage);
    }else if(e.type==='event_msg'&&p.type==='token_count'){
      const info=p.info;
      sum=breakdown(info?.total_token_usage??info?.totalTokenUsage);
      last=breakdown(info?.last_token_usage??info?.lastTokenUsage);
    }
    if(!count(sum?.total)||sum.total<=(s.high?.total||0))return;
    const values=delta(sum,s.high,last);
    // A gap can include requests from earlier days. Only date the known final request.
    if(!count(last?.total)||last.total!==values[4]){
      if(count(last?.total)&&last.total>0&&last.total<values[4]){
        this.add.run(s.k,dayKey(at),...fields.map(k=>last[k]));
        this.add.run(s.k,'',...values.map((v,i)=>count(last[fields[i]])&&v>=last[fields[i]]&&v!=null?v-last[fields[i]]:null));
      }else this.add.run(s.k,'',...values);
    }else this.add.run(s.k,dayKey(at),...values);
    s.high=sum;
  }
  scan(row,budget){
    this.writable();
    const k=this.hash('thread:'+row.id),saved=this.cursor.get(k);
    const s={k,pos:saved?.pos||0,
      high:saved?.high?JSON.parse(saved.high):null,bad:saved?.bad||0};
    let fd,read=0,partial=!!saved?.skipping;
    try{
      const file=safePath(this.home,row);
      if(!file)return {read,missing:row.tokens_used>(s.high?.total||0)};
      fd=openSync(file,'r');
      const st=fstatSync(fd);
      if(!st.isFile())return {read,missing:true};
      const stamp=st.ino+'-'+st.birthtimeMs;
      if(st.size<s.pos||stamp!==saved?.stamp){s.pos=0;partial=false}
      const start=s.pos;
      while(s.pos<st.size&&read<budget){
        const n=readSync(fd,this.buf,0,Math.min(chunkSize,st.size-s.pos),s.pos);
        if(!n)break;
        read+=n;
        let i=0;
        while(i<n){
          const end=this.buf.indexOf(10,i);
          if(end<0||end>=n){
            if(n===chunkSize&&i===0){s.pos+=n;partial=true}
            break;
          }
          if(!partial&&end-i<65536){
            const head=this.buf.toString('utf8',i,Math.min(end,i+220));
            if(/^\s*\{[^{}]{0,150}?"type"\s*:\s*"(?:token_usage_record|event_msg"\s*,\s*"payload"\s*:\s*\{\s*"type"\s*:\s*"token_count)"/.test(head)){
              try{this.ingest(s,row,JSON.parse(this.buf.toString('utf8',i,end)))}
              catch(e){if(!(e instanceof SyntaxError))throw e;s.bad=1}
            }
          }
          partial=false;i=end+1;
        }
        s.pos+=i;
        if(n<chunkSize||!i&&!partial)break;
      }
      if(s.pos!==start||saved&&s.pos!==saved.pos)this.save.run(k,s.pos,JSON.stringify(s.high),s.bad,Number(partial),stamp);
      return {read,pending:s.pos<st.size,missing:!!s.bad||s.pos===st.size&&row.tokens_used>(s.high?.total||0)};
    }catch(e){
      if(!['ENOENT','EACCES','EPERM','EBUSY','ENOTDIR'].includes(e.code))throw e;
      return {read,missing:row.tokens_used>(s.high?.total||0)};
    }finally{if(fd!==undefined)closeSync(fd)}
  }
  update(now=Date.now()){
    this.writable();
    const rows=index(this.home);
    let budget=8*1024*1024,missing=0,pending=false;
    this.db.exec('BEGIN IMMEDIATE');
    try{
      for(const row of rows){
        if(budget<=0){pending=true;break}
        const r=this.scan(row,budget);
        budget-=r.read;
        if(r.missing){
          missing++;
          if(isThread(row.id)&&count(row.tokens_used)&&row.tokens_used>0)
            this.indexed.run(this.hash('thread:'+row.id),row.tokens_used);
        }
        if(r.pending)pending=true;
      }
      this.db.exec('COMMIT');
    }catch(e){this.db.exec('ROLLBACK');throw e}
    return {...this.summary(now),missing,pending};
  }
  summary(now){
    const today=dayKey(now),start=dayKey(now,-6);
    const q=this.db.prepare('SELECT '+cols+',count(distinct k) AS sessions FROM counted WHERE day BETWEEN ? AND ?');
    const all=shape(q.get('',today)),week=shape(q.get(start,today)),day=shape(q.get(today,today));
    const totals=new Map(this.db.prepare('SELECT day,sum(total) AS total FROM days WHERE day BETWEEN ? AND ? GROUP BY day').all(start,today).map(x=>[x.day,x.total]));
    const daily=Array.from({length:7},(_,i)=>{const date=dayKey(now,i-6);return {date,total:totals.get(date)??null}});
    const undated=this.db.prepare("SELECT sum(total) AS n FROM counted WHERE day=''").get().n;
    return {day,week,all,daily,undated};
  }
}
