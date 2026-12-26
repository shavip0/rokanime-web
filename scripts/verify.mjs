#!/usr/bin/env node
// Prevention & correction gate for rokanime-web-public.
// Runs locally, in .git/hooks/pre-push, and in .github/workflows/ci-gate.yml.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SELF_DIR = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);

function readArg(flag) {
  const idx = args.indexOf(flag);
  return idx !== -1 && idx + 1 < args.length ? args[idx + 1] : null;
}

const ROOT = path.resolve(readArg("--root") || path.join(SELF_DIR, ".."));
const BASE_REF = readArg("--base");
const SKIP_TESTS = args.includes("--skip-tests");

const failures = [];
function fail(code, message, fix) {
  failures.push({ code, message, fix });
}

function readText(rel) {
  return fs.readFileSync(path.join(ROOT, rel), "utf8");
}

function fileExists(rel) {
  return fs.existsSync(path.join(ROOT, rel));
}

function git(cmdArgs) {
  return spawnSync("git", cmdArgs, { cwd: ROOT, encoding: "utf8" });
}

function parseCacheVersion(swText) {
  const m = swText.match(/const\s+CACHE_NAME\s*=\s*"rokanime-shell-v(\d+)"/);
  return m ? Number(m[1]) : null;
}

// 1. JS syntax check
for (const rel of ["worker/worker.js", "docs/app.js", "docs/sw.js"]) {
  if (!fileExists(rel)) {
    fail("MISSING_FILE", `Missing required file: ${rel}`, `Restore ${rel} before pushing.`);
    continue;
  }
  const res = spawnSync(process.execPath, ["--check", path.join(ROOT, rel)], {
    encoding: "utf8",
  });
  if (res.status !== 0) {
    fail(
      "JS_SYNTAX",
      `Syntax check failed in ${rel}: ${(res.stderr || res.stdout).trim()}`,
      `Fix the syntax error in ${rel} and re-run: node scripts/verify.mjs`
    );
  }
}

// 2. Service worker invariants & asset integrity
if (fileExists("docs/sw.js")) {
  const sw = readText("docs/sw.js");
  const ver = parseCacheVersion(sw);
  if (ver === null) {
    fail(
      "SW_VERSION_FORMAT",
      'docs/sw.js is missing CACHE_NAME = "rokanime-shell-v<N>".',
      'Set const CACHE_NAME = "rokanime-shell-v<N>"; in docs/sw.js.'
    );
  }
  if (!sw.includes('url.pathname.startsWith("/api/")') || !sw.includes('url.pathname === "/healthz"')) {
    fail(
      "SW_API_BYPASS",
      "docs/sw.js must bypass /api/ and /healthz so streams and downloads are never intercepted.",
      'Add: if (url.pathname.startsWith("/api/") || url.pathname === "/healthz") return; in docs/sw.js fetch handler.'
    );
  }

  const arrMatch = sw.match(/const\s+SHELL_ASSETS\s*=\s*\[([\s\S]*?)\];/);
  if (!arrMatch) {
    fail(
      "SW_ASSETS_LIST",
      "docs/sw.js is missing SHELL_ASSETS array.",
      "Declare const SHELL_ASSETS = [...] with all cached shell files in docs/sw.js."
    );
  } else {
    const entries = [...arrMatch[1].matchAll(/"([^"]+)"/g)].map((m) => m[1]);
    for (const entry of entries) {
      if (entry === "./" || entry === "/") continue;
      const rel = path.posix.join("docs", entry.replace(/^\.\//, ""));
      if (!fileExists(rel)) {
        fail(
          "SW_ASSET_MISSING",
          `docs/sw.js caches "${entry}" but ${rel} does not exist.`,
          `Remove "${entry}" from SHELL_ASSETS in docs/sw.js or restore ${rel}.`
        );
      }
    }
  }

  // 3. Enforce cache bump when docs/* changes relative to --base
  if (BASE_REF && !/^0+$/.test(BASE_REF)) {
    const diffRes = git(["diff", "--name-only", BASE_REF, "HEAD", "--", "docs/"]);
    if (diffRes.status === 0) {
      const changed = diffRes.stdout
        .split("\n")
        .map((s) => s.trim())
        .filter((s) => s && s !== "docs/sw.js" && s !== "docs/.nojekyll");
      if (changed.length > 0 && ver !== null) {
        const oldSwRes = git(["show", `${BASE_REF}:docs/sw.js`]);
        if (oldSwRes.status === 0) {
          const oldVer = parseCacheVersion(oldSwRes.stdout);
          if (oldVer !== null && ver <= oldVer) {
            fail(
              "SW_CACHE_NOT_BUMPED",
              `Changed ${changed.join(", ")} without bumping CACHE_NAME (was v${oldVer}, still v${ver}).`,
              `Bump CACHE_NAME in docs/sw.js to "rokanime-shell-v${oldVer + 1}".`
            );
          }
        }
      }
    }
  }
}

// 4. Regression guards from verified past bugs
if (fileExists("docs/index.html")) {
  const html = readText("docs/index.html");
  if (/\bweb-share\b/.test(html)) {
    fail(
      "INDEX_WEB_SHARE",
      "docs/index.html contains web-share (triggers Chromium console warning, removed in v26).",
      "Remove web-share from the Permissions-Policy/iframe attributes in docs/index.html."
    );
  }
}

if (fileExists("docs/app.js")) {
  const app = readText("docs/app.js");
  if (/(openAnime|openPlayer)\(\{\s*anime_id:\s*animeId,\s*title:\s*title\s*\|\|\s*animeId/.test(app)) {
    fail(
      "DEEPLINK_RAW_ID_TITLE",
      "docs/app.js passes raw animeId as title in openAnime/openPlayer (breaks deep link metadata, fixed in v26).",
      "Pass title || \"\" instead of title || animeId in docs/app.js."
    );
  }
  const dlFn = app.match(/function triggerEpisodeDownload[\s\S]*?\n\}/);
  if (dlFn && /a\.download\s*=/.test(dlFn[0])) {
    fail(
      "PIXEL_DOWNLOAD_ATTR",
      "triggerEpisodeDownload sets a.download (saves Pixeldrain HTML page as .mp4, fixed in v27).",
      'Remove a.download in triggerEpisodeDownload (docs/app.js) and open Pixeldrain /u/<id> with target="_blank" rel="noopener noreferrer".'
    );
  }
}

// 5. Block local wrangler deploy commands inside CI workflows
const wfDir = path.join(ROOT, ".github/workflows");
if (fs.existsSync(wfDir)) {
  for (const name of fs.readdirSync(wfDir)) {
    if (!/\.ya?ml$/.test(name)) continue;
    const text = readText(path.posix.join(".github/workflows", name));
    if (/\bwrangler\s+deploy\b/.test(text)) {
      fail(
        "LOCAL_WRANGLER_DEPLOY",
        `.github/workflows/${name} runs wrangler deploy directly.`,
        "Rely on Cloudflare's GitHub auto-deploy from main instead of wrangler deploy."
      );
    }
  }
}

// 6. Full unit test suite
let testSummary = "skipped";
if (!SKIP_TESTS) {
  const testDir = path.join(ROOT, "worker/test");
  if (!fs.existsSync(testDir)) {
    fail("MISSING_TESTS", "Missing worker/test directory.", "Restore worker/test/*.mjs.");
  } else {
    const files = fs
      .readdirSync(testDir)
      .filter((f) => f.endsWith(".mjs"))
      .sort()
      .map((f) => path.join("worker/test", f));
    const res = spawnSync(process.execPath, ["--test", ...files], {
      cwd: ROOT,
      encoding: "utf8",
    });
    const out = `${res.stdout || ""}\n${res.stderr || ""}`;
    const passMatch = out.match(/# pass (\d+)/);
    const failMatch = out.match(/# fail (\d+)/);
    testSummary = passMatch
      ? `${passMatch[1]} passed, ${failMatch ? failMatch[1] : 0} failed`
      : `exit ${res.status}`;
    if (res.status !== 0) {
      const snippet = out.trim().split("\n").slice(-20).join("\n");
      fail(
        "UNIT_TESTS_FAILED",
        `Unit tests failed (${testSummary}).\n${snippet}`,
        "Fix the failing test or regression, then re-run: node scripts/verify.mjs"
      );
    }
  }
}

if (failures.length > 0) {
  console.error(`\n[GATE FAILED] ${failures.length} check(s) blocked:\n`);
  for (const f of failures) {
    console.error(`- [${f.code}] ${f.message}`);
    console.error(`  Fix: ${f.fix}\n`);
  }
  process.exit(1);
}

console.log(`[GATE PASSED] syntax + sw invariants + regression guards + tests (${testSummary})`);
