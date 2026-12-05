/*
Copyright 2026 Lattice contributors

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { soundEffectVolume } from "../settings/settings";

let context: AudioContext | undefined;
let sinkId: string | undefined;

/**
 * The two sounds of push to talk, made here: a short glide of a sine, up
 * when the microphone opens and down when it closes. Quiet and under a tenth
 * of a second: heard in a headset over the call without covering anyone.
 */
export const PUSH_TO_TALK_SOUND = {
  on: { from: 640, to: 960, gain: 0.14, length: 0.055 },
  off: { from: 820, to: 520, gain: 0.1, length: 0.06 },
} as const;

/** The output the call's sounds go to (its chosen speaker or headset); undefined for the default. */
export function setPushToTalkSoundOutput(id: string | undefined): void {
  sinkId = id;
  applySink();
}

function applySink(): void {
  const withSink = context as
    | (AudioContext & { setSinkId?: (id: string) => Promise<void> })
    | undefined;
  withSink?.setSinkId?.(sinkId ?? "").catch(() => undefined);
}

/**
 * Plays the sound of push to talk opening (`on`) or closing the microphone,
 * at the volume of the call's other sound effects, and none where that is
 * turned down to zero. Only heard here: it plays on a context of its own,
 * which is not the microphone's.
 */
export function playPushToTalkSound(on: boolean): void {
  try {
    const volume = soundEffectVolume.getValue();
    if (!(volume > 0) || typeof AudioContext === "undefined") return;
    if (context === undefined || context.state === "closed") {
      context = new AudioContext({ latencyHint: "interactive" });
      applySink();
    }
    const ctx = context;
    if (ctx.state === "suspended") ctx.resume().catch(() => undefined);
    const { from, to, gain, length } = PUSH_TO_TALK_SOUND[on ? "on" : "off"];
    const start = ctx.currentTime + 0.005;
    const oscillator = ctx.createOscillator();
    const envelope = ctx.createGain();
    oscillator.type = "sine";
    oscillator.frequency.setValueAtTime(from, start);
    oscillator.frequency.exponentialRampToValueAtTime(to, start + length);
    envelope.gain.setValueAtTime(0, start);
    envelope.gain.linearRampToValueAtTime(gain * volume, start + 0.006);
    envelope.gain.exponentialRampToValueAtTime(0.0001, start + length);
    oscillator.connect(envelope);
    envelope.connect(ctx.destination);
    oscillator.start(start);
    oscillator.stop(start + length + 0.01);
  } catch {
    // A sound that cannot be played is not worth more than that
  }
}
