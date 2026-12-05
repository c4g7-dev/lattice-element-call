/*
Copyright 2026 InterCom contributors

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { describe, expect, it, vi } from "vitest";
import { Subject } from "rxjs";

import {
  createHostOverlay,
  frameCoversWindow,
  type HostOverlayChannel,
  type OverlayEvent,
  type OverlayPlacement,
  overlayArm,
  overlayHidesCall,
  overlayPin,
  parseOverlayEvent,
  parseOverlayPlacement,
} from "./hostOverlay";

const placement: OverlayPlacement = {
  rect: { x: 300, y: 48, width: 700, height: 320 },
  window: { width: 1280, height: 800 },
};

function channel(answer: OverlayPlacement | null = placement): {
  channel: HostOverlayChannel;
  events$: Subject<OverlayEvent>;
  calls: string[];
} {
  const events$ = new Subject<OverlayEvent>();
  const calls: string[] = [];
  return {
    events$,
    calls,
    channel: {
      open: vi.fn(async () => {
        calls.push("open");
        return Promise.resolve(answer ?? undefined);
      }),
      close: vi.fn(async () => {
        calls.push("close");
        return Promise.resolve();
      }),
      events$,
    },
  };
}

const flush = async (): Promise<void> => {
  for (let i = 0; i < 30; i++) await Promise.resolve();
};

describe("the host's overlay", () => {
  it("is asked for when the first dialog opens and given back when the last closes", async () => {
    const host = channel();
    const overlay = createHostOverlay(host.channel, () => 0);
    expect(overlay.state$.value.phase).toBe("closed");
    const first = overlay.acquire();
    expect(overlay.state$.value.phase).toBe("opening");
    await flush();
    expect(overlay.state$.value).toMatchObject({ phase: "open", placement });
    // A dialog opened from a dialog shares the overlay that is open
    const second = overlay.acquire();
    await flush();
    expect(host.calls).toEqual(["open"]);
    first();
    await flush();
    expect(host.calls).toEqual(["open"]);
    expect(overlay.state$.value.phase).toBe("open");
    second();
    // Letting go twice is letting go once
    second();
    await flush();
    expect(host.calls).toEqual(["open", "close"]);
    // The place is kept until the frame is small again
    expect(overlay.state$.value).toMatchObject({ phase: "closing", placement });
    overlay.settled();
    expect(overlay.state$.value).toEqual({ phase: "closed" });
  });

  it("forgets the place by itself when the frame never reports back", async () => {
    const host = channel();
    let timer: (() => void) | undefined;
    const overlay = createHostOverlay(host.channel, (fn) => (timer = fn));
    const release = overlay.acquire();
    await flush();
    release();
    await flush();
    expect(overlay.state$.value.phase).toBe("closing");
    timer?.();
    expect(overlay.state$.value.phase).toBe("closed");
  });

  it("gives back what was granted for a dialog that closed in the meantime", async () => {
    const host = channel();
    const overlay = createHostOverlay(host.channel, () => 0);
    const release = overlay.acquire();
    release();
    expect(overlay.state$.value.phase).toBe("closed");
    await flush();
    // Either it was never asked for, or it was closed again: never left open
    expect(host.calls.filter((c) => c === "open").length).toBe(
      host.calls.filter((c) => c === "close").length,
    );
    expect(overlay.state$.value.phase).toBe("closed");
  });

  it("opens again after closing, in order", async () => {
    const host = channel();
    const overlay = createHostOverlay(host.channel, () => 0);
    overlay.acquire()();
    const release = overlay.acquire();
    await flush();
    expect(overlay.state$.value.phase).toBe("open");
    release();
    overlay.acquire();
    await flush();
    expect(host.calls.at(-1)).toBe("open");
    expect(overlay.state$.value.phase).toBe("open");
  });

  it("stays closed where the host has none: standalone, another host, a refusal", async () => {
    const none = createHostOverlay(undefined);
    none.acquire()();
    expect(none.state$.value.phase).toBe("closed");

    const refusing = channel(null);
    const overlay = createHostOverlay(refusing.channel, () => 0);
    const release = overlay.acquire();
    await flush();
    expect(overlay.state$.value).toEqual({ phase: "closed" });
    release();
    await flush();
    expect(refusing.calls).toEqual(["open"]);

    const failing = channel();
    failing.channel.open = vi.fn().mockRejectedValue(new Error("unknown"));
    const failed = createHostOverlay(failing.channel, () => 0);
    failed.acquire();
    await flush();
    expect(failed.state$.value).toEqual({ phase: "closed" });
  });

  it("passes the host's Escape to the dialog that opened last", async () => {
    const host = channel();
    const overlay = createHostOverlay(host.channel, () => 0);
    const outer = vi.fn();
    const inner = vi.fn();
    overlay.acquire(outer);
    const release = overlay.acquire(inner);
    await flush();
    host.events$.next({ op: "dismiss" });
    expect(inner).toHaveBeenCalledTimes(1);
    expect(outer).not.toHaveBeenCalled();
    release();
    host.events$.next({ op: "dismiss" });
    expect(outer).toHaveBeenCalledTimes(1);
  });

  it("follows the host's window as it is resized, and a call that left for a window of its own", async () => {
    const host = channel();
    const overlay = createHostOverlay(host.channel, () => 0);
    overlay.acquire();
    await flush();
    const resized: OverlayPlacement = {
      rect: { x: 300, y: 48, width: 500, height: 280 },
      window: { width: 1000, height: 700 },
    };
    host.events$.next({ op: "layout", placement: resized });
    expect(overlay.state$.value).toMatchObject({
      phase: "open",
      placement: resized,
    });
    host.events$.next({ op: "layout", placement: undefined });
    expect(overlay.state$.value).toEqual({ phase: "closed" });
  });

  it("lets go when it is destroyed with dialogs open", async () => {
    const host = channel();
    const overlay = createHostOverlay(host.channel, () => 0);
    overlay.acquire();
    await flush();
    overlay.destroy();
    await flush();
    expect(host.calls).toEqual(["open", "close"]);
  });
});

describe("where the call view is pinned", () => {
  const open = { phase: "open", placement } as const;

  it("is its old place once the frame has the window's size", () => {
    expect(overlayPin(open, { width: 1280, height: 800 })).toEqual(
      placement.rect,
    );
    // A pixel of rounding is the same size
    expect(overlayPin(open, { width: 1279.5, height: 800.4 })).toEqual(
      placement.rect,
    );
  });

  it("is nowhere while the frame is still, or again, the call's own size", () => {
    expect(overlayPin(open, { width: 700, height: 320 })).toBeUndefined();
    expect(
      overlayPin({ phase: "closing", placement }, { width: 700, height: 320 }),
    ).toBeUndefined();
    // Closing, the frame still large: the call stays put
    expect(
      overlayPin({ phase: "closing", placement }, { width: 1280, height: 800 }),
    ).toEqual(placement.rect);
  });

  it("is nowhere without an overlay or without a place in it", () => {
    expect(
      overlayPin({ phase: "closed" }, { width: 1280, height: 800 }),
    ).toBeUndefined();
    expect(
      overlayPin(
        { phase: "open", placement: { window: placement.window } },
        { width: 1280, height: 800 },
      ),
    ).toBeUndefined();
  });
});

describe("a call with no place in the host's window", () => {
  const noPlace = { window: placement.window };

  it("is left out of the picture while the overlay is not closed", () => {
    // No size of its own when the dialog asked (folded away, out of sight),
    // and none from the host
    expect(overlayHidesCall({ phase: "opening" })).toBe(true);
    expect(overlayHidesCall({ phase: "open", placement: noPlace })).toBe(true);
    expect(overlayHidesCall({ phase: "closing", placement: noPlace })).toBe(
      true,
    );
    expect(overlayHidesCall({ phase: "closed" })).toBe(false);
  });

  it("is drawn where it has a size or a place: a picture in a corner is", () => {
    expect(overlayHidesCall({ phase: "open", placement })).toBe(false);
    expect(
      overlayHidesCall({
        phase: "opening",
        own: { width: 280, height: 210 },
      }),
    ).toBe(false);
  });
});

describe("a frame that covers the host's window", () => {
  it("is the window's size, to a pixel", () => {
    const open = { phase: "open", placement } as const;
    expect(frameCoversWindow(open, { width: 1280, height: 800 })).toBe(true);
    expect(frameCoversWindow(open, { width: 1279.5, height: 800.4 })).toBe(
      true,
    );
    expect(frameCoversWindow(open, { width: 280, height: 210 })).toBe(false);
    expect(frameCoversWindow(open, undefined)).toBe(false);
  });

  it("is none before the host has said how large its window is", () => {
    expect(
      frameCoversWindow({ phase: "opening" }, { width: 1280, height: 800 }),
    ).toBe(false);
  });
});

describe("what the host sends", () => {
  it("is a placement only when it is complete", () => {
    expect(
      parseOverlayPlacement({
        supported: true,
        rect: { x: 1, y: 2, width: 3, height: 4 },
        window: { width: 10, height: 20 },
      }),
    ).toEqual({
      rect: { x: 1, y: 2, width: 3, height: 4 },
      window: { width: 10, height: 20 },
    });
    expect(
      parseOverlayPlacement({
        supported: true,
        rect: null,
        window: { width: 10, height: 20 },
      }),
    ).toEqual({ window: { width: 10, height: 20 } });
    for (const bad of [
      null,
      "yes",
      {},
      { supported: false, window: { width: 10, height: 20 } },
      { supported: true },
      { supported: true, window: { width: 0, height: 20 } },
      { supported: true, window: { width: "10", height: 20 } },
    ])
      expect(parseOverlayPlacement(bad)).toBeUndefined();
  });

  it("is an event when it says what happened", () => {
    expect(parseOverlayEvent({ op: "dismiss" })).toEqual({ op: "dismiss" });
    expect(parseOverlayEvent({ op: "layout", supported: false })).toEqual({
      op: "layout",
      placement: undefined,
    });
    expect(parseOverlayEvent({ op: "else" })).toBeUndefined();
    expect(parseOverlayEvent(undefined)).toBeUndefined();
  });
});

describe("the call keeps its geometry for as long as the overlay is not closed", () => {
  const own = { width: 700, height: 320 };
  const small = own;
  const large = placement.window;

  /**
   * Every size the call view is drawn at over one opening and closing of the
   * overlay, with the frame growing and shrinking at the given steps.
   */
  async function drawnSizes(
    growBeforeAnswer: boolean,
  ): Promise<Array<{ width: number; height: number; x: number; y: number }>> {
    let frame = small;
    let answer: (p: OverlayPlacement) => void = () => {};
    const events$ = new Subject<OverlayEvent>();
    const host: HostOverlayChannel = {
      open: async () =>
        new Promise<OverlayPlacement>((resolve) => (answer = resolve)),
      close: async () => Promise.resolve(),
      events$,
    };
    let settle: () => void = () => {};
    const overlay = createHostOverlay(
      host,
      (fn) => (settle = fn),
      () => frame,
    );
    const drawn: Array<{
      width: number;
      height: number;
      x: number;
      y: number;
    }> = [];
    const draw = (): void => {
      const pin = overlayPin(overlay.state$.value, frame);
      // Without a pin the view fills the frame
      drawn.push(pin ?? { x: 0, y: 0, ...frame });
    };
    draw();
    const release = overlay.acquire();
    draw();
    await flush();
    if (growBeforeAnswer) {
      frame = large;
      draw();
      answer(placement);
      await flush();
      draw();
    } else {
      answer(placement);
      await flush();
      draw();
      frame = large;
      draw();
    }
    // The host's window is resized while the dialog is open, the call's place only moves
    events$.next({
      op: "layout",
      placement: { rect: { ...placement.rect!, x: 320 }, window: large },
    });
    draw();
    release();
    draw();
    await flush();
    draw();
    frame = small;
    draw();
    settle();
    draw();
    return drawn;
  }

  it.each([
    ["the frame grows before the host's answer arrives", true],
    ["the host's answer arrives before the frame grows", false],
  ])("never draws the call at another size: %s", async (_name, growFirst) => {
    const drawn = await drawnSizes(growFirst);
    expect(drawn.length).toBeGreaterThan(8);
    for (const rect of drawn) {
      expect({ width: rect.width, height: rect.height }).toEqual(own);
    }
  });

  it("puts the call at the host's place as soon as that is known, and where it was last time before", async () => {
    const first = await drawnSizes(false);
    // Small frame: at the frame's corner. Large frame: at the place the host named.
    expect(first[0]).toMatchObject({ x: 0, y: 0 });
    expect(first.some((r) => r.x === 300 && r.y === 48)).toBe(true);
    expect(first.some((r) => r.x === 320 && r.y === 48)).toBe(true);

    const state = {
      phase: "opening",
      own,
      lastOrigin: { x: 300, y: 48 },
    } as const;
    expect(overlayPin(state, large)).toEqual({ x: 300, y: 48, ...own });
    expect(overlayPin({ phase: "opening", own }, large)).toEqual({
      x: 0,
      y: 0,
      ...own,
    });
    expect(overlayPin(state, small)).toBeUndefined();
  });

  it("takes a new size only from a place that changed its size", async () => {
    const host = channel();
    const overlay = createHostOverlay(
      host.channel,
      () => 0,
      () => own,
    );
    overlay.acquire();
    await flush();
    expect(overlay.state$.value.own).toEqual(own);
    host.events$.next({
      op: "layout",
      placement: {
        rect: { x: 300, y: 48, width: 900, height: 400 },
        window: { width: 1600, height: 900 },
      },
    });
    expect(overlay.state$.value.own).toEqual({ width: 900, height: 400 });
    expect(
      overlayPin(overlay.state$.value, { width: 1600, height: 900 }),
    ).toEqual({
      x: 300,
      y: 48,
      width: 900,
      height: 400,
    });
  });
});

describe("the call view is held from the moment the overlay is asked for", () => {
  const own = { width: 700.5, height: 320 };

  it("is set while the frame is still small, and applies only once it grows", async () => {
    const host = channel();
    const overlay = createHostOverlay(
      host.channel,
      () => 0,
      () => own,
    );
    expect(overlayArm(overlay.state$.value)).toBeUndefined();
    overlay.acquire();
    // Before the host answered: at the frame's corner, at the call's size
    expect(overlayArm(overlay.state$.value)).toEqual({ x: 0, y: 0, ...own });
    expect(overlayPin(overlay.state$.value, own)).toBeUndefined();
    await flush();
    expect(overlayArm(overlay.state$.value)).toEqual({ x: 300, y: 48, ...own });
    // Within a pixel of the call's size the frame is the call's
    expect(
      overlayPin(overlay.state$.value, { width: 701, height: 320.6 }),
    ).toBeUndefined();
    expect(overlayPin(overlay.state$.value, placement.window)).toEqual({
      x: 300,
      y: 48,
      ...own,
    });
  });

  it("keeps the size it had when a dialog opens again before the frame is small", async () => {
    const host = channel();
    let frame: { width: number; height: number } = own;
    const overlay = createHostOverlay(
      host.channel,
      () => 0,
      () => frame,
    );
    const release = overlay.acquire();
    await flush();
    frame = placement.window;
    release();
    expect(overlay.state$.value.phase).toBe("closing");
    // The frame still has the window: what it measures now is not the call
    overlay.acquire();
    expect(overlay.state$.value.own).toEqual(own);
    await flush();
    expect(overlayArm(overlay.state$.value)).toEqual({ x: 300, y: 48, ...own });
  });

  it("is taken away once the overlay is closed", async () => {
    const host = channel();
    const overlay = createHostOverlay(
      host.channel,
      () => 0,
      () => own,
    );
    const release = overlay.acquire();
    await flush();
    release();
    await flush();
    expect(overlayArm(overlay.state$.value)).toBeDefined();
    overlay.settled();
    expect(overlayArm(overlay.state$.value)).toBeUndefined();
  });

  it("goes by the host's place where the frame could not be measured", async () => {
    const host = channel();
    const overlay = createHostOverlay(host.channel, () => 0);
    overlay.acquire();
    expect(overlayArm(overlay.state$.value)).toBeUndefined();
    await flush();
    expect(overlayArm(overlay.state$.value)).toEqual(placement.rect);
  });
});
