import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { webcrypto } from "node:crypto";

if (!globalThis.crypto) globalThis.crypto = webcrypto;
import worker, {
  aesCtrDecrypt,
  unpackMegaKey,
  matchesGenre,
  matchesYear,
  parseTitleSeason,
  normText,
  extractYoutubeId,
  parseEpisodeToken,
  normaliseYear,
  normaliseQuality,
} from "../worker.js";

const ORIGIN = "https://rokanime-worker.example";
const BASE = "https://rokanime-worker.example";

function jsonResp(obj, status = 200) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function bytesResp(buf, status = 200, headers = {}) {
  return new Response(buf, { status, headers: { "Content-Type": "video/mp4", ...headers } });
}

function installFetchMock(handler) {
  const original = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const url = typeof input === "string" ? input : input.url;
    return handler(url, init || {});
  };
  return () => { globalThis.fetch = original; };
}

// --- helpers -------------------------------------------------------------

test("CORS preflight returns 204 with full headers", async () => {
  const res = await worker.fetch(new Request(BASE + "/api/home", { method: "OPTIONS" }), {}, {});
  assert.equal(res.status, 204);
  assert.equal(res.headers.get("Access-Control-Allow-Origin"), "*");
  const allow = res.headers.get("Access-Control-Allow-Headers") || "";
  assert.match(allow, /Range/i);
  const expose = res.headers.get("Access-Control-Expose-Headers") || "";
  for (const h of ["Range", "Content-Range", "Content-Length", "Accept-Ranges"]) {
    assert.match(expose.toLowerCase(), new RegExp(h.toLowerCase()));
  }
});

// --- WebCrypto AES-128-CTR ------------------------------------------------

function nodeCtr(key, iv, data) {
  const cipher = crypto.createCipheriv("aes-128-ctr", key, iv);
  return Buffer.concat([cipher.update(data), cipher.final()]);
}

test("aesCtrDecrypt matches Node AES-128-CTR at offset 0 and seek offsets", async () => {
  const key = Buffer.from([1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16]);
  const nonce = Buffer.from([10,20,30,40,50,60,70,80]);
  const iv = Buffer.concat([nonce, Buffer.alloc(8, 0)]);
  const plain = Buffer.alloc(5000);
  for (let i = 0; i < plain.length; i++) plain[i] = (i * 37 + 11) & 0xff;
  const ciphertext = nodeCtr(key, iv, plain);
  assert.notEqual(ciphertext.compare(plain), 0);

  const expected = plain.toString("hex");
  assert.equal(Buffer.from(await aesCtrDecrypt(key, nonce, ciphertext, 0)).toString("hex"), expected);

  // Seek at block-aligned and unaligned offsets.
  for (const offset of [1, 15, 16, 17, 31, 64, 1000, 2048, 4095]) {
    const slice = ciphertext.subarray(offset);
    const decrypted = Buffer.from(await aesCtrDecrypt(key, nonce, slice, offset));
    assert.equal(decrypted.toString("hex"), plain.subarray(offset).toString("hex"), `offset ${offset}`);
  }
});

test("aesCtrDecrypt handles counter past block 255 (28-byte nonce prefix stays fixed)", async () => {
  const key = Buffer.from([9,9,9,9,9,9,9,9,9,9,9,9,9,9,9,9]);
  const nonce = Buffer.from([1,2,3,4,5,6,7,8]);
  const iv = Buffer.concat([nonce, Buffer.alloc(8, 0)]);
  const plain = Buffer.alloc(4608); // 288 blocks > 255
  for (let i = 0; i < plain.length; i++) plain[i] = (i * 13 + 5) & 0xff;
  const ciphertext = nodeCtr(key, iv, plain);
  const decrypted = Buffer.from(await aesCtrDecrypt(key, nonce, ciphertext, 0));
  assert.equal(decrypted.toString("hex"), plain.toString("hex"));
  // Byte 256*16 = 4096 must decrypt correctly too.
  const tail = ciphertext.subarray(4096);
  const decTail = Buffer.from(await aesCtrDecrypt(key, nonce, tail, 4096));
  assert.equal(decTail.toString("hex"), plain.subarray(4096).toString("hex"));
});

test("unpackMegaKey derives aesKey xor and nonce", () => {
  const raw = Buffer.from(Array.from({ length: 32 }, (_, i) => i));
  const b64 = raw.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  const { aesKey, nonce } = unpackMegaKey(b64);
  assert.equal(aesKey.length, 16);
  assert.equal(nonce.length, 8);
  for (let i = 0; i < 16; i++) assert.equal(aesKey[i], i ^ (i + 16));
  assert.deepEqual(Array.from(nonce), [16,17,18,19,20,21,22,23]);
});

// --- pure logic ----------------------------------------------------------

test("genre and year matching", () => {
  assert.ok(matchesGenre("Action · اكشن", "Action"));
  assert.ok(matchesGenre("اكشن · خيال علمي", "Action"));
  assert.ok(matchesGenre("Action", "أكشن"));
  assert.ok(!matchesGenre("خيال علمي", "Fantasy"));
  assert.ok(matchesYear("2021", "2021"));
  assert.ok(!matchesYear("2021", "2022"));
  assert.equal(normaliseYear("Fall 2021"), "2021");
  assert.equal(normaliseQuality("HD"), "hd");
  assert.equal(normaliseQuality("bogus"), "fhd");
});

test("title season parsing and youtube id extraction", () => {
  assert.deepEqual(parseTitleSeason("86 2nd Season"), { base: "86", season: 2, explicit: true });
  assert.deepEqual(parseTitleSeason("Solo Leveling Season 2"), { base: "Solo Leveling", season: 2, explicit: true });
  assert.deepEqual(parseTitleSeason("Frieren"), { base: "Frieren", season: 1, explicit: false });
  assert.equal(normText("Re:Zero  Season 3!"), "re zero season 3");
  assert.equal(extractYoutubeId("https://youtu.be/dQw4w9WgXcQ"), "dQw4w9WgXcQ");
  assert.equal(extractYoutubeId("Oo8ICn48l6E"), "Oo8ICn48l6E");
  assert.equal(parseEpisodeToken("003"), "3");
  assert.equal(parseEpisodeToken("007.5"), "7.5");
});
