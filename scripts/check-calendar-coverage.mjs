// Fails when a municipality's bundled calendar is about to run out, so that a
// refresh workflow that "succeeds" without finding new data still gets noticed
// (GitHub e-mails the repository owner when a scheduled workflow fails).
//
// Usage: node scripts/check-calendar-coverage.mjs <municipality code>

import { readFile } from "node:fs/promises";

const REQUIRED_DAYS_AHEAD = 10;

const code = process.argv[2];
const calendar = JSON.parse(await readFile(new URL(`../data/${code}/calendar.json`, import.meta.url), "utf-8"));
const required = new Date(Date.now() + REQUIRED_DAYS_AHEAD * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
if (calendar.periodEnd < required) {
  console.error(`The ${code} calendar ends on ${calendar.periodEnd}; no data for the next period was found yet.`);
  process.exit(1);
}
console.log(`The ${code} calendar covers up to ${calendar.periodEnd}.`);
