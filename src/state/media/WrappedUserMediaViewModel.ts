/*
Copyright 2025-2026 Element Software Ltd.

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import {
  type Behavior,
  generateItems,
  type LocalRTCMember,
  type ObservableScope,
  type RemoteRTCMember,
  shareNumbers$,
} from "@element-hq/matrixrtc-sdk";
import { combineLatest, distinctUntilChanged, map, of } from "rxjs";

import { observeSpeaker$ } from "./observeSpeaker.ts";
import { type UserMediaViewModel } from "./UserMediaViewModel.ts";
import { type ScreenShareViewModel } from "./ScreenShareViewModel.ts";
import {
  createLocalUserMedia,
  type LocalUserMediaInputs,
} from "./LocalUserMediaViewModel.ts";
import {
  createRemoteUserMedia,
  type RemoteUserMediaInputs,
} from "./RemoteUserMediaViewModel.ts";
import { createLocalScreenShare } from "./LocalScreenShareViewModel.ts";
import { createRemoteScreenShare } from "./RemoteScreenShareViewModel.ts";
import { type Watching } from "../watching/watching.ts";

/**
 * Sorting bins defining the order in which media tiles appear in the layout.
 */
enum SortingBin {
  /**
   * Yourself, when the "always show self" option is on.
   */
  SelfAlwaysShown,
  /**
   * Participants that are sharing their screen.
   */
  Presenters,
  /**
   * Participants that have been speaking recently.
   */
  Speakers,
  /**
   * Participants that have their hand raised.
   */
  HandRaised,
  /**
   * Participants with video.
   */
  Video,
  /**
   * Participants not sharing any video.
   */
  NoVideo,
  /**
   * Yourself, when the "always show self" option is off.
   */
  SelfNotAlwaysShown,
}

/**
 * A user media item to be presented in a tile. This is a thin wrapper around
 * UserMediaViewModel which additionally carries data relevant to the tile
 * layout algorithms (data which the MediaView component should be ignorant of).
 */
export type WrappedUserMediaViewModel = UserMediaViewModel & {
  /**
   * All screen share media associated with this user media.
   */
  screenShares$: Behavior<ScreenShareViewModel[]>;
  /**
   * Which sorting bin the media item should be placed in.
   */
  bin$: Behavior<SortingBin>;
};

type WrappedUserMediaInputs = Omit<
  LocalUserMediaInputs & RemoteUserMediaInputs,
  "member"
> & {
  member: LocalRTCMember | RemoteRTCMember;
  /** Who watches the member's screen share, and whether we do. */
  watching: Watching;
};

export function createWrappedUserMedia(
  scope: ObservableScope,
  {
    member,
    mediaDevices,
    pretendToBeDisconnected$,
    watching,
    ...inputs
  }: WrappedUserMediaInputs,
): WrappedUserMediaViewModel {
  const userMedia = member.local
    ? createLocalUserMedia(scope, { member, mediaDevices, ...inputs })
    : createRemoteUserMedia(scope, {
        member,
        pretendToBeDisconnected$,
        ...inputs,
      });

  // A member may send several shares at once, each told apart by its number
  const numbers$ = shareNumbers$(scope, member.tracks$);
  const numbered$ = scope.behavior(
    numbers$.pipe(
      map((numbers) => numbers.length > 1),
      distinctUntilChanged(),
    ),
  );
  const screenShares$ = scope.behavior(
    numbers$.pipe(
      generateItems(
        `${inputs.id} screenShares$`,
        function* (numbers) {
          for (const share of numbers) yield { keys: [share], data: undefined };
        },
        (scope, _data$, share) => {
          // The first share keeps the id a member's one share always had
          const id =
            share === 1
              ? `${inputs.id}:screen-share`
              : `${inputs.id}:screen-share:${share}`;
          const ref = {
            userId: member.userId,
            deviceId: member.deviceId,
            share,
          };
          return member.local
            ? createLocalScreenShare(scope, {
                ...inputs,
                id,
                member,
                share,
                numbered$,
                viewers$: watching.viewers$(ref),
              })
            : createRemoteScreenShare(scope, {
                ...inputs,
                id,
                member,
                share,
                numbered$,
                pretendToBeDisconnected$,
                watched$: watching.watched$(ref),
                watch: () => watching.watch(ref),
                stopWatching: () => watching.stopWatching(ref),
                viewers$: watching.viewers$(ref),
              });
        },
      ),
    ),
  );

  const speaker$ = scope.behavior(observeSpeaker$(userMedia.speaking$));
  const presenter$ = scope.behavior(
    screenShares$.pipe(map((screenShares) => screenShares.length > 0)),
  );

  return {
    ...userMedia,
    screenShares$,
    bin$: scope.behavior(
      combineLatest(
        [
          speaker$,
          presenter$,
          userMedia.videoEnabled$,
          userMedia.handRaised$,
          userMedia.local ? userMedia.alwaysShow$ : of<boolean | null>(null),
        ],
        (speaker, presenter, video, handRaised, alwaysShow) => {
          if (alwaysShow !== null)
            return alwaysShow
              ? SortingBin.SelfAlwaysShown
              : SortingBin.SelfNotAlwaysShown;
          else if (presenter) return SortingBin.Presenters;
          else if (speaker) return SortingBin.Speakers;
          else if (handRaised) return SortingBin.HandRaised;
          else if (video) return SortingBin.Video;
          else return SortingBin.NoVideo;
        },
      ),
    ),
  };
}
