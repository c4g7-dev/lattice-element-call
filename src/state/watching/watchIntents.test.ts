/*
Copyright 2026 Element Creations Ltd.

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { beforeEach, describe, expect, test } from "vitest";

import { REWATCH_GRACE_MS, WatchIntents } from "./watchIntents";
import { deviceKey } from "./watchProtocol";

const bob = deviceKey({ userId: "@bob:example.org", deviceId: "BOB" });
const carol = deviceKey({ userId: "@carol:example.org", deviceId: "CAROL" });

const group = { automatic: false, oneToOne: false };
const groupAutomatic = { automatic: true, oneToOne: false };
const twoOfUs = { automatic: false, oneToOne: true };

let time = 0;
let intents: WatchIntents;

beforeEach(() => {
  time = 1_000_000;
  intents = new WatchIntents(() => time);
});

describe("a share appearing", () => {
  test("is not watched in a group call with the setting off", () => {
    intents.shareStarted(bob, group);
    expect(intents.isWatched(bob)).toBe(false);
    expect(intents.watched()).toEqual(new Set());
  });

  test("is watched with the setting on", () => {
    intents.shareStarted(bob, groupAutomatic);
    expect(intents.isWatched(bob)).toBe(true);
  });

  test("is watched in a call of two whatever the setting", () => {
    intents.shareStarted(bob, twoOfUs);
    expect(intents.isWatched(bob)).toBe(true);
  });

  test("found running at the join is a share appearing", () => {
    // A late join sees the shares that run as they appear to it
    intents.shareStarted(bob, group);
    intents.shareStarted(carol, groupAutomatic);
    expect(intents.watched()).toEqual(new Set([carol]));
  });

  test("seen again while it runs changes nothing", () => {
    intents.shareStarted(bob, group);
    intents.watch(bob);
    intents.shareStarted(bob, group);
    expect(intents.isWatched(bob)).toBe(true);
  });
});

describe("Watch stream and Stop watching", () => {
  test("Watch stream watches", () => {
    intents.shareStarted(bob, group);
    intents.watch(bob);
    expect(intents.watched()).toEqual(new Set([bob]));
  });

  test("Stop watching stops", () => {
    intents.shareStarted(bob, groupAutomatic);
    intents.stopWatching(bob);
    expect(intents.isWatched(bob)).toBe(false);
  });

  test("a share that does not run cannot be watched", () => {
    intents.watch(bob);
    expect(intents.isWatched(bob)).toBe(false);
    intents.shareStarted(bob, group);
    expect(intents.isWatched(bob)).toBe(false);
  });

  test("each share is its own", () => {
    intents.shareStarted(bob, group);
    intents.shareStarted(carol, group);
    intents.watch(carol);
    expect(intents.watched()).toEqual(new Set([carol]));
  });
});

describe("the setting", () => {
  test("turned on, watches the running shares", () => {
    intents.shareStarted(bob, group);
    intents.shareStarted(carol, group);
    intents.setAutomatic(true);
    expect(intents.watched()).toEqual(new Set([bob, carol]));
  });

  test("turned on, leaves alone a share stopped by hand", () => {
    intents.shareStarted(bob, groupAutomatic);
    intents.stopWatching(bob);
    intents.shareStarted(carol, group);
    intents.setAutomatic(true);
    expect(intents.watched()).toEqual(new Set([carol]));
  });

  test("turned off, stops nothing", () => {
    intents.shareStarted(bob, groupAutomatic);
    intents.setAutomatic(false);
    expect(intents.isWatched(bob)).toBe(true);
  });
});

describe("a share that ends and starts again", () => {
  test("watched, is watched again within the grace", () => {
    intents.shareStarted(bob, group);
    intents.watch(bob);
    intents.shareEnded(bob);
    expect(intents.isWatched(bob)).toBe(false);
    time += REWATCH_GRACE_MS - 1;
    intents.shareStarted(bob, group);
    expect(intents.isWatched(bob)).toBe(true);
  });

  test("watched, starts afresh after the grace", () => {
    intents.shareStarted(bob, group);
    intents.watch(bob);
    intents.shareEnded(bob);
    time += REWATCH_GRACE_MS;
    intents.shareStarted(bob, group);
    expect(intents.isWatched(bob)).toBe(false);
  });

  test("stopped by hand, stays stopped within the grace even with the setting on", () => {
    intents.shareStarted(bob, groupAutomatic);
    intents.stopWatching(bob);
    intents.shareEnded(bob);
    time += 5_000;
    intents.shareStarted(bob, groupAutomatic);
    expect(intents.isWatched(bob)).toBe(false);
    // Watch stream still works
    intents.watch(bob);
    expect(intents.isWatched(bob)).toBe(true);
  });

  test("stopped by hand, stays stopped within the grace in a call of two", () => {
    intents.shareStarted(bob, twoOfUs);
    intents.stopWatching(bob);
    intents.shareEnded(bob);
    intents.shareStarted(bob, twoOfUs);
    expect(intents.isWatched(bob)).toBe(false);
  });

  test("stopped by hand, starts afresh after the grace", () => {
    intents.shareStarted(bob, groupAutomatic);
    intents.stopWatching(bob);
    intents.shareEnded(bob);
    time += REWATCH_GRACE_MS;
    intents.shareStarted(bob, groupAutomatic);
    expect(intents.isWatched(bob)).toBe(true);
  });

  test("not watched, is not watched again", () => {
    intents.shareStarted(bob, group);
    intents.shareEnded(bob);
    intents.shareStarted(bob, group);
    expect(intents.isWatched(bob)).toBe(false);
  });

  test("an ended share cannot be stopped or watched", () => {
    intents.shareStarted(bob, group);
    intents.shareEnded(bob);
    intents.watch(bob);
    intents.shareStarted(bob, group);
    expect(intents.isWatched(bob)).toBe(false);
  });
});

describe("the sharer leaving", () => {
  test("forgets everything about them", () => {
    intents.shareStarted(bob, groupAutomatic);
    intents.stopWatching(bob);
    intents.sharerLeft(bob);
    expect(intents.watched()).toEqual(new Set());
    // Back at once, with the setting on: a new share, watched
    intents.shareStarted(bob, groupAutomatic);
    expect(intents.isWatched(bob)).toBe(true);
  });

  test("ends a watched share", () => {
    intents.shareStarted(bob, group);
    intents.watch(bob);
    intents.sharerLeft(bob);
    expect(intents.isWatched(bob)).toBe(false);
    intents.shareStarted(bob, group);
    expect(intents.isWatched(bob)).toBe(false);
  });
});
