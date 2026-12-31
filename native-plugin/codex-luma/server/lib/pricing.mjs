import {readFileSync} from 'node:fs';
import {join} from 'node:path';
// OpenAI API list prices in USD per 1M tokens, checked 2026-12-26 at
// https://developers.openai.com/api/docs/pricing . A reference for what local usage would cost
// on the API. A ChatGPT plan is not billed this way.
//
// Each model: [short, long], each [input, cached input, output, 30 min cache write]. Long rates
// apply to the whole request above 272,000 input tokens, cached included.
const LONG=272000;
const standard={
  'gpt-6.3-astra':[[8,0.4,40,10],[16,0.8,60,20]],
  'gpt-6.2-astra':[[8,0.4,40,10],[16,0.8,60,20]],
  'gpt-6-astra':[[10,1,50,12.5],[20,2,75,25]],
  'gpt-6.2-sol':[[2,0.1,10,2.5],[4,0.2,15,5]],
  'gpt-6.1-sol':[[2,0.1,10,2.5],[4,0.2,15,5]],
  'gpt-6-sol':[[2,0.2,10,2.5],[4,0.4,15,5]],
  'gpt-6.1-terra':[[1,0.05,5,1.25],[2,0.1,7.5,2.5]],
  'gpt-6-luna':[[0.1,0.01,0.5,0.125],[0.2,0.02,0.75,0.25]],
  'gpt-5.6-sol':[[5,0.5,30,6.25],[10,1,45,12.5]],
  'gpt-5.6-terra':[[2,0.2,12,2.5],[4,0.4,18,5]],
  'gpt-5.6-luna':[[0.2,0.02,1.2,0.25],[0.4,0.04,1.8,0.5]],
  'gpt-5.5':[[5,0.5,30,null],[10,1,45,null]],
  'gpt-5.4':[[2.5,0.25,15,null],[5,0.5,22.5,null]],
  'gpt-5.4-mini':[[0.75,0.075,4.5,null]],
  'gpt-5.3-codex':[[1.75,0.175,14,null]],
  'gpt-5.2':[[1.75,0.175,14,null]],
  'gpt-5.1':[[1.25,0.125,10,null]]
};
// Fast mode (formerly priority processing).
const fast={
  'gpt-6.3-astra':[[16,0.8,80,20],[32,1.6,120,40]],
  'gpt-6.2-astra':[[16,0.8,80,20],[32,1.6,120,40]],
  'gpt-6-astra':[[20,2,100,25],[40,4,150,50]],
  'gpt-6.2-sol':[[4,0.2,20,5],[8,0.4,30,10]],
  'gpt-6.1-sol':[[4,0.2,20,5],[8,0.4,30,10]],
  'gpt-6-sol':[[4,0.4,20,5],[8,0.8,30,10]],
  'gpt-6.1-terra':[[2,0.1,10,2.5],[4,0.2,15,5]],
  'gpt-6-luna':[[0.2,0.02,1,0.25],[0.4,0.04,1.5,0.5]],
  'gpt-5.6-sol':[[10,1,60,12.5],[20,2,90,25]],
  'gpt-5.6-terra':[[4,0.4,24,5],[8,0.8,36,10]],
  'gpt-5.6-luna':[[0.4,0.04,2.4,0.5],[0.8,0.08,3.6,1]],
  'gpt-5.5':[[12.5,1.25,75,null]],
  'gpt-5.4':[[5,0.5,30,null]],
  'gpt-5.4-mini':[[1.5,0.15,9,null]],
  'gpt-5.3-codex':[[3.5,0.35,28,null]],
  'gpt-5.2':[[3.5,0.35,28,null]],
  'gpt-5.1':[[2.5,0.25,20,null]]
};
export const pricingSource='OpenAI API 价格 · 2026-12-26 核对';
function rates(model,tier){
  const table=tier==='fast'?fast:standard;
  const m=String(model||'').toLowerCase();
  // Dated snapshots such as gpt-6.3-astra-2026-12-01 share the alias price.
  return table[m]??table[m.replace(/-\d{4}-\d{2}-\d{2}$/,'')]??null;
}
// Codex counts cached tokens inside input and reasoning inside output. Cache writes have not
// appeared in local records; if they do, they are assumed to be part of input as well.
// Returns null when the model has no listed price or the request lacks a needed field.
// Subscription usage has no long-context surcharge, so short rates are the default. Long
// requests still cost more because they carry more tokens. Pass long=true for real API billing.
export function requestCost({model,input,cached,output,cacheWrite=0},tier='standard',{long=false}={}){
  const r=rates(model,tier);
  const ok=n=>Number.isFinite(n)&&n>=0;
  if(!r||!ok(input)||!ok(cached)||!ok(output)||cached>input)return null;
  const [rin,rcache,rout,rwrite]=long&&input>LONG&&r[1]?r[1]:r[0];
  const write=ok(cacheWrite)&&rwrite!=null?Math.min(cacheWrite,input-cached):0;
  return ((input-cached-write)*rin+cached*rcache+write*(rwrite??rin)+output*rout)/1e6;
}
// Local records do not store the tier per request, so the configured default is used.
export function configuredTier(home){
  try{
    const text=readFileSync(join(home,'config.toml'),'utf8');
    const top=text.split(/^\s*\[/m)[0];
    const v=/^\s*service_tier\s*=\s*"([\w-]+)"/m.exec(top)?.[1];
    return v==='fast'||v==='priority'?'fast':'standard';
  }catch{return 'standard'}
}

export function comparePrices(totals,tier){
  return Object.keys(tier==='fast'?fast:standard).map(model=>{
    const [input,cached,output]=rates(model,tier)[0];
    return {model,input,cached,output,cost:totals?requestCost({...totals,model},tier):null};
  });
}
