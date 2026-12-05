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
  serverBudgetBitrate,
  serverBudgetFloor,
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

describe("serverBudgetBitrate", () => {
  const camera = { chosen: 6_000_000, pixels: PIXELS_1080P };

  test("divides the budget between the viewers", () => {
    // Five in the call: four receive it, 20 Mbit/s each
    expect(serverBudgetBitrate({ ...camera, viewers: 4, budgetMbps: 80 })).toBe(
      6_000_000,
    );
    expect(serverBudgetBitrate({ ...camera, viewers: 4, budgetMbps: 16 })).toBe(
      4_000_000,
    );
    expect(serverBudgetBitrate({ ...camera, viewers: 3, budgetMbps: 10 })).toBe(
      3_333_333,
    );
  });

  test("counts nobody watching as one viewer", () => {
    expect(serverBudgetBitrate({ ...camera, viewers: 0, budgetMbps: 4 })).toBe(
      4_000_000,
    );
  });

  test("never raises what was chosen", () => {
    expect(
      serverBudgetBitrate({
        ...camera,
        chosen: 1_000_000,
        viewers: 1,
        budgetMbps: 1_000,
      }),
    ).toBe(1_000_000);
    // Not even to the floor
    expect(
      serverBudgetBitrate({
        ...camera,
        chosen: 1_000_000,
        viewers: 100,
        budgetMbps: 1,
      }),
    ).toBe(1_000_000);
  });

  test("stops at the floor", () => {
    expect(
      serverBudgetBitrate({ ...camera, viewers: 50, budgetMbps: 10 }),
    ).toBe(1_500_000);
    expect(
      serverBudgetBitrate({
        ...camera,
        pixels: 1280 * 720,
        viewers: 50,
        budgetMbps: 10,
      }),
    ).toBe(666_667);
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
  });
});
