
// https://help.openai.com/en/articles/20001753-skydive-holiday-promo
export const promoEnd=Date.parse('2027-01-02T18:00:00Z');
export const promoMinutes=60;
export function trial(data,now=Date.now()){
  if(now>=promoEnd)return {state:'unavailable'};
  const limit=data?.rate_limit,w=limit?.primary_window;
  if(w?.is_trial!==true || w.limit_window_seconds!==604800) return {state:'unavailable'};
  const used=w.used_percent, at=w.reset_at, left=w.reset_after_seconds;
  if(!Number.isFinite(used)||used<0||used>100) return {state:'invalid'};
  const fixed=w.will_reset===true && Number.isSafeInteger(at) && at*1000>now &&
    Number.isFinite(left)&&left>0&&left<604800&&Math.abs(at-now/1000-left)<120;
  const estimate=Math.round((100-used)*promoMinutes/100);
  return {state:'trial',estimate,promoEnd,used,checkedAt:now,blocked:limit.limit_reached===true||limit.allowed===false,
    reset:fixed&&at*1000<promoEnd?at:null,willReset:w.will_reset!==false&&!(fixed&&at*1000>=promoEnd)};
}

// Public edition deliberately excludes the direct authenticated Skydive promotion endpoint.
export async function queryTrial(){ return {state:'unavailable'}; }
