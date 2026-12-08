/*
Copyright 2026 InterCom contributors

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import {
  type RefCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { Observable, distinctUntilChanged, fromEvent, map, merge } from "rxjs";

import { type HostBridge, useHostBridge } from "./HostBridge";
import {
  createHostOverlay,
  frameCoversWindow,
  type HostOverlay,
  type OverlayRect,
  type OverlaySize,
  overlayArm,
  overlayHidesCall,
  overlayPin,
  OVERLAY_SETTLE_MS,
  type HostOverlayState,
} from "./state/hostOverlay";
import { useRootElement } from "./RootElementContext";
import { diag } from "./diagnostics/diag";

const overlays = new WeakMap<HostBridge, HostOverlay>();

/**
 * The size of the frame the call is drawn in, to the fraction of a pixel:
 * the size the call view is held at while a dialog has the host's window.
 */
function frameSizeOf(doc: Document): OverlaySize | undefined {
  const { width, height } = doc.documentElement.getBoundingClientRect();
  return width > 0 && height > 0 ? { width, height } : undefined;
}

/** The one overlay of a host: every dialog of the call shares it. */
export function hostOverlayOf(bridge: HostBridge): HostOverlay {
  let overlay = overlays.get(bridge);
  if (overlay === undefined) {
    overlay = createHostOverlay(bridge.overlay, undefined, () =>
      typeof document === "undefined" ? undefined : frameSizeOf(document),
    );
    overlays.set(bridge, overlay);
  }
  return overlay;
}

/**
 * Whether a dialog that has the host's window is still to wait unseen: the
 * host has been asked, and the frame is not yet the window's size. A dialog
 * drawn meanwhile is drawn at the centre of the call, and then, the frame
 * grown, at the centre of the window.
 */
function dialogWaitsForHost(
  state: HostOverlayState,
  frame: OverlaySize | undefined,
): boolean {
  return (
    state.phase === "opening" ||
    (state.phase === "open" && !frameCoversWindow(state, frame))
  );
}

/**
 * Asks the host for its whole window while a dialog is open, so that the
 * dialog is not confined to the part of the window the call has. Where the
 * host has none to give, nothing changes.
 * @param onDismiss the host's request to close the dialog (Escape pressed
 *   while the focus was not in the call)
 * @returns whether the dialog is to wait unseen (see `intercom.css`): from
 *   the moment it opens until the first frame that covers the host's window,
 *   so that its first picture is in its place. Once seen it stays so until it
 *   is closed; a host that does not grow the frame has it seen inside the
 *   frame after a moment all the same.
 */
export function useHostOverlay(open: boolean, onDismiss?: () => void): boolean {
  const bridge = useHostBridge();
  const overlay = hostOverlayOf(bridge);
  const doc = useRootElement().ownerDocument;
  const dismiss = useRef(onDismiss);
  useEffect(() => {
    dismiss.current = onDismiss;
  }, [onDismiss]);
  const [seen, setSeen] = useState(false);
  // Before the picture is drawn, so that none is drawn of the dialog open
  // while the host has not been asked
  useLayoutEffect(() => {
    if (!open) return;
    const release = overlay.acquire(() => dismiss.current?.());
    const view = doc.defaultView;
    const check = (): void => {
      if (!dialogWaitsForHost(overlay.state$.value, frameSizeOf(doc)))
        setSeen(true);
    };
    const subscription = overlay.state$.subscribe(check);
    view?.addEventListener("resize", check);
    const late = setTimeout(() => setSeen(true), OVERLAY_SETTLE_MS);
    return (): void => {
      clearTimeout(late);
      subscription.unsubscribe();
      view?.removeEventListener("resize", check);
      release();
      setSeen(false);
    };
  }, [open, overlay, doc]);
  return open && bridge.overlay !== undefined && !seen;
}

/**
 * Whether a dialog of the call can be shown now. Where the call has room for
 * its dialogs (`inFrame`), always: the dialog asks for the host's window
 * itself (see {@link useHostOverlay}). Where it has none (a picture in a
 * corner of the host's window, folded away, not on screen), the host is asked
 * for its whole window for as long as the dialog is `wanted`, and the answer
 * is yes from the first frame that covers the window: the dialog is never
 * drawn in the corner, and nothing of the call moves. A host with no window to
 * give leaves the dialog waiting until the call has room for it.
 * @param onDismiss the host's request to close the dialog before it is shown
 */
export function useDialogOverHost(
  wanted: boolean,
  inFrame: boolean,
  onDismiss?: () => void,
): boolean {
  const overlay = hostOverlayOf(useHostBridge());
  const doc = useRootElement().ownerDocument;
  const dismiss = useRef(onDismiss);
  useEffect(() => {
    dismiss.current = onDismiss;
  }, [onDismiss]);
  const hold = wanted && !inFrame;
  const [covering, setCovering] = useState(false);
  useEffect(() => {
    if (!hold) return;
    const view = doc.defaultView;
    const check = (): void => {
      const state = overlay.state$.value;
      setCovering(
        state.phase === "open" && frameCoversWindow(state, frameSizeOf(doc)),
      );
    };
    const release = overlay.acquire(() => dismiss.current?.());
    const subscription = overlay.state$.subscribe(check);
    view?.addEventListener("resize", check);
    return (): void => {
      subscription.unsubscribe();
      view?.removeEventListener("resize", check);
      release();
      setCovering(false);
    };
  }, [hold, overlay, doc]);
  return inFrame || (hold && covering);
}

/** The attribute the stylesheet pins the call view by, on the page's root. */
export const OVERLAY_PIN_ATTRIBUTE = "data-intercom-overlay";

/** Sent on the document whenever the pin is set, moved or taken away. */
export const OVERLAY_PIN_EVENT = "intercom-overlay-pin";

/**
 * Says where the call view is held while the overlay is not closed, or takes
 * that away. The stylesheet applies it only while the frame is larger than
 * the view (see `intercom.css`), so it can be set while the frame is small.
 * @param hidden the call had no place in the host's window: none of it is
 *   drawn while the frame covers the window (see `overlayHidesCall`)
 */
export function applyOverlayPin(
  doc: Document,
  pin: OverlayRect | undefined,
  hidden = false,
): void {
  const root = doc.documentElement;
  const before = root.getAttribute("style");
  const attributeBefore = root.getAttribute(OVERLAY_PIN_ATTRIBUTE);
  if (pin === undefined) {
    if (hidden) root.setAttribute(OVERLAY_PIN_ATTRIBUTE, "hidden");
    else root.removeAttribute(OVERLAY_PIN_ATTRIBUTE);
    for (const name of ["x", "y", "width", "height"])
      root.style.removeProperty(`--intercom-pin-${name}`);
  } else {
    root.setAttribute(OVERLAY_PIN_ATTRIBUTE, "pinned");
    for (const [name, value] of Object.entries(pin))
      root.style.setProperty(`--intercom-pin-${name}`, `${value}px`);
  }
  if (
    root.getAttribute("style") !== before ||
    root.getAttribute(OVERLAY_PIN_ATTRIBUTE) !== attributeBefore
  )
    doc.dispatchEvent(new Event(OVERLAY_PIN_EVENT));
}

/** Whether the call view is held in place for the overlay. */
const isArmed = (doc: Document): boolean =>
  doc.documentElement.getAttribute(OVERLAY_PIN_ATTRIBUTE) === "pinned";

/** The call view the stylesheet holds in place: the page's #root. */
const pinnedView = (doc: Document): HTMLElement | null =>
  isArmed(doc) ? doc.getElementById("root") : null;

/**
 * Where the call view's top left corner is in its frame right now: the
 * frame's corner, unless the view is held at its place in a frame that has
 * the host's whole window.
 */
export function callViewOrigin(doc: Document): { x: number; y: number } {
  const view = pinnedView(doc);
  if (view === null) return { x: 0, y: 0 };
  const { left, top } = view.getBoundingClientRect();
  return { x: left, y: top };
}

/**
 * The top of the element Element Call positions its fixed grid against, as
 * {@link callViewOrigin} counts: the root element's, or the held call view's
 * where the root element is the page around it.
 */
export function callViewRootTop(rootElement: HTMLElement): number {
  const view = pinnedView(rootElement.ownerDocument);
  if (view !== null && rootElement !== view && rootElement.contains(view))
    return 0;
  return (
    rootElement.getBoundingClientRect().top -
    callViewOrigin(rootElement.ownerDocument).y
  );
}

/**
 * Keeps the call view where it was in the host's window while the call's
 * frame covers that window for a dialog: the call does not move or change
 * its size, and what is around it in the frame is see-through, so the host
 * shows under the dialog's backdrop. Mounted once, at the top of the app.
 */
export function useHostOverlayPin(): void {
  const overlay = hostOverlayOf(useHostBridge());
  const doc = useRootElement().ownerDocument;
  useEffect(() => {
    const view = doc.defaultView;
    if (view === null) return;
    let pinned = false;
    const update = (): void => {
      const state = overlay.state$.value;
      const hidden = overlayHidesCall(state);
      // Set as soon as the overlay is asked for, while the frame is small
      applyOverlayPin(doc, overlayArm(state), hidden);
      const frame = frameSizeOf(doc);
      // A call that is not drawn is in the way of nothing while the frame
      // does not cover the window (it has no size then, or is out of sight)
      const grown = hidden
        ? frameCoversWindow(state, frame)
        : frame !== undefined && overlayPin(state, frame) !== undefined;
      if (pinned !== grown) {
        pinned = grown;
        diag("host_overlay", { pinned, hidden, phase: state.phase });
      }
      // Closed and small again: nothing is left to keep in place
      if (state.phase === "closing" && !grown) overlay.settled();
    };
    const subscription = overlay.state$.subscribe(update);
    view.addEventListener("resize", update);
    return (): void => {
      subscription.unsubscribe();
      view.removeEventListener("resize", update);
      applyOverlayPin(doc, undefined);
    };
  }, [overlay, doc]);
}

const sameSize = (a: OverlaySize, b: OverlaySize): boolean =>
  a.width === b.width && a.height === b.height;

/**
 * A size the call's layout reads (of its root element, of the window), held
 * at the value it had for as long as the overlay holds the call view in
 * place: while a dialog has the host's window the frame is that window's
 * size, but the call is not, and nothing in it is laid out for the larger
 * size. Where the call's own size changes in the meantime (the host's window
 * was resized), the held size changes by as much.
 */
export function holdWhileOverlay$(
  overlay: HostOverlay,
  measure$: Observable<OverlaySize>,
): Observable<OverlaySize> {
  return new Observable<OverlaySize>((subscriber) => {
    let last: OverlaySize | undefined;
    let held: { size: OverlaySize; own: OverlaySize } | undefined;
    let measuring: { unsubscribe(): void } | undefined;
    const emit = (size: OverlaySize): void => {
      if (last !== undefined && sameSize(last, size)) return;
      last = size;
      subscriber.next(size);
    };
    const states = overlay.state$.subscribe((state) => {
      const own = overlayArm(state);
      if (own === undefined && overlayHidesCall(state)) {
        // A call that is not on screen has no size to follow: whatever the
        // frame measures while it covers the window, it stays at the last
        held = undefined;
        measuring?.unsubscribe();
        measuring = undefined;
        return;
      }
      if (own === undefined) {
        held = undefined;
        measuring ??= measure$.subscribe({
          next: emit,
          error: (e) => subscriber.error(e),
        });
        return;
      }
      if (held === undefined) {
        measuring?.unsubscribe();
        measuring = undefined;
        // Asked for before anything was measured: the frame's size then
        const size = last ?? {
          width: Math.round(own.width),
          height: Math.round(own.height),
        };
        held = { size, own };
      }
      emit({
        width: Math.round(held.size.width + own.width - held.own.width),
        height: Math.round(held.size.height + own.height - held.own.height),
      });
    });
    return (): void => {
      states.unsubscribe();
      measuring?.unsubscribe();
    };
  });
}

/** The window's size as the layout reads it: `innerWidth` × `innerHeight`. */
function windowSize$(view: Window): Observable<OverlaySize> {
  const read = (): OverlaySize => ({
    width: view.innerWidth,
    height: view.innerHeight,
  });
  return new Observable<OverlaySize>((subscriber) => {
    subscriber.next(read());
    return fromEvent(view, "resize").pipe(map(read)).subscribe(subscriber);
  }).pipe(distinctUntilChanged(sameSize));
}

/**
 * The window's height for the call's layout: `innerHeight`, held while a
 * dialog has the host's window (see {@link holdWhileOverlay$}).
 */
export function useCallWindowHeight(): number {
  const overlay = hostOverlayOf(useHostBridge());
  const view = useRootElement().ownerDocument.defaultView ?? window;
  const store = useMemo(() => {
    const height$ = holdWhileOverlay$(overlay, windowSize$(view)).pipe(
      map((size) => size.height),
    );
    let current = view.innerHeight;
    // Read once, so that the first snapshot is the held one where it is held
    height$.subscribe((height) => (current = height)).unsubscribe();
    return {
      subscribe: (onChange: () => void): (() => void) => {
        const subscription = height$.subscribe((height) => {
          current = height;
          onChange();
        });
        return (): void => subscription.unsubscribe();
      },
      get: (): number => current,
    };
  }, [overlay, view]);
  return useSyncExternalStore(store.subscribe, store.get);
}

/** An element's box as {@link useCallViewMeasure} gives it. */
export interface CallViewBounds {
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
}

const NO_BOUNDS: CallViewBounds = {
  left: 0,
  top: 0,
  right: 0,
  bottom: 0,
  width: 0,
  height: 0,
};

const sameBounds = (a: CallViewBounds, b: CallViewBounds): boolean =>
  a.left === b.left &&
  a.top === b.top &&
  a.right === b.right &&
  a.bottom === b.bottom &&
  a.width === b.width &&
  a.height === b.height;

/**
 * Measures an element of the call view as `react-use-measure` does, but
 * from the call view's top left corner rather than the frame's (see
 * {@link callViewOrigin}): the same numbers whether or not a dialog has the
 * host's window and the view is held at its place in it.
 */
export function useCallViewMeasure(): [
  RefCallback<HTMLElement | null>,
  CallViewBounds,
] {
  const [element, setElement] = useState<HTMLElement | null>(null);
  const [bounds, setBounds] = useState<CallViewBounds>(NO_BOUNDS);
  useEffect(() => {
    if (element === null) return;
    const doc = element.ownerDocument;
    const view = doc.defaultView;
    const measure = (): void => {
      const rect = element.getBoundingClientRect();
      const origin = callViewOrigin(doc);
      const next: CallViewBounds = {
        left: rect.left - origin.x,
        top: rect.top - origin.y,
        right: rect.right - origin.x,
        bottom: rect.bottom - origin.y,
        width: rect.width,
        height: rect.height,
      };
      setBounds((current) => (sameBounds(current, next) ? current : next));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    const subscription = merge(
      view === null ? [] : fromEvent(view, "resize"),
      fromEvent(doc, OVERLAY_PIN_EVENT),
    ).subscribe(measure);
    return (): void => {
      observer.disconnect();
      subscription.unsubscribe();
    };
  }, [element]);
  return [setElement, bounds];
}
