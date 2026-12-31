// Read-only ledger access as used in tray mode, against a synthetic ledger.
import test from 'node:test';
import assert from 'node:assert/strict';
import {rmSync,mkdirSync,readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {Store} from '../codex-luma/server/lib/store.mjs';
import {buildFixture,THREAD_A,THREAD_B} from './fixture.mjs';

const fx=buildFixture();
test.after(()=>{try{rmSync(fx.root,{recursive:true,force:true})}catch{}});
const sha=()=>createHash('sha256').update(readFileSync(fx.ledger)).digest('hex');

test('a read-only store reads the ledger, keeps the salt and refuses every write',()=>{
  mkdirSync(fx.stats,{recursive:true});
  const writer=new Store(fx.ledger,fx.home);
  writer.refresh(Date.now());
  const written=writer.rows(0,Date.now()).length;
  writer.close();
  assert.equal(written,6);
  const before=sha();
  const reader=new Store(fx.ledger,fx.home,{readOnly:true});
  try{
    assert.equal(reader.rows(0,Date.now()).length,6);
    assert.equal(reader.summary(Date.now()).week.total,330000+4600,'TEMP view works on a read-only connection');
    assert.equal(reader.latestThread([THREAD_B,THREAD_A]),THREAD_A,'stored salt is used');
    reader.loadMeta();
    assert.ok([...reader.names.values()].includes('alpha'));
    assert.throws(()=>reader.update(Date.now()),/read-only/);
    assert.throws(()=>reader.refresh(Date.now()),/read-only/);
    assert.throws(()=>reader.sample(300,Date.now()-1000,Date.now()+60000,10),/read-only/);
    assert.equal(reader.put,undefined,'no insert statements are prepared');
  }finally{reader.close()}
  assert.equal(sha(),before);
});
