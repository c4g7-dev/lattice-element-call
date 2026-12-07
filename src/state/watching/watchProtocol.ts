/*
Copyright 2026 Element Creations Ltd.

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

/**
 * Who watches whose screen share, told to the others in the call: an
 * Olm-encrypted to-device message to the devices of the call's members only
 * (see `wip-notes/spec-watching.md`, which Lattice for Android implements
 * too). Each message carries the sender's whole state, never a change.
 *
 * A device may send several shares at once (`spec-multistream.md`): each is
 * named by its number in `shares`, while `watching` keeps naming devices, for
 * the older apps that know one share per device only.
 */

/** The to-device type, always sent encrypted. */
export const WATCHING_EVENT_TYPE = "io.intercom.watching";

/** The one version there is. A message of another is ignored. */
export const WATCHING_VERSION = 1;

/** The most shares one message names; more are ignored. */
export const MAX_WATCHING_ENTRIES = 32;

/**
 * The highest share number a message may name. Only 1 to `MAX_SCREEN_SHARES`
 * exist today; a higher one is kept and counts for nothing, so that a later
 * version can send more without a new message.
 */
export const MAX_SHARE_NUMBER = 16;

const MAX_ID_LENGTH = 255;

/** A member's device: a sharer, a watcher, a recipient. */
export interface DeviceRef {
  userId: string;
  deviceId: string;
}

/** A device as a map key. Neither id can contain a NUL. */
export type DeviceKey = string;

export function deviceKey({ userId, deviceId }: DeviceRef): DeviceKey {
  return `${userId}\u0000${deviceId}`;
}

export function deviceOfKey(key: DeviceKey): DeviceRef {
  const [userId, deviceId] = key.split("\u0000");
  return { userId, deviceId };
}

/** One share of a member's device: its number among the device's shares. */
export interface ShareRef extends DeviceRef {
  share: number;
}

/** A share as a map key. */
export type ShareKey = string;

export function shareKey({ userId, deviceId, share }: ShareRef): ShareKey {
  return `${userId}\u0000${deviceId}\u0000${share}`;
}

export function shareOfKey(key: ShareKey): ShareRef {
  const [userId, deviceId, share] = key.split("\u0000");
  return { userId, deviceId, share: Number(share) };
}

export interface WatchingContent {
  v: number;
  room_id: string;
  device_id: string;
  watching: { user_id: string; device_id: string }[];
  shares: { user_id: string; device_id: string; share: number }[];
}

/**
 * The message saying that `self` watches the shares `watched`, in `roomId`'s
 * call. `firstShare` is the number of a device's first share running now, its
 * lowest: what an older app shows as that device's one share, and what
 * `watching` names the device for.
 */
export function encodeWatching(
  roomId: string,
  self: DeviceRef,
  watched: Iterable<ShareRef>,
  firstShare: (sharer: DeviceRef) => number | undefined = (): number => 1,
): WatchingContent {
  const shares = [...watched].slice(0, MAX_WATCHING_ENTRIES);
  const devices = new Map<DeviceKey, DeviceRef>();
  for (const ref of shares)
    if (firstShare(ref) === ref.share) devices.set(deviceKey(ref), ref);
  return {
    v: WATCHING_VERSION,
    room_id: roomId,
    device_id: self.deviceId,
    watching: [...devices.values()].map(({ userId, deviceId }) => ({
      user_id: userId,
      device_id: deviceId,
    })),
    shares: shares.map(({ userId, deviceId, share }) => ({
      user_id: userId,
      device_id: deviceId,
      share,
    })),
  };
}

/**
 * What a valid message says: the sender's device and what it watches. From
 * a sender of this round, `shares` names every share; from an older one it
 * is null, and each of `watching`'s devices stands for its first share.
 */
export interface DecodedWatching {
  deviceId: string;
  watching: DeviceKey[];
  shares: ShareKey[] | null;
}

/**
 * Reads a message received in `roomId`'s call, or null where it is not one
 * to act on. Only the sender's own device is taken from it: who is watching
 * is the message's authenticated sender, never anything the content claims.
 * Bad entries are skipped; a bad envelope drops the whole message.
 */
export function decodeWatching(
  content: unknown,
  roomId: string,
): DecodedWatching | null {
  if (typeof content !== "object" || content === null) return null;
  const c = content as Record<string, unknown>;
  if (c.v !== WATCHING_VERSION) return null;
  if (c.room_id !== roomId) return null;
  if (!isId(c.device_id)) return null;
  if (!Array.isArray(c.watching)) return null;
  const watching = new Set<DeviceKey>();
  for (const entry of c.watching.slice(0, MAX_WATCHING_ENTRIES)) {
    if (typeof entry !== "object" || entry === null) continue;
    const e = entry as Record<string, unknown>;
    if (!isUserId(e.user_id) || !isId(e.device_id)) continue;
    watching.add(deviceKey({ userId: e.user_id, deviceId: e.device_id }));
  }
  // Only an array is the newer form: anything else is as if it were absent
  let shares: Set<ShareKey> | null = null;
  if (Array.isArray(c.shares)) {
    shares = new Set();
    for (const entry of c.shares.slice(0, MAX_WATCHING_ENTRIES)) {
      if (typeof entry !== "object" || entry === null) continue;
      const e = entry as Record<string, unknown>;
      if (!isUserId(e.user_id) || !isId(e.device_id)) continue;
      if (!isShareNumber(e.share)) continue;
      shares.add(
        shareKey({ userId: e.user_id, deviceId: e.device_id, share: e.share }),
      );
    }
  }
  return {
    deviceId: c.device_id,
    watching: [...watching],
    shares: shares && [...shares],
  };
}

function isShareNumber(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isInteger(value) &&
    value >= 1 &&
    value <= MAX_SHARE_NUMBER
  );
}

function isId(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= MAX_ID_LENGTH &&
    !value.includes("\u0000")
  );
}

function isUserId(value: unknown): value is string {
  return isId(value) && value.startsWith("@");
}
