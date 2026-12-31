import test from 'node:test';
import assert from 'node:assert/strict';
import {rmSync,existsSync,readdirSync} from 'node:fs';
import {startServer} from './mcp-client.mjs';
import {buildFixture,THREAD_A} from './fixture.mjs';

const fx=buildFixture();
const srv=startServer({env:fx.env});
const call=(name,args={},meta)=>srv.request('tools/call',{name,arguments:args,...(meta?{_meta:meta}:{})});
test.after(()=>{srv.close();setTimeout(()=>{try{rmSync(fx.root,{recursive:true,force:true})}catch{}},500)});

test('initialize negotiates the protocol and advertises settings',async()=>{
  const r=await srv.request('initialize',{protocolVersion:'2025-06-18',capabilities:{},clientInfo:{name:'test',version:'1'}});
  assert.equal(r.protocolVersion,'2025-06-18');
  assert.equal(r.serverInfo.name,'codex-luma');
  assert.deepEqual(r.capabilities.experimental['openai/settings'],{readTool:'luma_settings_read',updateTool:'luma_settings_update'});
  srv.notify('notifications/initialized');
  const newer=await srv.request('initialize',{protocolVersion:'2099-01-01',capabilities:{},clientInfo:{name:'test',version:'1'}});
  assert.equal(newer.protocolVersion,'2025-11-25');
});

test('server/discover is unsupported so Codex falls back to initialize',async()=>{
  await assert.rejects(srv.request('server/discover',{}),e=>e.code===-32601);
});

test('tools declare entrypoints, visibility and schemas Codex accepts',async()=>{
  const {tools}=await srv.request('tools/list');
  const by=Object.fromEntries(tools.map(t=>[t.name,t]));
  assert.deepEqual(by.luma_dashboard._meta['openai/ui'].entrypoints,[{type:'global'}]);
  assert.deepEqual(by.luma_panel._meta['openai/ui'].entrypoints,[{type:'thread'}]);
  for(const n of ['luma_dashboard','luma_panel']){
    assert.match(by[n]._meta.ui.resourceUri,/^ui:\/\/codex-luma\//);
    assert.ok(!by[n].inputSchema.required,'entrypoint tools must accept {}');
    assert.equal(by[n].annotations.readOnlyHint,true);
  }
  for(const n of ['luma_snapshot','luma_requests','luma_settings_read','luma_settings_update'])assert.deepEqual(by[n]._meta.ui.visibility,['app']);
  assert.ok(by.luma_settings_read.outputSchema.required.includes('schema'));
  for(const t of tools)assert.equal(t.inputSchema.type,'object');
  assert.ok(!by.luma_quota._meta,'the text tool has no view');
});

test('UI resources are self-contained MCP App documents',async()=>{
  const {resources}=await srv.request('resources/list');
  assert.equal(resources.length,2);
  for(const r of resources){
    const {contents:[c]}=await srv.request('resources/read',{uri:r.uri});
    assert.equal(c.mimeType,'text/html;profile=mcp-app');
    assert.match(c.text,/^<!doctype html>/i);
    assert.ok(c.text.includes('ui/initialize'),'bridge is inlined');
    assert.doesNotMatch(c.text,/(src|href)=["']https?:/i,'no remote assets');
    assert.doesNotMatch(c.text,/\binnerHTML\b/,'views build DOM nodes only');
    assert.deepEqual(c._meta['openai/ui'].availableDisplayModes,['inline','fullscreen']);
  }
  await assert.rejects(srv.request('resources/read',{uri:'ui://codex-luma/nope'}),/Unknown resource/);
});

test('quota text reports both windows from the latest rollout reading',async()=>{
  const r=await call('luma_quota');
  const text=r.content[0].text;
  assert.match(text,/5 小时：剩余 80%（已用 20%）/);
  assert.match(text,/每周：剩余 70%（已用 30%）/);
  assert.match(text,/6 次请求/);
  assert.match(text,/不是订阅扣费/);
});

test('dashboard snapshot aggregates the fixture requests',async()=>{
  const r=await call('luma_snapshot',{view:'dashboard',range:'7d'});
  const s=r.structuredContent;
  assert.equal(s.v,1);
  assert.equal(s.mode,'plugin','no tray status.json: the plugin keeps the ledger itself');
  assert.equal(s.ledger,fx.ledger,'the shared ledger under LOCALAPPDATA\\LumaSkin\\stats');
  assert.ok(existsSync(fx.ledger));
  assert.ok(!('seed' in s));
  assert.equal(s.agg.totals.count,6);
  assert.equal(s.agg.totals.input,330000);
  assert.equal(s.agg.totals.cached,282000);
  assert.equal(s.quota.windows.length,2);
  assert.ok(s.quota.windows.every(w=>!w.stale),'fresh reading');
  assert.equal(s.agg.projects.length,2);
  assert.ok(s.agg.projects.some(p=>p.name==='alpha'),'folder names are shown');
  assert.equal(s.agg.heat.tokens.flat().reduce((a,b)=>a+b,0),s.agg.totals.total);
});

test('entrypoint result keeps the full data out of the model-visible text',async()=>{
  const r=await call('luma_dashboard');
  assert.ok(r.content[0].text.length<120);
  assert.equal(r._meta['codex-luma/snapshot'].v,1);
  assert.equal(r.structuredContent.kind,'luma-dashboard');
});

test('panel follows thread metadata from Codex, else the latest request',async()=>{
  const meta={'x-codex-turn-metadata':JSON.stringify({thread_id:THREAD_A,turn_id:'t9'})};
  const r=await call('luma_panel',{},meta);
  assert.equal(r.structuredContent.threadId,THREAD_A);
  const s=r._meta['codex-luma/snapshot'];
  assert.equal(s.session.id,THREAD_A);
  assert.equal(s.session.inferred,false);
  assert.equal(s.session.stats.usage.context.used,30000);
  const inferred=(await call('luma_snapshot',{view:'panel'})).structuredContent.session;
  assert.equal(inferred.id,THREAD_A,'thread of the latest request wins over updated_at');
  assert.equal(inferred.inferred,true);
});

test('requests are paged and flag the compaction',async()=>{
  const first=(await call('luma_requests',{range:'7d',limit:2})).structuredContent;
  assert.equal(first.total,6);
  assert.equal(first.rows.length,2);
  assert.ok(first.rows[0].at>=first.rows[1].at,'newest first');
  const flagged=(await call('luma_requests',{range:'7d',flag:'compact'})).structuredContent;
  assert.equal(flagged.total,1);
  assert.equal(flagged.rows[0].input,20000);
});

test('settings round-trip through labels and reject bad values',async()=>{
  const read=(await call('luma_settings_read')).structuredContent;
  assert.equal(read.values.currency,'美元 USD');
  assert.ok(read.schema.properties.currency.enum.includes('人民币 CNY'));
  const up=(await call('luma_settings_update',{set:{currency:'人民币 CNY',cnyRate:7.05,units:'intl'}})).structuredContent;
  assert.equal(up.settings.currency,'CNY');
  assert.equal(up.values.units,'K / M / B');
  const bad=await call('luma_settings_update',{set:{refresh:7}});
  assert.equal(bad.isError,true);
  const q=(await call('luma_quota')).content[0].text;
  assert.match(q,/¥/);
});

test('unknown tools are protocol errors and stdout stays clean',async()=>{
  await assert.rejects(call('nope'),e=>e.code===-32602);
  assert.equal(srv.junk.length,0);
});

test('the plugin data folder holds only settings and the log',()=>{
  const files=readdirSync(fx.data);
  assert.ok(files.includes('settings.json'));
  assert.deepEqual(files.filter(f=>!/^(settings\.json|server\.log(\.1)?)$/.test(f)),[]);
});
