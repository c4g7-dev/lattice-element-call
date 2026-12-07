/*
Copyright 2026 Element Creations Ltd.

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { describe, expect, test } from "vitest";

import {
  decodeWatching,
  deviceKey,
  deviceOfKey,
  encodeWatching,
  MAX_SHARE_NUMBER,
  MAX_WATCHING_ENTRIES,
  type ShareRef,
  shareKey,
  shareOfKey,
  WATCHING_EVENT_TYPE,
} from "./watchProtocol";

const room = "!call:example.org";
const alice = { userId: "@alice:example.org", deviceId: "ALICEDEVICE" };
const bob = { userId: "@bob:example.org", deviceId: "BOBDEVICE" };
const carol = { userId: "@carol:example.org", deviceId: "CAROLDEVICE" };
/** A device's first share, the only one before several. */
const first = (device: typeof bob): ShareRef => ({ ...device, share: 1 });

test("the event type is ours", () => {
  expect(WATCHING_EVENT_TYPE).toBe("io.intercom.watching");
});

describe("encodeWatching", () => {
  test("writes the content of the spec", () => {
    expect(encodeWatching(room, alice, [first(bob), first(carol)])).toEqual({
      v: 1,
      room_id: room,
      device_id: "ALICEDEVICE",
      watching: [
        { user_id: "@bob:example.org", device_id: "BOBDEVICE" },
        { user_id: "@carol:example.org", device_id: "CAROLDEVICE" },
      ],
      shares: [
        { user_id: "@bob:example.org", device_id: "BOBDEVICE", share: 1 },
        { user_id: "@carol:example.org", device_id: "CAROLDEVICE", share: 1 },
      ],
    });
  });

  test("an empty state is a message too", () => {
    expect(encodeWatching(room, alice, []).watching).toEqual([]);
  });

  test(`names at most ${MAX_WATCHING_ENTRIES} shares`, () => {
    const many = Array.from({ length: 40 }, (_, i) => ({
      userId: `@u${i}:example.org`,
      deviceId: `D${i}`,
      share: 1,
    }));
    expect(encodeWatching(room, alice, many).watching).toHaveLength(
      MAX_WATCHING_ENTRIES,
    );
  });
});

describe("decodeWatching", () => {
  test("reads back what was written", () => {
    expect(
      decodeWatching(
        encodeWatching(room, alice, [first(bob), first(carol)]),
        room,
      ),
    ).toEqual({
      deviceId: "ALICEDEVICE",
      watching: [deviceKey(bob), deviceKey(carol)],
      shares: [shareKey(first(bob)), shareKey(first(carol))],
    });
  });

  test("device keys go both ways", () => {
    expect(deviceOfKey(deviceKey(bob))).toEqual(bob);
  });

  test.each([
    ["nothing", undefined],
    ["null", null],
    ["a string", "watching"],
    ["a number", 1],
    ["an array", [1, 2]],
    ["no version", { room_id: room, device_id: "D", watching: [] }],
    ["another version", { v: 2, room_id: room, device_id: "D", watching: [] }],
    [
      "a version as text",
      { v: "1", room_id: room, device_id: "D", watching: [] },
    ],
    [
      "another room",
      { v: 1, room_id: "!other:x", device_id: "D", watching: [] },
    ],
    ["no room", { v: 1, device_id: "D", watching: [] }],
    ["no device", { v: 1, room_id: room, watching: [] }],
    ["an empty device", { v: 1, room_id: room, device_id: "", watching: [] }],
    [
      "a device too long",
      { v: 1, room_id: room, device_id: "D".repeat(256), watching: [] },
    ],
    [
      "a device with a NUL",
      { v: 1, room_id: room, device_id: "D\u0000E", watching: [] },
    ],
    [
      "a device as a number",
      { v: 1, room_id: room, device_id: 7, watching: [] },
    ],
    ["no list", { v: 1, room_id: room, device_id: "D" }],
    [
      "a list as an object",
      { v: 1, room_id: room, device_id: "D", watching: {} },
    ],
  ])("drops a message with %s", (_, content) => {
    expect(decodeWatching(content, room)).toBeNull();
  });

  test("skips bad entries and keeps the good ones", () => {
    const decoded = decodeWatching(
      {
        v: 1,
        room_id: room,
        device_id: "D",
        watching: [
          null,
          "@bob:example.org",
          42,
          [],
          { user_id: "bob:example.org", device_id: "BOBDEVICE" },
          { user_id: "@bob:example.org" },
          { user_id: "@bob:example.org", device_id: "" },
          { user_id: "@bob:example.org", device_id: 5 },
          { user_id: "@x".repeat(200), device_id: "D" },
          { user_id: "@bob:example.org\u0000CAROLDEVICE", device_id: "X" },
          { user_id: "@bob:example.org", device_id: "BOBDEVICE" },
        ],
      },
      room,
    );
    expect(decoded?.watching).toEqual([deviceKey(bob)]);
  });

  test("names a share once however often it is listed", () => {
    const decoded = decodeWatching(
      {
        v: 1,
        room_id: room,
        device_id: "D",
        watching: [
          { user_id: bob.userId, device_id: bob.deviceId },
          { user_id: bob.userId, device_id: bob.deviceId },
        ],
      },
      room,
    );
    expect(decoded?.watching).toEqual([deviceKey(bob)]);
  });

  test(`reads no more than ${MAX_WATCHING_ENTRIES} entries`, () => {
    const watching = Array.from({ length: 100 }, (_, i) => ({
      user_id: `@u${i}:example.org`,
      device_id: "D",
    }));
    const decoded = decodeWatching(
      { v: 1, room_id: room, device_id: "D", watching },
      room,
    );
    expect(decoded?.watching).toHaveLength(MAX_WATCHING_ENTRIES);
  });

  test("ignores fields it does not know", () => {
    const decoded = decodeWatching(
      {
        v: 1,
        room_id: room,
        device_id: "D",
        watching: [],
        sender: "@mallory:example.org",
        user_id: "@mallory:example.org",
      },
      room,
    );
    // Nothing in the content says who watches: that is the event's sender
    expect(decoded).toEqual({ deviceId: "D", watching: [], shares: null });
  });
});

describe("several shares of a device", () => {
  const bob2 = { ...bob, share: 2 };
  const bob3 = { ...bob, share: 3 };

  test("share keys go both ways", () => {
    expect(shareOfKey(shareKey(bob3))).toEqual(bob3);
  });

  test("each share is named, the device only for its first", () => {
    // Bob's first running share is 1: an older app counts Carol's watching
    // of the one share it shows, and only that
    const content = encodeWatching(room, carol, [bob2], () => 1);
    expect(content.watching).toEqual([]);
    expect(content.shares).toEqual([
      { user_id: bob.userId, device_id: bob.deviceId, share: 2 },
    ]);
    // Share 1 stopped: 2 is the first now, which an older app shows
    expect(encodeWatching(room, carol, [bob2], () => 2).watching).toEqual([
      { user_id: bob.userId, device_id: bob.deviceId },
    ]);
  });

  test("a device is named once however many of its shares are watched", () => {
    const content = encodeWatching(room, carol, [first(bob), bob2, bob3]);
    expect(content.watching).toHaveLength(1);
    expect(content.shares.map((s) => s.share)).toEqual([1, 2, 3]);
  });

  test("a sharer gone is named for no share", () => {
    expect(
      encodeWatching(room, carol, [bob2], () => undefined).watching,
    ).toEqual([]);
  });

  test("reads back what was written", () => {
    expect(
      decodeWatching(encodeWatching(room, carol, [first(bob), bob3]), room),
    ).toEqual({
      deviceId: "CAROLDEVICE",
      watching: [deviceKey(bob)],
      shares: [shareKey(first(bob)), shareKey(bob3)],
    });
  });

  test("an empty list is the newer form, watching nothing", () => {
    const decoded = decodeWatching(
      {
        v: 1,
        room_id: room,
        device_id: "D",
        watching: [{ user_id: bob.userId, device_id: bob.deviceId }],
        shares: [],
      },
      room,
    );
    expect(decoded?.shares).toEqual([]);
  });

  test.each([
    ["absent", undefined],
    ["null", null],
    ["an object", { share: 2 }],
    ["a string", "1"],
  ])("a list %s is the older form", (_, shares) => {
    const decoded = decodeWatching(
      { v: 1, room_id: room, device_id: "D", watching: [], shares },
      room,
    );
    expect(decoded).toEqual({ deviceId: "D", watching: [], shares: null });
  });

  test("skips bad entries and keeps the good ones", () => {
    const entry = { user_id: bob.userId, device_id: bob.deviceId };
    const decoded = decodeWatching(
      {
        v: 1,
        room_id: room,
        device_id: "D",
        watching: [],
        shares: [
          null,
          entry,
          { ...entry, share: 0 },
          { ...entry, share: -1 },
          { ...entry, share: 1.5 },
          { ...entry, share: "2" },
          { ...entry, share: MAX_SHARE_NUMBER + 1 },
          { user_id: "bob", device_id: "B", share: 2 },
          { user_id: bob.userId, share: 2 },
          { ...entry, share: 2 },
          { ...entry, share: 2 },
          { ...entry, share: MAX_SHARE_NUMBER },
        ],
      },
      room,
    );
    expect(decoded?.shares).toEqual([
      shareKey(bob2),
      shareKey({ ...bob, share: MAX_SHARE_NUMBER }),
    ]);
  });

  test(`reads no more than ${MAX_WATCHING_ENTRIES} shares`, () => {
    const shares = Array.from({ length: 100 }, (_, i) => ({
      user_id: `@u${i}:example.org`,
      device_id: "D",
      share: 1 + (i % 3),
    }));
    const decoded = decodeWatching(
      { v: 1, room_id: room, device_id: "D", watching: [], shares },
      room,
    );
    expect(decoded?.shares).toHaveLength(MAX_WATCHING_ENTRIES);
  });
});
