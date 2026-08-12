// NASA Explorer — full-stack Node.js server (no dependencies, no build step).
// The NASA API key is read from the environment ONLY. There is intentionally no
// default / DEMO_KEY fallback: if NASA_API_KEY is unset every /api/* route
// returns 503 with a clear message, and the client renders a setup screen.

const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");

const PORT = process.env.PORT || 3000;
const publicDir = path.join(__dirname, "public");

const NASA_KEY = process.env.NASA_API_KEY; // may be undefined — handled per request
const NASA = "https://api.nasa.gov";

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
};

function sendJson(res, data, status = 200) {
  const body = JSON.stringify(data);
  res.writeHead(status, { "content-type": "application/json" });
  res.end(body);
}

// Fetch from NASA and forward errors in a consistent shape.
async function nasaFetch(apiPath, params = {}) {
  const u = new URL(NASA + apiPath);
  u.searchParams.set("api_key", NASA_KEY);
  for (const [k, v] of Object.entries(params)) {
    if (v) u.searchParams.set(k, v);
  }
  const res = await fetch(u);
  if (!res.ok) {
    let detail = res.statusText;
    try {
      const b = await res.json();
      detail = b?.error?.message || b?.msg || detail;
    } catch {
      /* non-JSON error body */
    }
    throw new Error(`NASA API ${res.status}: ${detail}`);
  }
  return res.json();
}

const handlers = {
  // Astronomy Picture of the Day (optionally for a given date).
  "/api/apod": async (url) => {
    return nasaFetch("/planetary/apod", {
      date: url.searchParams.get("date") || "",
      thumbs: "true",
    });
  },

  // Near-Earth objects for a single day (defaults to today).
  "/api/neo": async (url) => {
    const date = url.searchParams.get("date") || "";
    const data = await nasaFetch("/neo/rest/v1/feed", {
      start_date: date,
      end_date: date,
    });
    const day = Object.keys(data.near_earth_objects || {})[0];
    const list = (data.near_earth_objects?.[day] || []).map((o) => {
      const approach = o.close_approach_data?.[0] || {};
      const dia = o.estimated_diameter?.meters || {};
      return {
        id: o.id,
        name: o.name.replace(/[()]/g, ""),
        hazardous: o.is_potentially_hazardous_asteroid,
        diameterMin: Math.round(dia.estimated_diameter_min || 0),
        diameterMax: Math.round(dia.estimated_diameter_max || 0),
        velocityKph: Math.round(
          Number(approach.relative_velocity?.kilometers_per_hour || 0),
        ),
        missKm: Math.round(Number(approach.miss_distance?.kilometers || 0)),
        missLunar: Number(approach.miss_distance?.lunar || 0),
        url: o.nasa_jpl_url,
      };
    });
    list.sort((a, b) => a.missKm - b.missKm);
    return { date: day, count: list.length, objects: list };
  },

  // Latest Mars rover photos (Curiosity by default).
  "/api/mars": async (url) => {
    const rover = (url.searchParams.get("rover") || "curiosity").toLowerCase();
    const data = await nasaFetch(
      `/mars-photos/api/v1/rovers/${rover}/latest_photos`,
    );
    const photos = (data.latest_photos || []).slice(0, 24).map((p) => ({
      id: p.id,
      img: p.img_src.replace(/^http:/, "https:"),
      camera: p.camera?.full_name || p.camera?.name,
      earthDate: p.earth_date,
      sol: p.sol,
      rover: p.rover?.name,
      status: p.rover?.status,
    }));
    return { rover, count: photos.length, photos };
  },
};

function serveStatic(req, res, pathname) {
  // Prevent path traversal, then resolve within publicDir.
  const safe = path
    .normalize(pathname)
    .replace(/^(\.\.[/\\])+/, "")
    .replace(/^\/+/, "");
  let filePath = path.join(publicDir, safe || "index.html");
  if (!filePath.startsWith(publicDir)) filePath = path.join(publicDir, "index.html");

  fs.readFile(filePath, (err, data) => {
    if (err) {
      // SPA fallback → index.html
      fs.readFile(path.join(publicDir, "index.html"), (e2, html) => {
        if (e2) {
          res.writeHead(500);
          res.end("Server misconfigured: public/index.html missing");
          return;
        }
        res.writeHead(200, { "content-type": MIME[".html"] });
        res.end(html);
      });
      return;
    }
    const ext = path.extname(filePath);
    res.writeHead(200, { "content-type": MIME[ext] || "application/octet-stream" });
    res.end(data);
  });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || "localhost"}`);
  const { pathname } = url;

  // Tells the client whether the server has a key, without leaking its value.
  if (pathname === "/api/status") {
    return sendJson(res, { hasKey: Boolean(NASA_KEY) });
  }

  if (pathname.startsWith("/api/")) {
    const handler = handlers[pathname];
    if (!handler) return sendJson(res, { error: "not_found" }, 404);

    // No key configured → 503 with a clear, actionable message. No fallback key.
    if (!NASA_KEY) {
      return sendJson(
        res,
        {
          error: "missing_key",
          message:
            "No NASA API key is configured. Set the NASA_API_KEY secret to use this app.",
        },
        503,
      );
    }

    try {
      const data = await handler(url);
      return sendJson(res, data);
    } catch (err) {
      return sendJson(res, { error: "upstream", message: String(err.message || err) }, 502);
    }
  }

  serveStatic(req, res, pathname);
});

server.listen(PORT, "0.0.0.0", () => {
  console.log(`NASA Explorer listening on http://0.0.0.0:${PORT}`);
});
