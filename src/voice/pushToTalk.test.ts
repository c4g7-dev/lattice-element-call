/*
Copyright 2026 Lattice contributors

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { PushToTalk, pushToTalkTransmits } from "./pushToTalk";

describe("PushToTalk", () => {
  let delay: number;
  let ptt: PushToTalk;
  beforeEach(() => {
    vi.useFakeTimers();
    delay = 200;
    ptt = new PushToTalk({ releaseDelayMs: () => delay });
  });
  afterEach(() => {
    ptt.reset();
    vi.useRealTimers();
  });

  it("transmits while held and for the release delay after", () => {
    expect(ptt.transmitting$.value).toBe(false);
    ptt.press("key");
    expect(ptt.transmitting$.value).toBe(true);
    ptt.release("key");
    expect(ptt.transmitting$.value).toBe(true);
    vi.advanceTimersByTime(199);
    expect(ptt.transmitting$.value).toBe(true);
    vi.advanceTimersByTime(1);
    expect(ptt.transmitting$.value).toBe(false);
  });

  it("carries on without a gap when pressed again within the delay", () => {
    const values: boolean[] = [];
    const subscription = ptt.transmitting$.subscribe((v) => values.push(v));
    ptt.press("key");
    ptt.release("key");
    vi.advanceTimersByTime(150);
    ptt.press("key");
    vi.advanceTimersByTime(500);
    expect(ptt.transmitting$.value).toBe(true);
    ptt.release("key");
    vi.advanceTimersByTime(200);
    expect(values).toEqual([false, true, false]);
    subscription.unsubscribe();
  });

  it("stops at once with no delay", () => {
    delay = 0;
    ptt.press("key");
    ptt.release("key");
    expect(ptt.transmitting$.value).toBe(false);
  });

  it("reads the delay at each release, and keeps it within a second", () => {
    ptt.press("key");
    delay = 5000;
    ptt.release("key");
    vi.advanceTimersByTime(1000);
    expect(ptt.transmitting$.value).toBe(false);
  });

  it("transmits while any source holds it", () => {
    ptt.press("key");
    ptt.press("command-line");
    ptt.release("key");
    vi.advanceTimersByTime(1000);
    expect(ptt.transmitting$.value).toBe(true);
    ptt.release("command-line");
    vi.advanceTimersByTime(200);
    expect(ptt.transmitting$.value).toBe(false);
  });

  it("ignores a release of what was not pressed, and a second press", () => {
    ptt.release("key");
    expect(ptt.transmitting$.value).toBe(false);
    ptt.press("key");
    ptt.press("key"); // key repeat
    ptt.release("host-key");
    vi.advanceTimersByTime(1000);
    expect(ptt.transmitting$.value).toBe(true);
    ptt.release("key");
    vi.advanceTimersByTime(200);
    expect(ptt.transmitting$.value).toBe(false);
  });

  it("drops a press that arrives after its own release (a quick tap on the command line)", () => {
    ptt.release("command-line", 1_000_100);
    ptt.press("command-line", 1_000_050);
    expect(ptt.transmitting$.value).toBe(false);
    // And goes on with the next one
    ptt.press("command-line", 1_000_300);
    expect(ptt.transmitting$.value).toBe(true);
    ptt.release("command-line", 1_000_400);
    vi.advanceTimersByTime(200);
    expect(ptt.transmitting$.value).toBe(false);
  });

  it("lets go of the window's keys when the window loses the focus, not of the command line's", () => {
    ptt.press("key");
    ptt.press("host-key");
    ptt.releaseWindowKeys();
    vi.advanceTimersByTime(200);
    expect(ptt.transmitting$.value).toBe(false);
    ptt.press("command-line");
    ptt.releaseWindowKeys();
    vi.advanceTimersByTime(1000);
    expect(ptt.transmitting$.value).toBe(true);
  });

  it("stops at once on reset, with nothing held after", () => {
    ptt.press("key");
    ptt.reset();
    expect(ptt.transmitting$.value).toBe(false);
    expect(ptt.isHeld()).toBe(false);
    ptt.release("key");
    vi.advanceTimersByTime(1000);
    expect(ptt.transmitting$.value).toBe(false);
  });
});

describe("pushToTalkTransmits", () => {
  it("is the key, as long as the microphone is on and the user hears", () => {
    expect(
      pushToTalkTransmits({
        transmitting: true,
        microphoneOn: true,
        deafened: false,
      }),
    ).toBe(true);
    expect(
      pushToTalkTransmits({
        transmitting: false,
        microphoneOn: true,
        deafened: false,
      }),
    ).toBe(false);
  });

  it("never unmutes: muted, the key sends nothing", () => {
    expect(
      pushToTalkTransmits({
        transmitting: true,
        microphoneOn: false,
        deafened: false,
      }),
    ).toBe(false);
  });

  it("gives way to deafening", () => {
    expect(
      pushToTalkTransmits({
        transmitting: true,
        microphoneOn: true,
        deafened: true,
      }),
    ).toBe(false);
  });
});
