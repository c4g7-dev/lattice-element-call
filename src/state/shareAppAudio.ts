/*
Copyright 2026 InterCom contributors

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { filter, firstValueFrom, type Observable } from "rxjs";

import {
  type AppAudioRefusal,
  type ShareCaptureHost,
} from "../shareCaptureHost";

/**
 * One app's sound for a screen share (Windows): the host arms its grant for
 * the next capture, which then brings the shared source again (whose picture
 * is dropped at once) and that app's sound only. The host can grant one
 * app's sound per capture, so each app of a mix is a capture of its own.
 */

let turn: Promise<unknown> = Promise.resolve();

/**
 * Runs the steps of one armed capture (arm, then capture) after those of any
 * other: the host keeps one armed grant, which the next capture takes.
 */
export async function inCaptureTurn<T>(step: () => Promise<T>): Promise<T> {
  const result = turn.then(step, step);
  turn = result.catch(() => undefined);
  return result;
}

/** The host would not capture the app's sound, and says why. */
export class AppAudioRefused extends Error {
  public constructor(public readonly reason: AppAudioRefusal) {
    super(`The host would not capture the app's sound: ${reason}`);
    this.name = "AppAudioRefused";
  }
}

/**
 * What the armed capture asks for: a picture as small and rare as can be,
 * as it is dropped at once, and the sound without any of the processing for
 * a voice.
 */
export function appAudioCaptureOptions(): DisplayMediaStreamOptions {
  return {
    video: { width: { max: 320 }, height: { max: 320 }, frameRate: { max: 1 } },
    audio: {
      echoCancellation: false,
      noiseSuppression: false,
      autoGainControl: false,
      channelCount: 2,
      sampleRate: 48000,
    },
    // Not in the typings yet: Chromium's switches for a capture's sound
    ...({
      systemAudio: "include",
      selfBrowserSurface: "include",
      suppressLocalAudioPlayback: false,
    } as object),
  };
}

/** Resolves once the observable says true; rejects when the signal aborts. */
export async function whenTrue(
  value$: Observable<boolean>,
  signal?: AbortSignal,
): Promise<void> {
  signal?.throwIfAborted();
  const shared = firstValueFrom(value$.pipe(filter(Boolean)));
  if (signal === undefined) return shared.then(() => undefined);
  return new Promise<void>((resolve, reject) => {
    const abort = (): void => reject(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
    shared.then(
      () => {
        signal.removeEventListener("abort", abort);
        resolve();
      },
      (e: unknown) => {
        signal.removeEventListener("abort", abort);
        reject(e);
      },
    );
  });
}

interface OpenAppAudioOptions {
  /** Waits for a share to be on: the host grants the source it shares. */
  whenShared: (signal?: AbortSignal) => Promise<void>;
  /** Which of our shares the sound is for, where the host keeps them apart. */
  share?: number;
  signal?: AbortSignal;
  getDisplayMedia?: (
    options: DisplayMediaStreamOptions,
  ) => Promise<MediaStream>;
}

/**
 * Captures one app's sound, once a share is on: the app named by its key,
 * or `*` for the app of the window that is shared.
 * @returns a stream with the app's sound only
 * @throws {AppAudioRefused} where the host would not, else the capture's error
 */
export async function openAppAudio(
  host: ShareCaptureHost | undefined,
  app: string,
  {
    whenShared,
    share,
    signal,
    getDisplayMedia = async (options): Promise<MediaStream> =>
      navigator.mediaDevices.getDisplayMedia(options),
  }: OpenAppAudioOptions,
): Promise<MediaStream> {
  const prepare = host?.prepareAppAudio?.bind(host);
  if (prepare === undefined) throw new AppAudioRefused("unsupported");
  await whenShared(signal);
  return inCaptureTurn(async () => {
    signal?.throwIfAborted();
    const reply = await (share === undefined
      ? prepare(app)
      : prepare(app, share));
    if (!reply.armed) throw new AppAudioRefused(reply.reason ?? "unsupported");
    const stream = await getDisplayMedia(appAudioCaptureOptions());
    // The picture is the share's already: only the sound is wanted
    for (const track of stream.getVideoTracks()) {
      track.stop();
      stream.removeTrack(track);
    }
    if (stream.getAudioTracks().length === 0)
      throw new Error("The capture brought no sound");
    return stream;
  });
}
