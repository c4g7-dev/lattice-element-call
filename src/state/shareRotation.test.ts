/*
Copyright 2026 InterCom contributors

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { describe, expect, it } from "vitest";

import {
  canRotateShare,
  detectShareRotation,
  effectiveShareRotation,
  rememberShareRotation,
  rotatedSize,
  rotationForDisplay,
  shareRotationKey,
} from "./shareRotation";
import { type HostDisplay, type SharedSource } from "../shareCaptureHost";

const landscape: HostDisplay = {
  id: "1",
  label: "Main",
  rotation: 0,
  width: 2560,
  height: 1440,
};
// Turned a quarter clockwise: Electron gives its size as the user sees it
const portraitCw: HostDisplay = {
  id: "2",
  label: "Side",
  rotation: 90,
  width: 1200,
  height: 1920,
};
const portraitCcw: HostDisplay = { ...portraitCw, id: "3", rotation: 270 };
const upsideDown: HostDisplay = {
  id: "4",
  label: "Upside",
  rotation: 180,
  width: 1920,
  height: 1080,
};

const screen = (display?: HostDisplay, displays = [landscape, portraitCw]) =>
  ({
    kind: "screen",
    name: "Screen 2",
    ...(display && { display }),
    displays,
  }) satisfies SharedSource;

describe("the turn a display's frames need", () => {
  it("is none for a display that is not turned", () => {
    expect(
      rotationForDisplay(landscape, { width: 2560, height: 1440 }, true),
    ).toBe(0);
  });

  it("is none where the frames come turned like the display (X11, Windows, macOS)", () => {
    expect(
      rotationForDisplay(portraitCw, { width: 1200, height: 1920 }, true),
    ).toBe(0);
    expect(
      rotationForDisplay(upsideDown, { width: 1920, height: 1080 }, true),
    ).toBe(0);
  });

  it("turns back the display's own turn where the frames come as the panel has them", () => {
    // Clockwise display, landscape frames: turned back a quarter clockwise more
    expect(
      rotationForDisplay(portraitCw, { width: 1920, height: 1200 }, true),
    ).toBe(270);
    expect(
      rotationForDisplay(portraitCcw, { width: 1920, height: 1200 }, true),
    ).toBe(90);
    // Scaled down the same
    expect(
      rotationForDisplay(portraitCw, { width: 960, height: 600 }, false),
    ).toBe(270);
  });

  it("cannot tell an upside-down display's frames apart where the capturer is not known", () => {
    expect(
      rotationForDisplay(upsideDown, { width: 1920, height: 1080 }, false),
    ).toBeUndefined();
  });
});

describe("finding out how a shared screen is turned", () => {
  it("never turns a window", () => {
    expect(
      detectShareRotation(
        { kind: "window", name: "Editor", displays: [portraitCw] },
        { width: 800, height: 600 },
      ),
    ).toEqual({ rotation: 0, via: "display" });
  });

  it("takes the compositor's word first", () => {
    expect(
      detectShareRotation(
        {
          kind: "unknown",
          name: "",
          displays: [landscape],
          monitor: { name: "DP-2", correction: 270 },
        },
        { width: 2560, height: 1440 },
      ),
    ).toEqual({ rotation: 270, via: "compositor" });
  });

  it("goes by the display the host named", () => {
    expect(
      detectShareRotation(screen(portraitCw), { width: 1200, height: 1920 }),
    ).toEqual({ rotation: 0, via: "display" });
    expect(
      detectShareRotation(screen(portraitCw), { width: 1920, height: 1200 }),
    ).toEqual({ rotation: 270, via: "display" });
  });

  it("goes by the displays the picture could be where the portal names none", () => {
    const wayland: SharedSource = {
      kind: "unknown",
      name: "",
      displays: [landscape, portraitCw],
    };
    // 16:10 only fits the turned display, whose frames come landscape
    expect(detectShareRotation(wayland, { width: 1920, height: 1200 })).toEqual(
      { rotation: 270, via: "displays" },
    );
    // 16:9 only fits the main display
    expect(detectShareRotation(wayland, { width: 2560, height: 1440 })).toEqual(
      { rotation: 0, via: "displays" },
    );
    // Two displays it could be that disagree: not found out
    expect(
      detectShareRotation(
        { ...wayland, displays: [portraitCw, portraitCcw] },
        { width: 1920, height: 1200 },
      ),
    ).toBeUndefined();
    // None it could be
    expect(
      detectShareRotation(wayland, { width: 1000, height: 1000 }),
    ).toBeUndefined();
  });

  it("waits for the picture's size", () => {
    expect(detectShareRotation(screen(portraitCw), undefined)).toBeUndefined();
  });
});

describe("offering to turn a share", () => {
  it("offers it for screens, and for unnamed sources shaped like a display", () => {
    expect(canRotateShare(screen(), undefined)).toBe(true);
    expect(
      canRotateShare({ kind: "window", name: "x", displays: [] }, undefined),
    ).toBe(false);
    expect(
      canRotateShare(
        { kind: "unknown", name: "", displays: [landscape] },
        { width: 1280, height: 720 },
      ),
    ).toBe(true);
    expect(
      canRotateShare(
        { kind: "unknown", name: "", displays: [landscape] },
        { width: 640, height: 640 },
      ),
    ).toBe(false);
    expect(canRotateShare(undefined, undefined)).toBe(false);
  });
});

describe("remembering a turn per screen", () => {
  it("is keyed by the compositor's name, the display, or the picker's name and size", () => {
    expect(
      shareRotationKey(
        {
          kind: "unknown",
          name: "",
          displays: [],
          monitor: { name: "DP-2", correction: 0 },
        },
        undefined,
      ),
    ).toBe("monitor:DP-2");
    expect(shareRotationKey(screen(portraitCw), undefined)).toBe(
      "display:2:Side",
    );
    // The same screen turned or not is one key
    const unnamed: SharedSource = { kind: "unknown", name: "", displays: [] };
    expect(shareRotationKey(unnamed, { width: 1200, height: 1920 })).toBe(
      shareRotationKey(unnamed, { width: 1920, height: 1200 }),
    );
  });

  it("keeps the user's choice over what was found out, and forgets it on auto", () => {
    const detected = { rotation: 270 as const, via: "display" as const };
    let remembered = rememberShareRotation({}, "display:2:Side", 90);
    expect(effectiveShareRotation(remembered, "display:2:Side", detected)).toBe(
      90,
    );
    expect(effectiveShareRotation(remembered, "display:1:Main", detected)).toBe(
      270,
    );
    remembered = rememberShareRotation(remembered, "display:2:Side", undefined);
    expect(remembered).toEqual({});
    expect(
      effectiveShareRotation(remembered, "display:2:Side", undefined),
    ).toBe(0);
  });

  it("drops what is not a turn and keeps at most 32 screens", () => {
    let remembered: Record<string, number> = { broken: 45 };
    for (let i = 0; i < 40; i++)
      remembered = rememberShareRotation(remembered, `k${i}`, 90);
    expect(Object.keys(remembered)).toHaveLength(32);
    expect(remembered.broken).toBeUndefined();
    expect(remembered.k39).toBe(90);
    expect(remembered.k0).toBeUndefined();
  });
});

it("swaps the sides of a picture turned a quarter", () => {
  expect(rotatedSize({ width: 1920, height: 1080 }, 90)).toEqual({
    width: 1080,
    height: 1920,
  });
  expect(rotatedSize({ width: 1920, height: 1080 }, 180)).toEqual({
    width: 1920,
    height: 1080,
  });
});
