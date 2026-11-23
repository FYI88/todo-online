import { test } from "node:test";
import assert from "node:assert/strict";
import { Readable } from "node:stream";
import handler from "../api/state.js";

test("Supabase revision writes reject stale clients and keep credentials server-side", async () => {
  const env = { ...process.env }, originalFetch = globalThis.fetch;
  process.env.SUPABASE_URL = "https://test.supabase.co";
  process.env.SUPABASE_SECRET_KEY = "sb_secret_test";
  let saved = null;
  globalThis.fetch = async (url, init) => {
    assert.equal(init.headers.apikey, "sb_secret_test");
    assert.equal(init.headers.Authorization, undefined);
    if (!init.method) return Response.json(saved ? [saved] : []);
    const data = JSON.parse(init.body);
    if (init.method === "POST") { if (saved) return new Response("", {status:409}); saved=data; }
    if (init.method === "PATCH") {
      if (!url.endsWith("revision=eq." + saved.revision)) return Response.json([]);
      saved = {...saved,...data};
    }
    return Response.json([saved]);
  };
  const room = "a".repeat(32);
  async function request(method, body) {
    const req = Readable.from(body ? [JSON.stringify(body)] : []);
    req.method=method; req.url="/api/state?room="+room;
    let code, result;
    await handler(req,{set statusCode(v){code=v;},setHeader(){},end(v){result=JSON.parse(v);}});
    return {code,...result};
  }
  try {
    assert.equal((await request("GET")).revision,0);
    assert.equal((await request("POST",{room,blob:"v1.aaaa.bbbb"})).code,409);
    assert.equal((await request("POST",{room,blob:"v1.aaaa.bbbb",revision:0})).revision,1);
    assert.equal((await request("POST",{room,blob:"v1.cccc.dddd",revision:0})).code,409);
    assert.equal((await request("POST",{room,blob:"v1.cccc.dddd",revision:1})).revision,2);
    assert.equal((await request("GET")).blob,"v1.cccc.dddd");
    assert.equal((await request("DELETE")).code,409);
  } finally {
    globalThis.fetch=originalFetch;
    for (const k of Object.keys(process.env)) if (!(k in env)) delete process.env[k];
    Object.assign(process.env,env);
  }
});
