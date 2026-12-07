/*
Copyright 2026 InterCom contributors

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { afterEach, describe, expect, test } from "vitest";

import {
  egressBudget,
  MAX_EGRESS_BUDGET_MBPS,
  parseEgressBudgetMbps,
  PIXELS_1080P,
  serverBudgetFloor,
  serverMemberBudget,
  serverShareBudget$,
  setServerShareBudget,
} from "./egressBudget";

describe("parseEgressBudgetMbps", () => {
  test("reads a plain number of Mbit/s", () => {
    expect(parseEgressBudgetMbps("80")).toBe(80);
    expect(parseEgressBudgetMbps(" 12.5 ")).toBe(12.5);
    expect(parseEgressBudgetMbps(String(MAX_EGRESS_BUDGET_MBPS))).toBe(
      MAX_EGRESS_BUDGET_MBPS,
    );
  });

  test.each([
    ["nothing", null],
    ["no parameter", undefined],
    ["an empty value", ""],
    ["a word", "lots"],
    ["a negative number", "-80"],
    ["zero", "0"],
    ["an exponent", "8e1"],
    ["an absurdly high number", "1000000000"],
    [
      "just above the most a server may say",
      String(MAX_EGRESS_BUDGET_MBPS + 1),
    ],
    ["infinity", "Infinity"],
    ["not a number", "NaN"],
    ["hexadecimal", "0x50"],
    ["a unit", "80Mbps"],
  ])("takes %s for no budget", (_, value) => {
    expect(parseEgressBudgetMbps(value)).toBeUndefined();
  });
});

describe("egressBudget", () => {
  test("prefers the server's to the configuration's", () => {
    expect(egressBudget(80, 300)).toEqual({ mbps: 80, source: "server" });
  });

  test("falls back to the configuration's, or none", () => {
    expect(egressBudget(undefined, 300)).toEqual({
      mbps: 300,
      source: "config",
    });
    expect(egressBudget(undefined, 0)).toBeUndefined();
    expect(egressBudget(undefined, undefined)).toBeUndefined();
    expect(egressBudget(0, undefined)).toBeUndefined();
  });
});

describe("serverBudgetFloor", () => {
  test("is 1.5 Mbit/s for 1080p and in proportion for other sizes", () => {
    expect(serverBudgetFloor(PIXELS_1080P)).toBe(1_500_000);
    expect(serverBudgetFloor(1280 * 720)).toBe(666_667);
    expect(serverBudgetFloor(2560 * 1440)).toBe(2_666_667);
  });

  test("takes an unknown size for 1080p", () => {
    expect(serverBudgetFloor(0)).toBe(1_500_000);
    expect(serverBudgetFloor(Number.NaN)).toBe(1_500_000);
  });
});

describe("serverMemberBudget", () => {
  const camera = { chosen: 6_000_000, pixels: PIXELS_1080P };
  const alone = (inputs: { viewers: number; budgetMbps: number }) =>
    serverMemberBudget({ ...inputs, camera }).camera;

  describe("with one track", () => {
    test("divides the budget between the viewers", () => {
      // Five in the call: four receive it, 20 Mbit/s each
      expect(alone({ viewers: 4, budgetMbps: 80 })).toBe(6_000_000);
      expect(alone({ viewers: 4, budgetMbps: 16 })).toBe(4_000_000);
      expect(alone({ viewers: 3, budgetMbps: 10 })).toBe(3_333_333);
    });

    test("counts nobody watching as one viewer", () => {
      expect(alone({ viewers: 0, budgetMbps: 4 })).toBe(4_000_000);
    });

    test("never raises what was chosen", () => {
      const low = { chosen: 1_000_000, pixels: PIXELS_1080P };
      expect(
        serverMemberBudget({ camera: low, viewers: 1, budgetMbps: 1_000 })
          .camera,
      ).toBe(1_000_000);
      // Not even to the floor
      expect(
        serverMemberBudget({ camera: low, viewers: 100, budgetMbps: 1 }).camera,
      ).toBe(1_000_000);
    });

    test("stops at the floor", () => {
      expect(alone({ viewers: 50, budgetMbps: 10 })).toBe(1_500_000);
      expect(
        serverMemberBudget({
          camera: { ...camera, pixels: 1280 * 720 },
          viewers: 50,
          budgetMbps: 10,
        }).camera,
      ).toBe(666_667);
    });

    test("gives nothing for a track that is not there", () => {
      expect(serverMemberBudget({ viewers: 4, budgetMbps: 16 })).toEqual({});
      expect(
        serverMemberBudget({ camera, viewers: 4, budgetMbps: 16 }),
      ).toEqual({ camera: 4_000_000 });
    });
  });

  describe("with the camera and a share", () => {
    const share = { chosen: 12_000_000, pixels: 2560 * 1440 };

    test("leaves both alone when the budget holds them", () => {
      // 100 Mbit/s for 4 viewers: 25 each, and 18 are asked for
      expect(
        serverMemberBudget({ share, camera, viewers: 4, budgetMbps: 100 }),
      ).toEqual({ share: 12_000_000, camera: 6_000_000 });
    });

    test("divides what a viewer gets in proportion to what each asks for", () => {
      // 36 Mbit/s for 4 viewers: 9 each, two thirds to the share
      expect(
        serverMemberBudget({ share, camera, viewers: 4, budgetMbps: 36 }),
      ).toEqual({ share: 6_000_000, camera: 3_000_000 });
    });

    test("never gives the two together more than a viewer's part above their floors", () => {
      for (const viewers of [1, 2, 3, 5, 8]) {
        const { share: s = 0, camera: c = 0 } = serverMemberBudget({
          share,
          camera,
          viewers,
          budgetMbps: 40,
        });
        expect(s + c).toBeLessThanOrEqual(
          Math.ceil((40_000_000 / viewers) * 1.000001),
        );
      }
    });

    test("keeps a track at its floor and gives the other what is left", () => {
      // 4.2 Mbit/s a viewer: in proportion the camera would get 1.4, below
      // its 1.5 floor, so it keeps the floor and the share gets 2.7
      expect(
        serverMemberBudget({ share, camera, viewers: 1, budgetMbps: 4.2 }),
      ).toEqual({ share: 2_700_000, camera: 1_500_000 });
      // A big camera beside a small share: the share would get 1.07 of 3.2,
      // below its 1.5 floor, so it keeps the floor and the camera the rest
      expect(
        serverMemberBudget({
          share: { chosen: 1_600_000, pixels: PIXELS_1080P },
          camera: { chosen: 3_200_000, pixels: PIXELS_1080P },
          viewers: 1,
          budgetMbps: 3.2,
        }),
      ).toEqual({ share: 1_500_000, camera: 1_700_000 });
    });

    test("puts both at their floors when there is not enough for them", () => {
      expect(
        serverMemberBudget({ share, camera, viewers: 50, budgetMbps: 10 }),
      ).toEqual({ share: 2_666_667, camera: 1_500_000 });
    });

    test("takes the share's audio off first", () => {
      // 9.192 Mbit/s a viewer, less 0.192 for the audio: 9 to divide
      expect(
        serverMemberBudget({
          share,
          camera,
          audio: 192_000,
          viewers: 4,
          budgetMbps: 36.768,
        }),
      ).toEqual({ share: 6_000_000, camera: 3_000_000 });
      // The audio alone takes nothing from a share the budget holds
      expect(
        serverMemberBudget({
          share,
          audio: 192_000,
          viewers: 1,
          budgetMbps: 100,
        }),
      ).toEqual({ share: 12_000_000 });
    });
  });
});

describe("serverMemberBudget with several shares", () => {
  const share = { chosen: 6_000_000, pixels: PIXELS_1080P };
  const camera = { chosen: 1_000_000, pixels: 1280 * 720 };

  test("divides with the camera as one more track, each above its floor", () => {
    // 8 Mbit/s a viewer: in proportion the camera would get 0.62, below its
    // 0.67 floor, so it keeps the floor and the shares divide the rest
    expect(
      serverMemberBudget({
        share,
        otherShares: [share],
        camera,
        viewers: 1,
        budgetMbps: 8,
      }),
    ).toEqual({
      share: 3_666_667,
      otherShares: [3_666_667],
      camera: 666_667,
    });
  });

  test("leaves them alone when the budget holds them all", () => {
    expect(
      serverMemberBudget({
        share,
        otherShares: [share, share],
        camera,
        viewers: 2,
        budgetMbps: 100,
      }),
    ).toEqual({
      share: 6_000_000,
      otherShares: [6_000_000, 6_000_000],
      camera: 1_000_000,
    });
  });

  test("takes every share's sound off first", () => {
    expect(
      serverMemberBudget({
        share,
        otherShares: [share],
        audio: 2 * 192_000,
        viewers: 1,
        budgetMbps: 6.384,
      }),
    ).toEqual({ share: 3_000_000, otherShares: [3_000_000] });
  });

  test("with one share, is what it always was", () => {
    const one = serverMemberBudget({
      share,
      camera,
      viewers: 3,
      budgetMbps: 12,
    });
    expect(
      serverMemberBudget({
        share,
        otherShares: [],
        camera,
        viewers: 3,
        budgetMbps: 12,
      }),
    ).toEqual(one);
    expect(one).not.toHaveProperty("otherShares");
  });
});

describe("serverShareBudget$", () => {
  afterEach(() => setServerShareBudget(null));

  test("holds what the share dialog is to show", () => {
    expect(serverShareBudget$.value).toBeNull();
    setServerShareBudget({ mbps: 80, viewers: 3 });
    expect(serverShareBudget$.value).toEqual({ mbps: 80, viewers: 3 });
    const before = serverShareBudget$.value;
    // The same again is no news
    setServerShareBudget({ mbps: 80, viewers: 3 });
    expect(serverShareBudget$.value).toBe(before);
    // A share that starts is
    const running = [{ chosen: 6_000_000, pixels: 1920 * 1080 }];
    setServerShareBudget({ mbps: 80, viewers: 3, shares: running });
    expect(serverShareBudget$.value?.shares).toEqual(running);
  });
});
