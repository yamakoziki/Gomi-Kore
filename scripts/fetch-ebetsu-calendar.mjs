// Regenerates data/ebetsu/calendar.json from the 13 area calendar PDFs the City
// of Ebetsu publishes every September for the following October-September.
//
// There is no API or CSV, and the page (and every PDF) gets a new URL each year,
// so this looks for links to "収集日カレンダー" pages on the city's index pages
// and reads the PDFs linked there (see scripts/lib/ebetsu-pdf.mjs for how).
//
// The PDFs are about 17 MB each, so they are only downloaded when the page or
// its PDF links changed since the last run (`calendarPages` in source.json);
// pass --force to read them again anyway. Run via `npm run fetch:ebetsu`;
// .github/workflows/refresh-ebetsu-calendar.yml does this weekly.

import { writeFile, readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { readCalendarPdf } from "./lib/ebetsu-pdf.mjs";

const SITE = "https://www.city.ebetsu.hokkaido.jp";
const INDEX_PATHS = ["/site/gomi/", "/site/gomi/list184.html", "/soshiki/seiso-haikibutsu/"];
const AREA_COUNT = 13;
const DOWNLOADS_AT_ONCE = 3;

const dataDir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "data", "ebetsu");
const sourcePath = path.join(dataDir, "source.json");
const calendarPath = path.join(dataDir, "calendar.json");
const source = JSON.parse(await readFile(sourcePath, "utf-8"));
const previous = JSON.parse(await readFile(calendarPath, "utf-8"));

/** The site sometimes answers with a short "Loading" page instead of the file, hence the retries. */
async function download(url, isValid) {
  let problem;
  for (let attempt = 0; attempt < 4; attempt++) {
    if (attempt > 0) await new Promise((resolve) => setTimeout(resolve, 3000 * attempt));
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(120_000) });
      if (!response.ok) throw new Error(`status ${response.status}`);
      const body = Buffer.from(await response.arrayBuffer());
      if (isValid(body)) return body;
      problem = `unexpected content (${body.length} bytes)`;
    } catch (error) {
      problem = error.message;
    }
  }
  throw new Error(`Request failed (${problem}): ${url}`);
}
const downloadHtml = async (url) => (await download(url, (body) => body.length > 2000)).toString("utf-8");
const downloadPdf = (url) => download(url, (body) => body.subarray(0, 5).toString() === "%PDF-");

/** "緑町(東・西)、条丁目" -> ["条丁目", "緑町(東・西)"], independent of order and character width. */
function parseTowns(html) {
  const text = html.replace(/<[^>]+>/g, "").normalize("NFKC").replace(/\s+/g, "");
  return text.split(/、(?![^(]*\))/).filter(Boolean).sort();
}

function parseCalendarPage(url, html) {
  const title = html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/)?.[1].normalize("NFKC") ?? "";
  const startYear = Number(title.match(/収集日カレンダー\((\d{4})年10月/)?.[1]);
  if (!startYear) return null;

  const pdfUrls = {};
  const towns = {};
  for (const section of html.split(/<h2[^>]*>/).slice(1)) {
    const heading = section.match(/^\((\d+)\)([\s\S]*?)<\/h2>/);
    const pdf = section.match(/href="([^"]+\.pdf)"/);
    if (!heading || !pdf) continue;
    pdfUrls[heading[1]] = new URL(pdf[1], url).href;
    towns[heading[1]] = parseTowns(heading[2]);
  }
  const updated = html.match(/更新日：([^<]*?)更新/)?.[1] ?? "";
  return { url, startYear, updated, pdfUrls, towns };
}

const now = new Date(Date.now() + 9 * 60 * 60 * 1000); // Japan time
const today = now.toISOString().slice(0, 10);
const currentStartYear = now.getUTCMonth() >= 9 ? now.getUTCFullYear() : now.getUTCFullYear() - 1;

const candidateUrls = new Set([source.datasetUrl]);
for (const indexPath of INDEX_PATHS) {
  const html = await downloadHtml(SITE + indexPath);
  for (const [, href, text] of html.matchAll(/<a\s[^>]*href="([^"#]+)[^"]*"[^>]*>([\s\S]*?)<\/a>/g)) {
    if (text.includes("カレンダー") && href.endsWith(".html")) candidateUrls.add(new URL(href, SITE).href);
  }
}

const pages = [];
for (const url of candidateUrls) {
  if (new URL(url).origin !== SITE) continue;
  let html;
  try {
    html = await downloadHtml(url);
  } catch (error) {
    // Last year's page may be gone; the coverage check catches a real gap.
    console.warn(`Skipping: ${error.message}`);
    continue;
  }
  const page = parseCalendarPage(url, html);
  if (page && page.startYear >= currentStartYear) pages.push(page);
}
pages.sort((a, b) => a.startYear - b.startYear);
if (pages.length === 0) {
  throw new Error(`No calendar page for October ${currentStartYear} or later was found — the site structure may have changed.`);
}

for (const page of pages) {
  const missing = Array.from({ length: AREA_COUNT }, (_, i) => String(i + 1)).filter((area) => !page.pdfUrls[area]);
  if (missing.length > 0 || Object.keys(page.pdfUrls).length !== AREA_COUNT) {
    throw new Error(`Expected PDFs for areas 1-${AREA_COUNT} on ${page.url}, missing: ${missing.join(", ") || "none, but extra areas"}`);
  }
  for (const [area, towns] of Object.entries(page.towns)) {
    if (towns.join() !== source.areaTowns[area].join()) {
      throw new Error(
        `The towns of area ${area} changed on ${page.url}.\n  before: ${source.areaTowns[area].join("、")}\n  now:    ${towns.join("、")}\n` +
          "Update data/ebetsu/area-mapping.json and areaTowns in source.json, then run this again.",
      );
    }
  }
}

const fingerprint = pages.map(({ url, startYear, updated, pdfUrls }) => ({ url, startYear, updated, pdfUrls }));
const isUnchanged = JSON.stringify(fingerprint) === JSON.stringify(source.calendarPages);
let calendarPeriod = source.calendarPeriod;

if (isUnchanged && !process.argv.includes("--force")) {
  console.log("The calendar pages have not changed; keeping data/ebetsu/calendar.json.");
} else {
  // Days already known for the current period stay unless a page replaces them,
  // in case the city removes the current page when it publishes the next one.
  const daysByDate = new Map(
    previous.days.filter((day) => day.date >= `${currentStartYear}-10-01`).map((day) => [day.date, day]),
  );

  for (const page of pages) {
    console.log(`Reading ${page.url} (from October ${page.startYear})`);
    const areas = Object.keys(page.pdfUrls);
    const byArea = {};
    for (let i = 0; i < areas.length; i += DOWNLOADS_AT_ONCE) {
      const batch = areas.slice(i, i + DOWNLOADS_AT_ONCE);
      const files = await Promise.all(batch.map((area) => downloadPdf(page.pdfUrls[area])));
      for (const [j, area] of batch.entries()) {
        byArea[area] = await readCalendarPdf(files[j], page.startYear, `area ${area}`);
        const count = (code) => Object.values(byArea[area]).filter((c) => c === code).length;
        const counts = ["burnable", "non_burnable", "recyclable_hazardous_pet", "pet_only"].map(count);
        console.log(`  area ${area}: ${counts.join(" / ")}`);
        // Burnable waste is collected twice a week, the others at least monthly.
        if (counts[0] < 90 || Math.min(...counts) < 10) {
          throw new Error(`Area ${area} has implausibly few collection days (${counts.join(" / ")})`);
        }
      }
    }
    for (const date of Object.keys(byArea["1"]).sort()) {
      daysByDate.set(date, {
        date,
        weekday: "日月火水木金土"[new Date(`${date}T00:00:00Z`).getUTCDay()],
        areas: Object.fromEntries(areas.map((area) => [area, byArea[area][date]])),
      });
    }
  }

  const days = [...daysByDate.values()].sort((a, b) => a.date.localeCompare(b.date));
  calendarPeriod = { start: days[0].date, end: days[days.length - 1].date };
  const calendar = {
    municipalityCode: "ebetsu",
    periodStart: calendarPeriod.start,
    periodEnd: calendarPeriod.end,
    days,
    fetchedAt: new Date().toISOString(),
  };
  await writeFile(calendarPath, `${JSON.stringify(calendar, null, 2)}\n`, "utf-8");
  console.log(`Wrote ${days.length} days (${calendarPeriod.start} to ${calendarPeriod.end}) to data/ebetsu/calendar.json`);
}

const currentPage = pages[0];
const updatedSource = {
  ...source,
  officialUrl: currentPage.url,
  datasetUrl: currentPage.url,
  calendarPeriod,
  lastVerifiedAt: today,
  calendarPages: fingerprint,
};
await writeFile(sourcePath, `${JSON.stringify(updatedSource, null, 2)}\n`, "utf-8");
console.log("Updated data/ebetsu/source.json");
