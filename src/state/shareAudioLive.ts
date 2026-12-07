/*
Copyright 2026 InterCom contributors

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { BehaviorSubject } from "rxjs";

import {
  type ShareCaptureCapabilities,
  type SystemAudioSupport,
} from "../shareCaptureHost";
import { type SharePlatform } from "./quickShare";
import { type ShareAudioMode } from "./shareAudioSink";
import { shareAudioModes } from "./shareDialogModel";

/** What a share's audio can be on this system, with this host. */
export interface ShareAudioSupport {
  platform: SharePlatform;
  systemAudio: SystemAudioSupport;
  /** Whether single outputs or apps are offered, or only input devices. */
  appAudio: boolean;
  /** Why they are not, where it is the system's version (Windows before 10 2004). */
  appAudioReason?: "os-version";
}

/**
 * What a share's audio can be where the host has not said: the browser's
 * picker gives the system's sound at the start of a share (Chromium on
 * Windows and macOS; a tab's sound elsewhere), and there are no outputs to
 * pick from.
 */
export function defaultShareAudioSupport(
  platform: SharePlatform,
): ShareAudioSupport {
  return { platform, systemAudio: "start", appAudio: false };
}

export function shareAudioSupport(
  platform: SharePlatform,
  host: ShareCaptureCapabilities | undefined,
): ShareAudioSupport {
  return host ?? defaultShareAudioSupport(platform);
}

/**
 * What the share's audio publication carries right now: the picker's (the
 * system's sound), the mix made here (silent while it has no sources), or
 * nothing at all.
 */
export type LiveShareAudio = "picker" | "mix" | "none";

/** What the audio of a share that starts is: see `createShareAudioMix`. */
export function startingShareAudio(
  mode: ShareAudioMode,
  support: ShareAudioSupport,
): LiveShareAudio {
  return effectiveShareAudioMode(mode, support) === "system" ? "picker" : "mix";
}

/**
 * The mode a share is started with: the system's sound only where the host
 * can give it at all; otherwise no sound, as the picker would give none.
 */
export function effectiveShareAudioMode(
  mode: ShareAudioMode,
  support: ShareAudioSupport,
): ShareAudioMode {
  return mode === "system" && support.systemAudio === "none" ? "none" : mode;
}

/**
 * The modes offered, the one a system handles best first. The system's
 * sound is left out where it can never come: the desktop app on Linux,
 * whose picker gives none (the outputs are picked one by one there).
 */
export function offeredShareAudioModes(
  support: ShareAudioSupport,
): ShareAudioMode[] {
  const modes = shareAudioModes(support.platform);
  return support.systemAudio === "none"
    ? modes.filter((m) => m !== "system")
    : modes;
}

/** What changing the audio of a share that is on takes. */
export type LiveShareAudioStep =
  /** Nothing to do here: the mix follows the settings by itself. */
  | { do: "nothing" }
  /** The picker's audio goes; the share has no sound from then on. */
  | { do: "remove" }
  /** A mix is started and its track sent in place of what was sent. */
  | { do: "mix" }
  /** The system's sound is captured again and sent in place of the mix. */
  | { do: "system" }
  /** It cannot be done while the share is on: it takes a new share. */
  | { do: "refuse" };

export function liveShareAudioStep(
  now: LiveShareAudio,
  to: ShareAudioMode,
  support: ShareAudioSupport,
): LiveShareAudioStep {
  if (to === "system") {
    if (now === "picker") return { do: "nothing" };
    return support.systemAudio === "live" ? { do: "system" } : { do: "refuse" };
  }
  if (now === "picker") return to === "none" ? { do: "remove" } : { do: "mix" };
  if (now === "none" && to === "mix") return { do: "mix" };
  return { do: "nothing" };
}

/** What the share's audio carries once a step is done. */
export function afterLiveShareAudioStep(
  now: LiveShareAudio,
  step: LiveShareAudioStep,
): LiveShareAudio {
  switch (step.do) {
    case "remove":
      return "none";
    case "mix":
      return "mix";
    case "system":
      return "picker";
    default:
      return now;
  }
}

/**
 * Whether a mode can be chosen while a share is on; where not, why: the
 * system's sound only comes with a new share here.
 */
export function liveShareAudioModeState(
  mode: ShareAudioMode,
  now: LiveShareAudio,
  support: ShareAudioSupport,
): "available" | "new-share" {
  return liveShareAudioStep(now, mode, support).do === "refuse"
    ? "new-share"
    : "available";
}

/** What the share that is on sends as its audio, for its controls; null while nothing is shared. */
export const liveShareAudio$ = new BehaviorSubject<LiveShareAudio | null>(null);

/**
 * What the host said its capture can do; undefined until it answered, or
 * where there is no host.
 */
export const shareCaptureCapabilities$ = new BehaviorSubject<
  ShareCaptureCapabilities | undefined
>(undefined);

/** The last change of the live share's audio that failed, for its controls. */
export const liveShareAudioError$ = new BehaviorSubject<"system" | null>(null);
