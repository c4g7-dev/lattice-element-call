/*
Copyright 2026 Element Creations Ltd.

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import {
  type DecodedWatching,
  type DeviceKey,
  type DeviceRef,
  deviceKey,
  type ShareKey,
  type ShareRef,
  shareKey,
} from "./watchProtocol";

/**
 * How long a member is given to say anything before it is taken for an older
 * app, which receives every share without saying so.
 */
export const OLDER_APP_AFTER_MS = 10_000;
/** How long a message from a device that is not a member yet waits for its membership. */
export const PENDING_MS = 30_000;
/** How long what a member said is kept after it left, should it come back. */
export const DEPARTED_MS = 30_000;
/** The most devices whose message can wait for a membership at once. */
export const MAX_PENDING = 64;

/** One person who sees a share. */
export interface Viewer {
  userId: string;
  /** This user: on this device, or on another of theirs. */
  you: boolean;
  /**
   * An app that does not tell what it watches and receives every share: it
   * is counted because it can see the stream.
   */
  olderApp: boolean;
}

interface Member {
  ref: DeviceRef;
  /** From when its silence counts: when it appeared, or our own join if later. */
  since: number;
}

/**
 * What one device said it watches: every share by number, or from an older
 * app the devices whose first share it watches (`shares` null).
 */
interface WatchState {
  devices: ReadonlySet<DeviceKey>;
  shares: ReadonlySet<ShareKey> | null;
}

function stateOf(message: DecodedWatching): WatchState {
  return {
    devices: new Set(message.watching),
    shares: message.shares && new Set(message.shares),
  };
}

/**
 * What the other devices in the call said they watch, and who of them says
 * nothing at all: the answer to "who can see this share".
 */
export class ViewerRoster {
  private readonly members = new Map<DeviceKey, Member>();
  private readonly states = new Map<DeviceKey, WatchState>();
  /** The devices that have sent one valid message: they speak the protocol. */
  private readonly speakers = new Set<DeviceKey>();
  private readonly departed = new Map<DeviceKey, number>();
  private readonly pending = new Map<
    DeviceKey,
    { watching: WatchState; at: number }
  >();
  private readonly selfKey: DeviceKey;

  public constructor(
    private readonly self: DeviceRef,
    private readonly now: () => number = Date.now,
  ) {
    this.selfKey = deviceKey(self);
  }

  /**
   * The call's members now (ours among them or not). Returns the devices
   * that appeared since the last call: they are to be told our state.
   */
  public setMembers(refs: Iterable<DeviceRef>): DeviceRef[] {
    const now = this.now();
    const present = new Set<DeviceKey>();
    const appeared: DeviceRef[] = [];
    for (const ref of refs) {
      const key = deviceKey(ref);
      if (key === this.selfKey || present.has(key)) continue;
      present.add(key);
      if (this.members.has(key)) continue;
      this.members.set(key, { ref, since: now });
      this.departed.delete(key);
      appeared.push(ref);
      const waiting = this.pending.get(key);
      if (waiting !== undefined) {
        this.pending.delete(key);
        this.accept(key, waiting.watching);
      }
    }
    for (const key of this.members.keys())
      if (!present.has(key)) {
        this.members.delete(key);
        this.departed.set(key, now);
      }
    return appeared;
  }

  /**
   * A valid message from `senderUserId`, the authenticated sender. Its device
   * is the one the message names; what it watches replaces what it said
   * before. From a device that is not a member (yet), it waits.
   */
  public receive(senderUserId: string, message: DecodedWatching): void {
    const key = deviceKey({ userId: senderUserId, deviceId: message.deviceId });
    if (key === this.selfKey) return;
    const watching = stateOf(message);
    if (this.members.has(key) || this.departed.has(key)) {
      this.accept(key, watching);
      return;
    }
    this.pending.delete(key);
    this.pending.set(key, { watching, at: this.now() });
    // The oldest waits no longer than the newest
    while (this.pending.size > MAX_PENDING)
      this.pending.delete(this.pending.keys().next().value!);
  }

  private accept(key: DeviceKey, watching: WatchState): void {
    this.states.set(key, watching);
    this.speakers.add(key);
  }

  /** Forgets what waited or was kept too long. */
  public prune(): void {
    const now = this.now();
    for (const [key, { at }] of this.pending)
      if (now - at >= PENDING_MS) this.pending.delete(key);
    for (const [key, at] of this.departed)
      if (now - at >= DEPARTED_MS) {
        this.departed.delete(key);
        this.states.delete(key);
        this.speakers.delete(key);
      }
  }

  /**
   * The next moment something here changes by itself (a silent member turns
   * into an older app, a wait or a departure runs out), if any.
   */
  public nextDeadline(): number | undefined {
    let next = Infinity;
    for (const [key, { since }] of this.members)
      if (!this.speakers.has(key))
        next = Math.min(next, since + OLDER_APP_AFTER_MS);
    for (const { at } of this.pending.values())
      next = Math.min(next, at + PENDING_MS);
    for (const at of this.departed.values())
      next = Math.min(next, at + DEPARTED_MS);
    return Number.isFinite(next) ? next : undefined;
  }

  /**
   * Restarts the silence of every member from now: our own join, before which
   * nobody had a reason to tell us anything.
   */
  public restartSilence(): void {
    const now = this.now();
    for (const member of this.members.values()) member.since = now;
  }

  /**
   * Who sees one of `sharer`'s shares, one entry per person, the sharer's own
   * user left out. `ownWatching` is what this device watches. `first` says
   * whether it is the sharer's first share running now (its lowest number):
   * an older app that says it watches the sharer means that one.
   */
  public viewersOf(
    sharer: ShareRef,
    ownWatching: ReadonlySet<ShareKey>,
    first: boolean,
  ): Viewer[] {
    const now = this.now();
    const sharerDevice = deviceKey(sharer);
    const sharerKey = shareKey(sharer);
    const watches = (state: WatchState | undefined): boolean =>
      state !== undefined &&
      (state.shares !== null
        ? state.shares.has(sharerKey)
        : first && state.devices.has(sharerDevice));
    const people = new Map<string, { watching: boolean; older: boolean }>();
    const person = (userId: string): { watching: boolean; older: boolean } => {
      let p = people.get(userId);
      if (p === undefined) {
        p = { watching: false, older: false };
        people.set(userId, p);
      }
      return p;
    };
    if (this.self.userId !== sharer.userId && ownWatching.has(sharerKey))
      person(this.self.userId).watching = true;
    for (const [key, { ref, since }] of this.members) {
      if (ref.userId === sharer.userId) continue;
      if (watches(this.states.get(key))) person(ref.userId).watching = true;
      else if (!this.speakers.has(key) && now - since >= OLDER_APP_AFTER_MS)
        person(ref.userId).older = true;
    }
    const viewers: Viewer[] = [];
    for (const [userId, { watching, older }] of people)
      if (watching || older)
        viewers.push({
          userId,
          you: userId === this.self.userId,
          olderApp: !watching,
        });
    return viewers;
  }
}
