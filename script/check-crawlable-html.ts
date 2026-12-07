/**
 * Checks that county and state HTML has a unique H1, intro, canonical, and
 * metric table — the same document the production server sends.
 *
 *   npm run check:seo
 *   BASE_URL=http://127.0.0.1:5000 npm run check:seo
 *
 * Without BASE_URL, renders through server/seo.ts (needs the seeded SQLite
 * database). With BASE_URL, fetches the live server with no JavaScript.
 */
import assert from "node:assert/strict";
import { seedDatabase } from "../server/seed";
import { renderSeoHtml } from "../server/seo";

const GENERIC_H1 = "Mapping the Gaps in American Health Equity";

const SHELL = `<!doctype html>
<html lang="en">
<head>
<title>Pulse — U.S. Health Equity Atlas</title>
<meta name="description" content="GENERIC DESCRIPTION" />
<link rel="canonical" href="https://www.thepulseatlas.com" />
<meta property="og:title" content="GENERIC" />
<meta property="og:description" content="GENERIC" />
<meta property="og:url" content="https://www.thepulseatlas.com" />
<meta property="og:image" content="https://www.thepulseatlas.com/og-image.png" />
<meta name="twitter:title" content="GENERIC" />
<meta name="twitter:description" content="GENERIC" />
<meta name="twitter:image" content="https://www.thepulseatlas.com/og-image.png" />
</head>
<body>
<noscript><div><h1>Pulse: U.S. Health Equity Atlas — ${GENERIC_H1}</h1><p>Same intro on every page.</p></div></noscript>
<div data-prerender-seo style="position:absolute;width:1px;height:1px;overflow:hidden;"><h1>Pulse: U.S. Health Equity Atlas — ${GENERIC_H1}</h1><p>Same intro on every page.</p></div>
<div id="root"></div>
</body>
</html>`;

const SAMPLES: Array<{ path: string; h1: string; stateHref: string; fips?: string }> = [
  {
    path: "/county/48113",
    h1: "Dallas County, Texas Health Equity Data",
    stateHref: "/states/texas",
    fips: "48113",
  },
  {
    path: "/county/16065",
    h1: "Madison County, Idaho Health Equity Data",
    stateHref: "/states/idaho",
    fips: "16065",
  },
  {
    path: "/county/04021",
    h1: "Pinal County, Arizona Health Equity Data",
    stateHref: "/states/arizona",
    fips: "04021",
  },
];

function textOf(html: string, pattern: RegExp): string {
  const match = html.match(pattern);
  assert.ok(match, `missing ${pattern}`);
  return match[1].replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim();
}

function snapshotOf(html: string): string {
  const match = html.match(/<main id="seo-snapshot"[\s\S]*?<\/main>/);
  assert.ok(match, "missing #seo-snapshot article");
  return match[0];
}

function h1s(html: string): string[] {
  return [...html.matchAll(/<h1\b[^>]*>([\s\S]*?)<\/h1>/gi)].map((m) =>
    m[1].replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim(),
  );
}

function canonicalOf(html: string): string {
  const all = [...html.matchAll(/<link[^>]+rel=["']canonical["'][^>]*>/gi)].map((m) => m[0]);
  assert.equal(all.length, 1, `expected one canonical, found ${all.length}`);
  const href = all[0].match(/href=["']([^"']+)["']/);
  assert.ok(href, "canonical missing href");
  return href[1];
}

function countyHrefs(html: string): string[] {
  return [...html.matchAll(/href="\/county\/([0-9A-Za-z]+)"/g)].map((m) => m[1]);
}

async function load(baseUrl: string | null): Promise<(path: string) => Promise<string | null>> {
  if (baseUrl) {
    const root = baseUrl.replace(/\/$/, "");
    return async (path) => {
      const res = await fetch(`${root}${path}`, { headers: { accept: "text/html" } });
      if (res.status === 404) return null;
      assert.equal(res.status, 200, `${path} status ${res.status}`);
      return await res.text();
    };
  }
  await seedDatabase();
  return async (path) => renderSeoHtml(SHELL, path);
}

async function main() {
  const baseUrl = process.env.BASE_URL?.trim() || null;
  const get = await load(baseUrl);
  const pages = new Map<string, string>();

  for (const sample of SAMPLES) {
    const html = await get(sample.path);
    assert.ok(html, `no HTML for ${sample.path}`);
    pages.set(sample.path, html);

    const headings = h1s(html);
    assert.deepEqual(headings, [sample.h1], `${sample.path} H1s: ${JSON.stringify(headings)}`);
    assert.equal(canonicalOf(html), `https://www.thepulseatlas.com${sample.path}`);
    assert.ok(!html.includes(GENERIC_H1), `${sample.path} still has the shared homepage H1`);
    assert.ok(!html.includes("data-prerender-seo"), `${sample.path} still has the clipped prerender block`);
    assert.equal((html.match(/id="seo-snapshot"/g) || []).length, 1);

    const snap = snapshotOf(html);
    const intro = textOf(snap, /<p id="seo-intro">([\s\S]*?)<\/p>/);
    assert.ok(intro.length > 80, `${sample.path} intro too short: ${intro}`);
    assert.ok(snap.includes("<table"), `${sample.path} missing metrics table`);
    assert.ok(snap.includes("Uninsured rate"), `${sample.path} table missing uninsured rate`);
    assert.ok(snap.includes(`href="${sample.stateHref}"`), `${sample.path} missing state link`);
    assert.ok(snap.includes("Breadcrumb") || snap.includes("aria-label=\"Breadcrumb\""));
    assert.ok(html.includes('"@type":"BreadcrumbList"') || html.includes('"@type": "BreadcrumbList"'));
    assert.ok(html.includes('"@type":"Dataset"') || html.includes('"@type": "Dataset"'));

    const uninsured = intro.match(/uninsured rate of ([0-9.]+)%/);
    assert.ok(uninsured, `${sample.path} intro missing uninsured rate`);
    const description = html.match(/<meta name="description" content="([^"]*)"/);
    assert.ok(description, `${sample.path} missing meta description`);
    assert.ok(
      description[1].includes(`uninsured rate ${uninsured[1]}%`),
      `${sample.path} meta description drifted from the intro`,
    );

    const others = countyHrefs(snap).filter((fips) => fips !== sample.fips);
    assert.ok(others.length >= 1, `${sample.path} has no neighbor links`);
    assert.ok(snap.includes(`FIPS ${sample.fips}`), `${sample.path} intro missing FIPS`);
  }

  const texas = await get("/states/texas");
  const idaho = await get("/states/idaho");
  const arizona = await get("/states/arizona");
  assert.ok(texas && idaho && arizona, "missing a state page");
  for (const [path, html, h1, fips, banned] of [
    ["/states/texas", texas, "Texas Health Equity Data", "48113", "16065"],
    ["/states/idaho", idaho, "Idaho Health Equity Data", "16065", "48113"],
    ["/states/arizona", arizona, "Arizona Health Equity Data", "04021", "48113"],
  ] as const) {
    pages.set(path, html);
    const headings = h1s(html);
    assert.deepEqual(headings, [h1], `${path} H1s: ${JSON.stringify(headings)}`);
    assert.equal(canonicalOf(html), `https://www.thepulseatlas.com${path}`);
    assert.ok(!html.includes(GENERIC_H1), `${path} still has the shared homepage H1`);
    const snap = snapshotOf(html);
    const intro = textOf(snap, /<p id="seo-intro">([\s\S]*?)<\/p>/);
    assert.ok(intro.length > 80, `${path} intro too short`);
    assert.ok(snap.includes("<table"), `${path} missing summary table`);
    const links = countyHrefs(snap);
    assert.ok(links.includes(fips), `${path} does not link to ${fips}`);
    assert.ok(!links.includes(banned), `${path} links to a county in another sample state (${banned})`);
    assert.ok(links.length >= 15, `${path} should list its counties, found ${links.length}`);
    assert.ok(html.includes('"@type":"BreadcrumbList"') || html.includes('"@type": "BreadcrumbList"'));
  }

  const intros = [...pages.entries()].map(([path, html]) => {
    const intro = textOf(snapshotOf(html), /<p id="seo-intro">([\s\S]*?)<\/p>/);
    return { path, intro, h1: h1s(html)[0], canonical: canonicalOf(html) };
  });
  const introSet = new Set(intros.map((p) => p.intro));
  const h1Set = new Set(intros.map((p) => p.h1));
  assert.equal(introSet.size, intros.length, "two sample pages share an intro");
  assert.equal(h1Set.size, intros.length, "two sample pages share an H1");

  if (!baseUrl) {
    const methods = renderSeoHtml(SHELL, "/methods");
    const about = renderSeoHtml(SHELL, "/about");
    assert.ok(methods && about);
    assert.ok(methods.includes("Methodology"));
    assert.ok(about.includes("About"));
    assert.ok(!methods.includes('id="seo-snapshot"'), "/methods should not get a place article");
    assert.ok(!about.includes('id="seo-snapshot"'), "/about should not get a place article");
    assert.ok(methods.includes(GENERIC_H1), "/methods body should stay the shared shell");
    assert.equal(renderSeoHtml(SHELL, "/county/99999"), null);
    assert.equal(renderSeoHtml(SHELL, "/nope"), null);
  }

  console.log(baseUrl ? `checked ${baseUrl}` : "checked in-process renderer");
  for (const page of intros) {
    const html = pages.get(page.path)!;
    console.log(`\n${page.path} (${html.length} bytes)`);
    console.log(`  h1: ${page.h1}`);
    console.log(`  canonical: ${page.canonical}`);
    console.log(`  intro: ${page.intro}`);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
