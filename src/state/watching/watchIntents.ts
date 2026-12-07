/*
Copyright 2026 Element Creations Ltd.

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { type ShareKey } from "./watchProtocol";

/**
 * How long after a share ends a new one of the same person picks up where it
 * left off: still watched, or still left alone after Stop watching.
 */
export const REWATCH_GRACE_MS = 60_000;

/** What decides, as a share appears, whether it is watched by itself. */
export interface ShareContext {
  /** The "Watch streams automatically" setting. */
  automatic: boolean;
  /** Whether the call is one-to-one: everyone else is one other person. */
  oneToOne: boolean;
}

interface Intent {
  sharing: boolean;
  watched: boolean;
  /** Stop watching was pressed for this share, or for the last one in the grace. */
  stoppedByHand: boolean;
  /** When the last share ended, while none runs. */
  endedAt?: number;
  /** Whether the last share was watched when it ended. */
  watchedWhenEnded: boolean;
}

/**
 * Which of the other people's shares this viewer receives, by share (a
 * sharer's device and the share's number): the viewer's choices and the automatic rules of the spec, with nothing of
 * the media in it.
 */
export class WatchIntents {
  private readonly intents = new Map<ShareKey, Intent>();

  public constructor(private readonly now: () => number = Date.now) {}

  /** The shares running now that are watched. */
  public watched(): Set<ShareKey> {
    const watched = new Set<ShareKey>();
    for (const [sharer, intent] of this.intents)
      if (intent.sharing && intent.watched) watched.add(sharer);
    return watched;
  }

  public isWatched(sharer: ShareKey): boolean {
    const intent = this.intents.get(sharer);
    return intent !== undefined && intent.sharing && intent.watched;
  }

  /**
   * A share appears, started now or found running at the join: watched where
   * the setting says so, the call is one-to-one, or the same person's last
   * share was being watched when it ended within the grace. Stop watching
   * within the grace wins over all three.
   */
  public shareStarted(sharer: ShareKey, context: ShareContext): void {
    const before = this.intents.get(sharer);
    if (before?.sharing) return;
    const inGrace =
      before?.endedAt !== undefined &&
      this.now() - before.endedAt < REWATCH_GRACE_MS;
    const stoppedByHand = inGrace && before.stoppedByHand;
    const resumed = inGrace && before.watchedWhenEnded;
    this.intents.set(sharer, {
      sharing: true,
      watched:
        !stoppedByHand && (context.automatic || context.oneToOne || resumed),
      stoppedByHand,
      watchedWhenEnded: false,
    });
  }

  /** The share ends; the person stays. What the viewer did is kept for the grace. */
  public shareEnded(sharer: ShareKey): void {
    const intent = this.intents.get(sharer);
    if (!intent?.sharing) return;
    this.intents.set(sharer, {
      sharing: false,
      watched: false,
      stoppedByHand: intent.stoppedByHand,
      endedAt: this.now(),
      watchedWhenEnded: intent.watched,
    });
  }

  /** The sharer left the call: everything about this share of theirs is forgotten. */
  public sharerLeft(sharer: ShareKey): void {
    this.intents.delete(sharer);
  }

  /** Watch stream. Only a running share can be watched. */
  public watch(sharer: ShareKey): void {
    const intent = this.intents.get(sharer);
    if (!intent?.sharing) return;
    intent.watched = true;
    intent.stoppedByHand = false;
  }

  /** Stop watching: and the automatic rules leave it alone from now on. */
  public stopWatching(sharer: ShareKey): void {
    const intent = this.intents.get(sharer);
    if (!intent?.sharing) return;
    intent.watched = false;
    intent.stoppedByHand = true;
  }

  /**
   * The setting changed. Turned on, every running share not stopped by hand
   * is watched; turned off, nothing that runs changes.
   */
  public setAutomatic(automatic: boolean): void {
    if (!automatic) return;
    for (const intent of this.intents.values())
      if (intent.sharing && !intent.stoppedByHand) intent.watched = true;
  }
}
