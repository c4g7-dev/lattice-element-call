/*
Copyright 2026 Element Creations Ltd.

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import {
  type PublishRequest,
  type ScreenShareAudioSource,
  type VideoCaptureSettings,
  type VideoCodec,
  type VideoEncodingLimits,
  SCREEN_SHARE_AUDIO_BITRATE,
  screenShareBitrate,
  screenShareScale,
} from "@element-hq/matrixrtc-sdk";

import {
  type ScreenSharePreset,
  type ScreenShareResolutionMode,
  screenShareAudioSource,
  screenShareCodecChoice,
  screenShareCustomBitrate,
  screenShareCustomFramerate,
  screenSharePreset,
  screenShareResolutionMode,
} from "../settings/settings";
import {
  type BudgetedTrack,
  type ServerShareBudget,
  serverMemberBudget,
} from "./egressBudget";
import { shareAudioMode } from "./shareAudioSink";

/**
 * The codec a screen share is sent with unless the user picks another: VP8,
 * with the `detail` content hint.
 *
 * Measured with Chromium 154 (software encoders, loopback, scrolling text at
 * 2560x1440 and 30 fps, all with `detail`):
 *
 * - VP8: 29 fps, 14-17 ms of encoding a frame, about 2 Mbps for that content.
 * - VP9 (L1T3): 27-29 fps, 15-20 ms a frame, about 1.5 Mbps.
 * - AV1 (L1T3): 29 fps, 15-20 ms a frame, about 0.1 Mbps: its screen content
 *   tools (palette, intra block copy) need a fraction of the bits for text.
 * - H.264 (OpenH264): 23 fps at 27 ms a frame; it does not keep up.
 * - At 3840x2160 none of them holds 30 fps in software (VP8 16 fps, AV1
 *   22 fps), which is why `auto` sends a 4K screen at half size.
 *
 * AV1 is the efficient one by a wide margin, and is the one to pick when
 * bits are scarce (a small server budget shared by many viewers). It is not
 * the default because a share has to work for every viewer every time, and
 * that could only be shown for VP8 here: every LiveKit deployment and every
 * client decodes VP8, and it is the best-trodden path through LiveKit's
 * end-to-end encryption, where a viewer that cannot decode an AV1 share sees
 * nothing (LiveKit publishes no backup codec while encryption is on). AV1
 * and VP9 through end-to-end encryption were not exercised against a real
 * SFU. At the bitrates the presets ask for, VP8 is visually clean.
 */
export const DEFAULT_SCREEN_SHARE_CODEC: VideoCodec = "vp8";

export const MAX_CUSTOM_BITRATE_MBPS = 80;

/**
 * The size a share is sent within where the user leaves it to us: 1440 rows,
 * and wide enough that an ultrawide 1440p screen is not scaled for its width.
 */
const AUTO_MAX_SIZE = { width: 5120, height: 1440 };

interface PresetDefinition {
  framerate: number;
  contentHint: NonNullable<VideoCaptureSettings["contentHint"]>;
  degradationPreference: NonNullable<
    VideoCaptureSettings["degradationPreference"]
  >;
  /**
   * The bitrate by the size sent: about 10 Mbps at 1080p and 15 Mbps at
   * 1440p for 30 frames a second, 1.6 times that for 60.
   */
  autoBitrate: NonNullable<VideoCaptureSettings["autoBitrate"]>;
  /** Overrides the user's resolution choice. */
  resolution?: { width: number; height: number };
}

export const screenSharePresets: Record<ScreenSharePreset, PresetDefinition> = {
  // Text and interfaces: every frame sharp, the resolution never given up
  sharp: {
    framerate: 30,
    contentHint: "detail",
    degradationPreference: "maintain-resolution",
    autoBitrate: {
      base: 4_000_000,
      bitsPerPixel: 3,
      min: 6_000_000,
      max: 30_000_000,
    },
  },
  // Video and games: 60 frames a second
  motion: {
    framerate: 60,
    contentHint: "motion",
    degradationPreference: "balanced",
    autoBitrate: {
      base: 6_400_000,
      bitsPerPixel: 4.8,
      min: 10_000_000,
      max: 50_000_000,
    },
  },
  // A thin uplink: small and slow, but still legible
  low: {
    framerate: 15,
    contentHint: "detail",
    degradationPreference: "maintain-resolution",
    autoBitrate: {
      bitsPerPixel: 1.6,
      min: 1_000_000,
      max: 2_500_000,
    },
    resolution: { width: 1280, height: 720 },
  },
};

export interface ScreenShareChoices {
  preset: ScreenSharePreset;
  resolution: ScreenShareResolutionMode;
  codec: VideoCodec | "auto";
  /** `none`, `system` or `mix` (see `screenShareAudioSource`). */
  audio: string;
  /** In Mbps; 0 for the preset's. */
  customBitrate: number;
  /** 0 for the preset's. */
  customFramerate: number;
}

export function screenShareChoices(): ScreenShareChoices {
  return {
    preset: screenSharePreset.getValue(),
    resolution: screenShareResolutionMode.getValue(),
    codec: screenShareCodecChoice.getValue(),
    audio: screenShareAudioSource.getValue(),
    customBitrate: screenShareCustomBitrate.getValue(),
    customFramerate: screenShareCustomFramerate.getValue(),
  };
}

function captureSize(mode: ScreenShareResolutionMode): Pick<
  VideoCaptureSettings,
  "fitWithin"
> & {
  size: { width: number; height: number };
} {
  switch (mode) {
    case "1080p":
      return { size: { width: 1920, height: 1080 } };
    case "1440p":
      return { size: { width: 2560, height: 1440 } };
    case "native":
      return { size: { width: 0, height: 0 } };
    case "auto":
      // The source's own size, and where that is larger than 1440p, scaled
      // down by a whole number: a 4K screen is sent at exactly half, 1080p.
      // Halving averages 2x2 blocks of pixels, which leaves text as crisp as
      // the same desktop rendered at 1080p, where the 1.5 it would take to
      // land on 1440p smears every glyph edge across the pixel grid. A 4K
      // desktop is almost always run at 200% scale, so nothing is lost that
      // was meant to be read.
      return {
        size: { width: 0, height: 0 },
        fitWithin: { ...AUTO_MAX_SIZE, integer: true },
      };
  }
}

/** How a screen share is captured and encoded for the user's choices. */
export function screenShareCaptureSettings(
  choices: ScreenShareChoices,
): VideoCaptureSettings {
  const preset = screenSharePresets[choices.preset];
  const framerate =
    choices.customFramerate > 0 ? choices.customFramerate : preset.framerate;
  const { size, fitWithin } = preset.resolution
    ? { size: preset.resolution, fitWithin: undefined }
    : captureSize(choices.resolution);
  return {
    resolution: { ...size, frameRate: framerate },
    maxFramerate: framerate,
    ...(choices.customBitrate > 0
      ? {
          maxBitrate:
            Math.min(choices.customBitrate, MAX_CUSTOM_BITRATE_MBPS) *
            1_000_000,
        }
      : { autoBitrate: preset.autoBitrate }),
    ...(fitWithin && { fitWithin }),
    codec:
      choices.codec === "auto" ? DEFAULT_SCREEN_SHARE_CODEC : choices.codec,
    contentHint: preset.contentHint,
    degradationPreference: preset.degradationPreference,
    // One layer, the sharp one: a second, half-size layer is what viewers
    // with a small tile were given, and it is unreadable
    simulcast: false,
  };
}

export function screenShareAudio(
  choice: string,
): boolean | ScreenShareAudioSource {
  if (choice === "none") return false;
  if (choice === "system") return { kind: "system" };
  // Anything else is a mix, whose track whoever starts the share makes and
  // puts in this place; without one there is no audio
  return false;
}

export function screenShareRequest(
  choices: ScreenShareChoices = screenShareChoices(),
): Extract<PublishRequest, { source: "screenShare" }> {
  return {
    source: "screenShare",
    audio: screenShareAudio(choices.audio),
    capture: screenShareCaptureSettings(choices),
  };
}

/** About 4 Mbps at 1440p: below this text stops being clean at any frame rate. */
const FLOOR_BITS_PER_PIXEL = 1.085;
const MIN_FRAMERATE = 5;

export interface EgressBudgetInputs {
  /** What the share would be sent at with no budget. */
  bitrate: number;
  framerate: number;
  /** The size sent, after any scaling. */
  pixels: number;
  /** The members the SFU sends a copy to. */
  viewers: number;
  /** The budget in Mbit/s (see `EgressBudget`); 0 for none. */
  budgetMbps: number;
  /**
   * Whether the budget is the server's own (`io.lattice.media` in its
   * well-known) rather than the configuration's.
   */
  fromServer?: boolean;
  /**
   * Whether the user set the bitrate themselves, which the configuration's
   * budget does not touch. The server's lowers it like any other.
   */
  custom: boolean;
  /** Our camera's full layer, which is sent to the same viewers, while it is on. */
  camera?: BudgetedTrack;
  /**
   * Our other screen shares sent at the same time, as the budget counts
   * them: what is left of it is divided between the shares.
   */
  otherShares?: readonly BudgetedTrack[];
  /** What the shares' audio is sent at, all together; 0 for none. */
  audio?: number;
}

/**
 * The limits a screen share is encoded within so that the SFU, which sends
 * one copy to every viewer, stays inside its uplink.
 *
 * With the server's budget, the share gets its part of that budget divided
 * by the viewers, which it divides with the camera and the share's audio,
 * down to a floor that keeps it usable and never above what was chosen (see
 * {@link serverMemberBudget}); the frame rate stays.
 *
 * With the configuration's: 80% of the budget shared between the viewers,
 * less what the camera and the share's audio take, for the automatic
 * bitrate only. The bitrate does not go below a floor at which the picture
 * is still clean; from there on the frame rate gives way instead.
 */
export function screenShareLimitsForBudget({
  bitrate,
  framerate,
  pixels,
  viewers,
  budgetMbps,
  fromServer = false,
  custom,
  camera,
  otherShares = [],
  audio = 0,
}: EgressBudgetInputs): Required<VideoEncodingLimits> & {
  /** Whether a custom bitrate takes the SFU over its budget. */
  overBudget: boolean;
} {
  if (budgetMbps <= 0)
    return { maxBitrate: bitrate, maxFramerate: framerate, overBudget: false };
  if (fromServer)
    return {
      maxBitrate:
        serverMemberBudget({
          viewers,
          budgetMbps,
          share: { chosen: bitrate, pixels },
          otherShares,
          camera,
          audio,
        }).share ?? bitrate,
      maxFramerate: framerate,
      overBudget: false,
    };
  // What is left for the shares, divided between them in proportion to
  // what each would be sent at
  const sharesChosen =
    bitrate + otherShares.reduce((sum, other) => sum + other.chosen, 0);
  const forShares = Math.max(
    0,
    (budgetMbps * 1_000_000 * 0.8) / Math.max(1, viewers) -
      (camera?.chosen ?? 0) -
      Math.max(0, audio),
  );
  const perViewer =
    otherShares.length === 0
      ? forShares
      : (forShares * bitrate) / Math.max(1, sharesChosen);
  if (custom || bitrate <= perViewer)
    return {
      maxBitrate: bitrate,
      maxFramerate: framerate,
      overBudget: bitrate > perViewer,
    };
  const floor = Math.min(bitrate, Math.round(pixels * FLOOR_BITS_PER_PIXEL));
  if (perViewer >= floor)
    return {
      maxBitrate: Math.round(perViewer),
      maxFramerate: framerate,
      overBudget: false,
    };
  return {
    maxBitrate: floor,
    maxFramerate: Math.max(
      MIN_FRAMERATE,
      Math.min(framerate, Math.floor((framerate * perViewer) / floor)),
    ),
    overBudget: false,
  };
}

/**
 * What the share dialog says of the server's budget before a share starts:
 * the bitrate a share of these choices would be limited to with the viewers
 * there are now, for a source of `source`'s size (the whole screen, as far as
 * the dialog can know); undefined where the budget would leave it alone.
 */
export function expectedServerShareLimit(
  choices: ScreenShareChoices,
  budget: ServerShareBudget,
  source: { width: number; height: number },
): number | undefined {
  const settings = screenShareCaptureSettings(choices);
  // The source within the size asked for, which 0 by 0 leaves as it is
  const asked = settings.resolution;
  const fit =
    asked && asked.width > 0 && asked.height > 0
      ? Math.max(1, source.width / asked.width, source.height / asked.height)
      : 1;
  const size = { width: source.width / fit, height: source.height / fit };
  const chosen = screenShareBitrate(settings, size);
  if (chosen === undefined) return undefined;
  const scale = screenShareScale(settings, size);
  const limit =
    serverMemberBudget({
      viewers: budget.viewers,
      budgetMbps: budget.mbps,
      share: { chosen, pixels: (size.width * size.height) / (scale * scale) },
      otherShares: budget.shares,
      camera: budget.camera,
      audio:
        shareAudioMode(choices.audio) === "none"
          ? 0
          : SCREEN_SHARE_AUDIO_BITRATE,
    }).share ?? chosen;
  return limit < chosen ? limit : undefined;
}
