/*
Copyright 2026 InterCom contributors

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { describe, expect, it } from "vitest";

import {
  arrangeSpotlightLandscape,
  gap,
  stripTileHeight,
  stripTileWidth,
} from "./spotlightLandscapeArrangement";

/** Where the group of spotlight and strip starts and ends. */
function group(
  width: number,
  a: ReturnType<typeof arrangeSpotlightLandscape>,
): { left: number; spotlightRight: number; stripLeft: number; right: number } {
  const total = a.spotlightWidth + gap + a.stripWidth;
  const left = (width - total) / 2;
  return {
    left,
    spotlightRight: left + a.spotlightWidth,
    stripLeft: left + a.spotlightWidth + gap,
    right: left + total,
  };
}

describe("arrangeSpotlightLandscape", () => {
  it("gives the spotlight all the width a normal window has, as upstream's layout did", () => {
    const a = arrangeSpotlightLandscape(1200, 656, 3);
    expect(a.spotlightWidth).toBe(1200 - 3 * gap - stripTileWidth);
    expect(a.stripColumns).toBe(1);
    expect(a.stripWidth).toBe(stripTileWidth);
    expect(a.inlineInset).toBe(gap);
    expect(a.stripPadding).toEqual({ start: 0, end: 0 });
    expect(a.spotlightClearance).toBe(0);
  });

  it("keeps the strip beside the spotlight in a very wide and short call, the two centred", () => {
    const a = arrangeSpotlightLandscape(2575, 410, 2);
    // The spotlight is as wide as its widest shape at the full height
    expect(a.spotlightWidth).toBeCloseTo((410 * 17) / 9);
    expect(a.stripColumns).toBe(1);
    const g = group(2575, a);
    // The usual gap between the two, and the same space on either side
    expect(g.stripLeft - g.spotlightRight).toBe(gap);
    expect(g.left).toBeCloseTo(2575 - g.right);
    expect(a.inlineInset).toBeCloseTo(g.left);
  });

  it("gives a strip too long for a wide and short call more columns out of the spare width", () => {
    const a = arrangeSpotlightLandscape(2560, 420, 4, { top: 0, bottom: 88 });
    expect(a.stripColumns).toBe(2);
    expect(a.stripWidth).toBe(2 * stripTileWidth + gap);
    // Not at the spotlight's cost
    expect(a.spotlightWidth).toBeCloseTo((420 * 17) / 9);
    // Two rows fit above the controls: nothing to scroll
    const rows = 2 * stripTileHeight + gap;
    expect(420 - a.stripPadding.start - a.stripPadding.end).toBeGreaterThan(
      rows,
    );
  });

  it("never takes a strip column from a spotlight that can use the width", () => {
    // Flat, but the spotlight fills the width at this height
    const a = arrangeSpotlightLandscape(1100, 560, 4, { top: 0, bottom: 88 });
    expect(a.stripColumns).toBe(1);
    expect(a.spotlightWidth).toBe(1100 - 3 * gap - stripTileWidth);
    expect(a.inlineInset).toBe(gap);
  });

  it("puts the strip above the controls, as near the middle as it can be", () => {
    const height = 420;
    const bottom = 88;
    const a = arrangeSpotlightLandscape(2560, height, 2, { top: 0, bottom });
    const strip = 2 * stripTileHeight + gap;
    // The tiles are centred between the paddings
    const top =
      a.stripPadding.start +
      (height - a.stripPadding.start - a.stripPadding.end - strip) / 2;
    expect(top + strip).toBe(height - bottom);
    expect(top).toBeGreaterThan(0);
  });

  it("centres a strip that is clear of the controls anyway", () => {
    const a = arrangeSpotlightLandscape(2560, 600, 2, { top: 0, bottom: 88 });
    expect(a.stripPadding).toEqual({ start: 0, end: 0 });
  });

  it("keeps a strip too long for the call clear of the controls at either end, to be scrolled", () => {
    const a = arrangeSpotlightLandscape(1100, 560, 4, { top: 40, bottom: 88 });
    expect(a.stripPadding).toEqual({ start: 40, end: 88 });
  });

  it("keeps the strip below controls at the top", () => {
    const height = 600;
    const a = arrangeSpotlightLandscape(2560, height, 2, {
      top: 200,
      bottom: 0,
    });
    const strip = 2 * stripTileHeight + gap;
    const top =
      a.stripPadding.start +
      (height - a.stripPadding.start - a.stripPadding.end - strip) / 2;
    expect(top).toBe(200);
  });

  it("says how much of the spotlight's foot the controls cover", () => {
    // Full height: all of the controls' height
    expect(
      arrangeSpotlightLandscape(2560, 420, 2, { top: 0, bottom: 88 })
        .spotlightClearance,
    ).toBe(88);
    // A narrow spotlight with room under it: less, or nothing
    const narrow = arrangeSpotlightLandscape(900, 560, 2, {
      top: 0,
      bottom: 88,
    });
    const tileHeight = (narrow.spotlightWidth * 3) / 4;
    expect(narrow.spotlightClearance).toBeGreaterThan(0);
    expect(narrow.spotlightClearance).toBeCloseTo(88 - (560 - tileHeight) / 2);
    expect(
      arrangeSpotlightLandscape(600, 560, 2, { top: 0, bottom: 88 })
        .spotlightClearance,
    ).toBe(0);
  });

  it("does not give the spotlight a negative width in a tiny call", () => {
    const a = arrangeSpotlightLandscape(150, 300, 2);
    expect(a.spotlightWidth).toBe(0);
    expect(a.stripColumns).toBe(1);
  });
});
