/**
 * Crawlable body + JSON-LD for /county/:fips and /states/:slug.
 *
 * The SEO middleware already rewrites <head> per request. This module builds
 * the matching <body> article from the same SQLite rows: one H1, a metric
 * paragraph, a table, and internal links. server/seo.ts places that article
 * inside #root and hides it for scripted visitors before first paint; React's
 * createRoot() then replaces #root, so users do not see it twice.
 */
import type { County } from "../shared/schema";
import { storage } from "./storage";
import {
  haversineMiles,
  nearestCounties,
  stateSlugFromAbbr,
  type StateMeta,
} from "../shared/state-meta";

const BASE_URL = "https://www.thepulseatlas.com";

const MATERNITY_ACCESS = [
  "Full access",
  "Moderate access",
  "Low access",
  "Maternity care desert",
] as const;

export function formatMetric(n: number | null | undefined, digits = 1): string {
  if (n === null || n === undefined || Number.isNaN(n)) return "n/a";
  const rounded = Math.round(n * 10 ** digits) / 10 ** digits;
  return String(rounded);
}

function formatInt(n: number): string {
  const negative = n < 0;
  const digits = Math.abs(Math.round(n)).toString();
  const withCommas = digits.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return negative ? `-${withCommas}` : withCommas;
}

function esc(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function maternityAccessLabel(value: number | null | undefined): string | null {
  if (value == null || Number.isNaN(value)) return null;
  return MATERNITY_ACCESS[Math.round(value)] ?? null;
}

interface RankInfo {
  nationalRank: number | null;
  nationalOf: number;
  stateRank: number | null;
  stateOf: number;
}

interface CrawlIndex {
  all: County[];
  byFips: Map<string, County>;
  byState: Map<string, County[]>;
  rank: Map<string, RankInfo>;
}

let cached: CrawlIndex | null = null;
let logged = false;

function rankCounties(list: County[]): Map<string, number> {
  const scored = list.filter((c) => c.healthEquityGapScore != null);
  scored.sort((a, b) => {
    const diff = (b.healthEquityGapScore ?? 0) - (a.healthEquityGapScore ?? 0);
    if (diff !== 0) return diff;
    return a.fips.localeCompare(b.fips);
  });
  const out = new Map<string, number>();
  scored.forEach((c, i) => out.set(c.fips, i + 1));
  return out;
}

function buildIndex(all: County[]): CrawlIndex {
  const byFips = new Map<string, County>();
  const byState = new Map<string, County[]>();
  for (const c of all) {
    byFips.set(c.fips, c);
    const arr = byState.get(c.stateAbbr) ?? [];
    arr.push(c);
    byState.set(c.stateAbbr, arr);
  }
  for (const arr of Array.from(byState.values())) {
    arr.sort((a, b) => a.name.localeCompare(b.name) || a.fips.localeCompare(b.fips));
  }

  const national = rankCounties(all);
  const nationalOf = national.size;
  const rank = new Map<string, RankInfo>();
  for (const arr of Array.from(byState.values())) {
    const stateRanks = rankCounties(arr);
    const stateOf = stateRanks.size;
    for (const c of arr) {
      rank.set(c.fips, {
        nationalRank: national.get(c.fips) ?? null,
        nationalOf,
        stateRank: stateRanks.get(c.fips) ?? null,
        stateOf,
      });
    }
  }

  return { all, byFips, byState, rank };
}

function getIndex(): CrawlIndex {
  if (cached && cached.all.length > 0) return cached;
  const all = storage.getAllCounties();
  const built = buildIndex(all);
  if (all.length > 0) cached = built;
  return built;
}

/** Load county rows once so the first crawl does not pay the query. */
export function warmCrawlableIndex(): number {
  const idx = getIndex();
  if (!logged && idx.all.length > 0) {
    console.log(`[seo] crawlable index ready (${idx.all.length} counties)`);
    logged = true;
  }
  return idx.all.length;
}

function avg(values: Array<number | null | undefined>): number | null {
  const nums = values.filter((n): n is number => n != null && !Number.isNaN(n));
  if (nums.length === 0) return null;
  return nums.reduce((sum, n) => sum + n, 0) / nums.length;
}

function joinClauses(parts: string[]): string {
  if (parts.length <= 1) return parts[0] ?? "";
  if (parts.length === 2) return `${parts[0]} and ${parts[1]}`;
  return `${parts.slice(0, -1).join(", ")}, and ${parts[parts.length - 1]}`;
}

function metricRow(label: string, value: string): string {
  return `<tr><th scope="row">${esc(label)}</th><td>${esc(value)}</td></tr>`;
}

function table(caption: string, rows: string): string {
  return [
    `<table>`,
    `<caption>${esc(caption)}</caption>`,
    `<thead><tr><th scope="col">Metric</th><th scope="col">Value</th></tr></thead>`,
    `<tbody>${rows}</tbody>`,
    `</table>`,
  ].join("");
}

function breadcrumbJsonLd(items: Array<{ name: string; path: string }>): object {
  return {
    "@context": "https://schema.org",
    "@type": "BreadcrumbList",
    itemListElement: items.map((item, i) => ({
      "@type": "ListItem",
      position: i + 1,
      name: item.name,
      item: `${BASE_URL}${item.path === "/" ? "/" : item.path}`,
    })),
  };
}

function breadcrumbNav(items: Array<{ name: string; path: string }>): string {
  const parts = items.map((item, i) => {
    const last = i === items.length - 1;
    if (last) return `<span>${esc(item.name)}</span>`;
    return `<a href="${esc(item.path)}">${esc(item.name)}</a>`;
  });
  return `<nav aria-label="Breadcrumb">${parts.join(" / ")}</nav>`;
}

function propertyValue(
  name: string,
  value: number | string | null,
  unitText?: string,
): object | null {
  if (value == null || (typeof value === "number" && Number.isNaN(value))) return null;
  const entry: Record<string, unknown> = {
    "@type": "PropertyValue",
    name,
    value,
  };
  if (unitText) entry.unitText = unitText;
  return entry;
}

interface Neighbor {
  county: County;
  miles: number;
}

function nearbyCounties(county: County, pool: County[]): Neighbor[] {
  const nearest = nearestCounties(county, pool, 5);
  return nearest.map((other) => ({
    county: other,
    miles: haversineMiles(county.lat, county.lng, other.lat, other.lng),
  }));
}

function similarCounties(county: County, inState: County[], exclude: Set<string>): County[] {
  if (county.healthEquityGapScore == null) return [];
  const gap = county.healthEquityGapScore;
  return inState
    .filter(
      (other) =>
        other.fips !== county.fips &&
        !exclude.has(other.fips) &&
        other.healthEquityGapScore != null,
    )
    .map((other) => ({
      other,
      diff: Math.abs((other.healthEquityGapScore ?? 0) - gap),
    }))
    .sort(
      (a, b) =>
        a.diff - b.diff || a.other.name.localeCompare(b.other.name) || a.other.fips.localeCompare(b.other.fips),
    )
    .slice(0, 3)
    .map((x) => x.other);
}

function countyLink(c: County, extra: string): string {
  const label = `${c.name}, ${c.stateAbbr}`;
  return `<li><a href="/county/${esc(c.fips)}">${esc(label)}</a>${extra}</li>`;
}

export function buildCountyCrawlable(county: County): { html: string; jsonLd: object[] } {
  const idx = getIndex();
  const info = idx.rank.get(county.fips) ?? {
    nationalRank: null,
    nationalOf: idx.rank.size,
    stateRank: null,
    stateOf: 0,
  };
  const stateSlug = stateSlugFromAbbr(county.stateAbbr);
  const statePath = stateSlug ? `/states/${stateSlug}` : "/states";
  const inState = idx.byState.get(county.stateAbbr) ?? [];
  const nearby = nearbyCounties(county, idx.all);
  const nearbyFips = new Set(nearby.map((n) => n.county.fips));
  const similar = similarCounties(county, inState, nearbyFips);

  const gap = county.healthEquityGapScore;
  const uninsured = county.uninsuredRate;
  const maternal = county.maternalMortalityRate;
  const life = county.lifeExpectancy;
  const access = maternityAccessLabel(county.maternityCareDesert);

  const sentences: string[] = [
    `${county.name}, ${county.state} (FIPS ${county.fips}) is home to ${formatInt(county.population)} people.`,
  ];
  if (gap != null && info.nationalRank != null && info.stateRank != null) {
    sentences.push(
      `Its health equity gap score is ${formatMetric(gap)}, ranking ${formatInt(info.nationalRank)} of ${formatInt(info.nationalOf)} U.S. counties and ${formatInt(info.stateRank)} of ${formatInt(info.stateOf)} in ${county.state}, where 1 is the widest gap.`,
    );
  } else if (gap != null) {
    sentences.push(`Its health equity gap score is ${formatMetric(gap)}.`);
  }
  const measures: string[] = [];
  if (uninsured != null) measures.push(`an uninsured rate of ${formatMetric(uninsured)}%`);
  if (maternal != null) {
    measures.push(
      `maternal mortality of ${formatMetric(maternal)} deaths per 100,000 live births`,
    );
  }
  if (life != null) measures.push(`life expectancy of ${formatMetric(life)} years`);
  if (measures.length > 0) sentences.push(`Key measures include ${joinClauses(measures)}.`);
  if (access === "Maternity care desert") {
    sentences.push("March of Dimes classifies it as a maternity care desert.");
  } else if (access) {
    sentences.push(`Maternity care access is ${access.toLowerCase()}.`);
  }
  const intro = sentences.join(" ");

  const h1 = `${county.name}, ${county.state} Health Equity Data`;
  const rows = [
    metricRow("Population", formatInt(county.population)),
    metricRow("Health equity gap score", gap == null ? "n/a" : formatMetric(gap)),
    metricRow(
      "National rank (1 = widest gap)",
      info.nationalRank == null
        ? "n/a"
        : `${formatInt(info.nationalRank)} of ${formatInt(info.nationalOf)}`,
    ),
    metricRow(
      `Rank in ${county.state} (1 = widest gap)`,
      info.stateRank == null
        ? "n/a"
        : `${formatInt(info.stateRank)} of ${formatInt(info.stateOf)}`,
    ),
    metricRow("Uninsured rate", uninsured == null ? "n/a" : `${formatMetric(uninsured)}%`),
    metricRow(
      "Maternal mortality (per 100,000 live births)",
      maternal == null ? "n/a" : formatMetric(maternal),
    ),
    metricRow("Life expectancy (years)", life == null ? "n/a" : formatMetric(life)),
    metricRow(
      "Diabetes prevalence",
      county.diabetesRate == null ? "n/a" : `${formatMetric(county.diabetesRate)}%`,
    ),
    metricRow(
      "Primary care physicians per 100,000",
      county.pcpPer100k == null ? "n/a" : formatMetric(county.pcpPer100k, 0),
    ),
    metricRow("Maternity care access", access ?? "n/a"),
  ].join("");

  const nearbyHtml =
    nearby.length === 0
      ? ""
      : `<h2>Nearby counties</h2><ul>${nearby
          .map((n) =>
            countyLink(
              n.county,
              ` — ${formatMetric(n.miles)} miles${
                n.county.healthEquityGapScore == null
                  ? ""
                  : `, gap score ${formatMetric(n.county.healthEquityGapScore)}`
              }`,
            ),
          )
          .join("")}</ul>`;

  const similarHtml =
    similar.length === 0
      ? ""
      : `<h2>Similar gap scores in ${esc(county.state)}</h2><ul>${similar
          .map((other) =>
            countyLink(
              other,
              other.healthEquityGapScore == null
                ? ""
                : ` — gap score ${formatMetric(other.healthEquityGapScore)}`,
            ),
          )
          .join("")}</ul>`;

  const crumbs = [
    { name: "Pulse Atlas", path: "/" },
    { name: "States", path: "/states" },
    { name: county.state, path: statePath },
    { name: county.name, path: `/county/${county.fips}` },
  ];

  const html = [
    `<main id="seo-snapshot" data-place="county" data-fips="${esc(county.fips)}">`,
    breadcrumbNav(crumbs),
    `<h1>${esc(h1)}</h1>`,
    `<p id="seo-intro">${esc(intro)}</p>`,
    table(`Key health equity metrics for ${county.name}, ${county.state}`, rows),
    `<p><a href="${esc(statePath)}">Health equity data for every county in ${esc(county.state)}</a></p>`,
    nearbyHtml,
    similarHtml,
    `</main>`,
  ].join("");

  const variableMeasured = [
    propertyValue("Health equity gap score", gap, "score (0-100, higher = wider gap)"),
    propertyValue("National rank by health equity gap score", info.nationalRank, "rank, 1 = widest gap"),
    propertyValue(`Rank in ${county.state} by health equity gap score`, info.stateRank, "rank, 1 = widest gap"),
    propertyValue("Uninsured rate", uninsured, "percent"),
    propertyValue("Maternal mortality", maternal, "deaths per 100,000 live births"),
    propertyValue("Life expectancy at birth", life, "years"),
    propertyValue("Population", county.population, "people"),
    propertyValue("Diabetes prevalence", county.diabetesRate, "percent"),
    propertyValue("Primary care physicians per 100,000", county.pcpPer100k, "physicians per 100,000 residents"),
  ].filter((v): v is object => v != null);

  const pageUrl = `${BASE_URL}/county/${county.fips}`;
  const jsonLd: object[] = [
    {
      "@context": "https://schema.org",
      "@type": "Dataset",
      name: h1,
      description: intro,
      url: pageUrl,
      creator: { "@type": "Organization", name: "Pulse Atlas", url: BASE_URL },
      isAccessibleForFree: true,
      license: "https://creativecommons.org/licenses/by/4.0/",
      keywords: [
        "health equity",
        county.name,
        county.state,
        "uninsured rate",
        "maternal health",
        "life expectancy",
      ],
      spatialCoverage: {
        "@type": "AdministrativeArea",
        name: `${county.name}, ${county.state}`,
        identifier: county.fips,
        containedInPlace: { "@type": "State", name: county.state, url: `${BASE_URL}${statePath}` },
      },
      variableMeasured,
    },
    {
      "@context": "https://schema.org",
      "@type": "AdministrativeArea",
      name: `${county.name}, ${county.state}`,
      url: pageUrl,
      identifier: county.fips,
      containedInPlace: {
        "@type": "State",
        name: county.state,
        url: `${BASE_URL}${statePath}`,
      },
      geo: {
        "@type": "GeoCoordinates",
        latitude: county.lat,
        longitude: county.lng,
      },
    },
    breadcrumbJsonLd(crumbs),
  ];

  return { html, jsonLd };
}

export function buildStateCrawlable(state: StateMeta): { html: string; jsonLd: object[] } {
  const idx = getIndex();
  const counties = idx.byState.get(state.abbr) ?? [];
  const population = counties.reduce((sum, c) => sum + (c.population ?? 0), 0);
  const avgGap = avg(counties.map((c) => c.healthEquityGapScore));
  const avgUninsured = avg(counties.map((c) => c.uninsuredRate));
  const avgMaternal = avg(counties.map((c) => c.maternalMortalityRate));
  const avgLife = avg(counties.map((c) => c.lifeExpectancy));

  const scored = counties.filter((c) => c.healthEquityGapScore != null);
  const widest = scored.reduce<County | null>(
    (best, c) =>
      best == null || (c.healthEquityGapScore ?? 0) > (best.healthEquityGapScore ?? 0) ? c : best,
    null,
  );
  const narrowest = scored.reduce<County | null>(
    (best, c) =>
      best == null || (c.healthEquityGapScore ?? 0) < (best.healthEquityGapScore ?? 0) ? c : best,
    null,
  );

  const countyWord = counties.length === 1 ? "county" : "counties";
  const sentences: string[] = [
    `${state.name} has ${formatInt(counties.length)} ${countyWord} in the Pulse Atlas, with a combined population of ${formatInt(population)}.`,
  ];
  const averages: string[] = [];
  if (avgGap != null) averages.push(`an average health equity gap score of ${formatMetric(avgGap)}`);
  if (avgUninsured != null) averages.push(`an average uninsured rate of ${formatMetric(avgUninsured)}%`);
  if (avgMaternal != null) {
    averages.push(
      `an average maternal mortality of ${formatMetric(avgMaternal)} deaths per 100,000 live births`,
    );
  }
  if (avgLife != null) averages.push(`an average life expectancy of ${formatMetric(avgLife)} years`);
  if (averages.length > 0) sentences.push(`Across those counties: ${joinClauses(averages)}.`);
  if (widest && narrowest) {
    sentences.push(
      `The widest gap is in ${widest.name} (FIPS ${widest.fips}, score ${formatMetric(widest.healthEquityGapScore)}). The narrowest gap is in ${narrowest.name} (FIPS ${narrowest.fips}, score ${formatMetric(narrowest.healthEquityGapScore)}).`,
    );
  }
  const intro = sentences.join(" ");
  const h1 = `${state.name} Health Equity Data`;
  const statePath = `/states/${state.slug}`;

  const rows = [
    metricRow("Counties", formatInt(counties.length)),
    metricRow("Population", formatInt(population)),
    metricRow("Average health equity gap score", avgGap == null ? "n/a" : formatMetric(avgGap)),
    metricRow(
      "Average uninsured rate",
      avgUninsured == null ? "n/a" : `${formatMetric(avgUninsured)}%`,
    ),
    metricRow(
      "Average maternal mortality (per 100,000 live births)",
      avgMaternal == null ? "n/a" : formatMetric(avgMaternal),
    ),
    metricRow("Average life expectancy (years)", avgLife == null ? "n/a" : formatMetric(avgLife)),
    metricRow(
      "Widest gap",
      widest
        ? `${widest.name} (${formatMetric(widest.healthEquityGapScore)})`
        : "n/a",
    ),
    metricRow(
      "Narrowest gap",
      narrowest
        ? `${narrowest.name} (${formatMetric(narrowest.healthEquityGapScore)})`
        : "n/a",
    ),
  ].join("");

  const countyList = counties
    .map((c) => {
      const bits: string[] = [];
      if (c.healthEquityGapScore != null) bits.push(`gap score ${formatMetric(c.healthEquityGapScore)}`);
      if (c.uninsuredRate != null) bits.push(`uninsured ${formatMetric(c.uninsuredRate)}%`);
      if (c.lifeExpectancy != null) bits.push(`life expectancy ${formatMetric(c.lifeExpectancy)} years`);
      const extra = bits.length ? ` — ${bits.join(", ")}` : "";
      return `<li><a href="/county/${esc(c.fips)}">${esc(c.name)}</a>${esc(extra)}</li>`;
    })
    .join("");

  const crumbs = [
    { name: "Pulse Atlas", path: "/" },
    { name: "States", path: "/states" },
    { name: state.name, path: statePath },
  ];

  const html = [
    `<main id="seo-snapshot" data-place="state" data-state="${esc(state.slug)}">`,
    breadcrumbNav(crumbs),
    `<h1>${esc(h1)}</h1>`,
    `<p id="seo-intro">${esc(intro)}</p>`,
    table(`Health equity summary for ${state.name}`, rows),
    `<p><a href="/states">All states</a></p>`,
    `<h2>Counties in ${esc(state.name)}</h2>`,
    `<ul>${countyList}</ul>`,
    `</main>`,
  ].join("");

  const variableMeasured = [
    propertyValue("Counties", counties.length, "counties"),
    propertyValue("Population", population, "people"),
    propertyValue("Average health equity gap score", avgGap, "score (0-100, higher = wider gap)"),
    propertyValue("Average uninsured rate", avgUninsured, "percent"),
    propertyValue("Average maternal mortality", avgMaternal, "deaths per 100,000 live births"),
    propertyValue("Average life expectancy at birth", avgLife, "years"),
  ].filter((v): v is object => v != null);

  const pageUrl = `${BASE_URL}${statePath}`;
  const jsonLd: object[] = [
    {
      "@context": "https://schema.org",
      "@type": "Dataset",
      name: h1,
      description: intro,
      url: pageUrl,
      creator: { "@type": "Organization", name: "Pulse Atlas", url: BASE_URL },
      isAccessibleForFree: true,
      license: "https://creativecommons.org/licenses/by/4.0/",
      spatialCoverage: {
        "@type": "State",
        name: state.name,
        identifier: state.fips,
        containedInPlace: { "@type": "Country", name: "United States" },
      },
      variableMeasured,
    },
    {
      "@context": "https://schema.org",
      "@type": "State",
      name: state.name,
      url: pageUrl,
      identifier: state.fips,
      containedInPlace: { "@type": "Country", name: "United States" },
    },
    breadcrumbJsonLd(crumbs),
  ];

  return { html, jsonLd };
}
