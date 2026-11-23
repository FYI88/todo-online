/* Dumb ciphertext store — the server can never read the todo list.
   GET  /api/state?room=<32 hex>   -> { blob: string|null }
   POST /api/state { room, blob }  -> { ok: true }

   Backend A (default on Vercel): Vercel Blob, files under rooms/<room>/<ts>-<rand>.txt
   Backend B (local dev): Upstash / Vercel-KV REST API (mockable with dev-server.mjs)

   room = SHA-256(code) truncated to 128 bits; blob = AES-GCM ciphertext.
   Node runtime: @vercel/blob needs node:stream. */

// Leave headroom below Vercel's request limit for encrypted 90-day journals.
const MAX_BLOB = 3000000;

function kvCfg() {
  const url = (process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL || "").replace(/\/+$/, "");
  const token = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN || "";
  return url && token ? { url, token } : null;
}
function backend() {
  if (process.env.SUPABASE_URL && process.env.SUPABASE_SECRET_KEY) return "supabase";
  if (process.env.BLOB_READ_WRITE_TOKEN) return "blob";
  if (kvCfg()) return "kv";
  return null;
}

function send(res, status, obj) {
  res.statusCode = status;
  res.setHeader("content-type", "application/json; charset=utf-8");
  res.setHeader("cache-control", "no-store");
  res.setHeader("x-robots-tag", "noindex, nofollow");
  res.end(JSON.stringify(obj));
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let body = "";
    let size = 0;
    req.on("data", chunk => {
      size += chunk.length;
      if (size > MAX_BLOB + 2000) { reject(new Error("too-big")); req.destroy(); return; }
      body += chunk;
    });
    req.on("end", () => resolve(body));
    req.on("error", reject);
  });
}

const validRoom = room => typeof room === "string" && /^[a-f0-9]{32}$/.test(room);
const keyFor = room => "todo:" + room;

async function database(path, init = {}) {
  const key = process.env.SUPABASE_SECRET_KEY;
  const headers = { apikey: key, "content-type": "application/json", ...init.headers };
  if (!key.startsWith("sb_secret_")) headers.Authorization = "Bearer " + key;
  return fetch(process.env.SUPABASE_URL.replace(/\/+$/, "") + "/rest/v1/todo_rooms" + path, {
    ...init, headers, cache: "no-store", signal: AbortSignal.timeout(15000)
  });
}
async function databaseRead(room) {
  const r = await database("?room_id=eq." + room + "&select=encrypted_blob,revision");
  if (!r.ok) throw new Error("database-unavailable");
  const rows = await r.json();
  return rows.length ? { blob: rows[0].encrypted_blob, revision: rows[0].revision, backend: "supabase" }
    : { blob: null, revision: 0, backend: "supabase", recoveryRequired: !!process.env.BLOB_READ_WRITE_TOKEN };
}

/* ── Vercel Blob ── */
async function blobRead(room) {
  const { list } = await import("@vercel/blob");
  let cursor, newest = null;
  do {
    const page = await list({ prefix: "rooms/" + room + "/", limit: 1000, cursor });
    for (const blob of page.blobs || []) {
      if (!newest || new Date(blob.uploadedAt) > new Date(newest.uploadedAt)) newest = blob;
    }
    cursor = page.hasMore ? page.cursor : null;
  } while (cursor);
  if (!newest) return null;
  // Fetching a public Blob URL can return 403 when the store is blocked or
  // the URL is no longer public. Return a distinct error so the client does
  // not mislabel an existing room as a missing one.
  const r = await fetch(newest.url, { cache: "no-store" });
  if (!r.ok) {
    const error = new Error("store-" + r.status);
    error.code = "BLOB_READ_" + r.status;
    throw error;
  }
  return await r.text();
}
async function blobWrite(room, blob) {
  const { put } = await import("@vercel/blob");
  const name = "rooms/" + room + "/" + Date.now().toString(36) + "-" +
    Math.random().toString(36).slice(2, 8) + ".txt";
  await put(name, blob, {
    access: "public",
    addRandomSuffix: false,
    contentType: "text/plain; charset=utf-8"
  });
}

/* ── Upstash / Vercel KV ── */
async function kvFetch(cfg, path, init) {
  return fetch(cfg.url + path, {
    ...init,
    headers: { Authorization: "Bearer " + cfg.token, ...(init && init.headers) },
    cache: "no-store"
  });
}
async function kvRead(room) {
  const r = await kvFetch(kvCfg(), "/get/" + encodeURIComponent(keyFor(room)));
  if (!r.ok) throw new Error("store-" + r.status);
  const d = await r.json();
  return d && typeof d.result === "string" ? d.result : null;
}
async function kvWrite(room, blob) {
  const r = await kvFetch(kvCfg(), "/set/" + encodeURIComponent(keyFor(room)), {
    method: "POST",
    headers: { "content-type": "text/plain" },
    body: blob
  });
  if (!r.ok) throw new Error("store-" + r.status);
}

export default async function handler(req, res) {
  const kind = backend();
  if (!kind) return send(res, 503, { error: "no-store" });

  try {
    if (req.method === "GET" || req.method === "HEAD") {
      const room = new URL(req.url, "http://local").searchParams.get("room") || "";
      if (!validRoom(room)) return send(res, 400, { error: "bad-room" });
      if (kind === "supabase") return send(res, 200, await databaseRead(room));
      const blob = kind === "blob" ? await blobRead(room) : await kvRead(room);
      return send(res, 200, { blob });
    }

    if (req.method === "POST") {
      let body;
      try { body = JSON.parse(await readBody(req)); } catch (e) { return send(res, 400, { error: "bad-json" }); }

      const room = body && body.room;
      const blob = body && body.blob;
      if (!validRoom(room)) return send(res, 400, { error: "bad-room" });
      if (typeof blob !== "string" || blob.length < 8 || blob.length > MAX_BLOB) {
        return send(res, 400, { error: "bad-blob" });
      }

      if (kind === "supabase") {
        if (!Number.isSafeInteger(body.revision) || body.revision < 0) return send(res, 409, { error: "reload-required" });
        const revision = body.revision;
        const data = { encrypted_blob: blob, revision: revision + 1, updated_at: new Date().toISOString() };
        const r = revision === 0
          ? await database("", { method: "POST", headers: { Prefer: "return=representation" }, body: JSON.stringify({ room_id: room, ...data }) })
          : await database("?room_id=eq." + room + "&revision=eq." + revision, { method: "PATCH", headers: { Prefer: "return=representation" }, body: JSON.stringify(data) });
        if (r.status === 409) return send(res, 409, { error: "conflict" });
        if (!r.ok) throw new Error("database-unavailable");
        const rows = await r.json();
        if (!rows.length) return send(res, 409, { error: "conflict" });
        return send(res, 200, { ok: true, revision: rows[0].revision });
      }

      if (kind === "blob") await blobWrite(room, blob);
      else await kvWrite(room, blob);
      return send(res, 200, { ok: true });
    }

    if (req.method === "DELETE") {
      const room = new URL(req.url, "http://local").searchParams.get("room") || "";
      if (!validRoom(room)) return send(res, 400, { error: "bad-room" });
      if (kind === "supabase") {
        // Keep destructive legacy clients from deleting database rooms.
        return send(res, 409, { error: "database-delete-disabled" });
      }
      let n = 0;
      if (kind === "blob") {
        const { list, del } = await import("@vercel/blob");
        const { blobs } = await list({ prefix: "rooms/" + room + "/", limit: 1000 });
        if (blobs && blobs.length) { await del(blobs.map(b => b.url)); n = blobs.length; }
      } else {
        await kvFetch(kvCfg(), "/del/" + encodeURIComponent(keyFor(room)));
        n = 1;
      }
      return send(res, 200, { ok: true, deleted: n });
    }

    return send(res, 405, { error: "method" });
  } catch (e) {
    return send(res, 502, {
      error: e && e.code === "BLOB_READ_403" ? "storage-blocked" : "store-unreachable"
    });
  }
}
