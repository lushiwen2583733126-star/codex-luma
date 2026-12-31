import {join} from 'node:path';
import {readFileSync,writeFileSync,renameSync,existsSync} from 'node:fs';
import {dataDir,ensureDataDir} from './paths.mjs';

// Canonical values are stored. Codex renders enum strings as they are, so the schema exposes
// readable labels and maps them back on update.
const choices={
  currency:{USD:'美元 USD',CNY:'人民币 CNY'},
  units:{cn:'万 / 亿',intl:'K / M / B'},
  tier:{auto:'跟随 config.toml',standard:'标准价',fast:'Fast 价'},
  range:{cycle:'本轮周限额',today:'今天','7d':'近 7 天','30d':'近 30 天'}
};
export const defaults={currency:'USD',cnyRate:7.2,units:'cn',tier:'auto',range:'cycle',refresh:20,hero:true,projectNames:true};
// No decimal multipleOf: hosts that validate it with floating point would reject 7.2.
const numbers={cnyRate:{minimum:1,maximum:20},refresh:{minimum:10,maximum:300,multipleOf:5}};
const titles={
  currency:['显示币种','参考费用的显示币种。人民币按下方汇率换算。'],
  cnyRate:['人民币汇率','1 美元折合多少人民币。插件不联网获取汇率，请按需修改。'],
  units:['数字单位','中文单位显示 万 / 亿，国际单位显示 K / M / B。'],
  tier:['计价档位','跟随 config.toml 时，service_tier 为 fast 或 priority 按 Fast 价计算。'],
  range:['默认统计范围','打开总览时默认显示的范围。'],
  refresh:['面板刷新间隔（秒）','会话面板和总览打开时的自动刷新间隔。'],
  hero:['显示自定义横幅','在总览顶部显示Luma 托盘版壁纸横幅。'],
  projectNames:['显示项目文件夹名','关闭后只显示匿名项目编号。']
};
const file=()=>join(dataDir,'settings.json');

export function loadSettings(){
  let saved={};
  try{if(existsSync(file()))saved=JSON.parse(readFileSync(file(),'utf8'))}catch{saved={}}
  const out={...defaults};
  for(const [k,v] of Object.entries(saved))if(k in defaults&&accept(k,v))out[k]=v;
  return out;
}
function accept(k,v){
  if(choices[k])return Object.hasOwn(choices[k],v);
  if(numbers[k]){
    const r=numbers[k];
    return typeof v==='number'&&Number.isFinite(v)&&v>=r.minimum&&v<=r.maximum&&(k!=='refresh'||Number.isInteger(v));
  }
  return typeof v==='boolean';
}
// Accepts either the canonical value or its label.
function parse(k,v){
  if(choices[k]){
    if(Object.hasOwn(choices[k],v))return v;
    const hit=Object.entries(choices[k]).find(([,label])=>label===v);
    if(hit)return hit[0];
    throw Error('不支持的取值：'+k);
  }
  if(numbers[k]){
    const n=typeof v==='string'?Number(v):v;
    if(!accept(k,k==='cnyRate'?Math.round(n*100)/100:n))throw Error('数值超出范围：'+k);
    return k==='cnyRate'?Math.round(n*100)/100:n;
  }
  if(typeof v!=='boolean')throw Error('需要开关值：'+k);
  return v;
}
export function updateSettings(set){
  if(!set||typeof set!=='object'||Array.isArray(set))throw Error('缺少 set');
  const next=loadSettings();
  for(const [k,v] of Object.entries(set)){
    if(!(k in defaults))throw Error('未知设置：'+k);
    next[k]=parse(k,v);
  }
  ensureDataDir();
  writeFileSync(file()+'.tmp',JSON.stringify(next,null,2));
  renameSync(file()+'.tmp',file());
  return next;
}
// Values as Codex's native settings page shows them.
export function displayValues(s=loadSettings()){
  const out={};
  for(const k of Object.keys(defaults))out[k]=choices[k]?choices[k][s[k]]:s[k];
  return out;
}
export function settingsSchema(){
  const properties={};
  for(const k of Object.keys(defaults)){
    const [title,description]=titles[k];
    if(choices[k])properties[k]={type:'string',title,description,enum:Object.values(choices[k])};
    else if(numbers[k])properties[k]={type:k==='refresh'?'integer':'number',title,description,...numbers[k]};
    else properties[k]={type:'boolean',title,description};
  }
  return {type:'object',properties,required:Object.keys(defaults)};
}
export function settingsLayout(){
  return [
    {kind:'group',title:'显示',items:['currency','cnyRate','units','hero'].map(property=>({kind:'property',property}))},
    {kind:'group',title:'统计',items:[...['range','tier','projectNames','refresh'].map(property=>({kind:'property',property})),
      {kind:'tool',tool:'luma_dashboard',description:'打开Luma用量总览'}]}
  ];
}
export const labels=choices;
