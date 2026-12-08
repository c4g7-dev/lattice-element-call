/*
Copyright 2024 New Vector Ltd.

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { logger } from "matrix-js-sdk/lib/logger";
import { BehaviorSubject } from "rxjs";

import { PosthogAnalytics } from "../analytics/PosthogAnalytics";
import { type Behavior } from "../state/Behavior";
import { useBehavior } from "../useBehavior";
import { MatrixRTCMode } from "../config/ConfigOptions";
import { type UnstableLivekitTransport } from "matrix-js-sdk/lib/matrixrtc";
import { type EffectId } from "../tracks/backgroundEffectCatalog";
import { defaultShareAudio, sharePlatform } from "../state/quickShare";
import { DEFAULT_RELEASE_DELAY_MS } from "../voice/pushToTalk";

export class Setting<T> {
  public constructor(
    key: string,
    public readonly defaultValue: T,
  ) {
    this.key = `matrix-setting-${key}`;

    const storedValue = localStorage.getItem(this.key);
    this.hasStoredValue = storedValue !== null;
    let initialValue = defaultValue;
    if (storedValue !== null) {
      try {
        initialValue = JSON.parse(storedValue);
      } catch (e) {
        logger.warn(
          `Invalid value stored for setting ${key}: ${storedValue}.`,
          e,
        );
      }
    }

    this._value$ = new BehaviorSubject(initialValue);
    this.value$ = this._value$;
    this._lastUpdateReason$ = new BehaviorSubject<string | null>(null);
    this.lastUpdateReason$ = this._lastUpdateReason$;

    // A change made in another document of the same origin: the app around
    // an embedded call (Lattice keeps the voice settings in both), or the
    // app in another tab. It applies here at once.
    if (typeof window !== "undefined")
      window.addEventListener("storage", (event) => {
        if (event.key !== this.key || event.storageArea !== localStorage)
          return;
        let value = defaultValue;
        if (event.newValue !== null) {
          try {
            value = JSON.parse(event.newValue);
          } catch {
            return;
          }
        }
        this._value$.next(value);
        this._lastUpdateReason$.next("storage");
      });
  }

  private readonly key: string;
  private readonly hasStoredValue: boolean;

  private readonly _value$: BehaviorSubject<T>;
  private readonly _lastUpdateReason$: BehaviorSubject<string | null>;
  public readonly value$: Behavior<T>;
  public readonly lastUpdateReason$: Behavior<string | null>;

  public readonly setValue = (value: T, reason?: string): void => {
    this._value$.next(value);
    this._lastUpdateReason$.next(reason ?? null);
    localStorage.setItem(this.key, JSON.stringify(value));
  };
  public readonly getValue = (): T => {
    return this._value$.getValue();
  };

  /**
   * Update the setting's value from a config source, but only if the user
   * hasn't explicitly set a value in localStorage. This lets admins set
   * org-wide defaults in config.json that users can override.
   */
  public seedFromConfig(value: T): void {
    if (!this.hasStoredValue) {
      this._value$.next(value);
    }
  }
}

/**
 * React hook that returns a settings's current value and a setter.
 */
export function useSetting<T>(setting: Setting<T>): [T, (value: T) => void] {
  return [useBehavior(setting.value$), setting.setValue];
}

// null = undecided
export const optInAnalytics = new Setting<boolean | null>(
  "opt-in-analytics",
  null,
);
// TODO: This setting can be disabled. Work out an approach to disableable
// settings thats works for Observables in addition to React.
export const useOptInAnalytics = (): [
  boolean | null,
  ((value: boolean | null) => void) | null,
] => {
  const setting = useSetting(optInAnalytics);
  return PosthogAnalytics.instance.isEnabled() ? setting : [false, null];
};

export const developerMode = new Setting("developer-settings-tab", false);

export const duplicateTiles = new Setting("duplicate-tiles", 0);

export const debugTileLayout = new Setting("debug-tile-layout", false);

export const showConnectionStats = new Setting<boolean>(
  "show-connection-stats",
  false,
);

export const audioInput = new Setting<string | undefined>(
  "audio-input",
  undefined,
);
export const audioOutput = new Setting<string | undefined>(
  "audio-output",
  undefined,
);
export const videoInput = new Setting<string | undefined>(
  "video-input",
  undefined,
);

// Only read, to carry blur over for anyone who had it on.
const backgroundBlur = new Setting<boolean>("background-blur", false);

/** The chosen background effect, in the form `parseEffect` reads. */
export const backgroundEffect = new Setting<EffectId>(
  "background-effect",
  backgroundBlur.getValue() ? "blur" : "none",
);

export const showHandRaisedTimer = new Setting<boolean>(
  "hand-raised-show-timer",
  false,
);

export const showReactions = new Setting<boolean>("reactions-show", true);

export const playReactionsSound = new Setting<boolean>(
  "reactions-play-sound",
  true,
);

export const soundEffectVolume = new Setting<number>(
  "sound-effect-volume",
  0.5,
);

export const muteAllAudio = new Setting<boolean>("mute-all-audio", false);

/**
 * Whether the others' screen shares are received as they start, rather than
 * waiting for Watch stream. Off by default, as on Discord.
 */
export const watchStreamsAutomatically = new Setting<boolean>(
  "watch-streams-automatically",
  false,
);

export const alwaysShowSelf = new Setting<boolean>("always-show-self", true);

export const alwaysShowIphoneEarpiece = new Setting<boolean>(
  "always-show-iphone-earpiece",
  false,
);

export const enableExtendedLivekitLogs = new Setting<boolean>(
  "extended-livekit-logs",
  false,
);

export const matrixRTCMode = new Setting<MatrixRTCMode>(
  "matrix-rtc-mode",
  MatrixRTCMode.Compatibility,
);

export const customTransport = new Setting<UnstableLivekitTransport | null>(
  "custom-transport",
  null,
);

export type VideoCodec = "vp8" | "vp9" | "h264" | "av1";

/**
 * Parse a "WIDTHxHEIGHT" resolution string into numeric width and height.
 */
export function parseResolution(res: string): {
  width: number;
  height: number;
} {
  const [w, h] = res.split("x").map(Number);
  return { width: w, height: h };
}

export const advancedScreenShare = new Setting<boolean>(
  "advanced-screen-share",
  false,
);

export const screenShareResolution = new Setting<string>(
  "screen-share-resolution",
  "1920x1080",
);

export const screenShareFramerate = new Setting<number>(
  "screen-share-framerate",
  30,
);

export const screenShareBitrate = new Setting<number>(
  "screen-share-bitrate",
  5_000_000,
);

export const screenShareCodec = new Setting<VideoCodec>(
  "screen-share-codec",
  "vp9",
);

// What the user picks when sharing a screen, kept from one share to the next
export type ScreenSharePreset = "sharp" | "motion" | "low";
export const screenSharePreset = new Setting<ScreenSharePreset>(
  "intercom-screen-share-preset",
  "sharp",
);

export type ScreenShareResolutionMode = "auto" | "native" | "1440p" | "1080p";
export const screenShareResolutionMode = new Setting<ScreenShareResolutionMode>(
  "intercom-screen-share-resolution-mode",
  "auto",
);

/** See `DEFAULT_SCREEN_SHARE_CODEC` for why this one. */
export const screenShareCodecChoice = new Setting<VideoCodec | "auto">(
  "intercom-screen-share-codec",
  "auto",
);

/**
 * The call layout the user asked to keep: `equal-grid`, or `auto` for the
 * grid and spotlight layouts, which follow what is going on in the call.
 */
export const callLayoutPreference = new Setting<"auto" | "equal-grid">(
  "intercom-call-layout",
  "auto",
);

/**
 * `none`, `system` (what the browser's picker offers) or `mix` (the sources
 * of `screenShareAudioMix`). Once it held the id of an audio input or
 * `sink:<name>`, which is read as a mix of that one source.
 */
export const screenShareAudioSource = new Setting<string>(
  "intercom-screen-share-audio-source",
  // The system's own sound where the screen picker hands it over (Windows,
  // macOS); on Linux it has none, and the sources are picked
  defaultShareAudio(
    sharePlatform(typeof navigator === "undefined" ? "" : navigator.userAgent),
  ),
);

/**
 * Whether a share was ever started from its dialog on this device: from then
 * on the share button starts one right away with what was chosen.
 */
/** Whether a tile's pop-out window stays above other windows (Lattice's desktop app). */
export const popoutStayOnTop = new Setting<boolean>(
  "intercom-popout-stay-on-top",
  false,
);

export const screenShareConfigured = new Setting<boolean>(
  "intercom-screen-share-configured",
  false,
);

/** One source of a screen share's audio mix. */
export interface ShareAudioMixSource {
  /** The id of an audio input, or `sink:<name>` for what plays into an output. */
  id: string;
  /** A scalar multiplier, 0 to 2. */
  gain: number;
  muted: boolean;
}

/**
 * The sources mixed into a screen share's audio, where
 * `screenShareAudioSource` says `mix`.
 */
export const screenShareAudioMix = new Setting<ShareAudioMixSource[]>(
  "intercom-screen-share-audio-mix",
  [],
);

/**
 * The turn the user chose for a shared screen's picture, by screen (see
 * `shareRotationKey`): for screens whose frames come sideways.
 */
export const screenShareRotations = new Setting<Record<string, number>>(
  "intercom-screen-share-rotations",
  {},
);

/** In Mbps; 0 leaves the bitrate to the preset. */
export const screenShareCustomBitrate = new Setting<number>(
  "intercom-screen-share-custom-bitrate",
  0,
);

/** 0 leaves the frame rate to the preset. */
export const screenShareCustomFramerate = new Setting<number>(
  "intercom-screen-share-custom-framerate",
  0,
);

// Camera video quality settings
export const advancedCamera = new Setting<boolean>("advanced-camera", false);

export const cameraResolution = new Setting<string>(
  "camera-resolution",
  "1280x720",
);

export const cameraFramerate = new Setting<number>("camera-framerate", 30);

export const cameraBitrate = new Setting<number>("camera-bitrate", 1_700_000);

export const cameraCodec = new Setting<VideoCodec>("camera-codec", "vp8");

// Audio processing settings
export const echoCancellationSetting = new Setting<boolean>(
  "echo-cancellation",
  true,
);

export const noiseSuppressionSetting = new Setting<boolean>(
  "noise-suppression",
  true,
);

/**
 * How much noise is taken out of the microphone: `standard` is the browser's
 * own noise suppression, `strong` RNNoise in place of it (see `src/voice/`).
 * Starts from the old on/off setting of the developer settings.
 */
export type NoiseSuppressionLevel = "off" | "standard" | "strong";
export const noiseSuppressionLevel = new Setting<NoiseSuppressionLevel>(
  "intercom-noise-suppression",
  noiseSuppressionSetting.getValue() ? "standard" : "off",
);

/** Voice activity (the microphone opens by itself when you speak) or push to talk. */
export type InputMode = "voice-activity" | "push-to-talk";
export const inputMode = new Setting<InputMode>(
  "intercom-input-mode",
  "voice-activity",
);

/** Whether the level the microphone opens at follows the room's noise. */
export const inputSensitivityAuto = new Setting<boolean>(
  "intercom-input-sensitivity-auto",
  true,
);

/** The level the microphone opens at, in dBFS, where it is set by hand. */
export const inputSensitivityDb = new Setting<number>(
  "intercom-input-sensitivity-db",
  -50,
);

/**
 * The key push to talk is held with, as `KeyboardEvent.code` or `MouseN` (see
 * `src/voice/keybind.ts`). None at first, as in Discord: any key would be
 * one that something else wants, or that is typed.
 */
export const pushToTalkKey = new Setting<string | null>(
  "intercom-ptt-key",
  null,
);

/** How long the microphone stays open after the key is let go, in ms. */
export const pushToTalkReleaseDelay = new Setting<number>(
  "intercom-ptt-release-delay",
  DEFAULT_RELEASE_DELAY_MS,
);

/** Whether a short sound says that push to talk opened or closed the microphone. */
export const pushToTalkSounds = new Setting<boolean>(
  "intercom-ptt-sounds",
  true,
);

/**
 * Chromium's automatic gain control drives the volume of the capture device
 * itself, which on Linux (PipeWire/PulseAudio) leaves the microphone quieter
 * for every other application and creeps down over a call
 * (element-hq/element-web#32469). Off by default there.
 */
export const isLinuxDesktop = (): boolean =>
  typeof navigator !== "undefined" &&
  /Linux/i.test(navigator.userAgent) &&
  !/Android/i.test(navigator.userAgent);

export const autoGainControlSetting = new Setting<boolean>(
  "auto-gain-control",
  !isLinuxDesktop(),
);

/**
 * Whether to join muted when the call already has many participants
 * (`MUTE_PARTICIPANT_COUNT`). Off by default: the mute switch is the user's.
 */
export const autoMuteInLargeCalls = new Setting<boolean>(
  "auto-mute-in-large-calls",
  false,
);

/**
 * Seed setting defaults from config.json's media_quality section.
 * Call this after Config.init() has resolved.
 * Only updates settings that the user hasn't explicitly set in localStorage.
 */
export function seedSettingsFromConfig(
  mediaQuality:
    | {
        video_codec?: VideoCodec;
        video?: {
          max_resolution?: number;
          max_bitrate?: number;
          max_framerate?: number;
        };
        screen_share?: {
          max_resolution?: number;
          max_bitrate?: number;
          max_framerate?: number;
        };
      }
    | undefined,
): void {
  if (!mediaQuality) return;

  const codec = mediaQuality.video_codec;
  if (codec) {
    screenShareCodec.seedFromConfig(codec);
    cameraCodec.seedFromConfig(codec);
  }

  const screen = mediaQuality.screen_share;
  if (screen) {
    if (screen.max_resolution) {
      const width = Math.round((screen.max_resolution * 16) / 9);
      screenShareResolution.seedFromConfig(`${width}x${screen.max_resolution}`);
    }
    if (screen.max_framerate) {
      screenShareFramerate.seedFromConfig(screen.max_framerate);
    }
    if (screen.max_bitrate) {
      screenShareBitrate.seedFromConfig(screen.max_bitrate);
    }
  }

  const video = mediaQuality.video;
  if (video) {
    if (video.max_resolution) {
      const width = Math.round((video.max_resolution * 16) / 9);
      cameraResolution.seedFromConfig(`${width}x${video.max_resolution}`);
    }
    if (video.max_framerate) {
      cameraFramerate.seedFromConfig(video.max_framerate);
    }
    if (video.max_bitrate) {
      cameraBitrate.seedFromConfig(video.max_bitrate);
    }
  }
}

/** Whether the diagnostics overlay is shown over the call (Ctrl+Alt+D). */
export const diagnosticsOverlay = new Setting<boolean>(
  "intercom-diagnostics-overlay",
  false,
);
