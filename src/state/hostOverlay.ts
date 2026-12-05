/*
Copyright 2026 InterCom contributors

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { BehaviorSubject, type Observable, type Subscription } from "rxjs";

import { type Behavior } from "./Behavior";

/** A rectangle in the host window, in CSS pixels. */
export type OverlayRect = {
  x: number;
  y: number;
  width: number;
  height: number;
};

export type OverlaySize = { width: number; height: number };

/**
 * Where the call is while its frame covers the host's window: the place the
 * call had before, and how large the window (and so the frame) is.
 */
export type OverlayPlacement = {
  /** Absent where the call has no place of its own right now. */
  rect?: OverlayRect;
  window: OverlaySize;
};

/** What the host says about the overlay while it is open. */
export type OverlayEvent =
  | { op: "layout"; placement: OverlayPlacement | undefined }
  | { op: "dismiss" };

/**
 * The host's side of the overlay: a host that has one gives the call's frame
 * its whole window for as long as a dialog of the call is open.
 */
export interface HostOverlayChannel {
  /** Resolves to undefined where the host has no overlay to give. */
  open(): Promise<OverlayPlacement | undefined>;
  /** Never rejects. */
  close(): Promise<void>;
  events$: Observable<OverlayEvent>;
}

const finite = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value);

function parseSize(value: unknown): OverlaySize | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const { width, height } = value as Record<string, unknown>;
  return finite(width) && finite(height) && width > 0 && height > 0
    ? { width, height }
    : undefined;
}

/** Reads what the host sent; anything that is not a placement is none. */
export function parseOverlayPlacement(
  data: unknown,
): OverlayPlacement | undefined {
  if (typeof data !== "object" || data === null) return undefined;
  const raw = data as Record<string, unknown>;
  if (raw.supported !== true) return undefined;
  const window = parseSize(raw.window);
  if (window === undefined) return undefined;
  const size = parseSize(raw.rect);
  const { x, y } = (raw.rect ?? {}) as Record<string, unknown>;
  return {
    window,
    ...(size !== undefined &&
      finite(x) &&
      finite(y) && { rect: { x, y, ...size } }),
  };
}

/** Reads a message of the host about the open overlay. */
export function parseOverlayEvent(data: unknown): OverlayEvent | undefined {
  if (typeof data !== "object" || data === null) return undefined;
  const op = (data as Record<string, unknown>).op;
  if (op === "dismiss") return { op };
  if (op === "layout") return { op, placement: parseOverlayPlacement(data) };
  return undefined;
}

export type HostOverlayPhase = "closed" | "opening" | "open" | "closing";

export type HostOverlayState = {
  phase: HostOverlayPhase;
  /**
   * Where the call belongs while the frame is the window's size. Kept while
   * closing, until the frame is small again.
   */
  placement?: OverlayPlacement;
  /**
   * The size of the call's frame when the overlay was asked for, in CSS
   * pixels: the size the call view keeps for as long as the overlay is not
   * closed, whatever size the frame has in the meantime. It follows the
   * host only where the call's place itself changed its size while the
   * overlay was open (the host's window was resized).
   */
  own?: OverlaySize;
  /**
   * Where the call was pinned the last time: the place for a frame that
   * grows before the host has said where the call is.
   */
  lastOrigin?: { x: number; y: number };
};

/** Within a pixel: what a frame of the call's size measures, rounded or not. */
const sameSize = (a: OverlaySize, b: OverlaySize): boolean =>
  Math.abs(a.width - b.width) <= 1 && Math.abs(a.height - b.height) <= 1;

/**
 * The place and size the call view is held at while the overlay is not
 * closed, for the stylesheet to apply as soon as the frame is larger than
 * the call (see `intercom.css`); undefined while it is closed.
 *
 * The rule is that the call view never changes its size or its place in the
 * host's window because of the overlay: nothing in the call is laid out
 * again, no tile moves. So from the moment the overlay is asked for until
 * it is closed and the frame is small again, the view keeps the size it
 * had (`own`), at the place the host named. It is set before the frame
 * grows, and the stylesheet decides by the frame's size alone whether it
 * applies: the frame that is drawn larger for the first time is drawn with
 * the call in place, before any script of the call has seen it grow, and
 * the one drawn small again is drawn as the call always is. Where the frame
 * grows before the host's answer came the place is the one of the last
 * time (or the frame's corner), and the size is right all the same.
 */
export function overlayArm(state: HostOverlayState): OverlayRect | undefined {
  if (state.phase === "closed") return undefined;
  const { placement } = state;
  const own = state.own ?? placement?.rect;
  if (own === undefined) return undefined;
  const origin = placement?.rect ?? state.lastOrigin ?? { x: 0, y: 0 };
  return { x: origin.x, y: origin.y, width: own.width, height: own.height };
}

/**
 * Whether the call view is left out of the picture while the overlay is not
 * closed: the call had neither a size nor a place in the host's window when
 * the overlay was asked for (it was folded away, or not shown at all). Its
 * frame is the window's size for the dialog, and a call laid out at that size
 * would be a view of the call the user never had; so none is drawn, nothing
 * in it is laid out again, and what is around the dialog is the host.
 */
export function overlayHidesCall(state: HostOverlayState): boolean {
  return state.phase !== "closed" && overlayArm(state) === undefined;
}

/**
 * Whether a frame of the given size covers the host's window, as the host
 * last told its size: what the frame of the call is from the moment the
 * host gives it the window for a dialog until it takes the window back.
 */
export function frameCoversWindow(
  state: HostOverlayState,
  frame: OverlaySize | undefined,
): boolean {
  return (
    state.placement !== undefined &&
    frame !== undefined &&
    sameSize(frame, state.placement.window)
  );
}

/**
 * Where the call view is drawn inside a frame of the given size: what the
 * stylesheet makes of {@link overlayArm}. Undefined where the view fills the
 * frame as always: the overlay is closed, or the frame has the call's size.
 */
export function overlayPin(
  state: HostOverlayState,
  frame: OverlaySize,
): OverlayRect | undefined {
  const arm = overlayArm(state);
  return arm === undefined || sameSize(frame, arm) ? undefined : arm;
}

export interface HostOverlay {
  /**
   * Holds the overlay open for a dialog. Several can hold it at once; the
   * host is asked when the first takes it and told when the last lets go.
   * @param onDismiss called when the host asks for the dialog to go (Escape
   *   pressed outside the call's frame); only the one that took it last is
   *   asked
   * @returns what lets go of it again
   */
  acquire(onDismiss?: () => void): () => void;
  state$: Behavior<HostOverlayState>;
  /** The frame is small again: the pin of a closed overlay can go. */
  settled(): void;
  destroy(): void;
}

/** How long a closed overlay keeps its pin when the frame never shrinks. */
export const OVERLAY_SETTLE_MS = 400;

/**
 * The overlay as the call sees it. Without a channel (standalone, a host
 * that is not InterCom) it stays closed and dialogs open inside the frame as
 * they always did.
 */
export function createHostOverlay(
  channel: HostOverlayChannel | undefined,
  setTimer: (fn: () => void, ms: number) => unknown = setTimeout,
  /** The size of the call's frame right now, in CSS pixels; undefined where there is none to ask */
  frameSize: () => OverlaySize | undefined = (): undefined => undefined,
): HostOverlay {
  const state$ = new BehaviorSubject<HostOverlayState>({ phase: "closed" });
  const holders: { onDismiss?: () => void }[] = [];
  // The host is asked in the order things happened, however fast a dialog
  // was opened and closed again
  let queue: Promise<void> = Promise.resolve();
  let generation = 0;
  let subscription: Subscription | undefined;

  let lastOrigin: { x: number; y: number } | undefined;
  const next = (state: HostOverlayState): void => {
    const rect = state.placement?.rect;
    if (rect !== undefined) lastOrigin = { x: rect.x, y: rect.y };
    state$.next(state.phase === "closed" ? state : { ...state, lastOrigin });
  };

  const open = (): void => {
    if (channel === undefined) return;
    const mine = ++generation;
    // The size the call has now is the size it keeps. Opened again before
    // the frame was small again: the size it kept until now.
    const before = state$.value;
    const own =
      before.phase === "closed" ? frameSize() : (before.own ?? frameSize());
    next({ phase: "opening", own });
    queue = queue.then(async () => {
      if (mine !== generation) return;
      let placement: OverlayPlacement | undefined;
      try {
        placement = await channel.open();
      } catch {
        placement = undefined;
      }
      if (mine !== generation) {
        // Let go of while the host was asked
        if (placement !== undefined) await channel.close().catch(() => {});
        return;
      }
      next(
        placement === undefined
          ? { phase: "closed" }
          : { phase: "open", placement, own },
      );
    });
  };

  const close = (): void => {
    if (channel === undefined) return;
    const mine = ++generation;
    const before = state$.value;
    if (before.phase !== "open") {
      // Never opened: the question still to be put is dropped by its
      // generation, the one being answered closes when it comes back
      next({ phase: "closed" });
      return;
    }
    next({ phase: "closing", placement: before.placement, own: before.own });
    queue = queue.then(async () => {
      await channel.close().catch(() => {});
      setTimer(() => {
        if (mine === generation) settled();
      }, OVERLAY_SETTLE_MS);
    });
  };

  const settled = (): void => {
    if (state$.value.phase === "closing") next({ phase: "closed" });
  };

  subscription = channel?.events$.subscribe((event) => {
    if (event.op === "dismiss") {
      holders.at(-1)?.onDismiss?.();
    } else if (state$.value.phase === "open") {
      // Without a placement the host took the overlay back (the call went
      // to a window of its own): the dialogs stay, inside the frame
      const before = state$.value;
      const was = before.placement?.rect;
      const now = event.placement?.rect;
      // The call's place changed its size (the host's window was resized):
      // that is the call's new size. A place that only moved leaves it alone.
      const resized =
        was !== undefined && now !== undefined && !sameSize(was, now);
      next(
        event.placement === undefined
          ? { phase: "closed" }
          : {
              phase: "open",
              placement: event.placement,
              own:
                resized && before.own !== undefined
                  ? { width: now.width, height: now.height }
                  : before.own,
            },
      );
    }
  });

  return {
    acquire: (onDismiss) => {
      const holder = { onDismiss };
      holders.push(holder);
      if (holders.length === 1) open();
      let released = false;
      return (): void => {
        if (released) return;
        released = true;
        holders.splice(holders.indexOf(holder), 1);
        if (holders.length === 0) close();
      };
    },
    state$,
    settled,
    destroy: (): void => {
      subscription?.unsubscribe();
      subscription = undefined;
      if (holders.length > 0) {
        holders.length = 0;
        close();
      }
    },
  };
}
