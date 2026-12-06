/*
Copyright 2026 InterCom contributors

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { type HostDisplay, type SharedSource } from "../shareCaptureHost";

/** A clockwise turn of a shared screen's picture, in degrees. */
export type ShareRotation = 0 | 90 | 180 | 270;

export const SHARE_ROTATIONS: ShareRotation[] = [0, 90, 180, 270];

export function isShareRotation(value: unknown): value is ShareRotation {
  return SHARE_ROTATIONS.includes(value as ShareRotation);
}

interface Size {
  width: number;
  height: number;
}

/** How a rotation was found out. */
export type RotationDetection =
  /** The compositor named the shared monitor and how it is turned. */
  | "compositor"
  /** The host named the shared display. */
  | "display"
  /** Only one way to turn it fits every display the picture could be. */
  | "displays";

export interface DetectedRotation {
  rotation: ShareRotation;
  via: RotationDetection;
}

/**
 * The turn a display's frames need to be upright. A capturer that hands the
 * display over as the user sees it (X11, Windows, macOS, KWin, Mutter, newer
 * Hyprland) gives frames turned like the display, and they need none. One
 * that hands over the panel's own buffer (wlroots, Hyprland before 0.57)
 * gives a portrait display's frames in landscape: they are turned back by
 * the display's rotation. Which of the two it is shows in the frame's shape.
 * A display turned upside down has the same shape either way: where the
 * capturer is not known to hand frames over upright, that cannot be told.
 * @param display - with its rotation clockwise and its size as it is turned
 * @param uprightUnlessShapeSays - whether frames of the same shape are known
 *   to be upright: the display was named by the host, whose capturers all
 *   hand over upright frames
 */
export function rotationForDisplay(
  display: HostDisplay,
  frame: Size,
  uprightUnlessShapeSays: boolean,
): ShareRotation | undefined {
  const rotation = display.rotation;
  if (rotation === 0) return 0;
  if (rotation === 180) return uprightUnlessShapeSays ? 0 : undefined;
  const displayPortrait = display.height > display.width;
  const framePortrait = frame.height > frame.width;
  if (display.height === display.width || frame.height === frame.width)
    return uprightUnlessShapeSays ? 0 : undefined;
  if (displayPortrait === framePortrait) return 0;
  return ((360 - rotation) % 360) as ShareRotation;
}

const ASPECT_TOLERANCE = 0.02;

/** Whether a frame could be a display's, turned or not (scaled down or not). */
function couldBe(display: HostDisplay, frame: Size): boolean {
  const aspect = frame.width / frame.height;
  const same = display.width / display.height;
  const turned = display.height / display.width;
  const near = (a: number, b: number): boolean =>
    Math.abs(a - b) / b <= ASPECT_TOLERANCE;
  return near(aspect, same) || near(aspect, turned);
}

/**
 * How the picture of a shared screen has to be turned to be upright, where
 * that can be found out; undefined where it cannot (then the user's own
 * choice, remembered per screen, is all there is). A window is never turned.
 */
export function detectShareRotation(
  source: SharedSource,
  frame: Size | undefined,
): DetectedRotation | undefined {
  if (source.kind === "window") return { rotation: 0, via: "display" };
  if (source.monitor && isShareRotation(source.monitor.correction))
    return { rotation: source.monitor.correction, via: "compositor" };
  if (frame === undefined || frame.width <= 0 || frame.height <= 0)
    return undefined;
  if (source.display) {
    const rotation = rotationForDisplay(source.display, frame, true);
    return rotation === undefined ? undefined : { rotation, via: "display" };
  }
  // Wayland's portal does not say which screen was picked: every display the
  // picture could be is a candidate, and they have to agree
  const candidates = source.displays.filter((d) => couldBe(d, frame));
  if (candidates.length === 0) return undefined;
  const rotations = new Set(
    candidates.map((d) => rotationForDisplay(d, frame, false)),
  );
  if (rotations.size !== 1) return undefined;
  const [rotation] = rotations;
  return rotation === undefined ? undefined : { rotation, via: "displays" };
}

/**
 * Whether the user is offered to turn the share's picture: a screen, or a
 * source of which the picker does not say what it is (Wayland) and whose
 * picture is shaped like one of the displays.
 */
export function canRotateShare(
  source: SharedSource | undefined,
  frame: Size | undefined,
): boolean {
  if (source === undefined) return false;
  if (source.kind === "screen") return true;
  if (source.kind === "window") return false;
  return (
    source.monitor !== undefined ||
    (frame !== undefined && source.displays.some((d) => couldBe(d, frame)))
  );
}

/**
 * What a turn chosen for a screen is remembered under: the compositor's or
 * the host's name for the screen where there is one, else what the picker
 * calls it and its size (Wayland's portal names no screen; two screens of the
 * same size are one there).
 */
export function shareRotationKey(
  source: SharedSource,
  frame: Size | undefined,
): string {
  if (source.monitor) return `monitor:${source.monitor.name}`;
  if (source.display)
    return `display:${source.display.id}:${source.display.label}`;
  const size =
    frame === undefined
      ? "?"
      : `${Math.max(frame.width, frame.height)}x${Math.min(frame.width, frame.height)}`;
  return `screen:${source.name}:${size}`;
}

/** At most this many screens are remembered; the oldest go first. */
const MAX_REMEMBERED = 32;

/** The remembered turns with one more, or one less where it is undefined. */
export function rememberShareRotation(
  remembered: Record<string, number>,
  key: string,
  rotation: ShareRotation | undefined,
): Record<string, number> {
  const entries = Object.entries(remembered).filter(
    ([k, v]) => k !== key && isShareRotation(v),
  );
  if (rotation !== undefined) entries.push([key, rotation]);
  return Object.fromEntries(entries.slice(-MAX_REMEMBERED));
}

/** The turn a share is sent with: the user's for this screen, else the one found out. */
export function effectiveShareRotation(
  remembered: Record<string, number>,
  key: string,
  detected: DetectedRotation | undefined,
): ShareRotation {
  const own = remembered[key];
  if (isShareRotation(own)) return own;
  return detected?.rotation ?? 0;
}

/** The size of the picture once turned. */
export function rotatedSize(size: Size, rotation: ShareRotation): Size {
  return rotation % 180 === 0
    ? size
    : { width: size.height, height: size.width };
}
