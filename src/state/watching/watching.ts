/*
Copyright 2026 Element Creations Ltd.

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import {
  type Behavior,
  type MediaTrack,
  type MemberMedia,
  type ObservableScope,
  type RTCMember,
  type RemoteRTCMember,
  screenSharesOf,
} from "@element-hq/matrixrtc-sdk";
import {
  ClientEvent,
  EventType,
  type MatrixClient,
  type MatrixEvent,
} from "matrix-js-sdk";
import { type Logger } from "matrix-js-sdk/lib/logger";
import {
  BehaviorSubject,
  combineLatest,
  distinctUntilChanged,
  map,
  type Observable,
  of,
  switchMap,
} from "rxjs";

import {
  type DeviceKey,
  type DeviceRef,
  decodeWatching,
  deviceKey,
  encodeWatching,
  type ShareKey,
  type ShareRef,
  shareKey,
  shareOfKey,
  WATCHING_EVENT_TYPE,
} from "./watchProtocol";
import { WatchIntents } from "./watchIntents";
import { type Viewer, ViewerRoster } from "./viewerRoster";

export { type ShareRef } from "./watchProtocol";

/** A change of what we watch goes out this long after it, with whatever followed. */
export const SEND_DEBOUNCE_MS = 250;
/** Devices that appear within this long are told our state together. */
export const APPEARED_BATCH_MS = 1000;

/** One person who sees a share, with the name the call shows for them. */
export interface NamedViewer extends Viewer {
  name: string;
}

export interface Watching {
  /** Whether this device receives this share now. */
  watched$(share: ShareRef): Observable<boolean>;
  /** Watch stream. */
  watch(share: ShareRef): void;
  /** Stop watching. */
  stopWatching(share: ShareRef): void;
  /** Who sees this share (ours included), "You" first and then by name. */
  viewers$(share: ShareRef): Observable<NamedViewer[]>;
  /**
   * Who sees any of a device's shares, each person once: watching where they
   * watch one at least, else an older app. For the count beside the share
   * button of a device that sends several.
   */
  deviceViewers$(sharer: DeviceRef): Observable<NamedViewer[]>;
}

export interface WatchingInputs {
  client: Pick<MatrixClient, "encryptAndSendToDevice" | "on" | "off">;
  roomId: string;
  self: DeviceRef;
  /** Null until our membership is seen: nothing is sent before. */
  localMember$: Behavior<(RTCMember & Pick<MemberMedia, "tracks$">) | null>;
  remoteMembers$: Behavior<RemoteRTCMember[]>;
  /** The "Watch streams automatically" setting. */
  automatic$: Behavior<boolean>;
  logger: Logger;
  now?: () => number;
}

/**
 * Opt-in watching for one call: which of the others' shares this device
 * receives, what it tells the others about it, and what they tell it.
 */
export function createWatching(
  scope: ObservableScope,
  {
    client,
    roomId,
    self,
    localMember$,
    remoteMembers$,
    automatic$,
    logger: parentLogger,
    now = Date.now,
  }: WatchingInputs,
): Watching {
  const logger = parentLogger.getChild("[Watching]");
  const intents = new WatchIntents(now);
  const roster = new ViewerRoster(self, now);
  // Ticks whenever what is watched or who watches may have changed
  const changed$ = new BehaviorSubject<void>(undefined);
  const watched$ = new BehaviorSubject<ReadonlySet<ShareKey>>(new Set());
  // The share numbers each device runs now, in order: the others' and ours
  const running = new Map<DeviceKey, number[]>();
  const firstShare = (ref: DeviceRef): number | undefined =>
    running.get(deviceKey(ref))?.[0];
  // What an older app is told we watch: the devices whose first share we do.
  // It changes as shares come and go too, not only with what we watch
  const olderForm = (watched: ReadonlySet<ShareKey>): string =>
    [...watched]
      .map(shareOfKey)
      .filter((ref) => firstShare(ref) === ref.share)
      .map(deviceKey)
      .sort()
      .join("\n");
  let olderFormSent = "";
  const update = (): void => {
    const watched = intents.watched();
    const older = olderForm(watched);
    if (!sameKeys(watched, watched$.value) || older !== olderFormSent) {
      watched$.next(watched);
      olderFormSent = older;
      scheduleSendToAll();
    }
    changed$.next();
  };

  // Sending

  let joined = false;
  let sendTimer: ReturnType<typeof setTimeout> | undefined;
  let appearedTimer: ReturnType<typeof setTimeout> | undefined;
  const appeared = new Map<DeviceKey, DeviceRef>();
  const send = (to: DeviceRef[]): void => {
    if (to.length === 0) return;
    const content = encodeWatching(
      roomId,
      self,
      [...watched$.value].map(shareOfKey),
      firstShare,
    );
    // Not retried: the next change, or the next device to appear, carries
    // the whole state again
    Promise.resolve()
      .then(async () =>
        client.encryptAndSendToDevice(WATCHING_EVENT_TYPE, to, content),
      )
      .catch((e) => logger.warn("Could not say what we watch", e));
  };
  const allMembers = (): DeviceRef[] =>
    remoteMembers$.value
      .map(({ userId, deviceId }) => ({ userId, deviceId }))
      .filter((ref) => deviceKey(ref) !== deviceKey(self));
  function scheduleSendToAll(): void {
    if (!joined || sendTimer !== undefined) return;
    sendTimer = setTimeout(() => {
      sendTimer = undefined;
      // Those waiting to be told hear it now
      appeared.clear();
      send(allMembers());
    }, SEND_DEBOUNCE_MS);
  }
  const scheduleTell = (refs: DeviceRef[]): void => {
    if (!joined) return;
    for (const ref of refs) appeared.set(deviceKey(ref), ref);
    if (appearedTimer !== undefined || appeared.size === 0) return;
    appearedTimer = setTimeout(() => {
      appearedTimer = undefined;
      const present = new Set(allMembers().map(deviceKey));
      const to = [...appeared.entries()]
        .filter(([key]) => present.has(key))
        .map(([, ref]) => ref);
      appeared.clear();
      send(to);
    }, APPEARED_BATCH_MS);
  };

  // Time: silent members turn into older apps, waits run out

  let deadlineTimer: ReturnType<typeof setTimeout> | undefined;
  const scheduleDeadline = (): void => {
    if (deadlineTimer !== undefined) clearTimeout(deadlineTimer);
    deadlineTimer = undefined;
    const deadline = roster.nextDeadline();
    if (deadline === undefined) return;
    deadlineTimer = setTimeout(
      () => {
        deadlineTimer = undefined;
        roster.prune();
        changed$.next();
        scheduleDeadline();
      },
      Math.max(0, deadline - now()),
    );
  };

  // Members and their shares

  // Everyone else is one other person (on one device or several)
  const isOneToOne = (): boolean =>
    new Set(
      remoteMembers$.value
        .map((m) => m.userId)
        .filter((userId) => userId !== self.userId),
    ).size === 1;

  // The shares running now, and every share each device ran while present
  const sharing = new Set<ShareKey>();
  const known = new Map<DeviceKey, Set<ShareKey>>();
  // The members with the numbers of the shares each runs, in one value, so
  // that a member and its shares never come apart
  const shares$: Observable<{ ref: DeviceRef; shares: number[] }[]> =
    remoteMembers$.pipe(
      switchMap((members) =>
        members.length === 0
          ? of([])
          : combineLatest(
              members.map((member) =>
                member.tracks$.pipe(
                  map((tracks) => ({
                    ref: { userId: member.userId, deviceId: member.deviceId },
                    shares: shareNumbersOf(tracks),
                  })),
                  distinctUntilChanged((a, b) =>
                    sameNumbers(a.shares, b.shares),
                  ),
                ),
              ),
            ),
      ),
    );
  // Our own shares, for what older apps mean by our first one
  const ownShares$ = localMember$.pipe(
    switchMap((member) => member?.tracks$ ?? of(null)),
    map(shareNumbersOf),
    distinctUntilChanged(sameNumbers),
  );
  combineLatest([shares$, localMember$, ownShares$])
    .pipe(scope.bind())
    .subscribe(([shares, localMember, ownShares]) => {
      const members = shares.map(({ ref }) => ref);
      const present = new Set(members.map(deviceKey));
      // Every device that appeared is told what we watch, so it learns that
      // we speak this, and what of ours it missed
      const newcomers = roster.setMembers(members);
      if (localMember !== null && !joined) {
        joined = true;
        roster.restartSilence();
        scheduleTell(allMembers());
      } else if (localMember === null && joined) {
        joined = false;
      } else {
        scheduleTell(newcomers);
      }
      // A sharer who left takes every share of theirs with them, ended ones
      // in their grace included
      for (const [device, keys] of known)
        if (!present.has(device)) {
          for (const key of keys) {
            sharing.delete(key);
            intents.sharerLeft(key);
          }
          known.delete(device);
        }
      running.clear();
      if (ownShares.length > 0) running.set(deviceKey(self), ownShares);
      const context = { automatic: automatic$.value, oneToOne: isOneToOne() };
      for (const { ref, shares: numbers } of shares) {
        const device = deviceKey(ref);
        if (device === deviceKey(self)) continue;
        if (numbers.length > 0) running.set(device, numbers);
        const now = new Set(
          numbers.map((share) => shareKey({ ...ref, share })),
        );
        let keys = known.get(device);
        for (const key of now)
          if (!sharing.has(key)) {
            sharing.add(key);
            if (keys === undefined) known.set(device, (keys = new Set()));
            keys.add(key);
            intents.shareStarted(key, context);
          }
        for (const key of keys ?? [])
          if (sharing.has(key) && !now.has(key)) {
            sharing.delete(key);
            intents.shareEnded(key);
          }
      }
      update();
      scheduleDeadline();
    });

  automatic$.pipe(scope.bind()).subscribe((automatic) => {
    intents.setAutomatic(automatic);
    update();
  });

  // Receiving

  const onToDevice = (event: MatrixEvent): void => {
    if (event.getType() !== WATCHING_EVENT_TYPE) return;
    if (event.getWireType() !== EventType.RoomMessageEncrypted) {
      logger.warn(`Ignoring what ${event.getSender()} watches: sent in clear`);
      return;
    }
    const sender = event.getSender();
    if (sender === undefined) return;
    const message = decodeWatching(event.getContent(), roomId);
    if (message === null) return;
    roster.receive(sender, message);
    changed$.next();
    scheduleDeadline();
  };
  client.on(ClientEvent.ToDeviceEvent, onToDevice);

  scope.onEnd(() => {
    client.off(ClientEvent.ToDeviceEvent, onToDevice);
    clearTimeout(sendTimer);
    clearTimeout(appearedTimer);
    clearTimeout(deadlineTimer);
  });

  const nameOf = (userId: string): string => {
    const member = [localMember$.value, ...remoteMembers$.value].find(
      (m) => m?.userId === userId,
    );
    return member?.displayName$.value || userId;
  };

  const viewersOf = (share: ShareRef): Viewer[] =>
    roster.viewersOf(share, watched$.value, firstShare(share) === share.share);
  const named = (viewers: Viewer[]): NamedViewer[] =>
    viewers
      .map((viewer) => ({ ...viewer, name: nameOf(viewer.userId) }))
      .sort(byYouThenName);

  return {
    watched$: (share) =>
      watched$.pipe(
        map((watched) => watched.has(shareKey(share))),
        distinctUntilChanged(),
      ),
    watch: (share): void => {
      intents.watch(shareKey(share));
      update();
    },
    stopWatching: (share): void => {
      intents.stopWatching(shareKey(share));
      update();
    },
    viewers$: (share) =>
      changed$.pipe(
        map(() => named(viewersOf(share))),
        distinctUntilChanged(sameViewers),
      ),
    deviceViewers$: (sharer) =>
      changed$.pipe(
        map(() => {
          const people = new Map<string, Viewer>();
          for (const share of running.get(deviceKey(sharer)) ?? [])
            for (const viewer of viewersOf({ ...sharer, share })) {
              const before = people.get(viewer.userId);
              if (before === undefined || (before.olderApp && !viewer.olderApp))
                people.set(viewer.userId, viewer);
            }
          return named([...people.values()]);
        }),
        distinctUntilChanged(sameViewers),
      ),
  };
}

/** The numbers of the screen shares among a member's tracks, in order. */
function shareNumbersOf(tracks: MediaTrack[] | null): number[] {
  return screenSharesOf(tracks).map(({ share }) => share);
}

function sameNumbers(a: number[], b: number[]): boolean {
  return a.length === b.length && a.every((n, i) => n === b[i]);
}

/** "You" first, then by name, older apps among the others (spec, section 4). */
function byYouThenName(a: NamedViewer, b: NamedViewer): number {
  if (a.you !== b.you) return a.you ? -1 : 1;
  return a.name.localeCompare(b.name);
}

function sameViewers(a: NamedViewer[], b: NamedViewer[]): boolean {
  return (
    a.length === b.length &&
    a.every(
      (v, i) =>
        v.userId === b[i].userId &&
        v.name === b[i].name &&
        v.olderApp === b[i].olderApp,
    )
  );
}

function sameKeys(a: ReadonlySet<ShareKey>, b: ReadonlySet<ShareKey>): boolean {
  return a.size === b.size && [...a].every((key) => b.has(key));
}
