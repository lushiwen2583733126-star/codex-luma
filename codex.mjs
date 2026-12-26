import {locate,connect,apply,restore} from './skin.mjs'
import fs from 'node:fs'
import path from 'node:path'
export const current=path.join(process.env.LOCALAPPDATA,'LumaSkin','current.json')
export const defaultTheme=()=>({name:'Luma · 暮色',bg:'data:image/png;base64,'+fs.readFileSync(new URL('default.png',import.meta.url)).toString('base64'),fg:'',x:29,y:0,shade:45,safe:37,blur:0,size:75,opacity:90,speed:100})
export async function change(mode){
 if(mode==='restore')disableSkin(); const theme=mode==='restore'?null:mode==='last'&&fs.existsSync(current)?JSON.parse(fs.readFileSync(current)):defaultTheme()
 for(const url of await locate()){
  const c=await connect(url)
  try{
   if(theme)console.log(await apply(c.run,theme))
   else if(!await c.run(restore))throw Error('恢复失败')
  }finally{c.close()}
 }
 if(mode!=='last')fs.rmSync(current,{force:true})
}
export const disabled=path.join(path.dirname(current),'disabled')
export function disableSkin(){
 fs.mkdirSync(path.dirname(current),{recursive:true})
 fs.writeFileSync(disabled,'off')
 fs.rmSync(current,{force:true})
}

