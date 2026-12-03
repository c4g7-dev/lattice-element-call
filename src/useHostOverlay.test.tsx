/*
Copyright 2026 InterCom contributors

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { act, render, renderHook } from "@testing-library/react";
import {
  createElement,
  type FC,
  type PropsWithChildren,
  type ReactNode,
} from "react";
import { BehaviorSubject, Subject } from "rxjs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  type HostBridge,
  HostBridgeProvider,
  nullHostBridge,
} from "./HostBridge";
import {
  createHostOverlay,
  type HostOverlayChannel,
  type OverlayEvent,
  type OverlayPlacement,
  type OverlaySize,
} from "./state/hostOverlay";
import {
  callViewOrigin,
  callViewRootTop,
  holdWhileOverlay$,
  hostOverlayOf,
  OVERLAY_PIN_ATTRIBUTE,
  OVERLAY_PIN_EVENT,
  useCallViewMeasure,
  useCallWindowHeight,
  useHostOverlay,
  useHostOverlayPin,
} from "./useHostOverlay";
import { useRootSizeMatches } from "./useRootSize";

const call: OverlaySize = { width: 700, height: 320 };
const hostWindow: OverlaySize = { width: 1280, height: 800 };
const placement: OverlayPlacement = {
  rect: { x: 300, y: 48, ...call },
  window: hostWindow,
};

const flush = async (): Promise<void> => {
  for (let i = 0; i < 30; i++) await Promise.resolve();
};

/** A host that answers at once and is told everything. */
function fakeHost(): {
  channel: HostOverlayChannel;
  events$: Subject<OverlayEvent>;
} {
  const events$ = new Subject<OverlayEvent>();
  return {
    events$,
    channel: {
      open: async () => Promise.resolve(placement),
      close: async () => Promise.resolve(),
      events$,
    },
  };
}

/**
 * The page of the call in jsdom, which lays nothing out: the frame's size and
 * the boxes of #root and of one element in it are what the test says. The
 * stylesheet's part is played by `boxes()`: while the page is marked and the
 * frame is larger than the call, #root and what is in it are at the host's
 * place.
 */
function fakePage(): {
  frame: OverlaySize;
  resize: (to: OverlaySize) => void;
  element: HTMLElement;
  root: HTMLElement;
  cleanup: () => void;
} {
  const page = {
    frame: call,
    resize: (to: OverlaySize): void => {
      page.frame = to;
      Object.assign(window, { innerWidth: to.width, innerHeight: to.height });
      act(() => void window.dispatchEvent(new Event("resize")));
    },
    element: document.createElement("div"),
    root: document.createElement("div"),
    cleanup: (): void => {},
  };
  page.root.id = "root";
  page.root.append(page.element);
  document.body.append(page.root);
  const pinned = (): { x: number; y: number } => {
    const marked = document.documentElement.hasAttribute(OVERLAY_PIN_ATTRIBUTE);
    const grown =
      page.frame.width > call.width + 1 || page.frame.height > call.height + 1;
    if (!marked || !grown) return { x: 0, y: 0 };
    const style = document.documentElement.style;
    return {
      x: Number.parseFloat(style.getPropertyValue("--intercom-pin-x")),
      y: Number.parseFloat(style.getPropertyValue("--intercom-pin-y")),
    };
  };
  const rect = (x: number, y: number, width: number, height: number): DOMRect =>
    ({
      x,
      y,
      left: x,
      top: y,
      width,
      height,
      right: x + width,
      bottom: y + height,
    }) as DOMRect;
  const spies = [
    vi
      .spyOn(document.documentElement, "getBoundingClientRect")
      .mockImplementation(() =>
        rect(0, 0, page.frame.width, page.frame.height),
      ),
    vi.spyOn(page.root, "getBoundingClientRect").mockImplementation(() => {
      const at = pinned();
      return rect(at.x, at.y, call.width, call.height);
    }),
    vi.spyOn(page.element, "getBoundingClientRect").mockImplementation(() => {
      const at = pinned();
      return rect(at.x + 16, at.y + 40, 668, 220);
    }),
  ];
  Object.assign(window, { innerWidth: call.width, innerHeight: call.height });
  page.cleanup = (): void => {
    for (const spy of spies) spy.mockRestore();
    page.root.remove();
    document.documentElement.removeAttribute(OVERLAY_PIN_ATTRIBUTE);
    document.documentElement.removeAttribute("style");
  };
  return page;
}

describe("holdWhileOverlay$", () => {
  it("leaves a size alone from the moment a dialog asks for the window until the frame is small again", async () => {
    const host = fakeHost();
    let settle = (): void => {};
    const overlay = createHostOverlay(
      host.channel,
      (fn) => (settle = fn),
      () => call,
    );
    const measured$ = new BehaviorSubject<OverlaySize>(call);
    const seen: OverlaySize[] = [];
    const subscription = holdWhileOverlay$(overlay, measured$).subscribe((s) =>
      seen.push(s),
    );

    const release = overlay.acquire();
    await flush();
    // The frame grows to the window: the root and the window measure larger
    measured$.next(hostWindow);
    release();
    await flush();
    measured$.next({ width: 1000, height: 700 });
    // Small again
    measured$.next(call);
    settle();
    expect(seen).toEqual([call]);

    // And measured again from then on
    measured$.next({ width: 720, height: 320 });
    expect(seen).toEqual([call, { width: 720, height: 320 }]);
    subscription.unsubscribe();
  });

  it("follows the call's own size where the host's window was resized meanwhile", async () => {
    const host = fakeHost();
    const overlay = createHostOverlay(
      host.channel,
      () => 0,
      () => call,
    );
    // A root a little smaller than the frame: the difference is kept
    const measured$ = new BehaviorSubject<OverlaySize>({
      width: 698,
      height: 320,
    });
    const seen: OverlaySize[] = [];
    holdWhileOverlay$(overlay, measured$).subscribe((s) => seen.push(s));
    overlay.acquire();
    await flush();
    measured$.next(hostWindow);
    host.events$.next({
      op: "layout",
      placement: {
        rect: { x: 300, y: 48, width: 900, height: 400 },
        window: { width: 1600, height: 900 },
      },
    });
    expect(seen).toEqual([
      { width: 698, height: 320 },
      { width: 898, height: 400 },
    ]);
  });
});

describe("the call's layout inputs across a dialog that takes the host's window", () => {
  let page: ReturnType<typeof fakePage>;
  let bridge: HostBridge;
  let host: ReturnType<typeof fakeHost>;
  let Wrapper: FC<PropsWithChildren>;

  beforeEach(() => {
    page = fakePage();
    host = fakeHost();
    bridge = { ...nullHostBridge, overlay: host.channel };
    Wrapper = ({ children }) =>
      createElement(HostBridgeProvider, { value: bridge }, children);
  });

  afterEach(() => {
    page.cleanup();
  });

  /** The page with its pin, and a dialog that is open while `open` is. */
  function Call({ open }: { open: boolean }): null {
    useHostOverlayPin();
    useHostOverlay(open);
    return null;
  }

  it("marks the page as soon as the dialog asks, while the frame is small, and unmarks it once it is small again", async () => {
    const pinEvents = vi.fn();
    document.addEventListener(OVERLAY_PIN_EVENT, pinEvents);
    const { rerender } = render(<Call open={false} />, { wrapper: Wrapper });
    expect(document.documentElement.hasAttribute(OVERLAY_PIN_ATTRIBUTE)).toBe(
      false,
    );
    rerender(<Call open />);
    expect(document.documentElement.getAttribute(OVERLAY_PIN_ATTRIBUTE)).toBe(
      "pinned",
    );
    const style = document.documentElement.style;
    expect(style.getPropertyValue("--intercom-pin-width")).toBe("700px");
    expect(style.getPropertyValue("--intercom-pin-height")).toBe("320px");
    await act(flush);
    expect(style.getPropertyValue("--intercom-pin-x")).toBe("300px");
    expect(style.getPropertyValue("--intercom-pin-y")).toBe("48px");
    page.resize(hostWindow);

    rerender(<Call open={false} />);
    await act(flush);
    // Closing, the frame still large: kept
    expect(document.documentElement.hasAttribute(OVERLAY_PIN_ATTRIBUTE)).toBe(
      true,
    );
    page.resize(call);
    expect(document.documentElement.hasAttribute(OVERLAY_PIN_ATTRIBUTE)).toBe(
      false,
    );
    expect(hostOverlayOf(bridge).state$.value.phase).toBe("closed");
    expect(pinEvents).toHaveBeenCalled();
    document.removeEventListener(OVERLAY_PIN_EVENT, pinEvents);
  });

  it("gives the layout the same numbers before, during and after", async () => {
    const seen = new Set<string>();
    function Layout({ open }: { open: boolean }): ReactNode {
      useHostOverlayPin();
      useHostOverlay(open);
      const [ref, bounds] = useCallViewMeasure();
      const windowHeight = useCallWindowHeight();
      const narrow = useRootSizeMatches(({ width }) => width <= 800);
      const rootTop = callViewRootTop(document.body);
      seen.add(JSON.stringify({ bounds, windowHeight, narrow, rootTop }));
      return <div ref={ref} />;
    }
    // jsdom's body has no size of its own: the frame's
    vi.spyOn(document.body, "clientWidth", "get").mockImplementation(
      () => page.frame.width,
    );
    vi.spyOn(document.body, "clientHeight", "get").mockImplementation(
      () => page.frame.height,
    );
    const { rerender, container } = render(<Layout open={false} />, {
      wrapper: Wrapper,
    });
    // The measured element is the page's, which the fake page lays out
    const measured = container.firstElementChild as HTMLElement;
    vi.spyOn(measured, "getBoundingClientRect").mockImplementation(() =>
      page.element.getBoundingClientRect(),
    );
    page.resize(call);
    seen.clear();
    const firstSeen = (): string[] => [...seen];

    rerender(<Layout open />);
    await act(flush);
    page.resize(hostWindow);
    // The call is at the host's place in the larger frame
    expect(callViewOrigin(document)).toEqual({ x: 300, y: 48 });
    rerender(<Layout open={false} />);
    await act(flush);
    page.resize(call);
    expect(callViewOrigin(document)).toEqual({ x: 0, y: 0 });

    expect(firstSeen()).toEqual([
      JSON.stringify({
        bounds: {
          left: 16,
          top: 40,
          right: 684,
          bottom: 260,
          width: 668,
          height: 220,
        },
        windowHeight: 320,
        narrow: true,
        rootTop: 0,
      }),
    ]);
  });
});

describe("callViewRootTop", () => {
  it("counts from the root element where nothing is held", () => {
    const root = document.createElement("div");
    vi.spyOn(root, "getBoundingClientRect").mockReturnValue({
      top: 24,
    } as DOMRect);
    expect(callViewRootTop(root)).toBe(24);
  });
});

describe("useCallWindowHeight", () => {
  it("is the window's height where there is no host", () => {
    Object.assign(window, { innerHeight: 500 });
    const { result } = renderHook(() => useCallWindowHeight());
    expect(result.current).toBe(500);
    Object.assign(window, { innerHeight: 600 });
    act(() => void window.dispatchEvent(new Event("resize")));
    expect(result.current).toBe(600);
  });
});
