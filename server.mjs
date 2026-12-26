import {defaultTheme,current,disableSkin,disabled} from './codex.mjs'
import {locate,connect,apply,restore,validate} from './skin.mjs'
import http from 'node:http'
import fs from 'node:fs'
import {randomUUID} from 'node:crypto'
import {spawn} from 'node:child_process'
import path from 'node:path'
const dir=path.join(process.env.LOCALAPPDATA,'LumaSkin','themes')
fs.mkdirSync(dir,{recursive:true})
const key=randomUUID()
let origin,busy=false
const server=http.createServer(async(req,res)=>{
 res.setHeader('Cache-Control','no-store')
 res.setHeader('Content-Security-Policy',"default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; media-src data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'")
 const send=value=>{res.setHeader('Content-Type','application/json');res.end(JSON.stringify(value))}
 if('http://'+req.headers.host!==origin)return res.writeHead(403).end()
 if(req.url==='/'&&req.method==='GET'){
  res.setHeader('Content-Type','text/html; charset=utf-8')
  return res.end(fs.readFileSync(new URL('studio.html',import.meta.url),'utf8').replace('API_TOKEN',key))
 }
 if(req.method!=='POST'||req.headers.origin!==origin||req.headers['x-luma']!==key)return res.writeHead(403).end()
 try{
  const chunks=[];let length=0
  for await(const buf of req){length+=buf.length;if(length>155e6)throw Error('文件过大');chunks.push(buf)}
  const t=JSON.parse(Buffer.concat(chunks).toString())
  if(req.url==='/default')return send(defaultTheme())
  if(req.url==='/list')return send(fs.readdirSync(dir).filter(f=>/^[a-f0-9-]{36}\.json$/.test(f)).map(f=>{
    const fd=fs.openSync(path.join(dir,f),'r'),b=Buffer.alloc(1024)
    try{fs.readSync(fd,b);return {id:f,name:JSON.parse(b.toString().match(/^\{"name":("(?:[^"\\]|\\.)*")/)[1])}}catch{return null}finally{fs.closeSync(fd)}
  }).filter(Boolean))
  if(req.url==='/save'){
   validate(t);fs.writeFileSync(path.join(dir,randomUUID()+'.json'),JSON.stringify({name:t.name,...t}),{flag:'wx'});return send('已加入收藏')
  }
  if(req.url==='/check')return send(validate(t))
  if(['/load','/delete'].includes(req.url)&&typeof t==='string'&&/^[a-f0-9-]{36}\.json$/.test(t)){
   const file=path.join(dir,t)
   if(req.url==='/load')return send(validate(JSON.parse(fs.readFileSync(file))))
   fs.unlinkSync(file);return send('已移除收藏')
  }
  if(req.url==='/status')return send('已连接 · '+(await locate()).length+' 个窗口')
  if(!['/apply','/restore'].includes(req.url))throw Error('操作不可用')
  if(req.url==='/apply')validate(t)
  if(busy)throw Error('请等待上次操作完成')
  busy=true
  try{
   if(req.url==='/restore')disableSkin(); const urls=await locate()
   for(const url of urls){
    const c=await connect(url)
    try{
     if(req.url==='/restore'){if(!await c.run(restore))throw Error('请刷新桌面窗口恢复')}
     else try{await apply(c.run,t)}catch(e){await c.run(restore);throw e}
    }finally{c.close()}
   }
   // CodexLuma.exe re-applies the saved theme to reloaded windows.
   if(req.url==='/apply'){fs.writeFileSync(current,JSON.stringify(t));fs.rmSync(disabled,{force:true})}
   else fs.rmSync(current,{force:true})
   send(req.url==='/apply'?'已应用到 '+urls.length+' 个窗口':'已恢复原生界面')
  }finally{busy=false}
 }catch(e){send({error:e.message.slice(0,180)})}
})
server.listen(0,'127.0.0.1',()=>{
 origin='http://127.0.0.1:'+server.address().port
 console.log('Luma  '+origin+'\n保持窗口开启以管理主题。按 Ctrl+C 关闭管理器。')
 if(!process.env.LUMA_TEST)spawn('rundll32.exe',['url.dll,FileProtocolHandler',origin],{windowsHide:true})
})

