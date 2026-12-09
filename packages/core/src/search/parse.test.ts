import { describe, expect, it } from "vitest";
import { dayString, loadFixture } from "../../fixtures";
import { parseDay, parseSearch, parseSize } from "./parse";
import { buildMatch, buildSearchWhere, escapeLike, isEmptySearch } from "./sql";

type Input = { fn: string; query?: string; repeat?: { unit: string; count: number }; value?: string; prefixLast?: boolean; now?: number };
const fixture = loadFixture<Input, any>("search");
const FNS = new Set(["parseSearch", "parseDay", "buildMatch", "isEmptySearch", "escapeLike", "searchWhere"]);

const queryOf = (i: Input): string => i.query ?? i.repeat!.unit.repeat(i.repeat!.count);

describe("search fixtures", () => {
  it.each(fixture.cases.filter((c) => FNS.has(c.input.fn)))("$name", ({ input, expect: want }) => {
    switch (input.fn) {
      case "parseSearch": {
        const p = parseSearch(queryOf(input));
        return expect({ ...p, before: dayString(p.before), after: dayString(p.after) }).toEqual({
          larger: null,
          smaller: null,
          ...want,
        });
      }
      case "parseDay": return expect(dayString(parseDay(input.value!))).toBe(want);
      case "buildMatch": return expect(buildMatch(parseSearch(input.query!).terms, input.prefixLast!)).toBe(want);
      case "isEmptySearch": return expect(isEmptySearch(parseSearch(input.query!))).toBe(want);
      case "escapeLike": return expect(escapeLike(input.value!)).toBe(want);
      case "searchWhere": { const w = buildSearchWhere(parseSearch(input.query!), input.now!); return expect({ sql: w.sql, params: w.params, excludeTrashSpam: w.excludeTrashSpam }).toEqual(want); }
    }
  });

  it("never throws on non-string input", () => {
    expect(() => parseSearch(undefined as unknown as string)).not.toThrow();
  });

  it("parses larger: and smaller: sizes and generates SQL conditions", () => {
    expect(parseSize("500")).toBe(500);
    expect(parseSize("500B")).toBe(500);
    expect(parseSize("10K")).toBe(10 * 1024);
    expect(parseSize("10KB")).toBe(10 * 1024);
    expect(parseSize("5M")).toBe(5 * 1024 ** 2);
    expect(parseSize("5MB")).toBe(5 * 1024 ** 2);
    expect(parseSize("1.5G")).toBe(Math.round(1.5 * 1024 ** 3));
    expect(parseSize("0")).toBeNull();
    expect(parseSize("-5M")).toBeNull();
    expect(parseSize("nope")).toBeNull();

    const p = parseSearch("larger:5MB smaller:20MB");
    expect(p.larger).toBe(5 * 1024 ** 2);
    expect(p.smaller).toBe(20 * 1024 ** 2);
    expect(isEmptySearch(p)).toBe(false);

    const w = buildSearchWhere(p, 0);
    expect(w.sql).toContain("m.size > ?");
    expect(w.sql).toContain("m.size < ?");
    expect(w.params).toEqual([5 * 1024 ** 2, 20 * 1024 ** 2]);

    // Invalid size falls back to plain search term
    const bad = parseSearch("larger:bogus");
    expect(bad.larger).toBeNull();
    expect(bad.terms).toEqual([{ text: "larger:bogus", phrase: false, negated: false }]);
  });
});
