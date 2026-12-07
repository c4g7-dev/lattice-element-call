/*
Copyright 2026 Element Creations Ltd.

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { beforeEach, describe, expect, test } from "vitest";

import {
  DEPARTED_MS,
  MAX_PENDING,
  OLDER_APP_AFTER_MS,
  PENDING_MS,
  ViewerRoster,
} from "./viewerRoster";
import {
  type DeviceRef,
  deviceKey,
  type ShareRef,
  shareKey,
} from "./watchProtocol";

const me = { userId: "@me:example.org", deviceId: "MINE" };
const myPhone = { userId: "@me:example.org", deviceId: "MYPHONE" };
const bob = { userId: "@bob:example.org", deviceId: "BOB" };
const bobPhone = { userId: "@bob:example.org", deviceId: "BOBPHONE" };
const carol = { userId: "@carol:example.org", deviceId: "CAROL" };
const dave = { userId: "@dave:example.org", deviceId: "DAVE" };

let time = 0;
let roster: ViewerRoster;

beforeEach(() => {
  time = 1_000_000;
  roster = new ViewerRoster(me, () => time);
});

/** A device's first share, the only one before several. */
const first = (device: DeviceRef): ShareRef => ({ ...device, share: 1 });

// What a device of this round says it watches: the first shares of these
const says = (from: DeviceRef, ...watching: DeviceRef[]): void =>
  roster.receive(from.userId, {
    deviceId: from.deviceId,
    watching: watching.map(deviceKey),
    shares: watching.map((device) => shareKey(first(device))),
  });

const ids = (sharer: DeviceRef, own: DeviceRef[] = []): string[] =>
  roster
    .viewersOf(
      first(sharer),
      new Set(own.map((device) => shareKey(first(device)))),
      true,
    )
    .map((v) => v.userId)
    .sort();

describe("members", () => {
  test("appearing are returned once, ourselves never", () => {
    expect(roster.setMembers([me, bob, carol])).toEqual([bob, carol]);
    expect(roster.setMembers([me, bob, carol, dave])).toEqual([dave]);
    expect(roster.setMembers([bob, carol, dave])).toEqual([]);
  });

  test("coming back after leaving appear again", () => {
    roster.setMembers([bob]);
    roster.setMembers([]);
    expect(roster.setMembers([bob])).toEqual([bob]);
  });
});

describe("viewers", () => {
  test("are those that say they watch", () => {
    roster.setMembers([bob, carol, dave]);
    says(carol, bob);
    says(dave);
    expect(ids(bob)).toEqual(["@carol:example.org"]);
    expect(ids(carol)).toEqual([]);
  });

  test("a new message replaces the last", () => {
    roster.setMembers([bob, carol]);
    says(carol, bob);
    says(carol);
    expect(ids(bob)).toEqual([]);
  });

  test("include us where we watch, as You", () => {
    roster.setMembers([bob, carol]);
    says(carol, bob);
    const viewers = roster.viewersOf(
      first(bob),
      new Set([shareKey(first(bob))]),
      true,
    );
    expect(viewers).toContainEqual({
      userId: me.userId,
      you: true,
      olderApp: false,
    });
    expect(viewers).toHaveLength(2);
  });

  test("of our own share leave us out, our other devices included", () => {
    roster.setMembers([myPhone, bob]);
    says(myPhone, me);
    says(bob, me);
    expect(ids(me, [me])).toEqual(["@bob:example.org"]);
  });

  test("leave out the sharer's own other devices", () => {
    roster.setMembers([bob, bobPhone, carol]);
    says(bobPhone, bob);
    says(carol, bob);
    expect(ids(bob)).toEqual(["@carol:example.org"]);
  });

  test("count a person once however many devices watch", () => {
    roster.setMembers([bob, carol, myPhone]);
    says(carol, bob);
    says(myPhone, bob);
    const viewers = roster.viewersOf(
      first(bob),
      new Set([shareKey(first(bob))]),
      true,
    );
    expect(viewers.map((v) => v.userId).sort()).toEqual([
      "@carol:example.org",
      "@me:example.org",
    ]);
    // Watching on another device, it is still us
    expect(viewers.find((v) => v.userId === me.userId)?.you).toBe(true);
  });

  test("include us watching on another device only", () => {
    roster.setMembers([bob, myPhone]);
    says(myPhone, bob);
    expect(roster.viewersOf(first(bob), new Set(), true)).toEqual([
      { userId: me.userId, you: true, olderApp: false },
    ]);
  });

  test("are gone with the device that watched", () => {
    roster.setMembers([bob, carol]);
    says(carol, bob);
    roster.setMembers([bob]);
    expect(ids(bob)).toEqual([]);
  });

  test("a device can only speak for itself", () => {
    // Mallory, signed in as carol's neighbour, names bob's device as hers:
    // the user is the event's sender, so it counts as Mallory at most
    const mallory = { userId: "@mallory:example.org", deviceId: "CAROL" };
    roster.setMembers([bob, carol, mallory]);
    roster.receive(mallory.userId, {
      deviceId: carol.deviceId,
      watching: [deviceKey(bob)],
      shares: [shareKey(first(bob))],
    });
    says(carol);
    expect(ids(bob)).toEqual(["@mallory:example.org"]);
  });

  test("a message naming our own device is not taken as ours", () => {
    roster.setMembers([bob]);
    roster.receive(me.userId, {
      deviceId: me.deviceId,
      watching: [deviceKey(bob)],
      shares: [shareKey(first(bob))],
    });
    expect(ids(bob)).toEqual([]);
  });
});

describe("older apps", () => {
  test("are members silent for a while, counted as viewers", () => {
    roster.setMembers([bob, carol]);
    says(bob);
    expect(ids(bob)).toEqual([]);
    time += OLDER_APP_AFTER_MS - 1;
    expect(ids(bob)).toEqual([]);
    time += 1;
    const viewers = roster.viewersOf(first(bob), new Set(), true);
    expect(viewers).toEqual([
      { userId: carol.userId, you: false, olderApp: true },
    ]);
    // They see every share
    expect(ids(dave)).toEqual(["@carol:example.org"]);
  });

  test("are no longer once they speak", () => {
    roster.setMembers([bob, carol]);
    time += OLDER_APP_AFTER_MS;
    expect(ids(bob)).toEqual(["@carol:example.org"]);
    says(carol);
    expect(ids(bob)).toEqual([]);
  });

  test("are given the time from our own join", () => {
    roster.setMembers([bob, carol]);
    time += OLDER_APP_AFTER_MS * 3;
    roster.restartSilence();
    expect(ids(bob)).toEqual([]);
    time += OLDER_APP_AFTER_MS;
    expect(ids(bob)).toEqual(["@carol:example.org"]);
  });

  test("with a device that speaks, a person is watching or not", () => {
    // Carol's laptop says what it watches; her phone runs an older app
    const carolPhone = { userId: carol.userId, deviceId: "CAROLPHONE" };
    roster.setMembers([bob, carol, carolPhone]);
    says(carol, bob);
    time += OLDER_APP_AFTER_MS;
    expect(roster.viewersOf(first(bob), new Set(), true)).toEqual([
      { userId: carol.userId, you: false, olderApp: false },
    ]);
  });

  test("set the next deadline", () => {
    roster.setMembers([bob]);
    expect(roster.nextDeadline()).toBe(time + OLDER_APP_AFTER_MS);
    says(bob);
    expect(roster.nextDeadline()).toBeUndefined();
  });
});

describe("messages before the membership", () => {
  test("wait for it", () => {
    says(carol, bob);
    roster.setMembers([bob]);
    expect(ids(bob)).toEqual([]);
    roster.setMembers([bob, carol]);
    expect(ids(bob)).toEqual(["@carol:example.org"]);
  });

  test("wait no longer than their time", () => {
    says(carol, bob);
    expect(roster.nextDeadline()).toBe(time + PENDING_MS);
    time += PENDING_MS;
    roster.prune();
    roster.setMembers([bob, carol]);
    expect(ids(bob)).toEqual([]);
  });

  test("keep the latest of a device", () => {
    says(carol, bob);
    says(carol);
    roster.setMembers([bob, carol]);
    expect(ids(bob)).toEqual([]);
  });

  test(`are at most ${MAX_PENDING}, the oldest dropped`, () => {
    says(carol, bob);
    for (let i = 0; i < MAX_PENDING; i++)
      says({ userId: `@u${i}:example.org`, deviceId: "D" }, bob);
    roster.setMembers([
      bob,
      carol,
      { userId: "@u0:example.org", deviceId: "D" },
    ]);
    expect(ids(bob)).toEqual(["@u0:example.org"]);
  });
});

describe("members that left", () => {
  test("keep what they said for a while", () => {
    roster.setMembers([bob, carol]);
    says(carol, bob);
    roster.setMembers([bob]);
    time += DEPARTED_MS - 1;
    roster.prune();
    roster.setMembers([bob, carol]);
    expect(ids(bob)).toEqual(["@carol:example.org"]);
  });

  test("can speak while gone", () => {
    roster.setMembers([bob, carol]);
    roster.setMembers([bob]);
    says(carol, bob);
    roster.setMembers([bob, carol]);
    expect(ids(bob)).toEqual(["@carol:example.org"]);
  });

  test("are forgotten after it", () => {
    roster.setMembers([bob, carol]);
    says(carol, bob);
    roster.setMembers([bob]);
    time += DEPARTED_MS;
    roster.prune();
    roster.setMembers([bob, carol]);
    expect(ids(bob)).toEqual([]);
    // And silent again: an older app after a while
    time += OLDER_APP_AFTER_MS;
    expect(ids(bob)).toEqual(["@carol:example.org"]);
  });
});

describe("several shares of one device", () => {
  const bob2 = { ...bob, share: 2 };
  const bob3 = { ...bob, share: 3 };
  const viewersOf = (share: ShareRef, isFirst: boolean): string[] =>
    roster
      .viewersOf(share, new Set(), isFirst)
      .map((v) => v.userId)
      .sort();

  test("are watched each on its own", () => {
    roster.setMembers([bob, carol, dave]);
    roster.receive(carol.userId, {
      deviceId: carol.deviceId,
      watching: [],
      shares: [shareKey(bob2)],
    });
    roster.receive(dave.userId, {
      deviceId: dave.deviceId,
      watching: [deviceKey(bob)],
      shares: [shareKey(first(bob)), shareKey(bob3)],
    });
    expect(viewersOf(first(bob), true)).toEqual(["@dave:example.org"]);
    expect(viewersOf(bob2, false)).toEqual(["@carol:example.org"]);
    expect(viewersOf(bob3, false)).toEqual(["@dave:example.org"]);
  });

  test("the newer form is read alone, even empty", () => {
    roster.setMembers([bob, carol]);
    // Naming bob's device but none of his shares: watching nothing
    roster.receive(carol.userId, {
      deviceId: carol.deviceId,
      watching: [deviceKey(bob)],
      shares: [],
    });
    expect(viewersOf(first(bob), true)).toEqual([]);
  });

  test("an older app's watching means the first share running", () => {
    roster.setMembers([bob, carol]);
    roster.receive(carol.userId, {
      deviceId: carol.deviceId,
      watching: [deviceKey(bob)],
      shares: null,
    });
    expect(viewersOf(first(bob), true)).toEqual(["@carol:example.org"]);
    expect(viewersOf(bob2, false)).toEqual([]);
    // Share 1 stopped: share 2 is what the older app shows now
    expect(viewersOf(bob2, true)).toEqual(["@carol:example.org"]);
  });

  test("an app that says nothing is counted on every share", () => {
    roster.setMembers([bob, carol]);
    time += OLDER_APP_AFTER_MS;
    expect(viewersOf(first(bob), true)).toEqual(["@carol:example.org"]);
    expect(viewersOf(bob2, false)).toEqual(["@carol:example.org"]);
    expect(viewersOf(bob3, false)).toEqual(["@carol:example.org"]);
  });

  test("we count where we watch that share", () => {
    roster.setMembers([bob]);
    expect(
      roster.viewersOf(bob2, new Set([shareKey(first(bob))]), false),
    ).toEqual([]);
    expect(roster.viewersOf(bob2, new Set([shareKey(bob2)]), false)).toEqual([
      { userId: me.userId, you: true, olderApp: false },
    ]);
  });
});
