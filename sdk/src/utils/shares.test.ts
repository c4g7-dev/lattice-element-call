/*
Copyright 2026 InterCom contributors

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { describe, expect, test } from "vitest";
import { BehaviorSubject } from "rxjs";

import {
  freeShareNumber,
  MAX_SCREEN_SHARES,
  screenShareAudioTrackName,
  screenSharesOf,
  screenShareTrackName,
  shareNumbers$,
  shareOfTrackName,
  shareTrack$,
} from "./shares";
import { type MediaTrack } from "../media-api";
import { ObservableScope } from "../reactive/ObservableScope";
import { type Behavior } from "../reactive/Behavior";

const track = (
  source: MediaTrack["source"],
  share?: number,
  id = `${source}:${share ?? "-"}`,
): MediaTrack =>
  ({
    id,
    source,
    kind: source === "screenShare" || source === "camera" ? "video" : "audio",
    ...(share !== undefined && { share }),
  }) as unknown as MediaTrack;

describe("track names", () => {
  test("the first share has none, as a lone share always had", () => {
    expect(screenShareTrackName(1)).toBeUndefined();
    expect(screenShareAudioTrackName(1)).toBeUndefined();
  });

  test("a further share is named by its number", () => {
    expect(screenShareTrackName(2)).toBe("screen:2");
    expect(screenShareAudioTrackName(3)).toBe("screen_audio:3");
  });

  test("go both ways", () => {
    for (let share = 1; share <= MAX_SCREEN_SHARES; share++) {
      expect(shareOfTrackName("screenShare", screenShareTrackName(share))).toBe(
        share,
      );
      expect(
        shareOfTrackName("screenShareAudio", screenShareAudioTrackName(share)),
      ).toBe(share);
    }
  });

  test.each([
    [undefined],
    [""],
    ["screen"],
    ["screen:"],
    ["screen:0"],
    ["screen:02"],
    ["screen:1x"],
    ["screen:100"],
    ["screen_audio:2"],
    ["Screen:2"],
    ["my capture"],
  ])("anything else (%s) is the first share", (name) => {
    expect(shareOfTrackName("screenShare", name)).toBe(1);
  });

  test("a picture's name does not number a sound, nor the other way", () => {
    expect(shareOfTrackName("screenShareAudio", "screen:2")).toBe(1);
    expect(shareOfTrackName("screenShare", "screen_audio:2")).toBe(1);
  });

  test("a number above the limit is still read, for the receiver to drop", () => {
    expect(shareOfTrackName("screenShare", "screen:4")).toBe(4);
  });
});

describe("screenSharesOf", () => {
  test("pairs each picture with the sound of its number, in order", () => {
    const shares = screenSharesOf([
      track("microphone"),
      track("screenShareAudio", 2),
      track("screenShare", 2),
      track("camera"),
      track("screenShare"),
      track("screenShareAudio"),
    ]);
    expect(
      shares.map(({ share, video, audio }) => [share, video.id, audio?.id]),
    ).toEqual([
      [1, "screenShare:-", "screenShareAudio:-"],
      [2, "screenShare:2", "screenShareAudio:2"],
    ]);
  });

  test("a share without sound has none; a sound without its share is none", () => {
    const shares = screenSharesOf([
      track("screenShare", 1),
      track("screenShareAudio", 3),
    ]);
    expect(shares).toHaveLength(1);
    expect(shares[0].audio).toBeUndefined();
  });

  test("leaves out shares above the limit, and a second of one number", () => {
    const shares = screenSharesOf([
      track("screenShare", 1, "first"),
      track("screenShare", 1, "again"),
      track("screenShare", MAX_SCREEN_SHARES + 1),
    ]);
    expect(shares.map(({ video }) => video.id)).toEqual(["first"]);
  });

  test("is empty without media", () => {
    expect(screenSharesOf(null)).toEqual([]);
    expect(screenSharesOf([track("camera")])).toEqual([]);
  });
});

describe("following a member's shares", () => {
  test("numbers and tracks follow the member's tracks", () => {
    const scope = new ObservableScope();
    const tracks$ = new BehaviorSubject<MediaTrack[] | null>(null);
    const numbers$ = shareNumbers$(
      scope,
      tracks$ as Behavior<MediaTrack[] | null>,
    );
    const second$ = shareTrack$(
      scope,
      tracks$ as Behavior<MediaTrack[] | null>,
      "screenShare",
      2,
    );
    const seen: number[][] = [];
    numbers$.subscribe((n) => seen.push(n));
    expect(second$.value).toBeUndefined();
    const two = track("screenShare", 2);
    tracks$.next([track("screenShare"), two]);
    expect(second$.value).toBe(two);
    // The same numbers again are no news
    tracks$.next([track("screenShare"), two, track("camera")]);
    tracks$.next([two]);
    expect(seen).toEqual([[], [1, 2], [2]]);
    expect(second$.value).toBe(two);
    scope.end();
  });
});

describe("freeShareNumber", () => {
  test("is the lowest number not in use", () => {
    expect(freeShareNumber([])).toBe(1);
    expect(freeShareNumber([1])).toBe(2);
    expect(freeShareNumber([2])).toBe(1);
    expect(freeShareNumber([1, 3])).toBe(2);
  });

  test(`is none once ${MAX_SCREEN_SHARES} are on`, () => {
    expect(freeShareNumber([1, 2, 3])).toBeUndefined();
  });
});
