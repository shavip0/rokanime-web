import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

test("bottom nav has smart recs button next to favorites and smart-recs is a dedicated page view", () => {
  const html = fs.readFileSync(path.resolve("docs/index.html"), "utf8");
  const navMatch = html.match(/<nav class="bottom-nav"[\s\S]*?<\/nav>/);
  assert.ok(navMatch, "bottom-nav exists");
  const nav = navMatch[0];
  const favIdx = nav.indexOf('data-bnav="favorites"');
  const recsIdx = nav.indexOf('data-bnav="recs"');
  const contIdx = nav.indexOf('data-bnav="continue"');
  assert.ok(favIdx > -1 && recsIdx > -1 && contIdx > -1, "all 3 nav items exist");
  assert.ok(favIdx < recsIdx && recsIdx < contIdx, "recs sits right next to favorites before continue");
  assert.match(nav, /href="\.\/\?view=recs"/);
  assert.match(nav, /مقترحات ذكية/);

  assert.match(
    html,
    /<section id="smart-recs-section" class="section page-section hidden" aria-label="مقترحات ذكية">/
  );

  const css = fs.readFileSync(path.resolve("docs/style.css"), "utf8");
  assert.match(css, /grid-template-columns:\s*repeat\(4,\s*minmax\(0,\s*1fr\)\)/);
  assert.match(css, /body\.view-recs \.home-section/);
  assert.match(css, /body\.view-recs \.topbar \.search/);

  const app = fs.readFileSync(path.resolve("docs/app.js"), "utf8");
  assert.match(app, /body\.classList\.toggle\("view-recs", next === "recs"\)/);
  assert.match(app, /if \(next === "recs"\) renderSmartRecommendations\(\)/);
  assert.match(app, /action === "recs"/);

  const sw = fs.readFileSync(path.resolve("docs/sw.js"), "utf8");
  assert.match(sw, /rokanime-shell-v2[5-9]|rokanime-shell-v[3-9]\d/);
});
