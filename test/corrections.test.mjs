import { test } from "node:test";
import assert from "node:assert/strict";
import "../daily.js";
const D=globalThis.Daily;
const now=Date.parse("2026-11-23T14:00:00Z");
const make=()=>({day:"2026-11-23",timezone:"UTC",names:{me:"Alex",them:"Sam"},history:{},ledger:{},me:[{id:"a",text:"done",done:true},{id:"b",text:"pending",done:false}],them:[]});
test("end now freezes current date and starts tomorrow only once",()=>{
  const s=make(); D.correctDay(s,"end",now);
  assert.equal(s.day,"2026-11-24"); assert.equal(s.history["2026-11-23"].me.length,2);
  assert.equal(s.me.length,1); assert.equal(D.rollover(s,now),false);
  assert.equal(s.corrections.length,1);
});
test("yesterday correction preserves completions and moves point credit",()=>{
  const s=make(); D.correctDay(s,"yesterday",now);
  assert.equal(s.day,"2026-11-23"); assert.equal(s.history["2026-11-22"].me[0].done,true);
  assert.equal(D.points(s,"2026-11-22","2026-11-22").me,1);
  assert.equal(D.points(s,"2026-11-23","2026-11-23").me,0);
  assert.equal(s.me.length,1);
});
test("existing yesterday snapshot is never overwritten",()=>{
  const s=make(); s.history["2026-11-22"]={me:[],them:[]}; const before=JSON.stringify(s);
  assert.throws(()=>D.correctDay(s,"yesterday",now),/already has a snapshot/);
  assert.equal(JSON.stringify(s),before);
});
test("correction log survives normalization and sync",()=>{
  const s=make(); D.correctDay(s,"end",now);
  const merged=D.merge(s,s,(a)=>a); assert.equal(merged.corrections.length,1);
});
test("old device cannot resurrect originals after yesterday correction",()=>{
  const s=make(),old=make(); D.correctDay(s,"yesterday",now);
  const merged=D.merge(s,old,(a,b)=>[...new Map([...a,...b].map(t=>[t.id,t])).values()]);
  assert.equal(merged.me.length,1); assert.ok(merged.me[0].id.startsWith("carry:"));
  assert.equal(D.points(merged).me,1);
});
