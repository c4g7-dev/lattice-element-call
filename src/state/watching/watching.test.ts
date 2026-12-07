/*
Copyright 2026 Element Creations Ltd.

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import EventEmitter from "events";

import {
  afterEach,
  beforeEach,
  describe,
  expect,
  type Mock,
  onTestFinished,
  test,
  vi,
} from "vitest";
import { BehaviorSubject, type Observable } from "rxjs";
import {
  ClientEvent,
  EventType,
  type IContent,
  type MatrixClient,
  MatrixEvent,
} from "matrix-js-sdk";
import { type Logger } from "matrix-js-sdk/lib/logger";
import {
  type RemoteRTCMember,
  type RTCMember,
} from "@element-hq/matrixrtc-sdk";

import {
  APPEARED_BATCH_MS,
  createWatching,
  type NamedViewer,
  SEND_DEBOUNCE_MS,
  type Watching,
} from "./watching";
import { OLDER_APP_AFTER_MS } from "./viewerRoster";
import {
  type DeviceRef,
  encodeWatching,
  WATCHING_EVENT_TYPE,
  type WatchingContent,
} from "./watchProtocol";
import { REWATCH_GRACE_MS } from "./watchIntents";
import {
  mockAudioTrack,
  type MockTracks,
  mockVideoTrack,
  testScope,
} from "../../utils/test";

const room = "!call:example.org";
const me = { userId: "@me:example.org", deviceId: "MINE" };
const bob = { userId: "@bob:example.org", deviceId: "BOB" };
const carol = { userId: "@carol:example.org", deviceId: "CAROL" };
const dave = { userId: "@dave:example.org", deviceId: "DAVE" };

const names: Record<string, string> = {
  [me.userId]: "Morgan",
  [bob.userId]: "Bob Example",
  [carol.userId]: "Carol Sample",
  [dave.userId]: "Dave Placeholder",
};

class FakeMember {
  public readonly tracks$ = new BehaviorSubject<MockTracks>([mockAudioTrack()]);
  public readonly displayName$: BehaviorSubject<string>;
  public constructor(public readonly ref: DeviceRef) {
    this.displayName$ = new BehaviorSubject(names[ref.userId]);
  }
  public get userId(): string {
    return this.ref.userId;
  }
  public get deviceId(): string {
    return this.ref.deviceId;
  }
  public share(on: boolean): void {
    this.tracks$.next(
      on
        ? [mockAudioTrack(), mockVideoTrack({ source: "screenShare" })]
        : [mockAudioTrack()],
    );
  }
}

let client: EventEmitter & { encryptAndSendToDevice: Mock };
let localMember$: BehaviorSubject<RTCMember | null>;
let remoteMembers$: BehaviorSubject<RemoteRTCMember[]>;
let automatic$: BehaviorSubject<boolean>;
let members: Map<string, FakeMember>;
let warn: Mock;

beforeEach(() => {
  vi.useFakeTimers();
  client = Object.assign(new EventEmitter(), {
    encryptAndSendToDevice: vi.fn(async () => Promise.resolve()),
  });
  localMember$ = new BehaviorSubject<RTCMember | null>(null);
  remoteMembers$ = new BehaviorSubject<RemoteRTCMember[]>([]);
  automatic$ = new BehaviorSubject(false);
  members = new Map();
  warn = vi.fn();
});

afterEach(() => {
  vi.useRealTimers();
});

function start(): Watching {
  return createWatching(testScope(), {
    client: client as unknown as MatrixClient,
    roomId: room,
    self: me,
    localMember$,
    remoteMembers$,
    automatic$,
    logger: { getChild: () => ({ warn }) } as unknown as Logger,
    now: () => Date.now(),
  });
}

function setMembers(...refs: DeviceRef[]): FakeMember[] {
  const list = refs.map((ref) => {
    const key = `${ref.userId}/${ref.deviceId}`;
    let member = members.get(key);
    if (member === undefined) {
      member = new FakeMember(ref);
      members.set(key, member);
    }
    return member;
  });
  remoteMembers$.next(list as unknown as RemoteRTCMember[]);
  return list;
}

function join(): void {
  localMember$.next({
    userId: me.userId,
    deviceId: me.deviceId,
    displayName$: new BehaviorSubject(names[me.userId]),
  } as unknown as RTCMember);
}

function receive(
  from: DeviceRef,
  content: unknown,
  { encrypted = true, type = WATCHING_EVENT_TYPE } = {},
): void {
  const event = new MatrixEvent({
    type,
    sender: from.userId,
    content: content as IContent,
  });
  if (encrypted)
    event.makeEncrypted(EventType.RoomMessageEncrypted, {}, "", "");
  client.emit(ClientEvent.ToDeviceEvent, event);
}

const says = (from: DeviceRef, ...watching: DeviceRef[]): void =>
  receive(from, encodeWatching(room, from, watching));

function latest<T>(observable$: Observable<T>): () => T {
  let value: T | undefined;
  const sub = observable$.subscribe((v) => (value = v));
  onTestFinished(() => sub.unsubscribe());
  return () => value as T;
}

function sent(): { to: DeviceRef[]; watching: DeviceRef[] }[] {
  return client.encryptAndSendToDevice.mock.calls.map(
    ([type, to, content]: unknown[]) => {
      expect(type).toBe(WATCHING_EVENT_TYPE);
      return {
        to: to as DeviceRef[],
        watching: (content as WatchingContent).watching.map((e) => ({
          userId: e.user_id,
          deviceId: e.device_id,
        })),
      };
    },
  );
}

const flush = async (ms: number): Promise<void> => {
  await vi.advanceTimersByTimeAsync(ms);
};

describe("which shares are received", () => {
  test("in a group call, a share waits for Watch stream", () => {
    const watching = start();
    const [bobMember] = setMembers(bob, carol);
    join();
    const watched = latest(watching.watched$(bob));
    bobMember.share(true);
    expect(watched()).toBe(false);
    watching.watch(bob);
    expect(watched()).toBe(true);
    watching.stopWatching(bob);
    expect(watched()).toBe(false);
  });

  test("in a call of two, a share is watched at once", () => {
    const watching = start();
    const [bobMember] = setMembers(bob);
    join();
    bobMember.share(true);
    expect(latest(watching.watched$(bob))()).toBe(true);
  });

  test("with another device of ours in the call, two people is still two", () => {
    const watching = start();
    const [bobMember] = setMembers(bob, { ...me, deviceId: "MYPHONE" });
    join();
    bobMember.share(true);
    expect(latest(watching.watched$(bob))()).toBe(true);
  });

  test("with the setting on, every share is watched", () => {
    automatic$.next(true);
    const watching = start();
    const [bobMember, carolMember] = setMembers(bob, carol);
    join();
    bobMember.share(true);
    carolMember.share(true);
    expect(latest(watching.watched$(bob))()).toBe(true);
    expect(latest(watching.watched$(carol))()).toBe(true);
  });

  test("a share running at our join appears like any other", () => {
    const [bobMember] = setMembers(bob, carol);
    bobMember.share(true);
    automatic$.next(true);
    const watching = start();
    join();
    expect(latest(watching.watched$(bob))()).toBe(true);
  });

  test("turning the setting on watches the running shares", () => {
    const watching = start();
    const [bobMember] = setMembers(bob, carol);
    join();
    bobMember.share(true);
    const watched = latest(watching.watched$(bob));
    expect(watched()).toBe(false);
    automatic$.next(true);
    expect(watched()).toBe(true);
  });

  test("a share started again soon after is watched again", async () => {
    const watching = start();
    const [bobMember] = setMembers(bob, carol);
    join();
    bobMember.share(true);
    watching.watch(bob);
    const watched = latest(watching.watched$(bob));
    bobMember.share(false);
    expect(watched()).toBe(false);
    await flush(REWATCH_GRACE_MS / 2);
    bobMember.share(true);
    expect(watched()).toBe(true);
  });

  test("a sharer that leaves is forgotten", () => {
    const watching = start();
    const [bobMember] = setMembers(bob, carol);
    join();
    bobMember.share(true);
    watching.watch(bob);
    const watched = latest(watching.watched$(bob));
    setMembers(carol);
    expect(watched()).toBe(false);
    setMembers(bob, carol);
    expect(watched()).toBe(false);
  });
});

describe("what we tell", () => {
  test("nothing before our membership is seen", async () => {
    const watching = start();
    const [bobMember] = setMembers(bob, carol);
    bobMember.share(true);
    watching.watch(bob);
    await flush(5_000);
    expect(client.encryptAndSendToDevice).not.toHaveBeenCalled();
  });

  test("at our join, every member hears our state at once, even empty", async () => {
    start();
    setMembers(bob, carol);
    join();
    await flush(APPEARED_BATCH_MS - 1);
    expect(client.encryptAndSendToDevice).not.toHaveBeenCalled();
    await flush(1);
    expect(sent()).toEqual([{ to: [bob, carol], watching: [] }]);
  });

  test("members that appear later are told together", async () => {
    start();
    setMembers(bob);
    join();
    await flush(APPEARED_BATCH_MS);
    client.encryptAndSendToDevice.mockClear();
    setMembers(bob, carol);
    await flush(300);
    setMembers(bob, carol, dave);
    await flush(APPEARED_BATCH_MS);
    expect(sent()).toEqual([{ to: [carol, dave], watching: [] }]);
  });

  test("a member that appears and leaves within the batch is not told", async () => {
    start();
    setMembers(bob);
    join();
    await flush(APPEARED_BATCH_MS);
    client.encryptAndSendToDevice.mockClear();
    setMembers(bob, carol);
    setMembers(bob);
    await flush(APPEARED_BATCH_MS);
    expect(client.encryptAndSendToDevice).not.toHaveBeenCalled();
  });

  test("changes go to everyone, the quick ones as one", async () => {
    const watching = start();
    const [bobMember, carolMember] = setMembers(bob, carol, dave);
    join();
    await flush(APPEARED_BATCH_MS);
    client.encryptAndSendToDevice.mockClear();
    bobMember.share(true);
    carolMember.share(true);
    watching.watch(bob);
    await flush(100);
    watching.watch(carol);
    await flush(SEND_DEBOUNCE_MS);
    expect(sent()).toEqual([
      { to: [bob, carol, dave], watching: [bob, carol] },
    ]);
    client.encryptAndSendToDevice.mockClear();
    watching.stopWatching(bob);
    await flush(SEND_DEBOUNCE_MS);
    expect(sent()).toEqual([{ to: [bob, carol, dave], watching: [carol] }]);
  });

  test("a share ending while watched is told", async () => {
    const watching = start();
    const [bobMember] = setMembers(bob, carol);
    join();
    bobMember.share(true);
    watching.watch(bob);
    await flush(APPEARED_BATCH_MS);
    client.encryptAndSendToDevice.mockClear();
    bobMember.share(false);
    await flush(SEND_DEBOUNCE_MS);
    expect(sent()).toEqual([{ to: [bob, carol], watching: [] }]);
  });

  test("nothing when nothing changed", async () => {
    const watching = start();
    const [bobMember] = setMembers(bob, carol);
    join();
    bobMember.share(true);
    await flush(APPEARED_BATCH_MS);
    client.encryptAndSendToDevice.mockClear();
    watching.stopWatching(bob);
    await flush(SEND_DEBOUNCE_MS * 4);
    expect(client.encryptAndSendToDevice).not.toHaveBeenCalled();
  });

  test("a failed send is let go", async () => {
    client.encryptAndSendToDevice.mockRejectedValue(new Error("offline"));
    start();
    setMembers(bob, carol);
    join();
    await flush(APPEARED_BATCH_MS);
    expect(client.encryptAndSendToDevice).toHaveBeenCalledOnce();
    expect(warn).toHaveBeenCalled();
  });
});

describe("who watches", () => {
  const viewerNames = (v: NamedViewer[]): string[] =>
    v.map((x) => (x.olderApp ? `${x.name} (older app)` : x.name));

  test("our share: those that say so, by name", () => {
    const watching = start();
    setMembers(bob, carol, dave);
    join();
    const viewers = latest(watching.viewers$(me));
    expect(viewers()).toEqual([]);
    says(dave, me);
    says(bob, me, carol);
    says(carol);
    expect(viewerNames(viewers())).toEqual(["Bob Example", "Dave Placeholder"]);
    says(bob, carol);
    expect(viewerNames(viewers())).toEqual(["Dave Placeholder"]);
  });

  test("someone else's share: us first, as You", () => {
    const watching = start();
    const [bobMember] = setMembers(bob, carol, dave);
    join();
    bobMember.share(true);
    const viewers = latest(watching.viewers$(bob));
    says(carol, bob);
    says(dave);
    expect(viewers()).toEqual([
      {
        userId: carol.userId,
        name: "Carol Sample",
        you: false,
        olderApp: false,
      },
    ]);
    watching.watch(bob);
    expect(viewers().map((v) => v.you)).toEqual([true, false]);
  });

  test("members that say nothing are counted as older apps after a while", async () => {
    const watching = start();
    setMembers(bob, carol);
    join();
    says(bob);
    const viewers = latest(watching.viewers$(me));
    await flush(OLDER_APP_AFTER_MS - 1);
    expect(viewers()).toEqual([]);
    await flush(1);
    expect(viewerNames(viewers())).toEqual(["Carol Sample (older app)"]);
  });

  test("messages sent in clear are ignored", () => {
    const watching = start();
    setMembers(bob, carol);
    join();
    receive(bob, encodeWatching(room, bob, [me]), { encrypted: false });
    expect(latest(watching.viewers$(me))()).toEqual([]);
    expect(warn).toHaveBeenCalled();
  });

  test("junk is ignored, and does not count as speaking", async () => {
    const watching = start();
    setMembers(bob);
    join();
    receive(bob, { v: 1, room_id: room, device_id: bob.deviceId });
    receive(bob, "watching");
    receive(bob, { ...encodeWatching(room, bob, [me]), room_id: "!other:x" });
    receive(bob, encodeWatching(room, bob, [me]), { type: "m.other" });
    await flush(OLDER_APP_AFTER_MS);
    // Never a valid word: an older app
    expect(latest(watching.viewers$(me))()).toEqual([
      { userId: bob.userId, name: "Bob Example", you: false, olderApp: true },
    ]);
  });

  test("a user cannot speak for another", () => {
    const watching = start();
    setMembers(bob, carol);
    join();
    // Bob's message claims carol's device: it is still bob who watches
    receive(bob, encodeWatching(room, carol, [me]));
    receive(carol, encodeWatching(room, carol, []));
    expect(latest(watching.viewers$(me))()).toEqual([]);
  });

  test("the count follows a watcher that leaves", () => {
    const watching = start();
    setMembers(bob, carol);
    join();
    says(bob, me);
    says(carol, me);
    const viewers = latest(watching.viewers$(me));
    expect(viewers()).toHaveLength(2);
    setMembers(carol);
    expect(viewerNames(viewers())).toEqual(["Carol Sample"]);
  });
});
