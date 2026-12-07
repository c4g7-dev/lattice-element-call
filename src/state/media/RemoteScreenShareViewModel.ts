/*
Copyright 2023, 2024 New Vector Ltd.
Copyright 2026 Element Creations Ltd.

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import {
  type Behavior,
  type ObservableScope,
  shareTrack$,
} from "@element-hq/matrixrtc-sdk";
import { combineLatest, map, type Observable } from "rxjs";

import {
  type BaseScreenShareInputs,
  type BaseScreenShareViewModel,
  createBaseScreenShare,
} from "./ScreenShareViewModel";
import { createVolumeControls, type VolumeControls } from "../VolumeControls";
import { type NamedViewer } from "../watching/watching";

export interface RemoteScreenShareViewModel
  extends BaseScreenShareViewModel, VolumeControls {
  local: false;
  /**
   * Whether this screen share's video should be displayed: it is watched and
   * the call is not reconnecting.
   */
  videoEnabled$: Behavior<boolean>;
  /**
   * Whether this screen share should be considered to have an audio track:
   * it has one, and it is watched.
   */
  audioEnabled$: Behavior<boolean>;
  /**
   * Whether we receive it. Not watched, nothing of it is downloaded: the
   * tile offers Watch stream instead.
   */
  watched$: Behavior<boolean>;
  watch: () => void;
  stopWatching: () => void;
  /** Who sees it, us included where we watch. */
  viewers$: Behavior<NamedViewer[]>;
}

export interface RemoteScreenShareInputs extends BaseScreenShareInputs {
  pretendToBeDisconnected$: Behavior<boolean>;
  watched$: Observable<boolean>;
  watch: () => void;
  stopWatching: () => void;
  viewers$: Observable<NamedViewer[]>;
}

export function createRemoteScreenShare(
  scope: ObservableScope,
  {
    pretendToBeDisconnected$,
    watched$: watchedInput$,
    watch,
    stopWatching,
    viewers$,
    ...inputs
  }: RemoteScreenShareInputs,
): RemoteScreenShareViewModel {
  const audio$ = shareTrack$(
    scope,
    inputs.member.tracks$,
    "screenShareAudio",
    inputs.share,
  );
  const video$ = shareTrack$(
    scope,
    inputs.member.tracks$,
    "screenShare",
    inputs.share,
  );
  const watched$ = scope.behavior(watchedInput$, false);

  // The share's video and its audio are received exactly while watched, the
  // tracks of a share started again included
  combineLatest([watched$, video$, audio$])
    .pipe(scope.bind())
    .subscribe(([watched, video, audio]) => {
      video?.setSubscribed?.(watched);
      audio?.setSubscribed?.(watched);
    });

  return {
    ...createBaseScreenShare(scope, inputs),
    ...createVolumeControls(scope, {
      pretendToBeDisconnected$,
      // Each share of a person its own; the first keeps the key it always had
      persistKey:
        inputs.share === 1
          ? `screen:${inputs.userId}`
          : `screen:${inputs.userId}:${inputs.share}`,
      sink$: scope.behavior(
        audio$.pipe(
          map((track) => (volume: number) => track?.setVolume(volume)),
        ),
      ),
    }),
    local: false,
    videoEnabled$: scope.behavior(
      combineLatest(
        [pretendToBeDisconnected$, watched$],
        (disconnected, watched) => watched && !disconnected,
      ),
    ),
    audioEnabled$: scope.behavior(
      combineLatest(
        [audio$, watched$],
        (track, watched) => watched && track !== undefined,
      ),
    ),
    watched$,
    watch,
    stopWatching,
    viewers$: scope.behavior(viewers$, []),
  };
}
