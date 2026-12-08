/*
Copyright 2026 InterCom contributors

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { describe, expect, it } from "vitest";

import {
  clampZoom,
  formatZoom,
  MAX_ZOOM,
  NO_ZOOM,
  panBy,
  pictureRect,
  wheelScale,
  zoomAt,
  zoomTransform,
} from "./shareZoom";

const box = { width: 1000, height: 500 };
// A 16:9 picture in a 2:1 box: bars at the sides
const rect = pictureRect(box, { width: 1920, height: 1080 });

/** Where a point of the box shows, through the zoom. */
const shown = (
  state: { scale: number; x: number; y: number },
  point: { x: number; y: number },
): { x: number; y: number } => ({
  x: state.x + point.x * state.scale,
  y: state.y + point.y * state.scale,
});

describe("the picture in its box", () => {
  it("lies as the video element fits it", () => {
    expect(rect.width).toBeCloseTo(888.89, 1);
    expect(rect.height).toBe(500);
    expect(rect.x).toBeCloseTo(55.56, 1);
    expect(rect.y).toBe(0);
    expect(pictureRect(box, { width: 1920, height: 1080 }, "cover")).toEqual({
      x: expect.closeTo(0, 6),
      y: expect.closeTo(-31.25, 2),
      width: expect.closeTo(1000, 6),
      height: expect.closeTo(562.5, 6),
    });
  });

  it("is the whole box while its size is not known", () => {
    expect(pictureRect(box, undefined)).toEqual({ x: 0, y: 0, ...box });
    expect(pictureRect(box, { width: 0, height: 0 })).toEqual({
      x: 0,
      y: 0,
      ...box,
    });
  });
});

describe("zooming", () => {
  it("keeps what is under the pointer under it", () => {
    const point = { x: 600, y: 200 };
    const zoomed = zoomAt(NO_ZOOM, 2, point, box, rect);
    expect(zoomed.scale).toBe(2);
    // The point of the picture that was at (600, 200) still is
    const under = { x: (point.x - zoomed.x) / 2, y: (point.y - zoomed.y) / 2 };
    expect(under.x).toBeCloseTo(600);
    expect(under.y).toBeCloseTo(200);
    // And again from there
    const further = zoomAt(zoomed, 3, point, box, rect);
    expect(shown(further, under).x).toBeCloseTo(600);
    expect(shown(further, under).y).toBeCloseTo(200);
  });

  it("goes from 1× to 4× and no further, and is no zoom at all at 1×", () => {
    expect(zoomAt(NO_ZOOM, 9, { x: 0, y: 0 }, box, rect).scale).toBe(MAX_ZOOM);
    expect(zoomAt(NO_ZOOM, 0.5, { x: 300, y: 100 }, box, rect)).toEqual(
      NO_ZOOM,
    );
    const zoomed = zoomAt(NO_ZOOM, 2, { x: 300, y: 100 }, box, rect);
    expect(zoomAt(zoomed, 1, { x: 900, y: 400 }, box, rect)).toEqual(NO_ZOOM);
  });

  it("never shows past the picture's edge where it is larger than the box", () => {
    // Zoomed at the very corner: the picture's corner stays at the box's
    const corner = zoomAt(NO_ZOOM, 2, { x: 0, y: 0 }, box, rect);
    expect(shown(corner, { x: rect.x, y: rect.y }).x).toBeCloseTo(0);
    expect(shown(corner, { x: rect.x, y: rect.y }).y).toBeCloseTo(0);
    const far = zoomAt(NO_ZOOM, 2, { x: 1000, y: 500 }, box, rect);
    const end = shown(far, { x: rect.x + rect.width, y: rect.y + rect.height });
    expect(end.x).toBeCloseTo(1000);
    expect(end.y).toBeCloseTo(500);
  });

  it("keeps a picture smaller than the box in its middle", () => {
    // Tall bars: at 1.05× the picture is still narrower than the box
    const narrow = pictureRect(box, { width: 500, height: 500 });
    const zoomed = zoomAt(NO_ZOOM, 1.05, { x: 900, y: 250 }, box, narrow);
    const left = shown(zoomed, { x: narrow.x, y: 0 }).x;
    const right = shown(zoomed, { x: narrow.x + narrow.width, y: 0 }).x;
    expect(left + right).toBeCloseTo(1000);
  });

  it("moves with a drag, as far as the picture goes", () => {
    const zoomed = zoomAt(NO_ZOOM, 2, { x: 500, y: 250 }, box, rect);
    const moved = panBy(zoomed, -50, 30, box, rect);
    expect(moved.x).toBeCloseTo(zoomed.x - 50);
    expect(moved.y).toBeCloseTo(zoomed.y + 30);
    const pushed = panBy(zoomed, 5000, 5000, box, rect);
    expect(pushed).toEqual(clampZoom({ ...zoomed, x: 1e9, y: 1e9 }, box, rect));
    expect(shown(pushed, { x: rect.x, y: rect.y }).x).toBeCloseTo(0);
    expect(shown(pushed, { x: rect.x, y: rect.y }).y).toBeCloseTo(0);
  });
});

describe("the wheel", () => {
  it("zooms in as it turns away and out as it turns back, evenly", () => {
    const notch = wheelScale(1, -100, 0, false);
    expect(notch).toBeGreaterThan(1.15);
    expect(notch).toBeLessThan(1.25);
    expect(wheelScale(notch, 100, 0, false)).toBeCloseTo(1);
    // Lines, as some mice count, near enough the same
    expect(wheelScale(1, -3, 1, false)).toBeCloseTo(
      wheelScale(1, -48, 0, false),
    );
  });

  it("counts a touchpad's pinch for more, and stays within 1× to 4×", () => {
    expect(wheelScale(1, -10, 0, true)).toBeGreaterThan(
      wheelScale(1, -10, 0, false),
    );
    expect(wheelScale(3.9, -1000, 0, true)).toBe(4);
    expect(wheelScale(1.1, 1000, 0, false)).toBe(1);
  });
});

it("shows the zoom as a transform and as a number", () => {
  expect(zoomTransform(NO_ZOOM)).toBe("");
  expect(zoomTransform({ scale: 2, x: -10, y: 5 })).toBe(
    "translate(-10px, 5px) scale(2)",
  );
  expect(formatZoom(2)).toBe("2×");
  expect(formatZoom(1.26)).toBe("1.3×");
  expect(formatZoom(4)).toBe("4×");
});
