/*
Copyright 2026 Element Creations Ltd.

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { type ChangeEvent, type FC, type ReactNode, useId } from "react";
import { useTranslation } from "react-i18next";
import { type TFunction } from "i18next";
import { Button } from "@vector-im/compound-web";

import { Modal } from "../Modal";
import {
  type ScreenSharePreset,
  type ScreenShareResolutionMode,
  screenShareAudioMix,
  screenShareAudioSource,
  screenShareCodecChoice,
  screenShareConfigured,
  screenShareCustomBitrate,
  screenShareCustomFramerate,
  screenSharePreset,
  screenShareResolutionMode,
  useSetting,
  type VideoCodec,
} from "../settings/settings";
import {
  DEFAULT_SCREEN_SHARE_CODEC,
  expectedServerShareLimit,
  MAX_CUSTOM_BITRATE_MBPS,
} from "../state/screenShareOptions";
import { serverShareBudget$ } from "../state/egressBudget";
import { useBehavior } from "../useBehavior";
import { Config } from "../config/Config";
import {
  ShareAudioSources,
  useShareApps,
  useShareAudioSupport,
  useShareDevices,
  useShareSinks,
  useWindowAppRow,
} from "./ShareAudioSources";
import { effectiveShareAudioMode } from "../state/shareAudioLive";
import {
  type LiveShareControls,
  liveShare$,
  liveShares$,
  shareSounds$,
} from "../state/liveShare";
import { SHARE_ROTATIONS, type ShareRotation } from "../state/shareRotation";
import {
  availableSourceIds,
  effectiveFramerate,
  FRAMERATE_CHOICES,
  shareAudioSummary,
  shareSourceGroups,
} from "../state/shareDialogModel";
import { shareAudioMix, shareAudioMode } from "../state/shareAudioSink";
import styles from "./ScreenShareDialog.module.css";

interface Props {
  open: boolean;
  onDismiss: () => void;
  /** Starts the share with the choices as they are now. */
  onShare: () => void;
}

const Field: FC<{
  label: string;
  hint?: string;
  /** Whether the hint is something to act on rather than an explanation. */
  warning?: boolean;
  children: (id: string) => ReactNode;
}> = ({ label, hint, warning, children }) => {
  const id = useId();
  return (
    <div className={styles.field}>
      <label htmlFor={id}>{label}</label>
      {children(id)}
      {hint && (
        <p className={styles.hint} data-warning={warning === true}>
          {hint}
        </p>
      )}
    </div>
  );
};

const PRESETS: ScreenSharePreset[] = ["sharp", "motion", "low"];

/**
 * The screen in device pixels: what sharing all of it captures, as near as
 * the dialog can tell before a source is picked.
 */
function screenSize(): { width: number; height: number } {
  const ratio = window.devicePixelRatio || 1;
  return {
    width: Math.round(window.screen.width * ratio),
    height: Math.round(window.screen.height * ratio),
  };
}

/** Mbit/s to one decimal, as the dialog shows a bitrate. */
const mbps = (bitsPerSecond: number): number =>
  Math.round(bitsPerSecond / 100_000) / 10;

/** What the share will be, in one line: for the dialog's foot. */
const Summary: FC = () => {
  const { t } = useTranslation();
  const [preset] = useSetting(screenSharePreset);
  const [resolution] = useSetting(screenShareResolutionMode);
  const [customFramerate] = useSetting(screenShareCustomFramerate);
  const [customBitrate] = useSetting(screenShareCustomBitrate);
  const [codec] = useSetting(screenShareCodecChoice);
  const [choice] = useSetting(screenShareAudioSource);
  const serverBudget = useBehavior(serverShareBudget$);
  const [storedMix] = useSetting(screenShareAudioMix);
  const sinks = useShareSinks();
  const { shareInputs, audioInputs } = useShareDevices();
  const mix = shareAudioMix(choice, storedMix);
  const support = useShareAudioSupport();
  const apps = useShareApps(support);
  const windowApp = useWindowAppRow(false);
  const audio = shareAudioSummary(
    effectiveShareAudioMode(shareAudioMode(choice), support),
    mix,
    availableSourceIds(
      shareSourceGroups({
        sinks,
        apps,
        windowApp,
        shareInputs,
        audioInputs,
        mix,
        unavailableLabel: "",
      }),
    ),
  );
  const presetLabels: Record<ScreenSharePreset, string> = {
    sharp: t("screen_share_options.preset_sharp"),
    motion: t("screen_share_options.preset_motion"),
    low: t("screen_share_options.preset_low"),
  };
  const resolutionLabels: Record<ScreenShareResolutionMode, string> = {
    auto: t("screen_share_options.resolution_auto_short"),
    native: t("screen_share_options.resolution_native_short"),
    "1440p": "1440p",
    "1080p": "1080p",
  };
  const parts = [
    presetLabels[preset],
    preset === "low" ? "720p" : resolutionLabels[resolution],
    t("screen_share_options.summary_fps", {
      fps: effectiveFramerate(preset, customFramerate),
    }),
    audio.kind === "mix"
      ? t("screen_share_options.summary_audio_mix", { count: audio.count })
      : audio.kind === "system"
        ? t("screen_share_options.summary_audio_system")
        : t("screen_share_options.summary_audio_none"),
  ];
  // InterCom: what the server's budget (its well-known) would hold the share
  // to with the viewers there are now
  const serverLimit =
    serverBudget === null
      ? undefined
      : expectedServerShareLimit(
          {
            preset,
            resolution,
            codec,
            audio: choice,
            customBitrate,
            customFramerate,
          },
          serverBudget,
          screenSize(),
        );
  return (
    <p className={styles.summary} data-testid="screenshare_summary">
      {parts.join(" · ")}
      {serverLimit !== undefined && (
        <span
          className={styles.serverLimit}
          data-testid="screenshare_server_limit"
        >
          {t("screen_share_options.server_limit", {
            mbps: mbps(serverLimit),
          })}
        </span>
      )}
    </p>
  );
};

/**
 * The size and frame rate a share is sent at, under its preset: the share
 * dialog's for the next share, Edit stream's for the share that is on.
 */
const QualityPair: FC<{
  preset: ScreenSharePreset;
  resolution: ScreenShareResolutionMode;
  /** 0 for the preset's own. */
  framerate: number;
  onResolution: (resolution: ScreenShareResolutionMode) => void;
  onFramerate: (framerate: number) => void;
}> = ({ preset, resolution, framerate, onResolution, onFramerate }) => {
  const { t } = useTranslation();
  const presetFramerate = effectiveFramerate(preset, 0);
  return (
    <div className={styles.pair}>
      <Field label={t("screen_share_options.resolution")}>
        {(id) => (
          <select
            id={id}
            value={preset === "low" ? "low" : resolution}
            disabled={preset === "low"}
            onChange={(e) =>
              onResolution(e.target.value as ScreenShareResolutionMode)
            }
            data-testid="screenshare_resolution"
          >
            {preset === "low" && <option value="low">720p</option>}
            <option value="auto">
              {t("screen_share_options.resolution_auto")}
            </option>
            <option value="native">
              {t("screen_share_options.resolution_native")}
            </option>
            <option value="1440p">1440p</option>
            <option value="1080p">1080p</option>
          </select>
        )}
      </Field>
      <Field label={t("screen_share_options.framerate")}>
        {(id) => (
          <select
            id={id}
            value={FRAMERATE_CHOICES.includes(framerate) ? framerate : "custom"}
            onChange={(e) => onFramerate(Number(e.target.value))}
            data-testid="screenshare_framerate"
          >
            {FRAMERATE_CHOICES.map((fps) => (
              <option key={fps} value={fps}>
                {fps === 0
                  ? t("screen_share_options.framerate_auto", {
                      fps: presetFramerate,
                    })
                  : t("screen_share_options.summary_fps", { fps })}
              </option>
            ))}
            {!FRAMERATE_CHOICES.includes(framerate) && (
              <option value="custom" disabled>
                {t("screen_share_options.summary_fps", { fps: framerate })}
              </option>
            )}
          </select>
        )}
      </Field>
    </div>
  );
};

/**
 * What a screen share is asked before it starts: what it is of (which decides
 * how it is encoded), how large and how often it is sent, and where its
 * sound comes from. Two columns where there is room for them, one scroll for
 * all of it where there is not. Every choice is kept for the next share,
 * which the share button then starts without asking.
 */
export const ScreenShareDialog: FC<Props> = ({ open, onDismiss, onShare }) => {
  const { t } = useTranslation();
  const [preset, setPreset] = useSetting(screenSharePreset);
  const [resolution, setResolution] = useSetting(screenShareResolutionMode);
  const [codec, setCodec] = useSetting(screenShareCodecChoice);
  const [customBitrate, setCustomBitrate] = useSetting(
    screenShareCustomBitrate,
  );
  const [customFramerate, setCustomFramerate] = useSetting(
    screenShareCustomFramerate,
  );
  // The configuration's budget leaves a custom bitrate alone, and says so;
  // the server's lowers it, which the summary says
  const serverBudget = useBehavior(serverShareBudget$);
  const budget =
    serverBudget === null
      ? (Config.get().media_quality?.server_egress_budget_mbps ?? 0)
      : 0;

  const presets: Record<ScreenSharePreset, { label: string; hint: string }> = {
    sharp: {
      label: t("screen_share_options.preset_sharp"),
      hint: t("screen_share_options.preset_sharp_hint"),
    },
    motion: {
      label: t("screen_share_options.preset_motion"),
      hint: t("screen_share_options.preset_motion_hint"),
    },
    low: {
      label: t("screen_share_options.preset_low"),
      hint: t("screen_share_options.preset_low_hint"),
    },
  };
  const numberOf =
    (set: (value: number) => void, max: number) =>
    (e: ChangeEvent<HTMLInputElement>): void => {
      const value = Number(e.target.value);
      set(Number.isFinite(value) ? Math.max(0, Math.min(max, value)) : 0);
    };
  return (
    <Modal
      title={t("screen_share_options.title")}
      open={open}
      onDismiss={onDismiss}
      className={styles.dialog}
      classNameBody={styles.body}
    >
      <div className={styles.content} data-testid="screenshare_options">
        <div className={styles.columns}>
          <section className={styles.column}>
            <h3>{t("screen_share_options.preset")}</h3>
            <div
              role="radiogroup"
              aria-label={t("screen_share_options.preset")}
              className={styles.presets}
            >
              {PRESETS.map((value) => (
                <button
                  key={value}
                  type="button"
                  role="radio"
                  aria-checked={preset === value}
                  className={styles.preset}
                  onClick={() => setPreset(value)}
                  data-testid={`screenshare_preset_${value}`}
                >
                  <span className={styles.presetLabel}>
                    {presets[value].label}
                  </span>
                  <span className={styles.presetHint}>
                    {presets[value].hint}
                  </span>
                </button>
              ))}
            </div>
            <QualityPair
              preset={preset}
              resolution={resolution}
              framerate={customFramerate}
              onResolution={setResolution}
              onFramerate={setCustomFramerate}
            />
            <details className={styles.advanced}>
              <summary>{t("screen_share_options.advanced")}</summary>
              <Field
                label={t("screen_share_options.codec")}
                hint={t("screen_share_options.codec_hint")}
              >
                {(id) => (
                  <select
                    id={id}
                    value={codec}
                    onChange={(e) =>
                      setCodec(e.target.value as VideoCodec | "auto")
                    }
                  >
                    <option value="auto">
                      {t("screen_share_options.codec_auto", {
                        codec: DEFAULT_SCREEN_SHARE_CODEC.toUpperCase(),
                      })}
                    </option>
                    <option value="vp8">VP8</option>
                    <option value="h264">H.264</option>
                    <option value="vp9">VP9</option>
                    <option value="av1">AV1</option>
                  </select>
                )}
              </Field>
              <Field
                label={t("screen_share_options.custom_bitrate")}
                hint={
                  customBitrate > 0 && budget > 0
                    ? t("screen_share_options.custom_bitrate_warning", {
                        budget,
                      })
                    : t("screen_share_options.custom_hint")
                }
                warning={customBitrate > 0 && budget > 0}
              >
                {(id) => (
                  <input
                    id={id}
                    type="number"
                    min={0}
                    max={MAX_CUSTOM_BITRATE_MBPS}
                    step={1}
                    value={customBitrate}
                    data-warning={customBitrate > 0 && budget > 0}
                    onChange={numberOf(
                      setCustomBitrate,
                      MAX_CUSTOM_BITRATE_MBPS,
                    )}
                  />
                )}
              </Field>
              <Field label={t("screen_share_options.custom_framerate")}>
                {(id) => (
                  <input
                    id={id}
                    type="number"
                    min={0}
                    max={120}
                    step={1}
                    value={customFramerate}
                    onChange={numberOf(setCustomFramerate, 120)}
                  />
                )}
              </Field>
            </details>
          </section>
          <section className={styles.column}>
            <h3>{t("screen_share_options.audio")}</h3>
            <ShareAudioSources live={false} />
          </section>
        </div>
        <div className={styles.footer}>
          <Summary />
          <div className={styles.actions}>
            <Button kind="secondary" size="md" onClick={onDismiss}>
              {t("action.close")}
            </Button>
            <Button
              kind="primary"
              size="md"
              onClick={() => {
                // From now on the share button starts a share like this one
                screenShareConfigured.setValue(true);
                onShare();
              }}
              data-testid="screenshare_start"
            >
              {t("screenshare_button_label")}
            </Button>
          </div>
        </div>
      </div>
    </Modal>
  );
};

/** What the share that is on shows, in a few words; undefined where the host cannot say. */
/** The name of what a share shows (a monitor's, a window's title), where the host knows it. */
export function sharedSourceName(live: LiveShareControls): string | undefined {
  const source = live.source;
  if (source === undefined) return undefined;
  return (
    source.monitor?.name ??
    source.display?.label ??
    (source.name !== "" ? source.name : undefined)
  );
}

function sharedSourceLabel(
  live: LiveShareControls,
  t: TFunction,
): string | undefined {
  const source = live.source;
  if (source === undefined) return undefined;
  const name = sharedSourceName(live);
  if (source.kind === "window")
    return name === undefined
      ? t("screen_share_options.source_window")
      : t("screen_share_options.source_window_named", { name });
  if (source.kind === "screen" || source.monitor !== undefined)
    return name === undefined
      ? t("screen_share_options.source_screen")
      : t("screen_share_options.source_screen_named", { name });
  return undefined;
}

const ROTATION_CHOICES: (ShareRotation | "auto")[] = [
  "auto",
  ...SHARE_ROTATIONS,
];

/**
 * How the share that is on is sent, changed while it runs: the presets, the
 * size and the frame rate, as the share dialog has them. The viewers keep
 * watching; the share dialog keeps its own choices for the next share.
 */
const LiveQualityControl: FC<{ live: LiveShareControls }> = ({ live }) => {
  const { t } = useTranslation();
  const labelId = useId();
  const hintId = useId();
  const quality = live.quality;
  if (quality === undefined) return null;
  const labels: Record<ScreenSharePreset, string> = {
    sharp: t("screen_share_options.preset_sharp"),
    motion: t("screen_share_options.preset_motion"),
    low: t("screen_share_options.preset_low"),
  };
  const hints: Record<ScreenSharePreset, string> = {
    sharp: t("screen_share_options.preset_sharp_hint"),
    motion: t("screen_share_options.preset_motion_hint"),
    low: t("screen_share_options.preset_low_hint"),
  };
  const failed = live.error === "quality";
  const note = failed
    ? t("screen_share_options.quality_failed")
    : live.qualityLimit !== undefined
      ? t("screen_share_options.quality_limited", { fps: live.qualityLimit })
      : t("screen_share_options.quality_live_hint");
  return (
    <section
      className={styles.section}
      data-testid="share_quality"
      aria-busy={live.qualityBusy}
    >
      <h3 id={labelId}>{t("screen_share_options.quality")}</h3>
      <div
        className={styles.segments}
        role="radiogroup"
        aria-labelledby={labelId}
        aria-describedby={hintId}
      >
        {PRESETS.map((value) => (
          <button
            key={value}
            type="button"
            role="radio"
            aria-checked={quality.preset === value}
            onClick={() => live.setQuality({ preset: value })}
            data-testid={`share_quality_${value}`}
          >
            {labels[value]}
          </button>
        ))}
      </div>
      <p className={styles.hint}>{hints[quality.preset]}</p>
      <QualityPair
        preset={quality.preset}
        resolution={quality.resolution}
        framerate={quality.framerate}
        onResolution={(resolution) => live.setQuality({ resolution })}
        onFramerate={(framerate) => live.setQuality({ framerate })}
      />
      <p
        id={hintId}
        className={styles.hint}
        data-warning={failed}
        data-testid="share_quality_note"
      >
        {note}
      </p>
    </section>
  );
};

/** The turn of a shared screen whose picture reaches the others sideways. */
const RotationControl: FC<{ live: LiveShareControls }> = ({ live }) => {
  const { t } = useTranslation();
  const labelId = useId();
  const hintId = useId();
  const selected = live.chosen ? live.rotation : "auto";
  const detected = live.detected;
  const hint =
    live.error === "rotate"
      ? t("screen_share_options.rotate_failed")
      : live.chosen
        ? t("screen_share_options.rotate_chosen_hint")
        : detected !== undefined && detected.rotation !== 0
          ? t("screen_share_options.rotate_detected_hint", {
              degrees: detected.rotation,
            })
          : detected !== undefined
            ? t("screen_share_options.rotate_upright_hint")
            : t("screen_share_options.rotate_unknown_hint");
  return (
    <div className={styles.field}>
      <span id={labelId} className={styles.fieldLabel}>
        {t("screen_share_options.rotate")}
      </span>
      <div
        className={styles.segments}
        role="radiogroup"
        aria-labelledby={labelId}
        aria-describedby={hintId}
        data-testid="share_rotation"
      >
        {ROTATION_CHOICES.map((value) => (
          <button
            key={value}
            type="button"
            role="radio"
            aria-checked={selected === value}
            onClick={() => live.setRotation(value)}
            data-testid={`share_rotation_${value}`}
          >
            {value === "auto"
              ? t("screen_share_options.rotate_auto", {
                  degrees: detected?.rotation ?? 0,
                })
              : t("screen_share_options.rotate_degrees", { degrees: value })}
          </button>
        ))}
      </div>
      <p
        id={hintId}
        className={styles.hint}
        data-warning={live.error === "rotate"}
      >
        {hint}
      </p>
    </div>
  );
};

/**
 * A share that is on, to change while it runs: another window or screen
 * in its place (the viewers keep watching), a screen's turn, its quality
 * and its audio.
 * The first share's audio is the share settings'; a further one's is the
 * system's or none.
 */
export const EditStreamDialog: FC<
  Pick<Props, "open" | "onDismiss"> & {
    /** Which of our shares, by number; the first where not given. */
    share?: number;
    /** Whether several shares are on, so that the title names this one. */
    numbered?: boolean;
  }
> = ({ open, onDismiss, share = 1, numbered = false }) => {
  const { t } = useTranslation();
  const lives = useBehavior(liveShares$);
  const first = useBehavior(liveShare$);
  const live = share === 1 ? (lives.get(1) ?? first) : lives.get(share);
  const sourceLabel = live ? sharedSourceLabel(live, t) : undefined;
  return (
    <Modal
      title={
        numbered
          ? t("screen_share_options.edit_share", { number: share })
          : t("screen_share_options.edit_title")
      }
      open={open}
      onDismiss={onDismiss}
      className={styles.audioDialog}
      classNameBody={styles.body}
    >
      <div
        className={styles.content}
        data-testid="share_audio_live"
        data-share={share}
      >
        <div className={styles.single}>
          <div className={styles.column}>
            {live && (
              <section className={styles.section} data-testid="share_source">
                <h3>{t("screen_share_options.source")}</h3>
                <div className={styles.sourceRow}>
                  <span className={styles.sourceName}>
                    {sourceLabel ?? t("screen_share_options.source_unknown")}
                  </span>
                  <Button
                    kind="secondary"
                    size="md"
                    disabled={live.changing}
                    onClick={live.changeSource}
                    data-testid="share_change_source"
                  >
                    {live.changing
                      ? t("screen_share_options.change_source_busy")
                      : t("screen_share_options.change_source")}
                  </Button>
                </div>
                <p
                  className={styles.hint}
                  data-warning={live.error === "change"}
                >
                  {live.error === "change"
                    ? t("screen_share_options.change_source_failed")
                    : t("screen_share_options.change_source_hint")}
                </p>
                {live.canRotate && <RotationControl live={live} />}
              </section>
            )}
            {live && <LiveQualityControl live={live} />}
            <section className={styles.section}>
              <h3>{t("screen_share_options.audio")}</h3>
              {share === 1 ? (
                <ShareAudioSources live={true} />
              ) : (
                <FurtherShareSoundControl share={share} />
              )}
            </section>
          </div>
        </div>
        <div className={styles.footer}>
          <span />
          <div className={styles.actions}>
            <Button kind="primary" size="md" onClick={onDismiss}>
              {t("action.close")}
            </Button>
          </div>
        </div>
      </div>
    </Modal>
  );
};

/**
 * A further share's sound: the system's or none. The sources mixed are the
 * first share's alone, and the system's sound is sent by one share at most.
 */
const FurtherShareSoundControl: FC<{ share: number }> = ({ share }) => {
  const { t } = useTranslation();
  const hintId = useId();
  const sound = useBehavior(shareSounds$).get(share);
  if (sound === undefined) return null;
  const hint = sound.failed
    ? t("screen_share_options.share_sound_failed")
    : sound.on
      ? t("screen_share_options.share_sound_on_hint")
      : sound.available === "taken"
        ? t("screen_share_options.share_sound_taken")
        : sound.available === "unsupported"
          ? t("screen_share_options.share_sound_unsupported")
          : t("screen_share_options.share_sound_hint");
  return (
    <div data-testid="share_sound">
      <label className={styles.checkRow}>
        <input
          type="checkbox"
          checked={sound.on}
          disabled={sound.busy || (!sound.on && sound.available !== "yes")}
          aria-describedby={hintId}
          onChange={(e) => sound.set(e.target.checked)}
          data-testid="share_sound_toggle"
        />
        {t("screen_share_options.share_sound")}
      </label>
      <p id={hintId} className={styles.hint} data-warning={sound.failed}>
        {hint}
      </p>
    </div>
  );
};
