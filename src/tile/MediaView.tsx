/*
Copyright 2024 New Vector Ltd.

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { type VideoMediaTrack } from "@element-hq/matrixrtc-sdk";
import { animated } from "@react-spring/web";
import {
  type ComponentProps,
  type FC,
  type ReactNode,
  type SyntheticEvent,
  useEffect,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";
import classNames from "classnames";
import { Text, Tooltip } from "@vector-im/compound-web";
import { ErrorSolidIcon } from "@vector-im/compound-design-tokens/assets/web/icons";

import styles from "./MediaView.module.css";
import { Avatar } from "../Avatar";
import { RaisedHandIndicator } from "../reactions/RaisedHandIndicator";
import {
  showConnectionStats as showConnectionStatsSetting,
  showHandRaisedTimer,
  useSetting,
} from "../settings/settings";
import { type ReactionOption } from "../reactions";
import { ReactionIndicator } from "../reactions/ReactionIndicator";
import { RTCConnectionStats } from "../RTCConnectionStats";
import videoPlaceholder from "../graphics/video-placeholder.gif";
import { autoVideoFit } from "../utils/videoFit";
import { type Transport } from "matrix-js-sdk/lib/matrixrtc";
import { type VolumeControls } from "../state/VolumeControls";
import { TileActions, useFullscreen } from "./TileActions";
import { useFocusClick, useIsFocused } from "./TileFocus";
import { useMergedRefs } from "../useMergedRefs";
import { useShareZoom } from "./useShareZoom";
import { formatZoom } from "./shareZoom";

interface Props extends ComponentProps<typeof animated.div> {
  className?: string;
  style?: ComponentProps<typeof animated.div>["style"];
  targetWidth: number;
  targetHeight: number;
  video: VideoMediaTrack | undefined;
  /**
   * How to fit the video content inside the tile. When undefined, MediaView
   * chooses a smart default based on the aspect ratios of the tile and video.
   */
  videoFit?: "cover" | "contain";
  mirror: boolean;
  soundWaves?: boolean;
  userId: string;
  videoEnabled: boolean;
  unencryptedWarning: boolean;
  status?: ReactNode;
  showNameTags: boolean;
  nameTagLeadingIcon?: ReactNode;
  displayName: string;
  mxcAvatarUrl: string | undefined;
  avatarStyle?: "solid" | "translucent";
  background?: "solid" | "transparent";
  focusable: boolean;
  primaryButton?: ReactNode;
  raisedHandTime?: Date;
  currentReaction?: ReactionOption;
  raisedHandOnClick?: () => void;
  /**
   * The key the tile's media is focused by. With it, one click on the tile
   * shows the media large and the next one goes back.
   */
  focusId?: string;
  waitingForMedia?: boolean;
  audioStreamStats?: RTCInboundRtpStreamStats | RTCOutboundRtpStreamStats;
  videoStreamStats?: RTCInboundRtpStreamStats | RTCOutboundRtpStreamStats;
  rtcBackendIdentity?: string;
  /**
   * The member's transport, mainly for debugging purposes.
   */
  transport?: Transport;
  /**
   * Called whenever the aspect ratio of the video content becomes known or
   * otherwise changes.
   */
  setVideoAspectRatio?: (ratio: number) => void;
  /**
   * The volume of what is heard from this tile (a remote member's voice, a
   * remote screen share's audio), for a control in the tile itself.
   */
  volumeControls?: VolumeControls;
  /** Over the middle of the tile: a share's Watch stream, while not watched. */
  streamPrompt?: ReactNode;
  /** In the top corner: who sees a share. */
  viewers?: ReactNode;
  /** A watched share's Stop watching, among the tile's actions. */
  stopWatching?: () => void;
  /**
   * Whether the picture can be zoomed into and moved while the tile is
   * focused or full screen: a share's, not a camera's.
   */
  zoomable?: boolean;
  /** Which of the member's shares this is, for its own pop-out window. */
  share?: number;
}

export const MediaView: FC<Props> = ({
  ref,
  className,
  style,
  targetWidth,
  targetHeight,
  video,
  videoFit,
  mirror,
  soundWaves,
  userId,
  videoEnabled,
  unencryptedWarning,
  showNameTags,
  nameTagLeadingIcon,
  displayName,
  mxcAvatarUrl,
  avatarStyle = "solid",
  background = "solid",
  focusable,
  primaryButton,
  status,
  raisedHandTime,
  currentReaction,
  raisedHandOnClick,
  focusId,
  waitingForMedia,
  audioStreamStats,
  videoStreamStats,
  rtcBackendIdentity,
  transport,
  setVideoAspectRatio: setTheirVideoAspectRatio,
  volumeControls,
  streamPrompt,
  viewers,
  stopWatching,
  zoomable = false,
  share = 1,
  ...props
}) => {
  const tileElement = useRef<HTMLDivElement | null>(null);
  const mergedRef = useMergedRefs(tileElement, ref);
  const [fullscreen, toggleFullscreen] = useFullscreen(tileElement);
  const focusClick = useFocusClick(focusId);
  const shownVideo = video && videoEnabled ? video : undefined;
  const { t } = useTranslation();
  const [handRaiseTimerVisible] = useSetting(showHandRaisedTimer);
  const [showConnectionStats] = useSetting(showConnectionStatsSetting);

  const avatarSize = Math.round(
    Math.min(targetWidth, targetHeight) *
      (soundWaves === undefined ? 0.5 : 0.38),
  );

  const [videoAspectRatio, setOurVideoAspectRatio] = useState<number>(NaN);
  const tileAspectRatio = targetWidth / targetHeight;

  // Propagate video dimensions
  const setVideoAspectRatio = (ratio: number) => {
    setOurVideoAspectRatio(ratio);
    setTheirVideoAspectRatio?.(ratio);
  };
  const videoElement = useRef<HTMLVideoElement | null>(null);
  const videoRef = (el: HTMLVideoElement | null) => {
    videoElement.current = el;
    if (el !== null) setVideoAspectRatio(el.videoWidth / el.videoHeight);
  };
  // A share shown large is read like a page: zoomed into and moved about
  const focused = useIsFocused(focusId);
  const fit = videoFit ?? autoVideoFit(videoAspectRatio, tileAspectRatio);
  const zoom = useShareZoom(tileElement, videoElement, {
    enabled: zoomable && shownVideo !== undefined && (focused || fullscreen),
    keys: focused || fullscreen,
    fit,
  });
  const onResize = (ev: SyntheticEvent<HTMLVideoElement>) =>
    setVideoAspectRatio(
      ev.currentTarget.videoWidth / ev.currentTarget.videoHeight,
    );
  // The SDK plays the track on the element and watches its size, so the
  // element has to be handed back before it leaves the DOM
  useEffect(() => {
    const el = videoElement.current;
    if (video === undefined || el === null) return;
    video.attach(el);
    return (): void => video.detach(el);
  }, [video]);

  const warnings = unencryptedWarning && (
    <Tooltip
      label={t("common.unencrypted")}
      placement="bottom"
      isTriggerInteractive={false}
      nonInteractiveTriggerTabIndex={focusable ? undefined : -1}
    >
      <ErrorSolidIcon
        width={20}
        height={20}
        className={styles.errorIcon}
        role="img"
        aria-label={t("common.unencrypted")}
      />
    </Tooltip>
  );

  return (
    <animated.div
      className={classNames(styles.media, className, "intercom-tile", {
        [styles.mirror]: mirror,
      })}
      style={style}
      ref={mergedRef}
      data-fullscreen={fullscreen}
      onDoubleClick={shownVideo ? toggleFullscreen : undefined}
      {...focusClick}
      data-testid="videoTile"
      data-video-enabled={video && videoEnabled}
      data-video-fit={fit}
      data-background={background}
      {...props}
    >
      <div className={styles.bg}>
        {soundWaves !== undefined && (
          <div className={styles.waves} data-visible={soundWaves}>
            <div className={styles.wave} />
            <div className={styles.wave} />
            <div className={styles.wave} />
            <div className={styles.speakingBorder} />
          </div>
        )}
        <Avatar
          id={userId}
          name={displayName}
          size={avatarSize}
          src={mxcAvatarUrl}
          data-style={avatarStyle}
          className={styles.avatar}
          style={{
            // A share's prompt shows the avatar itself, smaller, with its text
            display:
              (video && videoEnabled) || streamPrompt ? "none" : "initial",
          }}
        />
        {video !== undefined && (
          // A live camera has no captions to offer
          // eslint-disable-next-line jsx-a11y/media-has-caption
          <video
            // There's no reason for this to be focusable
            tabIndex={-1}
            disablePictureInPicture
            data-testid="video"
            data-source={video.source}
            // Set the placeholder to a small transparent image. (On Android web
            // views the default poster image is particularly ugly.)
            poster={videoPlaceholder}
            ref={videoRef}
            onResize={onResize}
          />
        )}
      </div>
      <div className={styles.fg}>
        <div className={styles.reactions}>
          <RaisedHandIndicator
            raisedHandTime={raisedHandTime}
            miniature={avatarSize < 96}
            showTimer={handRaiseTimerVisible}
            onClick={raisedHandOnClick}
            tabIndex={focusable ? undefined : -1}
          />
          {currentReaction && (
            <ReactionIndicator
              miniature={avatarSize < 96}
              emoji={currentReaction.emoji}
            />
          )}
        </div>
        {waitingForMedia && (
          <div className={styles.status}>
            {t("video_tile.waiting_for_media")}
            {showConnectionStats ? " " + rtcBackendIdentity : ""}
          </div>
        )}
        {showConnectionStats && (
          <>
            <RTCConnectionStats
              audio={audioStreamStats}
              video={videoStreamStats}
              transport={transport}
              rtcBackendIdentity={rtcBackendIdentity}
            />
          </>
        )}
        {status && <div className={styles.status}>{status}</div>}
        {viewers && <div className={styles.viewers}>{viewers}</div>}
        {streamPrompt}
        {/* TODO: Bring this back once encryption status is less broken */}
        {/*encryptionStatus !== EncryptionStatus.Okay && (
            <div className={styles.status}>
              <Text as="span" size="sm" weight="medium" className={styles.name}>
                {encryptionStatus === EncryptionStatus.Connecting &&
                  t("e2ee_encryption_status.connecting")}
                {encryptionStatus === EncryptionStatus.KeyMissing &&
                  t("e2ee_encryption_status.key_missing")}
                {encryptionStatus === EncryptionStatus.KeyInvalid &&
                  t("e2ee_encryption_status.key_invalid")}
                {encryptionStatus === EncryptionStatus.PasswordInvalid &&
                  t("e2ee_encryption_status.password_invalid")}
              </Text>
            </div>
          )*/}
        {showNameTags && targetWidth >= 100 ? (
          <div className={styles.nameTag}>
            {nameTagLeadingIcon}
            <Text
              as="span"
              size="sm"
              weight="medium"
              className={styles.name}
              data-testid="name_tag"
            >
              {displayName}
            </Text>
            {warnings}
          </div>
        ) : (
          warnings
        )}
        {primaryButton}
        {zoom.scale > 1 && (
          // Its own clicks, not the tile's: a double click here is two clicks
          // eslint-disable-next-line jsx-a11y/no-static-element-interactions
          <div
            className={styles.zoom}
            data-testid="share_zoom"
            onDoubleClick={(e) => e.stopPropagation()}
          >
            <span
              className={styles.zoomLevel}
              aria-label={t("video_tile.zoom_level", {
                zoom: formatZoom(zoom.scale),
              })}
            >
              {formatZoom(zoom.scale)}
            </span>
            <button
              type="button"
              onClick={zoom.reset}
              tabIndex={focusable ? undefined : -1}
              data-testid="share_zoom_reset"
            >
              {t("video_tile.zoom_reset")}
            </button>
          </div>
        )}
      </div>
      <TileActions
        video={shownVideo}
        popoutId={
          share > 1
            ? `${userId}:${video?.source ?? "camera"}:${share}`
            : `${userId}:${video?.source ?? "camera"}`
        }
        displayName={displayName}
        mirror={mirror}
        volume={volumeControls}
        fullscreen={fullscreen}
        toggleFullscreen={toggleFullscreen}
        focusable={focusable}
        stopWatching={stopWatching}
      />
    </animated.div>
  );
};

MediaView.displayName = "MediaView";
