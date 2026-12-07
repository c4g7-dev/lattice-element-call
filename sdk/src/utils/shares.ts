/*
Copyright 2026 InterCom contributors

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { distinctUntilChanged, map } from "rxjs";

import { type Behavior } from "../reactive/Behavior";
import { type ObservableScope } from "../reactive/ObservableScope";
import {
  type AudioMediaTrack,
  type MediaTrack,
  type VideoMediaTrack,
} from "../media-api";

/**
 * The most screen shares one device sends at once. A receiver ignores any
 * share numbered above it: not received, no tile.
 */
export const MAX_SCREEN_SHARES = 3;

const VIDEO_NAME = /^screen:([1-9]\d?)$/;
const AUDIO_NAME = /^screen_audio:([1-9]\d?)$/;

/**
 * The track name a share's picture is published under: none for share 1, as
 * every client published its one share, `screen:<n>` for a further one.
 */
export function screenShareTrackName(share: number): string | undefined {
  return share > 1 ? `screen:${share}` : undefined;
}

/** The track name a share's sound is published under, as its picture's. */
export function screenShareAudioTrackName(share: number): string | undefined {
  return share > 1 ? `screen_audio:${share}` : undefined;
}

/**
 * The share a screen share's picture or sound belongs to, by its track name:
 * `screen:<n>` and `screen_audio:<n>` are share n, anything else (no name, as
 * a client sending one share has it) is share 1.
 */
export function shareOfTrackName(
  source: "screenShare" | "screenShareAudio",
  name: string | undefined,
): number {
  const match = (source === "screenShare" ? VIDEO_NAME : AUDIO_NAME).exec(
    name ?? "",
  );
  return match ? Number(match[1]) : 1;
}

/** One share of a member: its number, its picture and its sound where it has one. */
export interface ScreenShareTracks<
  V extends VideoMediaTrack = VideoMediaTrack,
  A extends AudioMediaTrack = AudioMediaTrack,
> {
  share: number;
  video: V;
  audio?: A;
}

/**
 * A member's screen shares, by number, from its tracks: each picture with the
 * sound of the same number (a track without a number is share 1's). A share
 * above {@link MAX_SCREEN_SHARES} is left out, and of two pictures or sounds
 * of one number only the first counts; a sound without its picture is no
 * share.
 */
export function screenSharesOf<
  V extends VideoMediaTrack = VideoMediaTrack,
  A extends AudioMediaTrack = AudioMediaTrack,
>(tracks: readonly MediaTrack[] | null): ScreenShareTracks<V, A>[] {
  const videos = new Map<number, V>();
  const audios = new Map<number, A>();
  for (const track of tracks ?? []) {
    // A backend that does not tell shares apart sends one: share 1
    const share = track.share ?? 1;
    if (share < 1 || share > MAX_SCREEN_SHARES) continue;
    if (track.source === "screenShare" && !videos.has(share))
      videos.set(share, track as V);
    else if (track.source === "screenShareAudio" && !audios.has(share))
      audios.set(share, track as A);
  }
  return [...videos.entries()]
    .sort(([a], [b]) => a - b)
    .map(([share, video]) => {
      const audio = audios.get(share);
      return audio === undefined ? { share, video } : { share, video, audio };
    });
}

/** The numbers of a member's screen shares, in order; empty while it has none. */
export function shareNumbers$(
  scope: ObservableScope,
  tracks$: Behavior<MediaTrack[] | null>,
): Behavior<number[]> {
  return scope.behavior(
    tracks$.pipe(
      map((tracks) => screenSharesOf(tracks).map(({ share }) => share)),
      distinctUntilChanged(
        (a, b) => a.length === b.length && a.every((n, i) => n === b[i]),
      ),
    ),
  );
}

/**
 * The picture or the sound of one share of a member, the first of its
 * number; undefined while there is none, or no media yet.
 */
export function shareTrack$<S extends "screenShare" | "screenShareAudio">(
  scope: ObservableScope,
  tracks$: Behavior<MediaTrack[] | null>,
  source: S,
  share: number,
): Behavior<
  (S extends "screenShare" ? VideoMediaTrack : AudioMediaTrack) | undefined
> {
  return scope.behavior(
    tracks$.pipe(
      map(
        (tracks) =>
          tracks?.find(
            (track) => track.source === source && (track.share ?? 1) === share,
          ) as
            | (S extends "screenShare" ? VideoMediaTrack : AudioMediaTrack)
            | undefined,
      ),
      distinctUntilChanged(),
    ),
  );
}

/** The lowest share number not in use, or undefined where all are. */
export function freeShareNumber(inUse: Iterable<number>): number | undefined {
  const used = new Set(inUse);
  for (let n = 1; n <= MAX_SCREEN_SHARES; n++) if (!used.has(n)) return n;
  return undefined;
}
