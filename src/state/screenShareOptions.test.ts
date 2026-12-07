/*
Copyright 2026 Element Creations Ltd.

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { describe, expect, test } from "vitest";
import {
  screenShareBitrate,
  screenShareScale,
} from "@element-hq/matrixrtc-sdk";

import {
  expectedServerShareLimit,
  type ScreenShareChoices,
  screenShareCaptureSettings,
  screenShareLimitsForBudget,
  screenShareRequest,
} from "./screenShareOptions";

const defaults: ScreenShareChoices = {
  preset: "sharp",
  resolution: "auto",
  codec: "auto",
  audio: "system",
  customBitrate: 0,
  customFramerate: 0,
};

describe("screenShareCaptureSettings", () => {
  test("is sharp by default: native size, one layer, the resolution held", () => {
    const settings = screenShareCaptureSettings(defaults);
    expect(settings).toMatchObject({
      resolution: { width: 0, height: 0, frameRate: 30 },
      maxFramerate: 30,
      codec: "vp8",
      contentHint: "detail",
      degradationPreference: "maintain-resolution",
      simulcast: false,
    });
    expect(settings.maxBitrate).toBeUndefined();
  });

  test("sends about 10 Mbps at 1080p, 15 at 1440p and halves 4K", () => {
    const settings = screenShareCaptureSettings(defaults);
    const mbps = (width: number, height: number): number =>
      Math.round(screenShareBitrate(settings, { width, height })! / 1_000_000);
    expect(mbps(1920, 1080)).toBe(10);
    expect(mbps(2560, 1440)).toBe(15);
    expect(screenShareScale(settings, { width: 3840, height: 2160 })).toBe(2);
    expect(mbps(3840, 2160)).toBe(10);
    // Uncapped, a 4K screen stays 4K
    const native = screenShareCaptureSettings({
      ...defaults,
      resolution: "native",
    });
    expect(screenShareScale(native, { width: 3840, height: 2160 })).toBe(1);
    expect(
      Math.round(
        screenShareBitrate(native, { width: 3840, height: 2160 })! / 1_000_000,
      ),
    ).toBe(29);
  });

  test("motion asks for 60 frames a second and more bits", () => {
    const settings = screenShareCaptureSettings({
      ...defaults,
      preset: "motion",
      resolution: "1440p",
    });
    expect(settings).toMatchObject({
      resolution: { width: 2560, height: 1440, frameRate: 60 },
      contentHint: "motion",
    });
    expect(
      Math.round(
        screenShareBitrate(settings, { width: 2560, height: 1440 })! /
          1_000_000,
      ),
    ).toBe(24);
  });

  test("low bandwidth is 720p whatever the resolution choice", () => {
    expect(
      screenShareCaptureSettings({ ...defaults, preset: "low" }).resolution,
    ).toEqual({ width: 1280, height: 720, frameRate: 15 });
  });

  test("a custom bitrate and frame rate override the preset", () => {
    expect(
      screenShareCaptureSettings({
        ...defaults,
        customBitrate: 500,
        customFramerate: 24,
        codec: "av1",
      }),
    ).toMatchObject({ maxBitrate: 80_000_000, maxFramerate: 24, codec: "av1" });
  });
});

describe("screenShareRequest", () => {
  test("takes the audio from the picker, or leaves it to a mix made elsewhere", () => {
    expect(screenShareRequest(defaults).audio).toEqual({ kind: "system" });
    for (const audio of ["none", "mix", "abc", "sink:virtual-music"])
      expect(screenShareRequest({ ...defaults, audio }).audio).toBe(false);
  });
});

describe("screenShareLimitsForBudget", () => {
  const share = {
    bitrate: 15_000_000,
    framerate: 30,
    pixels: 2560 * 1440,
    custom: false,
  };

  test("leaves the share alone without a budget or within it", () => {
    expect(
      screenShareLimitsForBudget({ ...share, viewers: 50, budgetMbps: 0 }),
    ).toEqual({ maxBitrate: 15_000_000, maxFramerate: 30, overBudget: false });
    expect(
      screenShareLimitsForBudget({ ...share, viewers: 10, budgetMbps: 400 }),
    ).toEqual({ maxBitrate: 15_000_000, maxFramerate: 30, overBudget: false });
  });

  test("shares 80% of the budget between the viewers", () => {
    expect(
      screenShareLimitsForBudget({ ...share, viewers: 4, budgetMbps: 40 }),
    ).toEqual({ maxBitrate: 8_000_000, maxFramerate: 30, overBudget: false });
    // Nobody watching counts as one viewer
    expect(
      screenShareLimitsForBudget({ ...share, viewers: 0, budgetMbps: 10 }),
    ).toEqual({ maxBitrate: 8_000_000, maxFramerate: 30, overBudget: false });
  });

  test("holds the bitrate at the floor and gives up frames instead", () => {
    const limits = screenShareLimitsForBudget({
      ...share,
      viewers: 16,
      budgetMbps: 40,
    });
    expect(limits.maxBitrate).toBe(3_999_744);
    expect(limits.maxFramerate).toBe(15);
    expect(
      screenShareLimitsForBudget({ ...share, viewers: 500, budgetMbps: 40 })
        .maxFramerate,
    ).toBe(5);
  });

  test("leaves the share what the camera and its audio do not take", () => {
    // 80% of 40 Mbit/s for 4 viewers is 8 each, of which the camera takes
    // 1.7 and the audio 0.3
    expect(
      screenShareLimitsForBudget({
        ...share,
        viewers: 4,
        budgetMbps: 40,
        camera: { chosen: 1_700_000, pixels: 1280 * 720 },
        audio: 300_000,
      }),
    ).toEqual({ maxBitrate: 6_000_000, maxFramerate: 30, overBudget: false });
  });

  test("lets a custom bitrate through and says so", () => {
    expect(
      screenShareLimitsForBudget({
        ...share,
        bitrate: 60_000_000,
        custom: true,
        viewers: 4,
        budgetMbps: 40,
      }),
    ).toEqual({ maxBitrate: 60_000_000, maxFramerate: 30, overBudget: true });
  });

  describe("with the server's budget", () => {
    test("gives the share the whole budget divided by the viewers", () => {
      // 80 Mbit/s for 4 viewers: 20 each, more than the share asks for
      expect(
        screenShareLimitsForBudget({
          ...share,
          viewers: 4,
          budgetMbps: 80,
          fromServer: true,
        }),
      ).toEqual({
        maxBitrate: 15_000_000,
        maxFramerate: 30,
        overBudget: false,
      });
      // 40 Mbit/s for 4 viewers: 10 each, without the 80% the configuration's takes
      expect(
        screenShareLimitsForBudget({
          ...share,
          viewers: 4,
          budgetMbps: 40,
          fromServer: true,
        }),
      ).toEqual({
        maxBitrate: 10_000_000,
        maxFramerate: 30,
        overBudget: false,
      });
    });

    test("lowers a custom bitrate too, never raises it", () => {
      const custom = { ...share, bitrate: 60_000_000, custom: true };
      expect(
        screenShareLimitsForBudget({
          ...custom,
          viewers: 4,
          budgetMbps: 40,
          fromServer: true,
        }),
      ).toEqual({
        maxBitrate: 10_000_000,
        maxFramerate: 30,
        overBudget: false,
      });
      expect(
        screenShareLimitsForBudget({
          ...custom,
          bitrate: 2_000_000,
          viewers: 1,
          budgetMbps: 40,
          fromServer: true,
        }).maxBitrate,
      ).toBe(2_000_000);
    });

    test("divides the viewer's part with the camera and the share's audio", () => {
      // 40 Mbit/s for 4 viewers: 10 each, less 0.2 for the audio; the share
      // asks for 15 and the camera for 5, so the share gets three quarters
      expect(
        screenShareLimitsForBudget({
          ...share,
          viewers: 4,
          budgetMbps: 40,
          fromServer: true,
          camera: { chosen: 5_000_000, pixels: 1280 * 720 },
          audio: 200_000,
        }),
      ).toEqual({ maxBitrate: 7_350_000, maxFramerate: 30, overBudget: false });
    });

    test("keeps the frame rate and stops at the floor", () => {
      // 1440p: the floor is 1.5 Mbit/s for 1080p in proportion, 2.67 Mbit/s
      expect(
        screenShareLimitsForBudget({
          ...share,
          viewers: 500,
          budgetMbps: 40,
          fromServer: true,
        }),
      ).toEqual({ maxBitrate: 2_666_667, maxFramerate: 30, overBudget: false });
    });
  });
});

describe("screenShareLimitsForBudget with several shares", () => {
  const share = {
    bitrate: 12_000_000,
    framerate: 30,
    pixels: 2560 * 1440,
    custom: false,
  };

  test("the configuration's budget is divided between the shares", () => {
    // 80% of 30 Mbit/s for 2 viewers is 12; two shares asking for 12 and 6
    expect(
      screenShareLimitsForBudget({
        ...share,
        viewers: 2,
        budgetMbps: 30,
        otherShares: [{ chosen: 6_000_000, pixels: 1920 * 1080 }],
      }),
    ).toEqual({ maxBitrate: 8_000_000, maxFramerate: 30, overBudget: false });
  });

  test("the server's budget is divided between the shares", () => {
    expect(
      screenShareLimitsForBudget({
        ...share,
        viewers: 2,
        budgetMbps: 24,
        fromServer: true,
        otherShares: [{ chosen: 12_000_000, pixels: 2560 * 1440 }],
      }),
    ).toEqual({ maxBitrate: 6_000_000, maxFramerate: 30, overBudget: false });
  });

  test("with no other share, is what it always was", () => {
    const inputs = { ...share, viewers: 3, budgetMbps: 20 };
    expect(screenShareLimitsForBudget({ ...inputs, otherShares: [] })).toEqual(
      screenShareLimitsForBudget(inputs),
    );
  });
});

describe("expectedServerShareLimit", () => {
  const screen = { width: 2560, height: 1440 };
  // Without the share's audio, which takes its part of the budget too
  const silent = { ...defaults, audio: "none" };

  test("says what a custom bitrate is lowered to", () => {
    expect(
      expectedServerShareLimit(
        { ...silent, customBitrate: 20 },
        { mbps: 20, viewers: 4 },
        screen,
      ),
    ).toBe(5_000_000);
  });

  test("follows the automatic bitrate for the size that is sent", () => {
    // Sharp at 1440p asks for 4 + 3 x 3.69 = 15.06 Mbit/s; 30 for 3 viewers is 10
    expect(
      expectedServerShareLimit(silent, { mbps: 30, viewers: 3 }, screen),
    ).toBe(10_000_000);
    // 1080p asked for: the screen is sent at 1080p, 10.2 Mbit/s; the floor is 1.5
    expect(
      expectedServerShareLimit(
        { ...silent, resolution: "1080p" },
        { mbps: 1, viewers: 10 },
        screen,
      ),
    ).toBe(1_500_000);
  });

  test("counts the shares already on", () => {
    // 30 Mbit/s for 3 viewers is 10, divided with a running share of 15.06
    expect(
      expectedServerShareLimit(
        silent,
        {
          mbps: 30,
          viewers: 3,
          shares: [{ chosen: 15_060_000, pixels: 2560 * 1440 }],
        },
        screen,
      ),
    ).toBeCloseTo(5_000_000, -4);
  });

  test("says nothing where the budget leaves the share alone", () => {
    expect(
      expectedServerShareLimit(silent, { mbps: 300, viewers: 2 }, screen),
    ).toBeUndefined();
    // A bitrate chosen below the floor is left as it is
    expect(
      expectedServerShareLimit(
        { ...silent, preset: "low", customBitrate: 0.5 },
        { mbps: 1, viewers: 10 },
        screen,
      ),
    ).toBeUndefined();
  });

  test("counts the share's audio and the camera that is on", () => {
    // 30 Mbit/s for 3 viewers: 10 each, less 0.192 for the system's sound
    expect(
      expectedServerShareLimit(defaults, { mbps: 30, viewers: 3 }, screen),
    ).toBe(9_808_000);
    // Beside a 1.7 Mbit/s camera: the share's 15.06 and the camera's 1.7
    // divide the 10 a viewer gets
    const camera = { chosen: 1_700_000, pixels: 1280 * 720 };
    const chosen = screenShareBitrate(
      screenShareCaptureSettings(silent),
      screen,
    );
    if (chosen === undefined) throw new Error("No bitrate for the screen");
    expect(
      expectedServerShareLimit(
        silent,
        { mbps: 30, viewers: 3, camera },
        screen,
      ),
    ).toBe(Math.round((10_000_000 * chosen) / (chosen + 1_700_000)));
  });
});
