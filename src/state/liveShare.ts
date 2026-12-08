/*
Copyright 2026 InterCom contributors

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import {
  BehaviorSubject,
  distinctUntilChanged,
  map,
  pairwise,
  startWith,
  type Subject,
} from "rxjs";
import { logger } from "matrix-js-sdk/lib/logger";
import {
  type LocalVideoMediaTrack,
  type ScreenShareAudioSource,
} from "@element-hq/matrixrtc-sdk";

import { type Behavior } from "./Behavior";
import { type ObservableScope } from "./ObservableScope";
import {
  type ScreenSharePreset,
  type ScreenShareResolutionMode,
  screenShareAudioSource,
  screenShareRotations,
} from "../settings/settings";
import { type ShareCaptureHost, type SharedSource } from "../shareCaptureHost";
import { describeError, diag } from "../diagnostics/diag";
import {
  canRotateShare,
  detectShareRotation,
  type DetectedRotation,
  effectiveShareRotation,
  rememberShareRotation,
  shareRotationKey,
  type ShareRotation,
} from "./shareRotation";
import {
  canRotateVideo,
  createRotationProcessor,
  type RotationProcessor,
} from "../tracks/rotateVideo";
import {
  afterLiveShareAudioStep,
  effectiveShareAudioMode,
  type LiveShareAudio,
  liveShareAudio$,
  liveShareAudioError$,
  liveShareAudioStep,
  type ShareAudioSupport,
  startingShareAudio,
} from "./shareAudioLive";
import { shareAudioMode } from "./shareAudioSink";
import { inCaptureTurn } from "./shareAppAudio";

/** How a share is sent, as its Edit stream changes it while it runs. */
export interface LiveShareQuality {
  preset: ScreenSharePreset;
  resolution: ScreenShareResolutionMode;
  /** Frames a second; 0 for the preset's own. */
  framerate: number;
}

/** What a change of a share's quality came to. */
export interface LiveShareQualityApplied {
  /**
   * The frame rate the capture gives, where it gives less than was asked
   * and nothing could make it give more (a new capture without the picker).
   */
  limitedTo?: number;
}

export function sameQuality(a: LiveShareQuality, b: LiveShareQuality): boolean {
  return (
    a.preset === b.preset &&
    a.resolution === b.resolution &&
    a.framerate === b.framerate
  );
}

/** The share that is on, as its controls show it. */
export interface LiveShareState {
  /** What is shared, once the host said; undefined where it cannot say. */
  source?: SharedSource;
  /** Whether the user is offered to turn the picture. */
  canRotate: boolean;
  /** The turn the picture is sent with. */
  rotation: ShareRotation;
  /** The turn found out by itself, where it could be. */
  detected?: DetectedRotation;
  /** Whether the turn is the user's own, remembered for this screen. */
  chosen: boolean;
  /** Whether the picker for another source is open. */
  changing: boolean;
  /**
   * How the share is sent, where it can be changed while it runs: as last
   * asked, applied or about to be.
   */
  quality?: LiveShareQuality;
  /** Whether a change of the quality is being applied. */
  qualityBusy: boolean;
  /** The frame rate the capture gives where it could not follow the last change. */
  qualityLimit?: number;
  /** The last thing that failed, for the controls to say. */
  error: "change" | "rotate" | "quality" | null;
}

export interface LiveShareControls extends LiveShareState {
  /**
   * Opens the picker and shares what is picked in place of what is shared
   * now, for the same viewers. Nothing changes where the picker is closed.
   */
  changeSource: () => void;
  /** Turns the picture and remembers it for the screen; "auto" forgets it. */
  setRotation: (rotation: ShareRotation | "auto") => void;
  /**
   * Sends the share in another quality from now on, without stopping it:
   * the viewers keep watching. Changes nothing where it cannot be changed.
   */
  setQuality: (change: Partial<LiveShareQuality>) => void;
}

/** The share that is on, with its controls; null while nothing is shared. */
export const liveShare$ = new BehaviorSubject<LiveShareControls | null>(null);

/**
 * Every share of ours that is on, with its controls, by its number: we may
 * send several. `liveShare$` is the first's. Empty while nothing is shared.
 */
export const liveShares$ = new BehaviorSubject<
  ReadonlyMap<number, LiveShareControls>
>(new Map());

/**
 * The sound of one of our further shares (2, 3): the picker's own sound,
 * the system's, turned on or off while it runs. The first share's sound is
 * the share settings' (see {@link createLiveShareAudio}).
 */
export interface FurtherShareSound {
  /** Whether the share sends a sound now. */
  on: boolean;
  /**
   * Whether it can be turned on: "taken" while another share sends the
   * system's sound (it would be heard twice), "unsupported" where the host
   * cannot give it without its picker.
   */
  available: "yes" | "taken" | "unsupported";
  busy: boolean;
  /** The last change failed. */
  failed: boolean;
  set: (on: boolean) => void;
}

/** The sound of each of our further shares that is on, by number. */
export const shareSounds$ = new BehaviorSubject<
  ReadonlyMap<number, FurtherShareSound>
>(new Map());

/** Sets the sound of one of our further shares, or takes it away (null). */
export function setShareSound(
  share: number,
  sound: FurtherShareSound | null,
): void {
  const next = new Map(shareSounds$.value);
  if (sound === null) {
    if (!next.has(share)) return;
    next.delete(share);
  } else next.set(share, sound);
  shareSounds$.next(next);
}

/** Sets the controls of one of our shares, or takes them away (null). */
export function setLiveShare(
  share: number,
  controls: LiveShareControls | null,
): void {
  const next = new Map(liveShares$.value);
  if (controls === null) {
    if (!next.has(share)) return;
    next.delete(share);
  } else next.set(share, controls);
  liveShares$.next(next);
  if (share === 1) liveShare$.next(controls);
}

/** Whether an error is the user closing a picker, which is no error at all. */
export function isPickerCancel(e: unknown): boolean {
  const cause = e instanceof Error && e.cause !== undefined ? e.cause : e;
  return (
    cause instanceof DOMException &&
    (cause.name === "NotAllowedError" || cause.name === "AbortError")
  );
}

interface LiveShareOptions {
  screenShare$: Behavior<LocalVideoMediaTrack | undefined>;
  host?: ShareCaptureHost;
  /**
   * Which of our shares this is, for the host that keeps several apart;
   * undefined asks the host about the share as it always did.
   */
  share?: number;
  /**
   * Where the controls go; {@link liveShare$} where not given. Told null
   * while nothing is shared and as the controls end.
   */
  publish?: (controls: LiveShareControls | null) => void;
  /** Captures another source for the share (see the SDK's `changeScreenShareSource`). */
  changeSource: () => Promise<void>;
  /**
   * Told after the share shows another source or turns, for its encoding
   * limits, which LiveKit puts back to the ones it was published with.
   */
  sourceChanged: Subject<void>;
  /** Told after the share shows another window or screen (not after a turn). */
  onSourceSwapped?: () => void;
  /**
   * How the share is sent from its start, and what sends it in another
   * quality; absent where it cannot be changed while it runs.
   */
  quality?: {
    initial: () => LiveShareQuality;
    apply: (quality: LiveShareQuality) => Promise<LiveShareQualityApplied>;
  };
  /** Whether this browser can turn frames; replaced in tests. */
  canRotate?: () => boolean;
  makeProcessor?: (rotation: ShareRotation) => RotationProcessor;
}

/**
 * The controls of the share that is on beyond starting and stopping it:
 * another source in place of the one shared, and the turn of a screen whose
 * frames come sideways (found out where it can be, else the user's choice,
 * remembered per screen).
 */
export function createLiveShare(
  scope: ObservableScope,
  {
    screenShare$,
    host,
    share,
    publish: publishControls = (controls): void => liveShare$.next(controls),
    changeSource,
    sourceChanged,
    onSourceSwapped,
    quality: qualityOptions,
    canRotate = canRotateVideo,
    makeProcessor = createRotationProcessor,
  }: LiveShareOptions,
): void {
  let state: LiveShareState | null = null;
  let track: LocalVideoMediaTrack | undefined;
  let processor: RotationProcessor | undefined;
  let key: string | undefined;
  // The quality the share is sent in, and the changes asked for and not yet applied
  let appliedQuality: LiveShareQuality | undefined;
  let qualityPending = 0;
  // Every step on the share's track is taken in turn
  let queue: Promise<void> = Promise.resolve();
  const inTurn = (step: () => Promise<void>): void => {
    queue = queue.then(step).catch((e: unknown) => {
      logger.warn("A change to the screen share failed", e);
    });
  };

  const publish = (): void => {
    if (state === null) {
      publishControls(null);
      return;
    }
    publishControls({
      ...state,
      changeSource: change,
      setRotation,
      setQuality,
    });
  };
  const update = (change: Partial<LiveShareState>): void => {
    if (state === null) return;
    state = { ...state, ...change };
    publish();
  };

  const applyRotation = async (rotation: ShareRotation): Promise<void> => {
    const shared = track;
    if (shared === undefined) return;
    if (rotation === 0) {
      if (processor !== undefined) {
        processor = undefined;
        await shared.setProcessor(undefined);
        // LiveKit encodes the processor's output anew, as it was published
        sourceChanged.next();
      }
    } else if (processor !== undefined) {
      processor.rotation = rotation;
    } else {
      const next = makeProcessor(rotation);
      processor = next;
      await shared.setProcessor(next);
      sourceChanged.next();
    }
    update({ rotation });
  };

  /** Finds out what is shared and how it is turned, and turns it so. */
  const resolve = async (): Promise<void> => {
    const shared = track;
    if (shared === undefined || state === null) return;
    const source = await (
      share === undefined ? host?.sharedSource() : host?.sharedSource(share)
    )?.catch(() => undefined);
    if (track !== shared) return;
    const frame = shared.dimensions();
    const rotatable = canRotate() && canRotateShare(source, frame);
    if (source === undefined || !rotatable) {
      key = undefined;
      update({ source, canRotate: false, detected: undefined, chosen: false });
      await applyRotation(0);
      return;
    }
    key = shareRotationKey(source, frame);
    const detected = detectShareRotation(source, frame);
    const remembered = screenShareRotations.getValue();
    const rotation = effectiveShareRotation(remembered, key, detected);
    diag("share_rotation", {
      kind: source.kind,
      via: detected?.via ?? "none",
      detected: detected?.rotation,
      chosen: key in remembered,
      rotation,
    });
    update({ source, canRotate: true, detected, chosen: key in remembered });
    await applyRotation(rotation);
  };

  const change = (): void => {
    if (state === null || state.changing) return;
    update({ changing: true, error: null });
    inTurn(async () => {
      try {
        await changeSource();
        diag("screen_share_source_changed", {});
        sourceChanged.next();
        onSourceSwapped?.();
        update({ changing: false });
        await resolve();
      } catch (e) {
        const cancelled = isPickerCancel(e);
        diag("screen_share_source_change_failed", {
          cancelled,
          error: describeError(e),
        });
        update({ changing: false, error: cancelled ? null : "change" });
      }
    });
  };

  const setRotation = (rotation: ShareRotation | "auto"): void => {
    if (state === null || key === undefined) return;
    const remembered = rememberShareRotation(
      screenShareRotations.getValue(),
      key,
      rotation === "auto" ? undefined : rotation,
    );
    screenShareRotations.setValue(remembered);
    const next = effectiveShareRotation(remembered, key, state.detected);
    diag("share_rotation_chosen", { rotation, sent: next });
    update({ chosen: rotation !== "auto", error: null });
    inTurn(async () => {
      try {
        await applyRotation(next);
      } catch (e) {
        logger.warn("Could not turn the screen share", e);
        update({ error: "rotate" });
      }
    });
  };

  const setQuality = (change: Partial<LiveShareQuality>): void => {
    if (
      state === null ||
      state.quality === undefined ||
      qualityOptions === undefined
    )
      return;
    const next = { ...state.quality, ...change };
    if (sameQuality(next, state.quality)) return;
    const shared = track;
    qualityPending++;
    update({ quality: next, qualityBusy: true, error: null });
    inTurn(async () => {
      try {
        if (track !== shared) return;
        const result = await qualityOptions.apply(next);
        if (track !== shared) return;
        appliedQuality = next;
        update({ qualityLimit: result.limitedTo });
        // The encoding limits follow the share's new settings
        sourceChanged.next();
      } catch (e) {
        logger.warn("Could not change the quality of the screen share", e);
        if (track !== shared) return;
        // What is sent, unless another change is on its way
        update({
          error: "quality",
          ...(qualityPending === 1 && { quality: appliedQuality }),
        });
      } finally {
        qualityPending--;
        if (track === shared) update({ qualityBusy: qualityPending > 0 });
      }
    });
  };

  screenShare$
    .pipe(distinctUntilChanged(), scope.bind())
    .subscribe((shared) => {
      track = shared;
      processor = undefined;
      key = undefined;
      if (shared === undefined) {
        state = null;
        appliedQuality = undefined;
        publish();
        return;
      }
      appliedQuality = qualityOptions?.initial();
      state = {
        canRotate: false,
        rotation: 0,
        chosen: false,
        changing: false,
        ...(appliedQuality !== undefined && { quality: appliedQuality }),
        qualityBusy: false,
        error: null,
      };
      publish();
      inTurn(resolve);
    });
  scope.onEnd(() => publishControls(null));
}

interface LiveShareAudioOptions {
  sharing$: Behavior<boolean>;
  support$: Behavior<ShareAudioSupport>;
  host?: ShareCaptureHost;
  /** Changes the share's audio (see the SDK's `setScreenShareAudio`). */
  setAudio: (audio: false | ScreenShareAudioSource) => Promise<void>;
  /** Starts the mix and gives its track (see `createShareAudioMix`). */
  startMix: () => MediaStreamTrack | undefined;
  endMix: () => void;
}

/**
 * The audio of the share that is on, following the user's choice between no
 * sound, the system's and a mix: the mix follows the settings by itself;
 * the system's sound is captured again where the host can do that without
 * its picker (Windows), and taken off or replaced by the mix everywhere.
 */
export function createLiveShareAudio(
  scope: ObservableScope,
  {
    sharing$,
    support$,
    host,
    setAudio,
    startMix,
    endMix,
  }: LiveShareAudioOptions,
): void {
  let now: LiveShareAudio | null = null;
  let queue: Promise<void> = Promise.resolve();
  const set = (value: LiveShareAudio | null): void => {
    now = value;
    liveShareAudio$.next(value);
  };

  sharing$.pipe(distinctUntilChanged(), scope.bind()).subscribe((sharing) => {
    liveShareAudioError$.next(null);
    set(
      sharing
        ? startingShareAudio(
            shareAudioMode(screenShareAudioSource.getValue()),
            support$.value,
          )
        : null,
    );
  });

  screenShareAudioSource.value$
    .pipe(
      map(shareAudioMode),
      startWith(shareAudioMode(screenShareAudioSource.getValue())),
      distinctUntilChanged(),
      pairwise(),
      scope.bind(),
    )
    .subscribe(([from, to]) => {
      queue = queue.then(async () => {
        if (now === null) return;
        const support = support$.value;
        const step = liveShareAudioStep(
          now,
          effectiveShareAudioMode(to, support),
          support,
        );
        if (step.do === "nothing" || step.do === "refuse") return;
        liveShareAudioError$.next(null);
        diag("share_audio_live", { from: now, step: step.do });
        try {
          if (step.do === "remove") await setAudio(false);
          else if (step.do === "mix") {
            const track = startMix();
            if (track === undefined)
              throw new Error("The share's audio mix could not be made");
            await setAudio({ kind: "track", track });
          } else {
            // Only with the host's word that it answers without its picker;
            // the grant it arms is the next capture's, so none other between
            await inCaptureTurn(async () => {
              if (!(await host?.prepareSystemAudio()))
                throw new Error(
                  "The host cannot capture the system's sound now",
                );
              await setAudio({ kind: "system" });
            });
            endMix();
          }
          if (now !== null) set(afterLiveShareAudioStep(now, step));
        } catch (e) {
          diag("share_audio_live_failed", {
            step: step.do,
            cancelled: isPickerCancel(e),
            error: describeError(e),
          });
          logger.warn("Could not change the share's audio", e);
          if (step.do === "mix") endMix();
          if (step.do === "system") liveShareAudioError$.next("system");
          // The choice goes back to what is sent
          if (
            now !== null &&
            shareAudioMode(screenShareAudioSource.getValue()) === to
          )
            screenShareAudioSource.setValue(from);
        }
      });
    });
  scope.onEnd(() => set(null));
}
