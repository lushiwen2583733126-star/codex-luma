import fs from 'node:fs'
import {randomUUID} from 'node:crypto'
import {execFileSync} from 'node:child_process'
const read=file=>fs.readFileSync(new URL('core/'+file,import.meta.url),'utf8')
const renderer=read('renderer-inject.js'), style=read('dream-skin.css')
export async function locate(){
 const ps=String.raw`
 $pkg=Get-AppxPackage -Name OpenAI.Codex
 if(!$pkg -or $pkg.SignatureKind -ne 'Store'){exit 1}
 $exe=Join-Path $pkg.InstallLocation 'app\ChatGPT.exe'
 $ids=@(Get-CimInstance Win32_Process -Filter "Name='ChatGPT.exe'" | Where-Object {$_.ExecutablePath -eq $exe -and $_.CommandLine -match '--remote-debugging-port=\d+'} | Select-Object -ExpandProperty ProcessId)
 Get-NetTCPConnection -State Listen -LocalAddress '127.0.0.1' -ErrorAction SilentlyContinue | Where-Object {$_.OwningProcess -in $ids} | Select-Object -ExpandProperty LocalPort`
 const ports=execFileSync('powershell.exe',['-NoProfile','-Command',ps],{windowsHide:true,timeout:15000}).toString().trim().split(/\s+/)
 for(const port of ports.filter(p=>/^\d+$/.test(p))){
  try{
   let pages=await (await fetch('http://127.0.0.1:'+port+'/json/list',{redirect:'error',signal:AbortSignal.timeout(1800)})).json()
   const matches=pages.filter(p=>p.type==='page'&&/^[A-F0-9]+$/i.test(p.id)&&/^app:\/\/(-|codex)\/(index\.html)?([?#]|$)/.test(p.url)&&!decodeURIComponent(p.url).includes('avatar-overlay'))
   if(matches.length)return matches.map(p=>'ws://127.0.0.1:'+port+'/devtools/page/'+p.id)
  }catch{}
 }
 throw Error('找不到可连接的桌面窗口，请确认 ChatGPT 已打开并启用本机调试。')
}
export function validate(t){
 if(!t||Object.keys(t).some(k=>!['name','bg','fg','x','y','size','shade','blur','safe','opacity','speed'].includes(k)))throw Error('不支持的主题字段')
 if(typeof t.name!=='string'||!t.name.trim()||t.name.length>40)throw Error('请输入 1 至 40 字的名称')
 for(let [k,max] of Object.entries({x:100,y:100,size:100,shade:100,blur:20,safe:100,opacity:100,speed:200}))
 if(!Number.isInteger(t[k])||t[k]<(k==='speed'?25:0)||t[k]>max)throw Error('参数超出范围 '+k)
 for(const k of ['bg','fg']){
  if(k==='fg'&&t[k]==='')continue
  if(typeof t[k]!=='string')throw Error('媒体缺失')
  const [head,data,extra]=t[k].split(',')
  if(extra!==undefined||!data||!/^data:(image\/(png|jpeg|webp)|video\/(mp4|webm));base64$/.test(head)||!/^[-A-Za-z0-9+/]+={0,2}$/.test(data)||data.includes('-'))throw Error('只接受本地图片或视频')
  const video=head.startsWith('data:video')
  if(video&&k==='fg'||data.length>(video?96:12)*1398102)throw Error('图片限 12 MB，视频限 96 MB，前景只支持图片')
  const b=Buffer.from(data.slice(0,32),'base64')
  const sig=head.includes('png')?'89504e470d0a1a0a':head.includes('jpeg')?'ffd8ff':head.includes('webp')?'57454250':head.includes('mp4')?'66747970':'1a45dfa3'
  if(!b.toString('hex').startsWith(sig, sig==='57454250'?16:sig==='66747970'?8:0))throw Error('媒体格式不符')
 }
 return t
}
export async function connect(url){
 const ws=new WebSocket(url)
 await new Promise((ok,no)=>{let timer=setTimeout(()=>{ws.close();no(Error('连接超时'))},5000);ws.onopen=()=>{clearTimeout(timer);ok()};ws.onerror=()=>{clearTimeout(timer);no(Error('窗口连接失败'))}})
 let id=0
 const run=expression=>new Promise((ok,no)=>{
  const timer=setTimeout(()=>no(Error('窗口响应超时')),15000)
  ws.onmessage=e=>{
   const m=JSON.parse(e.data)
   if(m.id!==id)return
   clearTimeout(timer)
   if(m.error||m.result.exceptionDetails)no(Error(m.error?.message||m.result.exceptionDetails.exception?.description||'渲染失败'))
   else ok(m.result.result.value)
  }
  ws.send(JSON.stringify({method:'Runtime.evaluate',id:++id,params:{expression,returnByValue:true,awaitPromise:true}}))
 })
 return {run,close:()=>ws.close()}
}
const state='globalThis.__CODEX_DREAM_SKIN_STATE__'
export const restore=`(()=>{document.getElementById('luma-figure')?.remove();${state}?.cleanup?.();return !document.documentElement.hasAttribute('data-dream-skin')})()`
export async function apply(run,t){
 validate(t)
 const rev=randomUUID(),video=t.bg.startsWith('data:video'),data=t.bg.split(',')[1]
 const media=video?{type:'video',mime:t.bg.split(';')[0].slice(5),size:Buffer.byteLength(data,'base64'),playbackRate:t.speed/100}:undefined
 const config={id:'luma',name:t.name,appearance:'auto',ui:'wallpaper-only',userTransparency:100-t.shade,media,wallpaperFraming:{mode:'cover',zoom:1,x:t.x/100,y:t.y/100}}
 const isDragon=t.name==='龙娘 · 回眸'&&!video
 const css=style+`
 html[data-dream-skin="active"][data-dream-ui="wallpaper-only"] body #root{
 background:linear-gradient(90deg,transparent 10%,rgb(from var(--color-surface,#181922) r g b / ${t.safe/100}) 44%,rgb(from var(--color-surface,#181922) r g b / ${t.safe/100}) 64%,transparent 96%),rgb(from var(--color-surface,#181922) r g b / ${t.shade/100}) !important;
 backdrop-filter:blur(${t.blur}px)!important}
 ${isDragon?`html[data-dream-skin="active"] body::before{content:"";position:fixed;inset:0;z-index:-1;pointer-events:none;background:var(--dream-skin-art) right top/cover no-repeat;mask-image:linear-gradient(90deg,transparent 70%,black 82%)}
@media(max-aspect-ratio: 3/2){html[data-dream-skin="active"][data-dream-ui="wallpaper-only"] body #root{background-image:linear-gradient(90deg,transparent 19%,rgb(from var(--color-surface,#fff) r g b / ${t.safe/100}) 36%,rgb(from var(--color-surface,#fff) r g b / ${t.safe/100}) 79%,transparent 99%)!important}}
html[data-dream-skin="active"][data-dream-shell="dark"] body #root{background-color:rgba(22,19,35,.83)!important}`:""}
 html[data-dream-skin="active"][data-dream-ui="wallpaper-only"] body #root [class*="ComposerLayoutBody"]{background:rgb(from var(--color-surface,#fff) r g b / .91)!important;box-shadow:0 0 0 1px #9678cd38,0 5px 22px #43306713!important}
 #codex-dream-skin-media{z-index:-2!important}
 #luma-figure{position:fixed;bottom:0;right:0;width:auto;height:${t.size}vh;max-width:70vw;object-fit:contain;object-position:right bottom;pointer-events:none;opacity:${t.opacity/100};z-index:-1}`
 const vars={VERSION:'Luma 1',STYLE_REVISION:rev,PAYLOAD_REVISION:rev,CSS:css,ART:video?null:t.bg,THEME:config}
 const code=renderer.replace(/__DREAM_SKIN_(\w+)_JSON__/g,(_,k)=>JSON.stringify(vars[k]))
 const result=await run(code)
 if(!result?.installed)throw Error('此窗口不支持换肤')
 await run(`document.getElementById('luma-figure')?.remove()`)
 if(t.fg)await run(`(()=>{const img=new Image();img.id='luma-figure';img.alt='';img.src=${JSON.stringify(t.fg)};document.body.prepend(img);return true})()`)
 if(video){
  const send=async cmd=>{if(!await run(state+'.'+cmd))throw Error('视频传输失败')}
  await send('beginMedia('+JSON.stringify(media)+')')
  for(let i=0;i<data.length;i+=524288)await send('appendMedia('+JSON.stringify(data.slice(i,i+524288))+')')
  await send('commitMedia()')
  if(!await run(`new Promise(resolve=>{const v=document.querySelector('#codex-dream-skin-media');if(!v||v.error)return resolve(false);if(v.readyState>=1)return resolve(true);v.addEventListener('loadedmetadata',()=>resolve(true),{once:true});v.addEventListener('error',()=>resolve(false),{once:true});setTimeout(()=>resolve(false),8000)})`))throw Error('视频无法解码，请换用 WebM 或 H.264 MP4')
 }
 return result.shell
}


