import { test } from "node:test";
import assert from "node:assert/strict";
import "../daily.js";
const D = globalThis.Daily;
const time = date => Date.parse(date + "T12:00:00Z");
function state() {
  return { day:"2026-11-20", timezone:"UTC", names:{ me:"Alex",them:"Sam" }, ledger:{},history:{},
    me:[{ id:"a",text:"open",done:false,rev:1,mode:"up",ms:50,since:time("2026-11-20"),subs:[{id:"x",text:"finished step",done:true},{id:"y",text:"pending step",done:false}] },{ id:"b",text:"done",done:true,rev:1 }],them:[] };
}
test("rollover freezes both lists, carries unfinished work once, and fills gaps", () => {
  const s = state(); D.rollover(s,time("2026-11-23"));
  assert.equal(s.day,"2026-11-23"); assert.equal(s.history["2026-11-20"].me.length,2);
  assert.deepEqual(Object.keys(s.history),["2026-11-20","2026-11-21","2026-11-22"]);
  assert.equal(s.me.length,1); assert.equal(s.me[0].subs.length,1);
  assert.equal(s.me[0].ms,0); assert.equal(s.me[0].since,null);
  assert.equal(s.me[0].carriedFrom.day,"2026-11-20");
  assert.equal(s.history["2026-11-20"].me[0].ms, 12*3600000+50);
  const before = JSON.stringify(s); assert.equal(D.rollover(s,time("2026-11-23")),false); assert.equal(JSON.stringify(s),before);
});
test("DST midnight freezes timers at the shared timezone boundary", () => {
  const s=state(); s.day="2026-11-01"; s.timezone="America/New_York";
  s.me[0].since=Date.parse("2026-11-01T04:00:00Z"); s.me[0].ms=0;
  D.rollover(s,Date.parse("2026-11-02T18:00:00Z"));
  assert.equal(s.history["2026-11-01"].me[0].ms,25*3600000);
});
test("points do not duplicate, deletion reverses credit on original day", () => {
  const s=state(); D.record(s,1); D.record(s,2); assert.equal(D.points(s).me,2);
  s.me[1].del=true; D.record(s,3); assert.equal(D.points(s).me,1);
  assert.equal(Object.values(s.ledger).find(e=>e.item==="b").delta,-1);
});
test("two offline rollovers carry identical IDs and merge without duplicates", () => {
  const a=state(),b=state(); D.rollover(a,time("2026-11-21")); D.rollover(b,time("2026-11-21")+1000);
  const merged=D.merge(a,b,(x,y)=>[...new Map([...x,...y].map(t=>[t.id,t])).values()]);
  assert.equal(merged.me.length,1); assert.equal(Object.keys(merged.history).length,1);
});
test("stale pre-midnight state does not resurrect completed yesterday tasks", () => {
  const a=state(),b=state(); D.rollover(a,time("2026-11-21"));
  const merged=D.merge(a,b,(x,y)=>[...new Map([...x,...y].map(t=>[t.id,t])).values()]);
  assert.equal(merged.me.length,1); assert.equal(merged.me[0].text,"open");
});
test("timezone midnight, Monday and clock rewind", () => {
  assert.equal(D.dayAt(Date.parse("2026-11-23T00:30Z"),"America/New_York"),"2026-11-22");
  assert.equal(D.monday("2026-11-22"),"2026-11-16");
  const s=state(); assert.equal(D.rollover(s,time("2026-11-19")),false);
});
test("pruned history stays pruned after syncing an old device", () => {
  const a=state(),b=state(); D.rollover(a,time("2026-11-21")); D.rollover(b,time("2026-11-21"));
  a.prunedBefore="2026-11-21"; a.history={};
  const result=D.merge(a,b,(x)=>x); assert.equal(Object.keys(result.history).length,0);
  assert.ok(Object.keys(result.ledger).length);
});
test("daily repeat is carried even after completion", () => {
  const s=state(); s.me[1].repeat="daily"; D.rollover(s,time("2026-11-21"));
  const repeated=s.me.find(t=>t.repeat==="daily"); assert.ok(repeated); assert.equal(repeated.done,false);
});
test("deleting a recurring task stops its future copies", () => {
  const s=state(); s.me[1].repeat="daily"; s.me[1].del=true;
  D.rollover(s,time("2026-11-21"));
  assert.equal(s.me.some(t=>t.repeat==="daily"),false);
});
test("stale yesterday recurrence cannot resurrect a task deleted before midnight",()=>{
  const a=state(); a.me[1].repeat="daily"; const b=JSON.parse(JSON.stringify(a));
  a.me[1].del=true; a.me[1].rev=20; D.rollover(a,time("2026-11-21"));
  const merge=(x,y)=>[...new Map([...x,...y].sort((a,b)=>a.rev-b.rev).map(t=>[t.id,t])).values()];
  const result=D.merge(a,b,merge);
  // A deleted template must remain a tombstone through the day transition.
  assert.equal(result.me.some(t=>t.origin==="b" && !t.del),false);
});
test("unstarred recurrence stays disabled when syncing yesterday's starred copy",()=>{
  const a=state(); a.me[1].repeat="daily"; const b=JSON.parse(JSON.stringify(a));
  D.rollover(a,time("2026-11-21"));
  a.repeatRules={b:{enabled:false,rev:30}}; delete a.me.find(t=>t.origin==="b").repeat;
  const result=D.merge(a,b,(x,y)=>[...new Map([...y,...x].map(t=>[t.id,t])).values()]);
  assert.equal(result.me.find(t=>t.origin==="b").repeat,undefined);
});
test("settings merge independently by revision and survive normalization",()=>{
  const a=state(),b=state();
  a.preferences={sound:{value:false,rev:20},defaultTimer:{value:"900",rev:5}};
  b.preferences={sound:{value:true,rev:10},doneBottom:{value:true,rev:30}};
  const result=D.normalize(D.merge(a,b,x=>x));
  assert.equal(result.preferences.sound.value,false);
  assert.equal(result.preferences.doneBottom.value,true);
  assert.equal(result.preferences.defaultTimer.value,"900");
});
test("archive preserves recurring completion and subtask results", () => {
  const s=state(); s.me[0].repeat="daily"; s.me[0].done=true;
  D.rollover(s,time("2026-11-21"));
  const old=s.history["2026-11-20"].me[0];
  assert.equal(old.done,true); assert.equal(old.subs[0].done,true);
  assert.equal(s.me[0].done,false); assert.equal(s.me[0].subs[0].done,false);
});
test("reversed points survive a stale ledger merge", () => {
  const a=state(); D.record(a,1); const b=JSON.parse(JSON.stringify(a));
  a.me[1].del=true; D.record(a,2);
  const merged=D.merge(a,b,x=>x); assert.equal(D.points(merged).me,1);
});
test("carryover never awards yesterday's finished subtask a second point", () => {
  const s=state(); D.rollover(s,time("2026-11-21"));
  D.record(s,time("2026-11-21")+1);
  assert.equal(D.points(s).me,2);
  assert.equal(D.points(s,"2026-11-21","2026-11-21").me,0);
  s.me[0].subs[0].done=true; s.me[0].done=true; D.record(s,time("2026-11-21")+2);
  assert.equal(D.points(s).me,4);
});
