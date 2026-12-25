// Reads one of the City of Ebetsu's area calendar PDFs (page 1: October-March,
// page 2: April-September) and returns { "YYYY-MM-DD": categoryCode | null }.
//
// Some of the PDFs have no text layer at all and the others have a garbled one,
// so the pages are rendered and every day cell is classified by its background
// color. The page template has had the same columns and panel positions in every
// edition and area so far, hence the fixed positions below; row heights vary per
// month, so rows are found by looking for the ruled lines. As a safeguard:
//   - the legend swatches must have the expected colors, and
//   - something must be printed in exactly the cells where the real calendar has
//     a day (this also proves the PDF is for the expected year).
//
// Anything unexpected throws: showing no update is better than a wrong day.

import path from "node:path";
import { fileURLToPath } from "node:url";
import { createCanvas } from "@napi-rs/canvas";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";

const pdfjsDir = path.dirname(fileURLToPath(import.meta.resolve("pdfjs-dist/package.json")));

const SCALE = 2;
const MONTHS_BY_PAGE = [
  [10, 11, 12, 1, 2, 3],
  [4, 5, 6, 7, 8, 9],
];

// Positions in PDF points, origin at the bottom left (page is 841.9 x 1190.6).
const PAGE_SIZE = [841.9, 1190.6];
const PANEL_PITCH_X = 266.45; // between month panels, left to right
const PANEL_X = [30, 277]; // horizontal extent of the leftmost panel
const PANEL_Y = [
  [594, 843], // upper panels: from the line under the weekday names to the bottom edge
  [301, 551], // lower panels
];
const SUNDAY_X = 42.2; // column centers of the leftmost panel
const MONDAY_X = 74.8;
const COLUMN_PITCH = 36.85;

const LEGEND_SWATCH_Y = [890, 926];
const LEGEND = [
  { code: "burnable", swatchX: [30, 58], rgb: [232, 184, 203] },
  { code: "non_burnable", swatchX: [135, 163], rgb: [255, 235, 61] },
  { code: "recyclable_hazardous_pet", swatchX: [244, 272], rgb: [160, 211, 233] },
  { code: "pet_only", swatchX: [361, 388], rgb: [168, 205, 140] },
];
const LEGEND_TOLERANCE = 40; // the print colors may shift slightly between editions
const COLOR_TOLERANCE = 24;
const WHITE = [255, 255, 255];

function isClose(a, b, tolerance) {
  return a.every((v, i) => Math.abs(v - b[i]) <= tolerance);
}

async function renderPage(page) {
  const viewport = page.getViewport({ scale: SCALE });
  const canvas = createCanvas(Math.ceil(viewport.width), Math.ceil(viewport.height));
  const context = canvas.getContext("2d");
  context.fillStyle = "#fff";
  context.fillRect(0, 0, canvas.width, canvas.height);
  await page.render({ canvas, canvasContext: context, viewport }).promise;
  const { data, width } = context.getImageData(0, 0, canvas.width, canvas.height);

  /** Calls visit([r, g, b]) for each pixel in a box given in PDF points. */
  return function eachPixel([x0, x1], [y0, y1], visit) {
    const top = Math.round((page.view[3] - y1) * SCALE);
    const bottom = Math.round((page.view[3] - y0) * SCALE);
    for (let py = top; py < bottom; py++) {
      for (let px = Math.round(x0 * SCALE); px < Math.round(x1 * SCALE); px++) {
        const at = (py * width + px) * 4;
        visit([data[at], data[at + 1], data[at + 2]]);
      }
    }
  };
}

function readPalette(eachPixel, label) {
  const palette = LEGEND.map(({ code, swatchX, rgb: expected }) => {
    const counts = new Map();
    eachPixel(swatchX, LEGEND_SWATCH_Y, (rgb) => counts.set(rgb.join(), (counts.get(rgb.join()) ?? 0) + 1));
    const rgb = [...counts].sort((a, b) => b[1] - a[1])[0][0].split(",").map(Number);
    if (!isClose(rgb, expected, LEGEND_TOLERANCE)) {
      throw new Error(`${label}: legend color of ${code} is ${rgb}, expected about ${expected} — the layout may have changed`);
    }
    return { code, rgb };
  });
  return [...palette, { code: null, rgb: WHITE }];
}

/** Finds the horizontal ruled lines of a month panel, as y positions from top to bottom. */
function findRowLines(eachPixel, xRange, [bottom, top]) {
  const lines = [];
  const step = 1 / SCALE;
  let run = null;
  for (let y = top; y > bottom; y -= step) {
    let dark = 0;
    let total = 0;
    eachPixel(xRange, [y, y + step], (rgb) => {
      total++;
      if (Math.max(...rgb) < 150) dark++;
    });
    if (dark / total > 0.8) {
      run = run ?? y;
    } else if (run !== null) {
      lines.push((run + y + step) / 2);
      run = null;
    }
  }
  return lines;
}

function readPage(eachPixel, pageIndex, startYear, label) {
  const palette = readPalette(eachPixel, label);
  const result = {};

  /** Category of a box, and how much of it is covered by something else (text). */
  function classify(xRange, yRange) {
    const counts = palette.map(() => 0);
    let total = 0;
    eachPixel(xRange, yRange, (rgb) => {
      total++;
      const i = palette.findIndex((p) => isClose(p.rgb, rgb, COLOR_TOLERANCE));
      if (i >= 0) counts[i]++;
    });
    const [first, second] = palette
      .map((p, i) => ({ code: p.code, share: counts[i] / total }))
      .sort((a, b) => b.share - a.share);
    return { code: first.code, clear: first.share >= 0.4 && second.share <= 0.1, ink: 1 - first.share };
  }

  MONTHS_BY_PAGE[pageIndex].forEach((month, panel) => {
    const year = month >= 10 ? startYear : startYear + 1;
    const panelX = (panel % 3) * PANEL_PITCH_X;
    const firstWeekday = new Date(Date.UTC(year, month - 1, 1)).getUTCDay();
    const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
    const weeks = Math.ceil((firstWeekday + lastDay) / 7);
    const isoDate = (day) => `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;

    const lines = findRowLines(
      eachPixel,
      PANEL_X.map((x) => x + panelX),
      PANEL_Y[Math.floor(panel / 3)],
    );
    const rows = lines.length - 1;
    // A month with 6 weeks is printed either in 6 rows, or in 5 rows with the
    // last cells split diagonally (e.g. 24/31).
    if (rows < 4 || rows > 6 || rows < weeks - 1) {
      throw new Error(`${label}: found ${rows} rows for ${year}-${month} — the layout may have changed`);
    }

    for (let row = 0; row < rows; row++) {
      for (let weekday = 0; weekday < 7; weekday++) {
        const day = row * 7 + weekday - firstWeekday + 1;
        const where = `${label}: ${year}-${month} row ${row + 1} ${"日月火水木金土"[weekday]}`;
        const x = panelX + (weekday === 0 ? SUNDAY_X : MONDAY_X + (weekday - 1) * COLUMN_PITCH);
        const half = weekday === 0 ? 11 : 15;
        const top = lines[row] - 2;
        const bottom = lines[row + 1] + 2;

        const cell = classify([x - half, x + half], [bottom, top]);
        const hasDay = day >= 1 && day <= lastDay;
        const isBlank = cell.code === null && cell.ink < 0.01;
        if (hasDay === isBlank) {
          throw new Error(`${where}: ${hasDay ? `day ${day} is not printed` : "unexpected content"} — wrong year or changed layout`);
        }
        if (!hasDay) continue;

        if (row === rows - 1 && day + 7 <= lastDay) {
          const middle = (top + bottom) / 2;
          const upper = classify([x - half, x], [middle, top]);
          const lower = classify([x, x + half], [bottom, middle]);
          if (!upper.clear || !lower.clear) throw new Error(`${where}: cannot tell the category`);
          result[isoDate(day)] = upper.code;
          result[isoDate(day + 7)] = lower.code;
        } else {
          if (!cell.clear) throw new Error(`${where}: cannot tell the category`);
          result[isoDate(day)] = cell.code;
        }
      }
    }
  });
  return result;
}

/** @param {number} startYear year of the October the calendar starts in */
export async function readCalendarPdf(bytes, startYear, label) {
  const loadingTask = getDocument({
    data: new Uint8Array(bytes),
    verbosity: 0,
    cMapUrl: `${pdfjsDir}/cmaps/`,
    cMapPacked: true,
    standardFontDataUrl: `${pdfjsDir}/standard_fonts/`,
    wasmUrl: `${pdfjsDir}/wasm/`,
  });
  try {
    const document = await loadingTask.promise;
    if (document.numPages !== 2) throw new Error(`${label}: expected 2 pages, found ${document.numPages}`);
    const result = {};
    for (let i = 0; i < 2; i++) {
      const page = await document.getPage(i + 1);
      const size = [page.view[2] - page.view[0], page.view[3] - page.view[1]];
      if (!isClose(size, PAGE_SIZE, 1) || page.view[0] !== 0 || page.view[1] !== 0) {
        throw new Error(`${label}: unexpected page size ${size}`);
      }
      Object.assign(result, readPage(await renderPage(page), i, startYear, `${label} p.${i + 1}`));
    }
    return result;
  } finally {
    await loadingTask.destroy();
  }
}
