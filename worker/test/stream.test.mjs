import test from "node:test";
import assert from "node:assert/strict";
import nodeCrypto from "node:crypto";
import { webcrypto } from "node:crypto";

if (!globalThis.crypto) globalThis.crypto = webcrypto;

import worker from "../worker.js";

const BASE = "https://rokanime-worker.example";

function installFetch(handler) {
  const original = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const url = typeof input === "string" ? input : input.url;
    return handler(url, init || {}, input);
  };
  return () => { globalThis.fetch = original; };
}

function json(obj, status = 200) {
  return new Response(JSON.stringify(obj), { status, headers: { "Content-Type": "application/json" } });
}

const PLAIN = Buffer.alloc(5000);
for (let i = 0; i < PLAIN.length; i++) PLAIN[i] = (i * 7 + 3) & 0xff;
const AES_KEY = Buffer.from([1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16]);
const NONCE = Buffer.from([50,51,52,53,54,55,56,57]);
const RAW_KEY = Buffer.concat([
  Buffer.from(AES_KEY.subarray(0, 8).map((b, i) => b ^ NONCE[i])),
  AES_KEY.subarray(8, 16),
  NONCE,
  Buffer.alloc(8, 0),
]);
const MEGA_KEY_B64 = RAW_KEY.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const IV = Buffer.concat([NONCE, Buffer.alloc(8, 0)]);
const CIPHER = nodeCrypto.createCipheriv("aes-128-ctr", AES_KEY, IV);
const ENCRYPTED = Buffer.concat([CIPHER.update(PLAIN), CIPHER.final()]);

function byteRange(buf, rangeHeader) {
  if (!rangeHeader) return { status: 200, body: buf, cr: null };
  const m = /bytes=(\d+)-(\d*)/.exec(rangeHeader);
  const start = parseInt(m[1], 10);
  const end = m[2] ? Math.min(parseInt(m[2], 10), buf.length - 1) : buf.length - 1;
  if (start >= buf.length) return { status: 416, body: Buffer.alloc(0), cr: `bytes */${buf.length}` };
  return {
    status: 206,
    body: buf.subarray(start, end + 1),
    cr: `bytes ${start}-${end}/${buf.length}`,
  };
}

// --- direct proxy (Drive) with Range --------------------------------------

function driveFixtures() {
  return (url, init) => {
    if (url.includes("animeify.net") && url.includes("load_episodes")) {
      return json([{ Episode: "1", GDLink: "driveFileId", GDFhdQ: "driveFhdId" }]);
    }
    if (url.includes("googleapis.com/drive/v3/files/driveFhdId")) {
      const r = byteRange(PLAIN, init.headers && init.headers.Range);
      const headers = { "Content-Type": "video/mp4", "Content-Length": String(r.body.length) };
      if (r.cr) headers["Content-Range"] = r.cr;
      return new Response(r.body, { status: r.status, headers });
    }
    if (url.includes("googleapis.com/drive/v3/files/driveFileId")) {
      const r = byteRange(PLAIN, init.headers && init.headers.Range);
      const headers = { "Content-Type": "video/mp4", "Accept-Ranges": "bytes", "Content-Length": String(r.body.length) };
      if (r.cr) headers["Content-Range"] = r.cr;
      return new Response(r.body, { status: r.status, headers });
    }
    return json({});
  };
}

test("GET /api/watch proxies Drive with full body and correct CORS", async () => {
  const restore = installFetch(driveFixtures());
  try {
    const res = await worker.fetch(new Request(BASE + "/api/watch?animeId=xSolo&episode=1&title=Solo%20Leveling"), {}, {});
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("Access-Control-Allow-Origin"), "*");
    assert.equal(res.headers.get("Content-Type"), "video/mp4");
    assert.equal(res.headers.get("Accept-Ranges"), "bytes");
    const buf = Buffer.from(await res.arrayBuffer());
    assert.equal(buf.length, PLAIN.length);
    assert.equal(buf.toString("hex"), PLAIN.toString("hex"));
  } finally {
    restore();
  }
});

test("GET /api/watch honours Range on Drive and passes 206 through", async () => {
  const restore = installFetch(driveFixtures());
  try {
    const res = await worker.fetch(
      new Request(BASE + "/api/watch?animeId=xSolo&episode=1&title=Solo%20Leveling", { headers: { Range: "bytes=100-199" } }),
      {},
      {}
    );
    assert.equal(res.status, 206);
    assert.equal(res.headers.get("Content-Range"), `bytes 100-199/${PLAIN.length}`);
    assert.equal(res.headers.get("Access-Control-Expose-Headers").includes("Content-Range"), true);
    const buf = Buffer.from(await res.arrayBuffer());
    assert.equal(buf.length, 100);
    assert.equal(buf.toString("hex"), PLAIN.subarray(100, 200).toString("hex"));
  } finally {
    restore();
  }
});

// --- Mega: resolve + decrypt + Range --------------------------------------

function megaFixtures(encrypted, opts = {}) {
  return (url, init) => {
    if (url.includes("animeify.net") && url.includes("load_episodes")) {
      return json([{ Episode: "1", MALink: `handle1!${MEGA_KEY_B64}` }]);
    }
    if (url.includes("g.api.mega.co.nz")) {
      return json([{ g: "https://mega.example/encrypted.mp4", s: encrypted.length }]);
    }
    if (url.includes("mega.example/encrypted.mp4")) {
      if (opts.ignoreRange) {
        return new Response(encrypted, { status: 200, headers: { "Content-Length": String(encrypted.length) } });
      }
      const range = init.headers && init.headers.Range;
      const r = byteRange(encrypted, range);
      const headers = { "Content-Type": "video/mp4", "Accept-Ranges": "bytes", "Content-Length": String(r.body.length) };
      if (r.cr) headers["Content-Range"] = r.cr;
      return new Response(r.body, { status: r.status, headers });
    }
    return json({});
  };
}

test("GET /api/watch resolves Mega via WebCrypto and decrypts the full body", async () => {
  const restore = installFetch(megaFixtures(ENCRYPTED));
  try {
    const res = await worker.fetch(new Request(BASE + "/api/watch?animeId=xSolo&episode=1&title=Solo%20Leveling"), {}, {});
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("Content-Type"), "video/mp4");
    assert.equal(res.headers.get("Access-Ranges") || res.headers.get("Accept-Ranges"), "bytes");
    const buf = Buffer.from(await res.arrayBuffer());
    assert.equal(buf.length, PLAIN.length, "decrypted length matches plaintext");
    assert.equal(buf.toString("hex"), PLAIN.toString("hex"), "decrypted bytes match plaintext");
  } finally {
    restore();
  }
});

test("GET /api/watch Mega Range at unaligned offset returns exact plaintext slice", async () => {
  const restore = installFetch(megaFixtures(ENCRYPTED));
  try {
    for (const [start, end] of [[0, 99], [15, 16], [1000, 2500], [4990, 4999]]) {
      const res = await worker.fetch(
        new Request(BASE + `/api/watch?animeId=xSolo&episode=1&title=Solo%20Leveling`, {
          headers: { Range: `bytes=${start}-${end}` },
        }),
        {},
        {}
      );
      assert.equal(res.status, 206, `status for ${start}-${end}`);
      assert.equal(res.headers.get("Content-Range"), `bytes ${start}-${end}/${PLAIN.length}`);
      const buf = Buffer.from(await res.arrayBuffer());
      assert.equal(buf.length, end - start + 1, `length for ${start}-${end}`);
      assert.equal(buf.toString("hex"), PLAIN.subarray(start, end + 1).toString("hex"), `bytes for ${start}-${end}`);
    }
  } finally {
    restore();
  }
});

test("GET /api/watch Mega falls back correctly when host ignores Range and returns 200", async () => {
  const restore = installFetch(megaFixtures(ENCRYPTED, { ignoreRange: true }));
  try {
    const res = await worker.fetch(
      new Request(BASE + "/api/watch?animeId=xSolo&episode=1&title=Solo%20Leveling", { headers: { Range: "bytes=500-599" } }),
      {},
      {}
    );
    assert.equal(res.status, 206);
    const buf = Buffer.from(await res.arrayBuffer());
    assert.equal(buf.length, 100);
    assert.equal(buf.toString("hex"), PLAIN.subarray(500, 600).toString("hex"));
  } finally {
    restore();
  }
});

test("GET /api/resolve returns JSON metadata without proxying video", async () => {
  const restore = installFetch(driveFixtures());
  try {
    const res = await worker.fetch(new Request(BASE + "/api/resolve?animeId=xSolo&episode=1&title=Solo%20Leveling"), {}, {});
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.host, "drive");
    assert.equal(body.source, "animeify");
    assert.match(body.url, /googleapis\.com/);
  } finally {
    restore();
  }
});
