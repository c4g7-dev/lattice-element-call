/*
Copyright 2026 Lattice contributors

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { afterEach, describe, expect, it } from "vitest";
import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Form, TooltipProvider } from "@vector-im/compound-web";
import { BehaviorSubject } from "rxjs";

import {
  meterPercent,
  VoiceSettings,
  type VoiceSettingsEngine,
} from "./VoiceSettings";
import {
  inputMode,
  inputSensitivityAuto,
  noiseSuppressionLevel,
  pushToTalkKey,
} from "./settings";
import { type MeterReading } from "../voice/voiceProtocol";
import { isRecordingBinding } from "../voice/keybind";

function fakeEngine(supported = true): VoiceSettingsEngine & {
  meter: BehaviorSubject<MeterReading | null>;
  denoise: BehaviorSubject<{ on: boolean; error?: string }>;
} {
  const meter = new BehaviorSubject<MeterReading | null>(null);
  const denoise = new BehaviorSubject<{ on: boolean; error?: string }>({
    on: false,
  });
  return {
    supported,
    meter,
    denoise,
    denoise$: denoise,
    meter$: () => meter,
  };
}

function renderSettings(
  engine: VoiceSettingsEngine,
  globalPushToTalkHint = false,
): void {
  render(
    <TooltipProvider>
      {/* As in the settings' audio tab */}
      <Form.Root>
        <VoiceSettings
          engine={engine}
          globalPushToTalkHint={globalPushToTalkHint}
        />
      </Form.Root>
    </TooltipProvider>,
  );
}

afterEach(() => {
  inputMode.setValue("voice-activity");
  inputSensitivityAuto.setValue(true);
  noiseSuppressionLevel.setValue("standard");
  pushToTalkKey.setValue(null);
  localStorage.clear();
});

describe("VoiceSettings", () => {
  it("shows voice activity with its meter, and the threshold it finds by itself", () => {
    const engine = fakeEngine();
    renderSettings(engine);
    expect(screen.getByRole("radio", { name: "Voice activity" })).toBeChecked();
    expect(
      screen.getByRole("switch", {
        name: "Automatically determine input sensitivity",
      }),
    ).toBeChecked();
    act(() =>
      engine.meter.next({
        levelDb: -30,
        open: true,
        thresholdDb: -44,
        noiseFloorDb: -58,
      }),
    );
    const meter = screen.getByRole("meter", { name: "Microphone level" });
    expect(meter).toHaveAttribute("aria-valuenow", "-30");
    expect(screen.getByTestId("voice-threshold").style.left).toBe(
      `${meterPercent(-44)}%`,
    );
    // No slider while the threshold is found by itself
    expect(screen.queryByRole("slider")).toBeNull();
  });

  it("sets the threshold by hand once automatic is turned off", async () => {
    const user = userEvent.setup();
    renderSettings(fakeEngine());
    await user.click(
      screen.getByRole("switch", {
        name: "Automatically determine input sensitivity",
      }),
    );
    expect(inputSensitivityAuto.getValue()).toBe(false);
    expect(screen.getByRole("slider")).toHaveAttribute("aria-valuenow", "-50");
  });

  it("records the key of push to talk, and Escape leaves it as it was", async () => {
    const user = userEvent.setup();
    renderSettings(fakeEngine(), true);
    await user.click(screen.getByRole("radio", { name: "Push to talk" }));
    expect(inputMode.getValue()).toBe("push-to-talk");
    expect(screen.getByText(/--ptt-down/)).toBeInTheDocument();

    await user.click(screen.getByTestId("ptt-key"));
    expect(screen.getByTestId("ptt-key")).toHaveTextContent(
      "Press a key or mouse button…",
    );
    expect(isRecordingBinding()).toBe(true);
    await user.keyboard("{Escape}");
    expect(pushToTalkKey.getValue()).toBeNull();
    expect(screen.getByTestId("ptt-key")).toHaveTextContent(
      "Record a shortcut",
    );

    await user.click(screen.getByTestId("ptt-key"));
    await user.keyboard("[Backquote]");
    expect(pushToTalkKey.getValue()).toBe("Backquote");
    expect(screen.getByTestId("ptt-key")).toHaveTextContent("`");
    await user.click(screen.getByRole("button", { name: "Remove" }));
    expect(pushToTalkKey.getValue()).toBeNull();
  });

  it("says outside the desktop app that the key works while the window has the focus", async () => {
    const user = userEvent.setup();
    renderSettings(fakeEngine(), false);
    await user.click(screen.getByRole("radio", { name: "Push to talk" }));
    expect(screen.queryByText(/--ptt-down/)).toBeNull();
    expect(
      screen.getByText(/Hold it to talk while this window has the focus/),
    ).toBeInTheDocument();
  });

  it("picks the noise suppression, and says why Strong could not start", async () => {
    const user = userEvent.setup();
    const engine = fakeEngine();
    renderSettings(engine);
    expect(screen.getByRole("radio", { name: /^Standard/ })).toBeChecked();
    await user.click(screen.getByRole("radio", { name: /^Strong/ }));
    expect(noiseSuppressionLevel.getValue()).toBe("strong");
    expect(screen.queryByRole("alert")).toBeNull();
    act(() =>
      engine.denoise.next({
        on: false,
        error: "The microphone runs at 44100 Hz, RNNoise needs 48000 Hz",
      }),
    );
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Strong noise suppression could not start, so the standard one is on instead (The microphone runs at 44100 Hz, RNNoise needs 48000 Hz).",
    );
  });

  it("follows a change made by the app around the call", () => {
    renderSettings(fakeEngine());
    act(() => inputMode.setValue("push-to-talk"));
    expect(screen.getByRole("radio", { name: "Push to talk" })).toBeChecked();
  });

  it("says where the browser cannot process the microphone, and offers no Strong there", () => {
    noiseSuppressionLevel.setValue("strong");
    renderSettings(fakeEngine(false));
    expect(screen.getByTestId("voice-unsupported")).toHaveTextContent(
      /This browser cannot process the microphone/,
    );
    expect(screen.queryByRole("radio", { name: "Push to talk" })).toBeNull();
    expect(screen.queryByRole("radio", { name: /^Strong/ })).toBeNull();
    // What runs instead
    expect(screen.getByRole("radio", { name: /^Standard/ })).toBeChecked();
  });
});
