/*
Copyright 2026 InterCom contributors

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import {
  type RefObject,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";

import {
  clampZoom,
  MAX_ZOOM,
  middle,
  MIN_ZOOM,
  NO_ZOOM,
  panBy,
  type Point,
  pictureRect,
  type Rect,
  type Size,
  wheelScale,
  ZOOM_STEP,
  zoomAt,
  type ZoomState,
  zoomTransform,
} from "./shareZoom";
import { INTERACTIVE } from "./TileFocus";
import { diag } from "../diagnostics/diag";

/** How far a pointer moves before a press is a drag rather than a click. */
const DRAG_THRESHOLD_PX = 4;

/** Where the keys do nothing to the picture: typing, a menu, a dialog. */
const TYPING =
  "input, textarea, select, [contenteditable='true'], [role='dialog'], [role='menu'], [role='listbox']";

export interface ShareZoom {
  /** The scale shown, to a tenth; 1 while not zoomed. */
  scale: number;
  reset: () => void;
}

interface Options {
  /** Whether the picture may be zoomed now: a share shown focused or full screen. */
  enabled: boolean;
  /** Whether + - and 0 zoom it: it is the one focused, or full screen. */
  keys: boolean;
  /** How the video fits its box. */
  fit: "contain" | "cover";
}

const isInteractive = (target: EventTarget | null): boolean =>
  target instanceof Element && target.closest(INTERACTIVE) !== null;

/**
 * Zoom and pan on a share shown large: the wheel or a pinch (on a touchpad, a
 * wheel with Ctrl; on a touch screen, two fingers) zooms from 1× to 4× around
 * the pointer, a drag moves the zoomed picture, a double click goes back to
 * the whole picture (instead of leaving or entering full screen), and so do
 * 0, + and - from the keyboard. Only the video's transform changes, so
 * nothing is received or laid out again; a click that ends a drag, and any
 * click while zoomed, is the zoom's rather than the tile's focus toggle.
 *
 * @param tile - the tile, which takes the gestures
 * @param video - the video element, which is transformed
 */
export function useShareZoom(
  tile: RefObject<HTMLElement | null>,
  video: RefObject<HTMLVideoElement | null>,
  { enabled, keys, fit }: Options,
): ShareZoom {
  const state = useRef<ZoomState>(NO_ZOOM);
  const [scale, setScale] = useState(1);

  const geometry = useCallback((): { box: Size; rect: Rect } | null => {
    const element = video.current;
    if (element === null) return null;
    // The element's own box, which a transform leaves as it is
    const box = { width: element.clientWidth, height: element.clientHeight };
    const picture =
      element.videoWidth > 0
        ? { width: element.videoWidth, height: element.videoHeight }
        : undefined;
    return { box, rect: pictureRect(box, picture, fit) };
  }, [video, fit]);

  const apply = useCallback(
    (next: ZoomState): void => {
      const was = state.current;
      state.current = next;
      const element = video.current;
      if (element !== null) {
        element.style.transform = zoomTransform(next);
        element.style.transformOrigin = next.scale > 1 ? "0 0" : "";
      }
      tile.current?.setAttribute("data-zoomed", String(next.scale > 1));
      setScale(Math.round(next.scale * 10) / 10);
      if (was.scale > 1 !== next.scale > 1)
        diag("share_zoom", { zoomed: next.scale > 1 });
    },
    [tile, video],
  );

  const reset = useCallback(() => apply(NO_ZOOM), [apply]);

  // A point of the pointer's in the video's box, which the transform leaves
  // where it is: the box is its parent's
  const local = useCallback(
    (clientX: number, clientY: number): Point | null => {
      const box = video.current?.parentElement?.getBoundingClientRect();
      return box ? { x: clientX - box.left, y: clientY - box.top } : null;
    },
    [video],
  );

  useEffect(() => {
    const element = tile.current;
    if (!enabled || element === null) return;
    element.setAttribute("data-zoomable", "true");

    const onWheel = (e: WheelEvent): void => {
      if (isInteractive(e.target)) return;
      const g = geometry();
      const point = local(e.clientX, e.clientY);
      if (g === null || point === null) return;
      // The page and the strip of tiles do not scroll under a zoom
      e.preventDefault();
      apply(
        zoomAt(
          state.current,
          wheelScale(state.current.scale, e.deltaY, e.deltaMode, e.ctrlKey),
          point,
          g.box,
          g.rect,
        ),
      );
    };

    const pointers = new Map<number, Point>();
    let gesture:
      | { kind: "pan"; last: Point; moved: number }
      | {
          kind: "pinch";
          distance: number;
          middle: Point;
          from: ZoomState;
        }
      | null = null;
    // The click a drag ends with, and every click while zoomed, is the zoom's
    let swallowClick = false;
    const pinchOf = (): { distance: number; middle: Point } | null => {
      const [a, b] = [...pointers.values()];
      if (a === undefined || b === undefined) return null;
      const mid = local((a.x + b.x) / 2, (a.y + b.y) / 2);
      return mid === null
        ? null
        : { distance: Math.hypot(a.x - b.x, a.y - b.y), middle: mid };
    };

    const onPointerDown = (e: PointerEvent): void => {
      if (e.button !== 0 || isInteractive(e.target)) return;
      swallowClick = state.current.scale > 1;
      pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (pointers.size === 2) {
        const pinch = pinchOf();
        if (pinch !== null && pinch.distance > 0)
          gesture = { kind: "pinch", ...pinch, from: state.current };
      } else if (pointers.size === 1 && state.current.scale > 1) {
        gesture = {
          kind: "pan",
          last: { x: e.clientX, y: e.clientY },
          moved: 0,
        };
        // The drag goes on outside the tile; not for a pointer the browser
        // does not know (one made up)
        try {
          element.setPointerCapture(e.pointerId);
        } catch {
          // Followed within the tile only
        }
      }
    };

    const onPointerMove = (e: PointerEvent): void => {
      if (!pointers.has(e.pointerId)) return;
      pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      const g = geometry();
      if (g === null || gesture === null) return;
      if (gesture.kind === "pinch") {
        const pinch = pinchOf();
        if (pinch === null) return;
        const { from } = gesture;
        const next = Math.min(
          MAX_ZOOM,
          Math.max(MIN_ZOOM, (from.scale * pinch.distance) / gesture.distance),
        );
        // What was under the fingers' middle stays under it as it moves
        apply(
          clampZoom(
            {
              scale: next,
              x:
                pinch.middle.x -
                ((gesture.middle.x - from.x) * next) / from.scale,
              y:
                pinch.middle.y -
                ((gesture.middle.y - from.y) * next) / from.scale,
            },
            g.box,
            g.rect,
          ),
        );
        swallowClick = true;
        return;
      }
      const dx = e.clientX - gesture.last.x;
      const dy = e.clientY - gesture.last.y;
      gesture.last = { x: e.clientX, y: e.clientY };
      gesture.moved += Math.abs(dx) + Math.abs(dy);
      if (gesture.moved > DRAG_THRESHOLD_PX) {
        swallowClick = true;
        element.setAttribute("data-dragging", "true");
      }
      apply(panBy(state.current, dx, dy, g.box, g.rect));
    };

    const onPointerEnd = (e: PointerEvent): void => {
      if (!pointers.delete(e.pointerId)) return;
      element.removeAttribute("data-dragging");
      // One finger left of a pinch goes on as a drag
      const [rest] = [...pointers.values()];
      gesture =
        rest !== undefined && state.current.scale > 1
          ? { kind: "pan", last: rest, moved: DRAG_THRESHOLD_PX + 1 }
          : null;
    };

    const onClickCapture = (e: MouseEvent): void => {
      if (!swallowClick || isInteractive(e.target)) return;
      swallowClick = false;
      // The tile's focus toggle leaves a click alone that is prevented
      e.preventDefault();
    };

    const onDoubleClickCapture = (e: MouseEvent): void => {
      if (state.current.scale <= 1 || isInteractive(e.target)) return;
      // Back to the whole picture, rather than in or out of full screen
      e.preventDefault();
      e.stopPropagation();
      apply(NO_ZOOM);
    };

    const onKeyDown = (e: KeyboardEvent): void => {
      if (!keys || e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey)
        return;
      if (e.target instanceof Element && e.target.closest(TYPING) !== null)
        return;
      // Not a page of the spotlight that is out of view
      if (element.closest("[aria-hidden='true']") !== null) return;
      const g = geometry();
      if (g === null) return;
      const at = middle(g.box);
      const now = state.current;
      let next: ZoomState;
      if (e.key === "+" || e.key === "=")
        next = zoomAt(now, now.scale * ZOOM_STEP, at, g.box, g.rect);
      else if (e.key === "-" || e.key === "_")
        next = zoomAt(now, now.scale / ZOOM_STEP, at, g.box, g.rect);
      else if (e.key === "0") next = NO_ZOOM;
      else return;
      e.preventDefault();
      apply(next);
    };

    // The box or the picture changed size: the zoom stays within it
    const reclamp = (): void => {
      const g = geometry();
      if (g !== null && state.current.scale > 1)
        apply(clampZoom(state.current, g.box, g.rect));
    };
    const resizes =
      typeof ResizeObserver === "function" ? new ResizeObserver(reclamp) : null;
    resizes?.observe(element);
    const videoElement = video.current;
    videoElement?.addEventListener("resize", reclamp);

    element.addEventListener("wheel", onWheel, { passive: false });
    element.addEventListener("pointerdown", onPointerDown);
    element.addEventListener("pointermove", onPointerMove);
    element.addEventListener("pointerup", onPointerEnd);
    element.addEventListener("pointercancel", onPointerEnd);
    element.addEventListener("click", onClickCapture, true);
    element.addEventListener("dblclick", onDoubleClickCapture, true);
    window.addEventListener("keydown", onKeyDown);
    return (): void => {
      element.removeAttribute("data-zoomable");
      element.removeAttribute("data-dragging");
      resizes?.disconnect();
      videoElement?.removeEventListener("resize", reclamp);
      element.removeEventListener("wheel", onWheel);
      element.removeEventListener("pointerdown", onPointerDown);
      element.removeEventListener("pointermove", onPointerMove);
      element.removeEventListener("pointerup", onPointerEnd);
      element.removeEventListener("pointercancel", onPointerEnd);
      element.removeEventListener("click", onClickCapture, true);
      element.removeEventListener("dblclick", onDoubleClickCapture, true);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [enabled, keys, tile, video, geometry, apply, local]);

  // Not zoomable any more (out of focus, out of full screen): the whole picture
  useEffect(() => {
    if (!enabled && state.current !== NO_ZOOM) apply(NO_ZOOM);
  }, [enabled, apply]);

  return { scale, reset };
}
