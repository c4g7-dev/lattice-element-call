/*
Copyright 2026 InterCom contributors

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { BehaviorSubject } from "rxjs";

import { type Behavior } from "./Behavior";
import { diag } from "../diagnostics/diag";
import { setDetailedReadings } from "../diagnostics/CallDiagnostics";
import { diagnosticsOverlay, soundEffectVolume } from "../settings/settings";

/**
 * What a shortcut or the host can ask of the call: the microphone, the
 * camera, and deafening, which is hearing nobody and being heard by nobody.
 */
export type CallAction =
  | "toggle-mute"
  | "mute"
  | "unmute"
  | "toggle-camera"
  | "toggle-deafen"
  | "toggle-screenshare"
  /** Opens the dialog of the share: its settings, or its audio while on */
  | "screenshare-settings"
  /** Shows or hides the diagnostics overlay, as Ctrl+Alt+D does */
  | "toggle-diagnostics"
  /**
   * The host starts or stops showing the details of the connection: while it
   * does, it is told them every second (see `connStats.ts`)
   */
  | "connection-details-on"
  | "connection-details-off"
  /**
   * The user wants to stay in a private call they were left alone in: the
   * countdown to leaving it starts over (see `aloneTimer.ts`)
   */
  | "stay-in-call"
  /**
   * The host's setting of how long to stay alone in a private call changed;
   * the new one comes with the action as `timeout` (seconds, or "never")
   */
  | "alone-timeout"
  /**
   * Push to talk pressed and let go, from outside the call: the key in the
   * host's window, or `--ptt-down` / `--ptt-up` on the desktop app's command
   * line. `source` (`host-key` or `command-line`) and `at` (when the press
   * was made, in ms) come with the action.
   */
  | "ptt-down"
  | "ptt-up";

const callActions = new Set<string>([
  "toggle-mute",
  "mute",
  "unmute",
  "toggle-camera",
  "toggle-deafen",
  "toggle-screenshare",
  "screenshare-settings",
  "toggle-diagnostics",
  "connection-details-on",
  "connection-details-off",
  "stay-in-call",
  "alone-timeout",
  "ptt-down",
  "ptt-up",
]);

export function isCallAction(value: unknown): value is CallAction {
  return typeof value === "string" && callActions.has(value);
}

/**
 * The user's mute and deafen as the host keeps them: they hold without a
 * call and over restarts, and a call is joined with them.
 */
export type HostVoiceState = {
  muted: boolean;
  deafened: boolean;
  /** While deafened: whether the microphone stays off afterwards */
  muted_before_deafen: boolean;
};

/** Reads what the host sent; anything that is not a voice state is none. */
export function parseHostVoiceState(data: unknown): HostVoiceState | undefined {
  if (typeof data !== "object" || data === null) return undefined;
  const raw = data as Record<string, unknown>;
  if (typeof raw.muted !== "boolean" || typeof raw.deafened !== "boolean")
    return undefined;
  return {
    muted: raw.muted || raw.deafened,
    deafened: raw.deafened,
    muted_before_deafen: raw.deafened && raw.muted_before_deafen === true,
  };
}

/** The state the host is told after an action. */
export type CallActionState = {
  audio_enabled: boolean;
  video_enabled: boolean;
  deafened: boolean;
};

const deafenedSubject$ = new BehaviorSubject(false);
/** Whether the user is deafened: every incoming sound of the call is muted. */
export const deafened$: Behavior<boolean> = deafenedSubject$;

/** The shortcut a key press is, if it is one: Ctrl+Shift+M, D, V or S. */
export function callActionForKey(
  event: Pick<
    KeyboardEvent,
    "key" | "ctrlKey" | "shiftKey" | "altKey" | "metaKey"
  >,
): CallAction | undefined {
  if (!event.ctrlKey || !event.shiftKey || event.altKey || event.metaKey)
    return undefined;
  switch (event.key.toLowerCase()) {
    case "m":
      return "toggle-mute";
    case "d":
      return "toggle-deafen";
    case "v":
      return "toggle-camera";
    case "s":
      return "toggle-screenshare";
    default:
      return undefined;
  }
}

interface Device {
  enabled$: Behavior<boolean>;
  setEnabled$: Behavior<((enabled: boolean) => void) | null>;
}

interface CallActionInputs {
  audio: Device;
  video: Device;
  /** Plays the sound of the microphone or the hearing going on or off. */
  playSound?: (on: boolean) => void;
  /**
   * Starts or stops the user's screen share. Looked up when asked for, as
   * it is only there once the call is.
   */
  toggleScreenShare?: () => (() => void) | null | undefined;
  /** Opens the dialog of the screen share. */
  openShareSettings?: () => void;
  /** Shows or hides the diagnostics overlay. */
  toggleDiagnostics?: () => void;
  /** Takes whether the host shows the details of the connection. */
  setConnectionDetails?: (wanted: boolean) => void;
  /** Starts the countdown of a call the user is alone in over. */
  stayInCall?: () => void;
  /** Takes another timeout for being alone in the call, as the host sent it. */
  setAloneTimeout?: (timeout: unknown) => void;
  /** Push to talk pressed (`true`) or let go, with what the host sent along. */
  pushToTalk?: (down: boolean, detail?: Record<string, unknown>) => void;
}

let toneContext: AudioContext | undefined;
/**
 * Two short tones, rising for on and falling for off, at the volume of the
 * call's other sound effects (and none where that is turned down to zero).
 */
export function playToggleSound(on: boolean): void {
  try {
    const volume = soundEffectVolume.getValue();
    if (!(volume > 0) || typeof AudioContext === "undefined") return;
    if (toneContext === undefined || toneContext.state === "closed")
      toneContext = new AudioContext();
    const context = toneContext;
    if (context.state === "suspended") context.resume().catch(() => undefined);
    const [first, second] = on ? [520, 780] : [780, 520];
    const start = context.currentTime + 0.01;
    for (const [i, frequency] of [first, second].entries()) {
      const oscillator = context.createOscillator();
      const gain = context.createGain();
      const at = start + i * 0.09;
      oscillator.type = "sine";
      oscillator.frequency.value = frequency;
      gain.gain.setValueAtTime(0, at);
      gain.gain.linearRampToValueAtTime(0.25 * volume, at + 0.01);
      gain.gain.exponentialRampToValueAtTime(0.0001, at + 0.085);
      oscillator.connect(gain);
      gain.connect(context.destination);
      oscillator.start(at);
      oscillator.stop(at + 0.09);
    }
  } catch {
    // A sound that cannot be played is not worth more than that
  }
}

/**
 * Carries out the call actions against the microphone and the camera, and
 * keeps the deafened state. Deafening mutes the microphone too and
 * remembers whether it was on, to put it back; unmuting ends a deafening,
 * since nobody wants to talk to people they cannot hear.
 */
export function createCallActions({
  audio,
  video,
  playSound = playToggleSound,
  toggleScreenShare,
  openShareSettings,
  toggleDiagnostics = (): void =>
    diagnosticsOverlay.setValue(!diagnosticsOverlay.getValue()),
  setConnectionDetails = setDetailedReadings,
  stayInCall,
  setAloneTimeout,
  pushToTalk,
}: CallActionInputs): {
  /** @param detail What the host sent along with the action, where it did */
  perform: (
    action: CallAction,
    source: string,
    detail?: Record<string, unknown>,
  ) => CallActionState;
  /**
   * Takes the mute and deafen the host keeps: when the call is joined, and
   * whenever they change there. Nothing is played for it, here or for any
   * change after it: a host that keeps the state plays the cue itself, once,
   * wherever the change came from.
   */
  applyVoiceState: (voice: HostVoiceState, source: string) => CallActionState;
  /** How things are, with nothing done. */
  state: () => CallActionState;
  /** Ends a deafening with the call it was for. */
  reset: () => void;
} {
  let micBeforeDeafen = false;
  // Whether the host plays the cues, which it does once it has given a state
  let hostPlaysCues = false;
  const cue = (on: boolean): void => {
    if (!hostPlaysCues) playSound(on);
  };
  // A microphone state that waits for the microphone to be controllable
  let pendingMic: { unsubscribe: () => void } | undefined;
  const cancelPendingMic = (): void => {
    pendingMic?.unsubscribe();
    pendingMic = undefined;
  };
  const state = (): CallActionState => ({
    audio_enabled: audio.enabled$.value,
    video_enabled: video.enabled$.value,
    deafened: deafenedSubject$.value,
  });
  const setMic = (enabled: boolean): boolean => {
    cancelPendingMic();
    const set = audio.setEnabled$.value;
    if (set === null || audio.enabled$.value === enabled) return false;
    set(enabled);
    return true;
  };
  /** Like setMic, but done as soon as the microphone can be controlled. */
  const setMicWhenPossible = (enabled: boolean): void => {
    cancelPendingMic();
    if (audio.setEnabled$.value !== null) {
      setMic(enabled);
      return;
    }
    // The first value is the null that was just looked at; the one that
    // counts comes later, when the devices are there
    const subscription = audio.setEnabled$.subscribe((set) => {
      if (set === null || pendingMic !== subscription) return;
      cancelPendingMic();
      if (audio.enabled$.value !== enabled) set(enabled);
    });
    pendingMic = subscription;
  };
  // A microphone that goes on while deafened, by whatever means (the call's
  // own button, the host's device mute), ends the deafening: nobody is to be
  // heard by people they cannot hear, and the host is told a state that is
  // one it knows.
  let micWasOn = audio.enabled$.value;
  const micSubscription = audio.enabled$.subscribe((on) => {
    const turnedOn = on && !micWasOn;
    micWasOn = on;
    if (turnedOn && deafenedSubject$.value) {
      micBeforeDeafen = false;
      deafenedSubject$.next(false);
    }
  });

  const perform = (
    action: CallAction,
    source: string,
    detail?: Record<string, unknown>,
  ): CallActionState => {
    // Many a second while somebody talks, and nothing to do with the state
    // the host is told: not worth a record either
    if (action === "ptt-down" || action === "ptt-up") {
      pushToTalk?.(action === "ptt-down", detail);
      return state();
    }
    const before = state();
    switch (action) {
      case "toggle-camera":
        video.setEnabled$.value?.(!video.enabled$.value);
        break;
      case "toggle-screenshare":
        toggleScreenShare?.()?.();
        break;
      case "screenshare-settings":
        openShareSettings?.();
        break;
      case "toggle-diagnostics":
        toggleDiagnostics();
        break;
      case "connection-details-on":
      case "connection-details-off":
        setConnectionDetails(action === "connection-details-on");
        // Asked for whenever the host's popover opens: not worth a record
        return state();
      case "stay-in-call":
        stayInCall?.();
        break;
      case "alone-timeout":
        setAloneTimeout?.(detail?.timeout);
        break;
      case "toggle-deafen":
        if (deafenedSubject$.value) {
          deafenedSubject$.next(false);
          if (micBeforeDeafen) setMic(true);
          cue(true);
        } else {
          micBeforeDeafen = audio.enabled$.value;
          deafenedSubject$.next(true);
          setMic(false);
          cue(false);
        }
        break;
      case "mute":
      case "unmute":
      case "toggle-mute": {
        const enable =
          action === "toggle-mute"
            ? !audio.enabled$.value
            : action === "unmute";
        const wasDeafened = deafenedSubject$.value;
        if (enable && wasDeafened) deafenedSubject$.next(false);
        // Muted by hand while deafened: stay muted when the deafening ends
        if (!enable && wasDeafened) micBeforeDeafen = false;
        if (setMic(enable) || (enable && wasDeafened)) cue(enable);
        break;
      }
    }
    // What was asked for, which the devices follow in their own time
    const after: CallActionState = {
      ...state(),
      ...(action === "toggle-camera" &&
        video.setEnabled$.value !== null && {
          video_enabled: !before.video_enabled,
        }),
    };
    diag("call_action", { action, source, deafened: after.deafened });
    return after;
  };

  const applyVoiceState = (
    voice: HostVoiceState,
    source: string,
  ): CallActionState => {
    hostPlaysCues = true;
    micBeforeDeafen = voice.deafened && !voice.muted_before_deafen;
    // The microphone first: one that is on must not meet a deafening
    setMicWhenPossible(!voice.muted);
    if (deafenedSubject$.value !== voice.deafened)
      deafenedSubject$.next(voice.deafened);
    diag("voice_state", {
      source,
      muted: voice.muted,
      deafened: voice.deafened,
    });
    return state();
  };

  return {
    perform,
    applyVoiceState,
    state,
    reset: (): void => {
      cancelPendingMic();
      micSubscription.unsubscribe();
      if (deafenedSubject$.value) deafenedSubject$.next(false);
      micBeforeDeafen = false;
      setConnectionDetails(false);
    },
  };
}
