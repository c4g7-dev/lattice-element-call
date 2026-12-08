/*
Copyright 2026 InterCom contributors

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

/**
 * Zooming into a share shown large: the picture is scaled around a point
 * and moved, as `translate(x, y) scale(scale)` with its origin at the top
 * left corner of the box it is shown in. The picture never leaves a black
 * edge inside the box where it is larger than the box, and stays centred
 * where it is smaller.
 */
export interface ZoomState {
  scale: number;
  x: number;
  y: number;
}

export const NO_ZOOM: ZoomState = { scale: 1, x: 0, y: 0 };
export const MIN_ZOOM = 1;
export const MAX_ZOOM = 4;
/** What one press of + or - multiplies the scale by. */
export const ZOOM_STEP = 1.25;

export interface Size {
  width: number;
  height: number;
}

export interface Point {
  x: number;
  y: number;
}

/** Where the picture lies in its box, unzoomed. */
export interface Rect extends Point, Size {}

/**
 * Where a picture of this size lies in a box of that size, fitted as the
 * video element fits it; the whole box while its size is not known yet.
 */
export function pictureRect(
  box: Size,
  picture: Size | undefined,
  fit: "contain" | "cover" = "contain",
): Rect {
  if (
    picture === undefined ||
    picture.width <= 0 ||
    picture.height <= 0 ||
    box.width <= 0 ||
    box.height <= 0
  )
    return { x: 0, y: 0, ...box };
  const ratio = (fit === "cover" ? Math.max : Math.min)(
    box.width / picture.width,
    box.height / picture.height,
  );
  const width = picture.width * ratio;
  const height = picture.height * ratio;
  return {
    x: (box.width - width) / 2,
    y: (box.height - height) / 2,
    width,
    height,
  };
}

const clampScale = (scale: number): number =>
  Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, scale));

/** The offset on one axis that keeps the picture over the box. */
function clampAxis(
  offset: number,
  scale: number,
  box: number,
  start: number,
  length: number,
): number {
  const scaled = length * scale;
  if (scaled <= box) return (box - scaled) / 2 - start * scale;
  return Math.min(
    -start * scale,
    Math.max(box - (start + length) * scale, offset),
  );
}

/** Keeps the picture over the box at its scale; no zoom at all at 1. */
export function clampZoom(state: ZoomState, box: Size, rect: Rect): ZoomState {
  const scale = clampScale(state.scale);
  if (scale <= MIN_ZOOM) return NO_ZOOM;
  return {
    scale,
    x: clampAxis(state.x, scale, box.width, rect.x, rect.width),
    y: clampAxis(state.y, scale, box.height, rect.y, rect.height),
  };
}

/**
 * Scales to `scale` around a point of the box (the pointer, the middle of a
 * pinch): what is under the point stays under it, as far as the picture
 * allows.
 */
export function zoomAt(
  state: ZoomState,
  scale: number,
  point: Point,
  box: Size,
  rect: Rect,
): ZoomState {
  const next = clampScale(scale);
  const factor = next / state.scale;
  return clampZoom(
    {
      scale: next,
      x: point.x - (point.x - state.x) * factor,
      y: point.y - (point.y - state.y) * factor,
    },
    box,
    rect,
  );
}

/** Moves the zoomed picture by a drag of the pointer. */
export function panBy(
  state: ZoomState,
  dx: number,
  dy: number,
  box: Size,
  rect: Rect,
): ZoomState {
  return clampZoom(
    { scale: state.scale, x: state.x + dx, y: state.y + dy },
    box,
    rect,
  );
}

/**
 * The scale a turn of the wheel leads to: in proportion to how far it
 * turns, so that a mouse's notches and a touchpad's smooth scrolling both
 * feel even. A pinch on a touchpad comes as a wheel with Ctrl held and
 * small steps, which count for more.
 */
export function wheelScale(
  scale: number,
  deltaY: number,
  deltaMode: number,
  pinch: boolean,
): number {
  // Lines and pages to pixels, near enough
  const pixels =
    deltaMode === 1 ? deltaY * 16 : deltaMode === 2 ? deltaY * 400 : deltaY;
  // A mouse notch is about 100 pixels: about 1.2 times per notch
  const rate = pinch ? 0.01 : 0.0018;
  return clampScale(scale * Math.exp(-pixels * rate));
}

/** The middle of the box, where the keys zoom around. */
export const middle = (box: Size): Point => ({
  x: box.width / 2,
  y: box.height / 2,
});

/** The transform that shows a zoom; none at 1. */
export function zoomTransform(state: ZoomState): string {
  if (state.scale <= MIN_ZOOM) return "";
  return `translate(${state.x}px, ${state.y}px) scale(${state.scale})`;
}

/** The scale as the indicator says it: 1.3×, 2×. */
export function formatZoom(scale: number): string {
  const rounded = Math.round(scale * 10) / 10;
  return `${Number.isInteger(rounded) ? rounded : rounded.toFixed(1)}×`;
}
