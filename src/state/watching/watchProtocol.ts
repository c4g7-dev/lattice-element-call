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
 */

/** The to-device type, always sent encrypted. */
export const WATCHING_EVENT_TYPE = "io.intercom.watching";

/** The one version there is. A message of another is ignored. */
export const WATCHING_VERSION = 1;

/** The most shares one message names; more are ignored. */
export const MAX_WATCHING_ENTRIES = 32;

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

export interface WatchingContent {
  v: number;
  room_id: string;
  device_id: string;
  watching: { user_id: string; device_id: string }[];
}

/** The message saying that `self` watches `watching`, in `roomId`'s call. */
export function encodeWatching(
  roomId: string,
  self: DeviceRef,
  watching: Iterable<DeviceRef>,
): WatchingContent {
  const entries = [...watching]
    .slice(0, MAX_WATCHING_ENTRIES)
    .map(({ userId, deviceId }) => ({
      user_id: userId,
      device_id: deviceId,
    }));
  return {
    v: WATCHING_VERSION,
    room_id: roomId,
    device_id: self.deviceId,
    watching: entries,
  };
}

/** What a valid message says: the sender's device and the shares it watches. */
export interface DecodedWatching {
  deviceId: string;
  watching: DeviceKey[];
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
  return { deviceId: c.device_id, watching: [...watching] };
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
