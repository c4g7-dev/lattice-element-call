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
  MAX_WATCHING_ENTRIES,
  WATCHING_EVENT_TYPE,
} from "./watchProtocol";

const room = "!call:example.org";
const alice = { userId: "@alice:example.org", deviceId: "ALICEDEVICE" };
const bob = { userId: "@bob:example.org", deviceId: "BOBDEVICE" };
const carol = { userId: "@carol:example.org", deviceId: "CAROLDEVICE" };

test("the event type is ours", () => {
  expect(WATCHING_EVENT_TYPE).toBe("io.intercom.watching");
});

describe("encodeWatching", () => {
  test("writes the content of the spec", () => {
    expect(encodeWatching(room, alice, [bob, carol])).toEqual({
      v: 1,
      room_id: room,
      device_id: "ALICEDEVICE",
      watching: [
        { user_id: "@bob:example.org", device_id: "BOBDEVICE" },
        { user_id: "@carol:example.org", device_id: "CAROLDEVICE" },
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
    }));
    expect(encodeWatching(room, alice, many).watching).toHaveLength(
      MAX_WATCHING_ENTRIES,
    );
  });
});

describe("decodeWatching", () => {
  test("reads back what was written", () => {
    expect(
      decodeWatching(encodeWatching(room, alice, [bob, carol]), room),
    ).toEqual({
      deviceId: "ALICEDEVICE",
      watching: [deviceKey(bob), deviceKey(carol)],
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
    expect(decoded).toEqual({ deviceId: "D", watching: [] });
  });
});
