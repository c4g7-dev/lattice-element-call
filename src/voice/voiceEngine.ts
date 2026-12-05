/*
Copyright 2026 Lattice contributors

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import {
  BehaviorSubject,
  combineLatest,
  distinctUntilChanged,
  map,
  Observable,
  skip,
} from "rxjs";
import { type Logger, logger as rootLogger } from "matrix-js-sdk/lib/logger";

import { type Behavior } from "../state/Behavior";
import {
  autoGainControlSetting,
  echoCancellationSetting,
  inputMode,
  inputSensitivityAuto,
  inputSensitivityDb,
  noiseSuppressionLevel,
  pushToTalkReleaseDelay,
  pushToTalkSounds,
} from "../settings/settings";
import { clampThresholdDb, type GateParams, type InputMode } from "./gate";
import { PushToTalk, pushToTalkTransmits } from "./pushToTalk";
import { type MeterReading } from "./voiceProtocol";
import { VoiceProcessor, voiceProcessingSupported } from "./VoiceProcessor";
import { playPushToTalkSound } from "./pushToTalkSounds";

/** Made when first logged to, after the rageshake logger is set up. */
const logger = (): Logger => rootLogger.getChild("[VoiceEngine]");

/** What the settings say, read defensively: the app around the call writes them too. */
export function readInputMode(): InputMode {
  return inputMode.getValue() === "push-to-talk"
    ? "push-to-talk"
    : "voice-activity";
}

/**
 * Whether the browser's own noise suppression is to run on the capture: for
 * Standard, and for Strong where RNNoise cannot (no processor in this
 * browser, or it failed to start, e.g. at another rate than 48 kHz). Never
 * both: the browser's ahead of RNNoise would only take more of the voice.
 */
export function browserNoiseSuppression(
  level: unknown,
  processing: boolean,
  denoiseError: string | undefined,
): boolean {
  if (level === "off") return false;
  if (level !== "strong") return true;
  return !processing || denoiseError !== undefined;
}

export function readStrong(): boolean {
  return noiseSuppressionLevel.getValue() === "strong";
}

/**
 * The voice settings at work: the microphone's processor in the call, push to
 * talk, and the level meter of the settings. One for the app, as there is one
 * microphone.
 */
export class VoiceEngine {
  public readonly pushToTalk = new PushToTalk({
    releaseDelayMs: () => Number(pushToTalkReleaseDelay.getValue()),
  });

  /** Whether the microphone is on and the user is not deafened. */
  private readonly allowedSubject$ = new BehaviorSubject(true);
  private readonly meterSubject$ = new BehaviorSubject<MeterReading | null>(
    null,
  );
  private readonly denoiseSubject$ = new BehaviorSubject<{
    on: boolean;
    error?: string;
  }>({ on: false });
  /** Whether RNNoise runs in the call, and why not where it was asked for and does not. */
  public readonly denoise$: Behavior<{ on: boolean; error?: string }> =
    this.denoiseSubject$;

  private readonly processors = new Set<VoiceProcessor>();
  private meterWatchers = 0;

  /**
   * The call's processor, or none where the browser cannot run one: then the
   * microphone is sent as it is captured.
   */
  public readonly processor: VoiceProcessor | undefined;

  /** Whether the browser can process the microphone (see {@link voiceProcessingSupported}). */
  public get supported(): boolean {
    return this.processor !== undefined;
  }

  /** Whether the microphone is heard now, as push to talk has it. */
  public readonly pushToTalkTransmits$: Behavior<boolean>;

  public constructor(
    private readonly playSound: (on: boolean) => void = playPushToTalkSound,
    supported: boolean = voiceProcessingSupported(),
  ) {
    this.processor = supported ? this.createProcessor(true) : undefined;

    const transmits$ = new BehaviorSubject(false);
    combineLatest([this.pushToTalk.transmitting$, this.allowedSubject$])
      .pipe(
        map(([transmitting, allowed]) =>
          pushToTalkTransmits({
            transmitting,
            microphoneOn: allowed,
            deafened: false,
          }),
        ),
        distinctUntilChanged(),
      )
      .subscribe(transmits$);
    this.pushToTalkTransmits$ = transmits$;

    combineLatest([
      inputMode.value$,
      inputSensitivityAuto.value$,
      inputSensitivityDb.value$,
      transmits$,
    ]).subscribe(() => this.pushGate());

    // Another mode lets go of the key
    inputMode.value$
      .pipe(distinctUntilChanged(), skip(1))
      .subscribe(() => this.pushToTalk.reset());

    // The sounds: when the microphone really opens and closes with the key
    // (none where the browser cannot process the microphone: the key does nothing there)
    transmits$.pipe(distinctUntilChanged(), skip(1)).subscribe((on) => {
      if (
        this.processor !== undefined &&
        readInputMode() === "push-to-talk" &&
        pushToTalkSounds.getValue() !== false
      )
        this.playSound(on);
    });

    noiseSuppressionLevel.value$
      .pipe(
        map(() => readStrong()),
        distinctUntilChanged(),
      )
      .subscribe((strong) => {
        // Anything said of an earlier attempt no longer holds
        this.denoiseSubject$.next({ on: false });
        for (const processor of this.processors) processor.setStrong(strong);
      });
  }

  /** How the gate is set now. */
  public gateParams(): GateParams {
    return {
      mode: readInputMode(),
      autoThreshold: inputSensitivityAuto.getValue() !== false,
      thresholdDb: clampThresholdDb(Number(inputSensitivityDb.getValue())),
      transmitting: this.pushToTalkTransmits$.value,
    };
  }

  /**
   * Tells push to talk whether the microphone is on and the user not
   * deafened: pressing the key while muted sends nothing, and plays nothing.
   */
  public setMicrophoneAllowed(allowed: boolean): void {
    if (this.allowedSubject$.value !== allowed)
      this.allowedSubject$.next(allowed);
  }

  /**
   * The level meter of the microphone the call sends where a call runs, or of
   * a capture of its own of the device (`deviceId`) otherwise: the settings
   * can be tried out before a call. Null while there is nothing to show.
   */
  public meter$(deviceId: string | undefined): Observable<MeterReading | null> {
    return new Observable<MeterReading | null>((subscriber) => {
      if (this.processor?.running) {
        this.meterWatchers++;
        if (this.meterWatchers === 1) this.processor.setMeter(true);
        const subscription = this.meterSubject$.subscribe(subscriber);
        return (): void => {
          subscription.unsubscribe();
          this.meterWatchers--;
          if (this.meterWatchers === 0) {
            this.processor?.setMeter(false);
            this.meterSubject$.next(null);
          }
        };
      }
      if (!voiceProcessingSupported()) {
        subscriber.next(null);
        return;
      }
      // A capture of its own, processed as the call would be
      let stopped = false;
      let stream: MediaStream | undefined;
      const preview = this.createProcessor(false, (reading) =>
        subscriber.next(reading),
      );
      subscriber.next(null);
      navigator.mediaDevices
        .getUserMedia({
          audio: {
            ...(deviceId !== undefined && { deviceId: { exact: deviceId } }),
            echoCancellation: echoCancellationSetting.getValue(),
            noiseSuppression: browserNoiseSuppression(
              noiseSuppressionLevel.getValue(),
              true,
              this.denoiseSubject$.value.error,
            ),
            autoGainControl: autoGainControlSetting.getValue(),
          },
        })
        .then(async (captured) => {
          stream = captured;
          if (stopped) return;
          await preview.init(captured.getAudioTracks()[0]);
        })
        .catch((e: unknown) => {
          logger().warn("The microphone could not be opened for the meter", e);
          if (!stopped) subscriber.next(null);
        })
        .finally(() => {
          if (stopped) stream?.getTracks().forEach((track) => track.stop());
        });
      return (): void => {
        stopped = true;
        stream?.getTracks().forEach((track) => track.stop());
        this.processors.delete(preview);
        void preview.destroy();
      };
    });
  }

  private createProcessor(
    inCall: boolean,
    onMeter?: (reading: MeterReading) => void,
  ): VoiceProcessor {
    const processor = new VoiceProcessor({
      gate: () => this.gateParams(),
      strong: readStrong,
      meter: () => (inCall ? this.meterWatchers > 0 : true),
      onMeter: onMeter ?? ((reading): void => this.meterSubject$.next(reading)),
      onDenoise: inCall
        ? (state): void => this.denoiseSubject$.next(state)
        : undefined,
    });
    this.processors.add(processor);
    return processor;
  }

  private pushGate(): void {
    const params = this.gateParams();
    for (const processor of this.processors) processor.setGate(params);
  }
}

let engine: VoiceEngine | undefined;

/** The app's voice engine, made when first asked for. */
export function getVoiceEngine(): VoiceEngine {
  engine ??= new VoiceEngine();
  return engine;
}
