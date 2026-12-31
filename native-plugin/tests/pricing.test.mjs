import test from 'node:test';
import assert from 'node:assert/strict';
import {requestCost} from '../codex-luma/server/lib/pricing.mjs';
const close=(a,b)=>assert.ok(Math.abs(a-b)<1e-9,`${a} != ${b}`);

test('short context uses short rates, cached input included in input',()=>{
  // 100k input of which 90k cached, 2k output on gpt-6.3-astra: 10k*$8 + 90k*$0.4 + 2k*$40.
  close(requestCost({model:'gpt-6.3-astra',input:100000,cached:90000,output:2000}),(10000*8+90000*0.4+2000*40)/1e6);
});

test('long requests keep short rates unless API long-context billing is asked for',()=>{
  const req={model:'gpt-6.3-astra',input:300000,cached:290000,output:1000};
  close(requestCost(req),(10000*8+290000*0.4+1000*40)/1e6);
  close(requestCost(req,'standard',{long:true}),(10000*16+290000*0.8+1000*60)/1e6);
});

test('fast mode, dated snapshots and unknown models',()=>{
  close(requestCost({model:'gpt-6.3-astra',input:100000,cached:0,output:0},'fast'),1.6);
  close(requestCost({model:'gpt-6.3-astra-2026-12-01',input:100000,cached:0,output:0}),0.8);
  assert.equal(requestCost({model:'未知',input:1,cached:0,output:1}),null);
  assert.equal(requestCost({model:'gpt-6.3-astra',input:10,cached:20,output:1}),null);
});
