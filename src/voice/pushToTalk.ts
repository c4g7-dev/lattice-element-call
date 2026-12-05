/*
Copyright 2026 Lattice contributors

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { BehaviorSubject } from "rxjs";

import { type Behavior } from "../state/Behavior";

/**
 * Where a press of push to talk comes from. Each is held and let go on its
 * own, and the microphone is open while any of them is held: the key in the
 * call, the key in the app around it, and `--ptt-down` / `--ptt-up` on the
 * desktop app's command line (a compositor's key binding).
 */
export type PushToTalkSource = "key" | "host-key" | "command-line";

/** The release delay Lattice starts with: the end of the last word is not cut off. */
export const DEFAULT_RELEASE_DELAY_MS = 200;
export const MAX_RELEASE_DELAY_MS = 1000;

export interface PushToTalkOptions {
  /** Read at each release, so that a change applies at once. */
  releaseDelayMs: () => number;
  setTimeout?: (callback: () => void, ms: number) => unknown;
  clearTimeout?: (handle: unknown) => void;
}

/**
 * Push to talk: transmitting while held, and for the release delay after the
 * last source was let go. A press within the delay carries on without a gap.
 *
 * A press or release can carry the time it was made at (`at`, any clock that
 * only goes forward, per source). The command line's arrive as two processes
 * that are started one after the other and may overtake each other; one that
 * is older than the last one seen from its source is dropped, so that a quick
 * tap whose release came first does not leave the microphone open.
 */
export class PushToTalk {
  private readonly held = new Set<PushToTalkSource>();
  private readonly lastAt = new Map<PushToTalkSource, number>();
  private releaseTimer: unknown;
  private readonly transmittingSubject$ = new BehaviorSubject(false);
  /** Whether the key is held, or was let go less than the release delay ago. */
  public readonly transmitting$: Behavior<boolean> = this.transmittingSubject$;

  private readonly setTimer: (callback: () => void, ms: number) => unknown;
  private readonly clearTimer: (handle: unknown) => void;

  public constructor(private readonly options: PushToTalkOptions) {
    this.setTimer =
      options.setTimeout ??
      ((callback, ms): unknown => globalThis.setTimeout(callback, ms));
    this.clearTimer =
      options.clearTimeout ??
      ((handle): void =>
        globalThis.clearTimeout(handle as ReturnType<typeof setTimeout>));
  }

  /** Whether the source holds the key right now. */
  public isHeld(source?: PushToTalkSource): boolean {
    return source === undefined ? this.held.size > 0 : this.held.has(source);
  }

  public press(source: PushToTalkSource, at?: number): void {
    if (this.isStale(source, at)) return;
    this.held.add(source);
    this.cancelRelease();
    if (!this.transmittingSubject$.value) this.transmittingSubject$.next(true);
  }

  public release(source: PushToTalkSource, at?: number): void {
    if (this.isStale(source, at)) return;
    if (!this.held.delete(source) || this.held.size > 0) return;
    const delay = Math.min(
      MAX_RELEASE_DELAY_MS,
      Math.max(0, this.options.releaseDelayMs() || 0),
    );
    this.cancelRelease();
    if (delay === 0) {
      this.transmittingSubject$.next(false);
      return;
    }
    this.releaseTimer = this.setTimer(() => {
      this.releaseTimer = undefined;
      if (this.held.size === 0 && this.transmittingSubject$.value)
        this.transmittingSubject$.next(false);
    }, delay);
  }

  /**
   * Lets go of what the window held, which hears no key-up once it has lost
   * the focus. The command line's press stays: it is made for while another
   * window has the focus.
   */
  public releaseWindowKeys(): void {
    for (const source of ["key", "host-key"] as const)
      if (this.held.has(source)) this.release(source);
  }

  /** Stops transmitting at once, with nothing held: another input mode, the end of the call. */
  public reset(): void {
    this.cancelRelease();
    this.held.clear();
    if (this.transmittingSubject$.value) this.transmittingSubject$.next(false);
  }

  private cancelRelease(): void {
    if (this.releaseTimer !== undefined) this.clearTimer(this.releaseTimer);
    this.releaseTimer = undefined;
  }

  private isStale(source: PushToTalkSource, at: number | undefined): boolean {
    if (at === undefined || !Number.isFinite(at)) return false;
    const last = this.lastAt.get(source);
    if (last !== undefined && at < last) return true;
    this.lastAt.set(source, at);
    return false;
  }
}

/**
 * Whether the microphone is heard, in push to talk: while the key is held,
 * and never while muted or deafened, as in Discord. Pressing the key does not
 * unmute: a mute is the user's, and holds until they lift it.
 */
export function pushToTalkTransmits({
  transmitting,
  microphoneOn,
  deafened,
}: {
  transmitting: boolean;
  microphoneOn: boolean;
  deafened: boolean;
}): boolean {
  return transmitting && microphoneOn && !deafened;
}
