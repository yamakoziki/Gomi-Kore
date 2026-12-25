import { describe, expect, it } from "vitest";
import type { AreaMappingData, CalendarData, CategoriesData } from "./types";
import sapporoCalendar from "../data/sapporo/calendar.json";
import sapporoCategories from "../data/sapporo/categories.json";
import sapporoAreas from "../data/sapporo/area-mapping.json";
import otaruCalendar from "../data/otaru/calendar.json";
import otaruCategories from "../data/otaru/categories.json";
import otaruAreas from "../data/otaru/area-mapping.json";
import ebetsuCalendar from "../data/ebetsu/calendar.json";
import ebetsuCategories from "../data/ebetsu/categories.json";
import ebetsuAreas from "../data/ebetsu/area-mapping.json";

// Sapporo's data has an undocumented "0" in winter, in the weeks that are used for
// branches and leaves the rest of the year. The app shows it as "no collection".
const EXTRA_CODES = ["0"];

// The calendars are committed by the refresh workflows without review, and the
// deploy runs the tests first, so this is what keeps broken data off the site.
describe.each([
  ["sapporo", sapporoCalendar, sapporoCategories, sapporoAreas],
  ["otaru", otaruCalendar, otaruCategories, otaruAreas],
  ["ebetsu", ebetsuCalendar, ebetsuCategories, ebetsuAreas],
])("bundled calendar data of %s", (_code, calendarJson, categoriesJson, areasJson) => {
  const calendar = calendarJson as unknown as CalendarData;
  const categories = categoriesJson as unknown as CategoriesData;
  const areaMapping = areasJson as unknown as AreaMappingData;

  it("has every date of its period exactly once, with the right weekday", () => {
    const start = Date.parse(calendar.periodStart);
    const length = (Date.parse(calendar.periodEnd) - start) / 86_400_000 + 1;
    const expected = Array.from({ length }, (_, i) => {
      const date = new Date(start + i * 86_400_000);
      return `${date.toISOString().slice(0, 10)} ${"日月火水木金土"[date.getUTCDay()]}`;
    });
    expect(calendar.days.map((day) => `${day.date} ${day.weekday}`)).toEqual(expected);
  });

  it("only uses known category codes, and covers every selectable area", () => {
    const known = new Set<unknown>([null, ...EXTRA_CODES, ...categories.categories.map((c) => c.code)]);
    const columns = new Set(areaMapping.areas.map((area) => area.columnName));
    const problems = calendar.days.flatMap((day) => [
      ...[...columns].filter((column) => !(column in day.areas)).map((column) => `${day.date} ${column}: missing`),
      ...Object.entries(day.areas)
        .filter(([, code]) => !known.has(code))
        .map(([column, code]) => `${day.date} ${column}: ${code}`),
    ]);
    expect(problems).toEqual([]);
  });
});
