/*
Copyright 2026 Lattice contributors

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import {
  type ChangeEvent,
  type FC,
  type ReactNode,
  useEffect,
  useId,
  useMemo,
  useState,
} from "react";
import {
  Button,
  Heading,
  HelpMessage,
  InlineField,
  Label,
  RadioControl,
  Separator,
  ToggleControl,
} from "@vector-im/compound-web";
import { useTranslation } from "react-i18next";
import classNames from "classnames";
import { type Observable } from "rxjs";

import {
  inputMode as inputModeSetting,
  type InputMode,
  inputSensitivityAuto,
  inputSensitivityDb,
  type NoiseSuppressionLevel,
  noiseSuppressionLevel,
  pushToTalkKey,
  pushToTalkReleaseDelay,
  pushToTalkSounds,
  useSetting,
} from "./settings";
import { Slider } from "../Slider";
import { useBehavior } from "../useBehavior";
import { type Behavior } from "../state/Behavior";
import {
  clampThresholdDb,
  MAX_THRESHOLD_DB,
  MIN_THRESHOLD_DB,
} from "../voice/gate";
import {
  bindingForKey,
  bindingForMouse,
  bindingLabel,
  parseBinding,
  setRecordingBinding,
} from "../voice/keybind";
import { MAX_RELEASE_DELAY_MS } from "../voice/pushToTalk";
import { type MeterReading } from "../voice/voiceProtocol";
import styles from "./VoiceSettings.module.css";

/** Where a level sits on the meter, -100 dB to 0 dB, in percent. */
export function meterPercent(db: number): number {
  const clamped = Math.min(MAX_THRESHOLD_DB, Math.max(MIN_THRESHOLD_DB, db));
  return (
    ((clamped - MIN_THRESHOLD_DB) / (MAX_THRESHOLD_DB - MIN_THRESHOLD_DB)) * 100
  );
}

/** What the settings need of the voice engine: its meter and how RNNoise fares. */
export interface VoiceSettingsEngine {
  /**
   * Whether the browser can process the microphone at all; where it cannot
   * (no MediaStreamTrackProcessor), the microphone is sent as it is captured.
   */
  readonly supported: boolean;
  meter$(deviceId: string | undefined): Observable<MeterReading | null>;
  denoise$: Behavior<{ on: boolean; error?: string }>;
}

interface Props {
  engine: VoiceSettingsEngine;
  /** The microphone chosen, for the level meter outside a call. */
  deviceId?: string;
  /** Whether push to talk can be held from outside the app (the desktop app's command line). */
  globalPushToTalkHint?: boolean;
}

/**
 * How the microphone is sent: voice activity with its sensitivity and a level
 * meter, or push to talk with its key; and how much noise is taken out. The
 * same settings are in the app around the call (Settings → Voice & Video),
 * which writes the same storage: a change in one shows in the other at once.
 */
export const VoiceSettings: FC<Props> = ({
  engine,
  deviceId,
  globalPushToTalkHint,
}) => {
  const { t } = useTranslation();
  const [mode, setMode] = useSetting(inputModeSetting);
  const id = useId();

  if (!engine.supported)
    return (
      <div className={styles.voice}>
        <p className={styles.hint} data-testid="voice-unsupported">
          {t("settings.voice.unsupported")}
        </p>
        <NoiseSuppressionSettings engine={engine} />
      </div>
    );

  return (
    <div className={styles.voice}>
      <Section title={t("settings.voice.input_mode")}>
        {(["voice-activity", "push-to-talk"] as InputMode[]).map((value) => (
          <InlineField
            key={value}
            name={`${id}-mode`}
            control={
              <RadioControl
                checked={mode === value}
                value={value}
                onChange={(e: ChangeEvent<HTMLInputElement>): void =>
                  setMode(e.target.value as InputMode)
                }
              />
            }
          >
            <Label>
              {value === "voice-activity"
                ? t("settings.voice.voice_activity")
                : t("settings.voice.push_to_talk")}
            </Label>
          </InlineField>
        ))}
      </Section>
      {mode === "push-to-talk" ? (
        <PushToTalkSettings globalHint={globalPushToTalkHint} />
      ) : (
        <SensitivitySettings engine={engine} deviceId={deviceId} />
      )}
      <NoiseSuppressionSettings engine={engine} />
    </div>
  );
};

const Section: FC<{ title: string; children: ReactNode }> = ({
  title,
  children,
}) => (
  <div className={styles.section}>
    <Heading
      type="body"
      weight="semibold"
      size="sm"
      as="h4"
      className={styles.title}
    >
      {title}
    </Heading>
    <Separator className={styles.separator} />
    <div className={styles.options}>{children}</div>
  </div>
);

const SensitivitySettings: FC<{
  engine: VoiceSettingsEngine;
  deviceId?: string;
}> = ({ engine, deviceId }) => {
  const { t } = useTranslation();
  const id = useId();
  const [auto, setAuto] = useSetting(inputSensitivityAuto);
  const [stored, setStored] = useSetting(inputSensitivityDb);
  const threshold = clampThresholdDb(Number(stored));
  const [dragged, setDragged] = useState<number | null>(null);
  const meter = useMeter(engine, deviceId);
  const shownThreshold = auto
    ? (meter?.thresholdDb ?? null)
    : (dragged ?? threshold);

  return (
    <Section title={t("settings.voice.input_sensitivity")}>
      <InlineField
        name={`${id}-auto`}
        control={
          <ToggleControl
            checked={auto !== false}
            onChange={(e: ChangeEvent<HTMLInputElement>): void =>
              setAuto(e.target.checked)
            }
          />
        }
      >
        <Label>{t("settings.voice.auto_sensitivity")}</Label>
        <HelpMessage>
          {t("settings.voice.auto_sensitivity_description")}
        </HelpMessage>
      </InlineField>
      <LevelMeter reading={meter} thresholdDb={shownThreshold} />
      {auto === false && (
        <Slider
          className={styles.thresholdSlider}
          label={t("settings.voice.input_sensitivity")}
          value={dragged ?? threshold}
          onValueChange={setDragged}
          onValueCommit={(value): void => {
            setDragged(null);
            setStored(value);
          }}
          min={MIN_THRESHOLD_DB}
          max={MAX_THRESHOLD_DB}
          step={1}
          tooltipFormatter={(value): string =>
            t("settings.voice.decibels", { value })
          }
        />
      )}
      <p className={styles.hint}>
        {auto === false
          ? t("settings.voice.manual_sensitivity_description")
          : t("settings.voice.meter_description")}
      </p>
    </Section>
  );
};

/** The meter's readings while it is shown: of the call's microphone, or of a capture of its own. */
function useMeter(
  engine: VoiceSettingsEngine,
  deviceId: string | undefined,
): MeterReading | null {
  const [reading, setReading] = useState<MeterReading | null>(null);
  useEffect(() => {
    const subscription = engine.meter$(deviceId).subscribe(setReading);
    return (): void => subscription.unsubscribe();
  }, [engine, deviceId]);
  return reading;
}

/**
 * The microphone's level, -100 to 0 dB, green while the voice goes through,
 * and the threshold on it.
 */
export const LevelMeter: FC<{
  reading: MeterReading | null;
  thresholdDb: number | null;
}> = ({ reading, thresholdDb }) => {
  const { t } = useTranslation();
  const level = reading?.levelDb ?? MIN_THRESHOLD_DB;
  return (
    <div
      className={styles.meter}
      role="meter"
      aria-label={t("settings.voice.level")}
      aria-valuemin={MIN_THRESHOLD_DB}
      aria-valuemax={MAX_THRESHOLD_DB}
      aria-valuenow={Math.round(Math.max(MIN_THRESHOLD_DB, level))}
      data-testid="voice-level-meter"
    >
      <div
        className={classNames(styles.level, {
          [styles.open]: reading?.open === true,
        })}
        style={{ width: `${meterPercent(level)}%` }}
      />
      {thresholdDb !== null && (
        <div
          className={styles.threshold}
          style={{ left: `${meterPercent(thresholdDb)}%` }}
          data-testid="voice-threshold"
        />
      )}
    </div>
  );
};

const PushToTalkSettings: FC<{ globalHint?: boolean }> = ({ globalHint }) => {
  const { t } = useTranslation();
  const id = useId();
  const [storedDelay, setDelay] = useSetting(pushToTalkReleaseDelay);
  const delay = Math.min(
    MAX_RELEASE_DELAY_MS,
    Math.max(0, Number(storedDelay) || 0),
  );
  const [draggedDelay, setDraggedDelay] = useState<number | null>(null);
  const [sounds, setSounds] = useSetting(pushToTalkSounds);
  return (
    <>
      <Section title={t("settings.voice.shortcut")}>
        <KeyBindingRecorder />
        <p className={styles.hint}>
          {globalHint
            ? t("settings.voice.shortcut_description_global")
            : t("settings.voice.shortcut_description")}
        </p>
      </Section>
      <Section title={t("settings.voice.release_delay")}>
        <div className={styles.sliderRow}>
          <Slider
            className={styles.delaySlider}
            label={t("settings.voice.release_delay")}
            value={draggedDelay ?? delay}
            onValueChange={setDraggedDelay}
            onValueCommit={(value): void => {
              setDraggedDelay(null);
              setDelay(value);
            }}
            min={0}
            max={MAX_RELEASE_DELAY_MS}
            step={10}
            tooltipFormatter={(value): string =>
              t("settings.voice.milliseconds", { value })
            }
          />
          <span className={styles.value}>
            {t("settings.voice.milliseconds", { value: draggedDelay ?? delay })}
          </span>
        </div>
        <p className={styles.hint}>
          {t("settings.voice.release_delay_description")}
        </p>
        <InlineField
          name={`${id}-sounds`}
          control={
            <ToggleControl
              checked={sounds !== false}
              onChange={(e: ChangeEvent<HTMLInputElement>): void =>
                setSounds(e.target.checked)
              }
            />
          }
        >
          <Label>{t("settings.voice.ptt_sounds")}</Label>
        </InlineField>
      </Section>
    </>
  );
};

/** The keyboard's layout, where the browser tells it, for how a key is shown. */
function useKeyboardLayout(): ReadonlyMap<string, string> | undefined {
  const [layout, setLayout] = useState<ReadonlyMap<string, string>>();
  useEffect(() => {
    const keyboard = (
      navigator as Navigator & {
        keyboard?: {
          getLayoutMap?: () => Promise<ReadonlyMap<string, string>>;
        };
      }
    ).keyboard;
    let over = false;
    keyboard
      ?.getLayoutMap?.()
      .then((map) => {
        if (!over) setLayout(map);
      })
      .catch(() => undefined);
    return (): void => {
      over = true;
    };
  }, []);
  return layout;
}

/**
 * The key push to talk is held with: a click, then the key or mouse button.
 * Escape leaves it as it was.
 */
export const KeyBindingRecorder: FC = () => {
  const { t } = useTranslation();
  const [stored, setBinding] = useSetting(pushToTalkKey);
  const binding = parseBinding(stored);
  const [recording, setRecording] = useState(false);
  const layout = useKeyboardLayout();

  useEffect(() => {
    if (!recording) return;
    setRecordingBinding(true);
    const finish = (value?: string): void => {
      if (value !== undefined) setBinding(value);
      setRecording(false);
    };
    // Ahead of everything else, the dialog's Escape included
    const onKeyDown = (event: KeyboardEvent): void => {
      event.preventDefault();
      event.stopPropagation();
      if (event.code === "Escape") return finish();
      const value = bindingForKey(event);
      if (value !== undefined) finish(value);
    };
    const onMouseDown = (event: MouseEvent): void => {
      const value = bindingForMouse(event);
      if (value === undefined) return;
      event.preventDefault();
      event.stopPropagation();
      finish(value);
    };
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("mousedown", onMouseDown, true);
    return (): void => {
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("mousedown", onMouseDown, true);
      // The key-up of the key just bound is not push to talk either
      setTimeout(() => setRecordingBinding(false), 0);
    };
  }, [recording, setBinding]);

  const label = useMemo(
    () => (binding === null ? null : bindingLabel(binding, layout)),
    [binding, layout],
  );

  return (
    <div className={styles.binding}>
      <Button
        kind="secondary"
        size="md"
        className={classNames(styles.key, { [styles.recording]: recording })}
        onClick={(e): void => {
          e.preventDefault();
          setRecording(!recording);
        }}
        aria-live="polite"
        data-testid="ptt-key"
      >
        {recording
          ? t("settings.voice.press_a_key")
          : (label ?? t("settings.voice.no_shortcut"))}
      </Button>
      {binding !== null && !recording && (
        <Button
          kind="tertiary"
          size="md"
          onClick={(e): void => {
            e.preventDefault();
            setBinding(null);
          }}
        >
          {t("settings.voice.remove_shortcut")}
        </Button>
      )}
    </div>
  );
};

const NoiseSuppressionSettings: FC<{ engine: VoiceSettingsEngine }> = ({
  engine,
}) => {
  const { t } = useTranslation();
  const id = useId();
  const [stored, setLevel] = useSetting(noiseSuppressionLevel);
  // Strong falls back to the standard one where it cannot run
  const level: NoiseSuppressionLevel =
    stored === "off" || (stored === "strong" && engine.supported)
      ? stored
      : "standard";
  const denoise = useBehavior(engine.denoise$);
  const options: [NoiseSuppressionLevel, string, string][] = [
    ["off", t("settings.voice.ns_off"), t("settings.voice.ns_off_description")],
    [
      "standard",
      t("settings.voice.ns_standard"),
      t("settings.voice.ns_standard_description"),
    ],
    // RNNoise runs in the processor, which this browser does not have
    ...(engine.supported
      ? [
          [
            "strong",
            t("settings.voice.ns_strong"),
            t("settings.voice.ns_strong_description"),
          ] as [NoiseSuppressionLevel, string, string],
        ]
      : []),
  ];
  return (
    <Section title={t("settings.voice.noise_suppression")}>
      {options.map(([value, label, description]) => (
        <InlineField
          key={value}
          name={`${id}-ns`}
          control={
            <RadioControl
              checked={level === value}
              value={value}
              onChange={(e: ChangeEvent<HTMLInputElement>): void =>
                setLevel(e.target.value as NoiseSuppressionLevel)
              }
            />
          }
        >
          <Label>{label}</Label>
          <HelpMessage>{description}</HelpMessage>
        </InlineField>
      ))}
      {level === "strong" && denoise.error !== undefined && (
        <p className={styles.error} role="alert">
          {t("settings.voice.ns_strong_failed", { error: denoise.error })}
        </p>
      )}
    </Section>
  );
};
