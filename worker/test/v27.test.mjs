import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { webcrypto } from "node:crypto";
if (!globalThis.crypto) globalThis.crypto = webcrypto;
import worker from "../worker.js";

const BASE = "https://rokanime-worker.example";

function installFetch(handler) {
  const original = globalThis.fetch;
  globalThis.fetch = async (input, init) => handler(typeof input === "string" ? input : input.url, init || {});
  return () => { globalThis.fetch = original; };
}

function json(obj, status = 200) {
  return new Response(JSON.stringify(obj), { status, headers: { "Content-Type": "application/json" } });
}

function mockAwPixeldrain() {
  return installFetch(async (url) => {
    if (url.includes("episodes_summery/summery")) {
      return json({
        fields: {
          episodes: { arrayValue: { values: [{ mapValue: { fields: { doc_id: { stringValue: "001" } } } }] } },
        },
      });
    }
    if (url.includes("servers2/all_servers")) {
      return json({
        fields: {
          servers: {
            arrayValue: {
              values: [
                {
                  mapValue: {
                    fields: {
                      name: { stringValue: "PD" },
                      quality: { stringValue: "1080p" },
                      link: { stringValue: "https://pixeldrain.com/u/x9EUj5v7" },
                      visible: { booleanValue: true },
                    },
                  },
                },
              ],
            },
          },
        },
      });
    }
    if (url.includes("pixeldrain.com/api/file/x9EUj5v7")) {
      return new Response("forbidden", { status: 403 });
    }
    return json({});
  });
}

test("browser download=1 on Pixeldrain redirects to /u/<id> to avoid hotlink_detected", async () => {
  const restore = mockAwPixeldrain();
  try {
    const res1 = await worker.fetch(
      new Request(BASE + "/api/watch?animeId=aw:TestMovie&episode=movie&quality=fhd&download=1", {
        headers: { "Sec-Fetch-Site": "same-origin", Accept: "text/html,application/xhtml+xml" },
      }),
      {},
      {}
    );
    assert.equal(res1.status, 302);
    assert.equal(res1.headers.get("Location"), "https://pixeldrain.com/u/x9EUj5v7");
    assert.equal(res1.headers.get("Referrer-Policy"), "no-referrer");

    const res2 = await worker.fetch(
      new Request(BASE + "/api/watch?animeId=aw:TestMovie&episode=movie&quality=fhd&download=1", {
        headers: { Accept: "text/html" },
      }),
      {},
      {}
    );
    assert.equal(res2.status, 302);
    assert.equal(res2.headers.get("Location"), "https://pixeldrain.com/u/x9EUj5v7");
  } finally {
    restore();
  }
});

test("non-browser download=1 on Pixeldrain still redirects to /api/file/<id>?download", async () => {
  const restore = mockAwPixeldrain();
  try {
    const res = await worker.fetch(
      new Request(BASE + "/api/watch?animeId=aw:TestMovie&episode=movie&quality=fhd&download=1"),
      {},
      {}
    );
    assert.equal(res.status, 302);
    assert.equal(res.headers.get("Location"), "https://pixeldrain.com/api/file/x9EUj5v7?download");
    assert.equal(res.headers.get("Referrer-Policy"), "no-referrer");
  } finally {
    restore();
  }
});

test("v27 client assets drop a.download, widen single movie card, and bump SW", () => {
  const app = fs.readFileSync(path.resolve("docs/app.js"), "utf8");
  const fn = app.match(/function triggerEpisodeDownload[\s\S]*?\n\}/);
  assert.ok(fn);
  assert.doesNotMatch(fn[0], /a\.download\s*=/);
  assert.match(fn[0], /a\.target\s*=\s*"_blank"/);
  assert.match(fn[0], /noopener noreferrer/);

  const css = fs.readFileSync(path.resolve("docs/style.css"), "utf8");
  assert.match(css, /\.episode-grid \.ep-card:only-child\s*\{\s*grid-column:\s*1\s*\/\s*-1;/);

  const sw = fs.readFileSync(path.resolve("docs/sw.js"), "utf8");
  assert.match(sw, /rokanime-shell-v2[7-9]|rokanime-shell-v[3-9]\d/);
});
