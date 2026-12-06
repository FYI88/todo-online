/* Local dev server: serves index.html + /api/state, backed by an in-memory
   mock of Upstash's REST API. Run: `npm run dev` → http://localhost:8787
   This is NOT for production: data lives in RAM and dies with the process. */
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const store = new Map();
const MOCK_PORT = Number(process.env.MOCK_PORT) || 8788;
const APP_PORT = Number(process.env.PORT) || 8787;

const readBody = req => new Promise(resolve => {
  let b = "";
  req.on("data", c => { b += c; });
  req.on("end", () => resolve(b));
});

const mock = http.createServer(async (req, res) => {
  const u = new URL(req.url, "http://local");
  const key = decodeURIComponent(u.pathname.replace(/^\/(get|set|del)\//, ""));
  res.setHeader("content-type", "application/json");
  if (u.pathname.startsWith("/get/")) {
    res.end(JSON.stringify({ result: store.has(key) ? store.get(key) : null }));
  } else if (u.pathname.startsWith("/set/")) {
    store.set(key, await readBody(req));
    res.end(JSON.stringify({ result: "OK" }));
  } else if (u.pathname.startsWith("/del/")) {
    store.delete(key);
    res.end(JSON.stringify({ result: 1 }));
  } else {
    res.statusCode = 404;
    res.end(JSON.stringify({ error: "nope" }));
  }
});
await new Promise(r => mock.listen(MOCK_PORT, "127.0.0.1", r));

process.env.KV_REST_API_URL = "http://127.0.0.1:" + MOCK_PORT;
process.env.KV_REST_API_TOKEN = "dev-token";

const { default: handler } = await import("./api/state.js");

const app = http.createServer(async (req, res) => {
  try {
    if (req.url.startsWith("/api/state")) {
      await handler(req, res);
      return;
    }

    const rel = req.url === "/" ? "index.html" : req.url.split("?")[0].replace(/^\/+/, "");
    const full = path.resolve(__dirname, rel);
    const inside = path.relative(__dirname, full);
    const publicAsset = ["index.html", "daily.js", "robots.txt"].includes(inside) ||
      (inside.startsWith("PICS" + path.sep) && [".png", ".jpg", ".jpeg", ".svg", ".webp", ".ico", ".woff2"].includes(path.extname(inside).toLowerCase()));
    if (!publicAsset || inside.startsWith("..") || !fs.existsSync(full) || fs.statSync(full).isDirectory()) {
      res.statusCode = 404;
      res.end("404");
      return;
    }
    const ext = path.extname(full);
    res.setHeader("content-type",
      ext === ".html" ? "text/html; charset=utf-8" :
      ext === ".json" ? "application/json; charset=utf-8" :
      ext === ".js" ? "text/javascript; charset=utf-8" :
      ext === ".png" ? "image/png" :
      ext === ".woff2" ? "font/woff2" :
      "text/plain; charset=utf-8");
    fs.createReadStream(full).pipe(res);
  } catch (e) {
    res.statusCode = 500;
    res.end("dev server error: " + e.message);
  }
});
app.listen(APP_PORT, () => console.log("dev → http://localhost:" + APP_PORT));
