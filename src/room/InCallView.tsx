/*
Copyright 2022-2024 New Vector Ltd.

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { type MatrixClient, type Room as MatrixRoom } from "matrix-js-sdk";
import {
  type FC,
  type PointerEvent as ReactPointerEvent,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type JSX,
  type ReactNode,
} from "react";
import { combineLatest, map, type Observable } from "rxjs";
import useMeasure from "react-use-measure";
import { type MatrixRTCSession } from "matrix-js-sdk/lib/matrixrtc";
import classNames from "classnames";
import { logger as rootLogger } from "matrix-js-sdk/lib/logger";
import { useTranslation } from "react-i18next";

import { Header, LeftNav, RightNav, RoomHeaderInfo } from "../Header";
import { HeaderStyle, useUrlParams } from "../UrlParams";
import { useCallViewKeyboardShortcuts } from "../useCallViewKeyboardShortcuts";
import {
  type CallAction,
  createCallActions,
  deafened$,
  isCallAction,
  parseHostVoiceState,
} from "../state/callActions";
import { type HostCallState, hostCallState$ } from "../state/hostCallState";
import {
  ALONE_TIMEOUT_LEFT_REASON,
  parseAloneTimeout,
} from "../state/aloneTimer";
import { useAloneTimer } from "./useAloneTimer";
import { AloneBanner } from "./AloneBanner";
import { deviceAvailability$ } from "../state/deviceAvailability";
import { egressBudget } from "../state/egressBudget";
import { diag } from "../diagnostics/diag";
import { useHostConnStats } from "../diagnostics/useHostConnStats";
import { useShareControls } from "../components/useShareControls";
import { missingSourceName, shareNotice$ } from "../state/quickShare";
import { VolumeOffSolidIcon } from "@vector-im/compound-design-tokens/assets/web/icons";
import { useHostBridge } from "../HostBridge.ts";
import { useRootElement } from "../RootElementContext";
import { observeElementSize$ } from "../utils/elementSize";
import {
  callViewRootTop,
  holdWhileOverlay$,
  hostOverlayOf,
  useCallViewMeasure,
} from "../useHostOverlay";
import styles from "./InCallView.module.css";
import { GridTile } from "../tile/GridTile";
import { type TileFocus, TileFocusContext } from "../tile/TileFocus";
import { SettingsModal, defaultSettingsTab } from "../settings/SettingsModal";
import { useRageshakeRequestModal } from "../settings/submit-rageshake";
import { RageshakeRequestModal } from "./RageshakeRequestModal";
import { useWakeLock } from "../useWakeLock";
import { useMergedRefs } from "../useMergedRefs";
import { type MuteStates } from "../state/MuteStates";
import { type MatrixInfo } from "./VideoPreview";
import { InviteButton } from "../button/InviteButton";
import {
  type CallViewModel,
  callViewModelOptionsFromParams,
  type CaptureSettings,
  createCallViewModel$,
  initialPublishRequests,
} from "../state/CallViewModel/CallViewModel.ts";
import { Grid, type TileProps } from "../grid/Grid";
import { SpotlightTile } from "../tile/SpotlightTile";
import {
  type EncryptionSystem,
  type LocalMedia,
  type MatrixRTCMode,
} from "@element-hq/matrixrtc-sdk";
import { E2eeType } from "../e2ee/e2eeType";
import { makeGridLayout } from "../grid/GridLayout";
import { type CallLayoutOutputs } from "../grid/CallLayout";
import { makeOneOnOneDesktopLayout } from "../grid/OneOnOneDesktopLayout";
import { makeOneOnOneMobileLayout } from "../grid/OneOnOneMobileLayout";
import { makeEqualGridLayout } from "../grid/EqualGridLayout";
import { makeSpotlightExpandedLayout } from "../grid/SpotlightExpandedLayout";
import { makeSpotlightLandscapeLayout } from "../grid/SpotlightLandscapeLayout";
import {
  arrangeSpotlightLandscape,
  type ControlsClearance,
  noClearance,
} from "../grid/spotlightLandscapeArrangement";
import { makeSpotlightPortraitLayout } from "../grid/SpotlightPortraitLayout";
import {
  GridTileViewModel,
  ShareTileViewModel,
  type TileViewModel,
} from "../state/TileViewModel";
import {
  ReactionsSenderProvider,
  useReactionsSender,
} from "../reactions/useReactionsSender";
import { ReactionsAudioRenderer } from "./ReactionAudioRenderer";
import { ReactionsOverlay } from "./ReactionsOverlay";
import { DiagnosticsOverlay } from "../diagnostics/DiagnosticsOverlay";
import { CallEventAudioRenderer } from "./CallEventAudioRenderer";
import {
  type AudioCaptureSettings,
  createRTCSlot,
  type RTCParticipationOptions,
  type RTCSlotOptions,
  constant,
} from "@element-hq/matrixrtc-sdk";
import {
  advancedCamera,
  advancedScreenShare,
  autoGainControlSetting,
  cameraBitrate,
  cameraCodec,
  cameraFramerate,
  cameraResolution,
  customTransport,
  echoCancellationSetting,
  inputMode as inputModeSetting,
  matrixRTCMode as matrixRTCModeSetting,
  noiseSuppressionLevel,
  useSetting,
  parseResolution,
  screenShareBitrate,
  screenShareCodec,
  screenShareFramerate,
  screenShareResolution,
} from "../settings/settings";
import { Config } from "../config/Config";
import { closeAllPopouts } from "../tile/popout";
import { createSentCallNotification$ } from "../state/CallViewModel/CallNotificationLifecycle.ts";
import { ReactionsReader } from "../reactions/ReactionsReader";
import { MemberAudioRenderer } from "../tracks/MemberAudioRenderer.tsx";
import { muteAllAudio$ } from "../state/MuteAllAudioModel.ts";
import { useMediaDevices } from "../MediaDevicesContext.ts";
import { EarpieceOverlay } from "./EarpieceOverlay.tsx";
import {
  useAppBarHidden,
  useAppBarSecondaryButton,
  useAppBarSubtitle,
} from "../AppBar.tsx";
import { useBehavior } from "../useBehavior.ts";
import { useValueBehavior } from "../useValueBehavior.ts";
import { browserNoiseSuppression, getVoiceEngine } from "../voice/voiceEngine";
import { usePushToTalkKeys } from "../voice/usePushToTalkKeys";
import { setPushToTalkSoundOutput } from "../voice/pushToTalkSounds";
import { Toast } from "../Toast.tsx";
import overlayStyles from "../Overlay.module.css";
import { useBackgroundEffectsState$ } from "../tracks/BackgroundEffectsContext";
import { type Layout } from "../state/layout-types.ts";
import { ObservableScope } from "../state/ObservableScope.ts";
import { CallFooter, type FooterSnapshot } from "../components/CallFooter.tsx";
import { SettingsIconButton } from "../button/Button.tsx";
import { createCallFooterViewModel } from "../components/CallFooterViewModel.tsx";
import { createDeveloperSettingsTabViewModel } from "../settings/DeveloperSettingsTabViewModel.ts";
import { type DeveloperSettingsSnapshot } from "../settings/DeveloperSettingsTab.tsx";
import { type ViewModel } from "../state/ViewModel.ts";
import { RingingStatus } from "../tile/RingingStatus.tsx";
import { RingingAudioRenderer } from "./RingingAudioRenderer.tsx";

declare module "react" {
  interface CSSProperties {
    "--call-view-safe-area-inset-top"?: string;
    "--call-view-safe-area-inset-bottom"?: string;
    "--call-view-controls-inset-inline"?: string;
  }
}

export interface ActiveCallProps extends Omit<
  InCallViewProps,
  "vm" | "footerVm" | "developerSettingsVm"
> {
  e2eeSystem: EncryptionSystem;
  /** The tracks the lobby opened, for the join to publish. */
  media: LocalMedia;
  // TODO refactor those reasons into an enum
  onLeft: (
    reason: "user" | "timeout" | "decline" | "allOthersLeft" | "error",
  ) => void;
}

export const ActiveCall: FC<ActiveCallProps> = (props) => {
  const [vm, setVm] = useState<CallViewModel | null>(null);
  const [footerVm, setFooterVm] = useState<ViewModel<FooterSnapshot> | null>(
    null,
  );
  const [developerSettingsVm, setDeveloperSettingsVm] =
    useState<ViewModel<DeveloperSettingsSnapshot> | null>(null);

  const urlParams = useUrlParams();
  const hostBridge = useHostBridge();
  const mediaDevices = useMediaDevices();
  const backgroundEffectsState$ = useBackgroundEffectsState$();
  // The element we have to draw the call in: the page, or the container a host
  // gave us. Its size, not the window's, decides how the call is laid out.
  const rootElement = useRootElement();
  useEffect(() => {
    rootLogger.info("START CALL VIEW SCOPE");
    const scope = new ObservableScope();
    const reactionsReader = new ReactionsReader(scope, props.rtcSession);
    const { autoLeaveWhenOthersLeft, waitForCallPickup, sendNotificationType } =
      urlParams;

    const capture = captureSettings();
    const slot = createRTCSlot(
      scope,
      props.client,
      props.matrixRoom,
      rtcSlotOptions(props.e2eeSystem),
    );
    const rtcParticipation = slot.join({
      ...rtcParticipationOptions(urlParams),
      // Without a lobby nothing was captured and the join captures itself
      publish:
        props.media.requests.length > 0
          ? props.media
          : initialPublishRequests(
              props.muteStates,
              mediaDevices,
              capture,
              backgroundEffectsState$.value,
            ),
    });

    const vm = createCallViewModel$(
      scope,
      {
        rtcParticipation,
        matrixRoom: props.matrixRoom,
        mediaDevices,
        muteStates: props.muteStates,
        encryptionSystem: props.e2eeSystem,
        // Held while a dialog of the call has the host's whole window: the
        // call keeps its size then, and its layout with it
        viewSize$: scope.behavior(
          holdWhileOverlay$(
            hostOverlayOf(hostBridge),
            observeElementSize$(rootElement),
          ),
        ),
        handsRaisedSubject$: reactionsReader.raisedHands$,
        reactionsSubject$: reactionsReader.reactions$,
      },
      {
        ...callViewModelOptionsFromParams(urlParams),
        capture,
        // InterCom: the server's budget where the host handed one over (from
        // the homeserver's well-known), otherwise the configuration's
        egressBudget: egressBudget(
          urlParams.intercomEgressBudgetMbps,
          Config.get().media_quality?.server_egress_budget_mbps,
        ),
        cameraBitrate:
          capture.camera?.maxBitrate ??
          Config.get().media_quality.video.max_bitrate,
        backgroundEffectsState$,
        audioCapture$: scope.behavior(audioCapture$()),
        hostBridge,
        // InterCom: where the host gave a time to stay alone for, the call
        // is not left the moment the others go: a countdown (see
        // useAloneTimer below) leaves it, or nothing does
        autoLeaveWhenOthersLeft:
          urlParams.intercomAloneTimeout === undefined
            ? autoLeaveWhenOthersLeft
            : false,
        waitForCallPickup: waitForCallPickup && sendNotificationType === "ring",
        sentCallNotification$: createSentCallNotification$(
          scope,
          props.rtcSession,
        ),
      },
    );
    setVm(vm);

    vm.leave$.pipe(scope.bind()).subscribe(props.onLeft);

    return (): void => {
      // No window of ours outlives the call it showed
      closeAllPopouts();
      scope.end();
    };
  }, [
    props.rtcSession,
    props.matrixRoom,
    props.muteStates,
    props.e2eeSystem,
    props.onLeft,
    urlParams,
    hostBridge,
    mediaDevices,
    backgroundEffectsState$,
    props.client,
    props.media,
    rootElement,
  ]);

  useEffect(() => {
    if (vm === null) return;

    const scope = new ObservableScope();
    const footerVm = createCallFooterViewModel(
      scope,
      vm,
      props.muteStates,
      mediaDevices,
      backgroundEffectsState$,
      `${props.client.getUserId()}:${props.client.getDeviceId()}`,
      { showControls: urlParams.showControls, header: urlParams.header },
    );
    setFooterVm(footerVm);
    setDeveloperSettingsVm(createDeveloperSettingsTabViewModel(scope, vm));

    return (): void => {
      scope.end();
    };
  }, [
    props.rtcSession,
    props.matrixRoom,
    props.muteStates,
    props.e2eeSystem,
    props.onLeft,
    urlParams,
    mediaDevices,
    backgroundEffectsState$,
    props.client,
    vm,
  ]);

  if (vm === null) return null;
  if (footerVm === null) return null;
  if (developerSettingsVm === null) return null;

  return (
    <ReactionsSenderProvider vm={vm} rtcSession={props.rtcSession}>
      <InCallView
        {...props}
        vm={vm}
        footerVm={footerVm}
        developerSettingsVm={developerSettingsVm}
      />
    </ReactionsSenderProvider>
  );
};

export interface InCallViewProps {
  client: MatrixClient;
  vm: CallViewModel;
  footerVm: ViewModel<FooterSnapshot>;
  developerSettingsVm: ViewModel<DeveloperSettingsSnapshot>;
  matrixInfo: MatrixInfo;
  rtcSession: MatrixRTCSession;
  matrixRoom: MatrixRoom;
  muteStates: MuteStates;
  onShareClick: (() => void) | null;
}

export const InCallView: FC<InCallViewProps> = ({
  client,
  vm,
  footerVm,
  developerSettingsVm,
  matrixInfo,
  matrixRoom,
  muteStates,
  onShareClick,
}) => {
  const logger = rootLogger.getChild("[InCallView]");
  const { t } = useTranslation();
  const hostBridge = useHostBridge();
  const { sendReaction, toggleRaisedHand } = useReactionsSender();

  useWakeLock();

  const containerRef1 = useRef<HTMLDivElement | null>(null);
  // Measured from the call view's corner, which is not the frame's while a
  // dialog has the host's whole window and the view is held in its place
  const [containerRef2, bounds] = useCallViewMeasure();
  // Merge the refs so they can attach to the same element
  const containerRef = useMergedRefs(containerRef1, containerRef2);

  // The fixed grid is positioned against Element Call's root, so offsets
  // handed to it have to be measured from there rather than from the
  // viewport. Standalone the two are the same, the root being the page; for a
  // component the root sits wherever the host put it, and measuring from the
  // viewport would push the grid down by that much again. Taken at the same
  // moment as `bounds`, so that the two agree however the host has scrolled.
  const rootElement = useRootElement();
  const rootTop = useMemo(
    () => callViewRootTop(rootElement),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [rootElement, bounds],
  );
  const topWithinRoot = bounds.top - rootTop;

  const {
    showControls,
    header: headerStyle,
    intercomAloneTimeout,
  } = useUrlParams();

  const muteAllAudioSetting = useBehavior(muteAllAudio$);
  // Deafened is every incoming sound of the call off, whatever the setting
  const deafened = useBehavior(deafened$);
  const muteAllAudio = muteAllAudioSetting || deafened;
  const toggleAudio = useBehavior(muteStates.audio.toggle$);
  const toggleVideo = useBehavior(muteStates.video.toggle$);
  const setAudioEnabled = useBehavior(muteStates.audio.setEnabled$);

  // Push to talk: the key in the call, and the microphone's switch and
  // deafening, which it never overrides
  const voiceEngine = getVoiceEngine();
  const [voiceInputMode] = useSetting(inputModeSetting);
  usePushToTalkKeys(voiceEngine);
  const microphoneOn = useBehavior(muteStates.audio.enabled$);
  useEffect(
    () => voiceEngine.setMicrophoneAllowed(microphoneOn && !deafened),
    [voiceEngine, microphoneOn, deafened],
  );
  useEffect(() => (): void => voiceEngine.pushToTalk.reset(), [voiceEngine]);

  // Mute, deafen and camera, from the keyboard and from the host (whose
  // shortcuts also work while its window does not have the focus)
  const sharingScreenNow = useBehavior(vm.sharingScreen$);
  const canShowShareDialog = useBehavior(vm.showModals$);
  const shareControls = useShareControls(
    vm.toggleScreenSharing,
    sharingScreenNow,
    canShowShareDialog,
  );
  // InterCom: left alone in a private call, the user stays for a while
  // (the host's setting), and is told so here and by the host. The host is
  // told why right before the call leaves by itself.
  const lastHostState = useRef<HostCallState | null>(null);
  const othersCount$ = useMemo(
    () => vm.soundRoster$.pipe(map((roster) => roster.others.length)),
    [vm],
  );
  const onAloneExpired = useCallback(() => {
    if (lastHostState.current !== null) {
      const state = { ...lastHostState.current };
      delete state.alone;
      hostBridge
        .notifyCallState({ ...state, left_reason: ALONE_TIMEOUT_LEFT_REASON })
        .catch(() => undefined);
    }
    // As a hangup of the user's: the same way out, and the same one sound
    vm.hangup();
  }, [hostBridge, vm]);
  const aloneTimer = useAloneTimer(
    intercomAloneTimeout,
    othersCount$,
    onAloneExpired,
  );
  const aloneState = useBehavior(aloneTimer.state$);
  const onAloneLeave = useCallback(() => {
    aloneTimer.leave();
    vm.hangup();
  }, [aloneTimer, vm]);
  const callActions = useMemo(
    () =>
      createCallActions({
        audio: muteStates.audio,
        video: muteStates.video,
        // As the share button of the call does: at once with the settings
        // of the last share, and the dialog the first time
        toggleScreenShare: () =>
          vm.toggleScreenSharing && ((): void => shareControls.press("action")),
        openShareSettings: shareControls.openSettings,
        stayInCall: aloneTimer.stay,
        pushToTalk: (down, detail) => {
          const source =
            detail?.source === "host-key" ? "host-key" : "command-line";
          const at = typeof detail?.at === "number" ? detail.at : undefined;
          if (down) voiceEngine.pushToTalk.press(source, at);
          else voiceEngine.pushToTalk.release(source, at);
        },
        // The URL says whether anything counts down in this call at all (not
        // in a voice channel); the host's setting changing only says how long
        setAloneTimeout: (timeout) => {
          const parsed = parseAloneTimeout(timeout);
          if (intercomAloneTimeout !== undefined && parsed !== undefined)
            aloneTimer.setTimeout(parsed);
        },
      }),
    [
      muteStates,
      vm,
      shareControls,
      aloneTimer,
      intercomAloneTimeout,
      voiceEngine,
    ],
  );
  useEffect(() => callActions.reset, [callActions]);
  const hostBridgeForActions = useHostBridge();
  const mediaDevices = useMediaDevices();
  // The sounds of push to talk go where the call's sounds go
  const audioOutputId = useBehavior(mediaDevices.audioOutput.selected$)?.id;
  const { controlledAudioDevices } = useUrlParams();
  useEffect(
    () =>
      setPushToTalkSoundOutput(
        controlledAudioDevices ? undefined : audioOutputId,
      ),
    [audioOutputId, controlledAudioDevices],
  );
  useEffect(() => {
    const subscription = hostBridgeForActions.callAction$.subscribe(
      (request) => {
        const action = request.data?.action;
        if (isCallAction(action))
          request.reply(
            callActions.perform(
              action,
              "host",
              request.data as Record<string, unknown>,
            ),
          );
        else {
          // Not something this version knows: nothing is done about it
          diag("call_action", { action: "unknown", source: "host" });
          request.reply(callActions.state());
        }
      },
    );
    return (): void => subscription.unsubscribe();
  }, [hostBridgeForActions, callActions]);
  // The user's mute and deafen are the host's where it keeps them (InterCom:
  // they hold without a call and over restarts). The call takes them when it
  // is joined, so that it is joined muted or deafened if that is how things
  // stand, and whenever they change there.
  useEffect(() => {
    let over = false;
    hostBridgeForActions
      .requestVoiceState()
      .then((voice) => {
        if (!over && voice !== undefined)
          callActions.applyVoiceState(voice, "host-join");
      })
      .catch(() => undefined);
    const subscription = hostBridgeForActions.voiceState$.subscribe(
      (request) => {
        const voice = parseHostVoiceState(request.data);
        request.reply(
          voice === undefined
            ? callActions.state()
            : callActions.applyVoiceState(voice, "host"),
        );
      },
    );
    return (): void => {
      over = true;
      subscription.unsubscribe();
    };
  }, [hostBridgeForActions, callActions]);
  // The host shows the call next to its own controls: who is in it, who is
  // talking, and how the user's microphone, camera and share stand
  useEffect(() => {
    const subscription = hostCallState$({
      audioEnabled$: muteStates.audio.enabled$,
      videoEnabled$: muteStates.video.enabled$,
      audioState$: deviceAvailability$("microphone", {
        available$: mediaDevices.audioInput.available$,
        enabled$: muteStates.audio.enabled$,
      }),
      videoState$: deviceAvailability$("camera", {
        available$: mediaDevices.videoInput.available$,
        enabled$: muteStates.video.enabled$,
      }),
      deafened$,
      sharingScreen$: vm.sharingScreen$,
      canShareScreen: vm.toggleScreenSharing !== null,
      reconnecting$: vm.reconnecting$,
      participants$: vm.hostParticipants$,
      alone$: aloneTimer.state$,
    }).subscribe((state) => {
      lastHostState.current = state;
      hostBridgeForActions.notifyCallState(state).catch(() => {
        // A host that is not InterCom does not know the message
      });
    });
    return (): void => subscription.unsubscribe();
  }, [hostBridgeForActions, muteStates, mediaDevices, vm, aloneTimer]);
  // And how the connection is, for its signal bars and connection details
  useHostConnStats(
    hostBridgeForActions,
    vm.localMember$,
    matrixInfo.e2eeSystem,
  );
  const performCallAction = useCallback(
    (action: CallAction) => void callActions.perform(action, "keyboard"),
    [callActions],
  );
  useCallViewKeyboardShortcuts(
    toggleAudio,
    toggleVideo,
    // Holding space to talk while muted is Element Call's; in push to talk
    // the bound key is what is held
    voiceInputMode === "push-to-talk" ? null : setAudioEnabled,
    (reaction) => void sendReaction(reaction),
    () => void toggleRaisedHand(),
    performCallAction,
  );

  const ringingVm = useBehavior(vm.ringingVm$);
  const remoteMembers = useBehavior(vm.remoteMembers$);
  const participantCount = useBehavior(vm.participantCount$);
  const reconnecting = useBehavior(vm.reconnecting$);
  const screenShareError = useBehavior(vm.screenShareError$);
  const layout = useBehavior(vm.layout$);
  const edgeToEdge = useBehavior(vm.edgeToEdge$);
  const overflowing = useBehavior(vm.overflowing$);
  const showNameTags = useBehavior(vm.showNameTags$);
  const showHeader = useBehavior(vm.showHeader$);
  const showModals = useBehavior(vm.showModals$);
  const settingsOpen = useBehavior(vm.settingsOpen$);
  const setSettingsOpen = useBehavior(vm.setSettingsOpen$);
  const earpieceMode = useBehavior(vm.earpieceMode$);
  const audioOutputSwitcher = useBehavior(vm.audioOutputSwitcher$);

  const fatalCallError = useBehavior(vm.fatalError$);
  // Stop the rendering and throw for the error boundary
  if (fatalCallError) {
    logger.debug("fatalCallError stop rendering", fatalCallError);
    throw fatalCallError;
  }

  // iOS Safari doesn't reliably fire `click` on plain <div>s, so we listen
  // for `pointerup` instead. Scrolls end in `pointercancel`, not `pointerup`,
  // so this still only fires for taps.
  const onViewPointerUp = useCallback(
    (e: ReactPointerEvent) => {
      if (
        e.pointerType === "touch" &&
        // If an interactive element was tapped, don't count this as a tap on the screen
        (e.target as Element).closest?.("button, input") === null
      )
        vm.tapScreen();
    },
    [vm],
  );

  const onPointerMove = useCallback(
    (e: ReactPointerEvent) => {
      if (e.pointerType === "mouse") vm.hoverScreen();
    },
    [vm],
  );
  const onPointerOut = useCallback(() => vm.unhoverScreen(), [vm]);

  const [settingsTab, setSettingsTab] = useState(defaultSettingsTab);

  const openProfile = useMemo(
    () =>
      // The profile is only ours to edit when the account is ours
      hostBridge.supportsProfileChanges
        ? (): void => {
            setSettingsTab("profile");
            setSettingsOpen(true);
          }
        : null,
    [setSettingsTab, setSettingsOpen, hostBridge],
  );

  const [headerRef, headerBounds] = useMeasure();
  const [footerRef, footerBounds] = useMeasure();

  const gridBounds = useMemo(
    () => ({
      width: bounds.width,
      height:
        bounds.height -
        (edgeToEdge ? 0 : headerBounds.height + footerBounds.height),
    }),
    [
      bounds.width,
      bounds.height,
      headerBounds.height,
      footerBounds.height,
      edgeToEdge,
    ],
  );
  const gridBounds$ = useValueBehavior(gridBounds);

  // InterCom: controls drawn over the call (an edge-to-edge layout) are there
  // whether they show or not, as far as the tiles are concerned. They never
  // take space from the tiles, and what must not be covered (the small tiles,
  // names and buttons) keeps clear of them all the time, so that nothing
  // moves when they come and go: they fade.
  const controlsClearance = useMemo<ControlsClearance>(
    () =>
      edgeToEdge
        ? {
            top: headerStyle === HeaderStyle.Standard ? headerBounds.height : 0,
            bottom: showControls ? footerBounds.height : 0,
          }
        : noClearance,
    [
      edgeToEdge,
      headerStyle,
      headerBounds.height,
      showControls,
      footerBounds.height,
    ],
  );
  const controlsClearance$ = useValueBehavior(controlsClearance);

  useAppBarHidden(!showHeader);
  useAppBarSubtitle(
    ringingVm && vm.ringingStatusLocation === "app_bar" && (
      <RingingStatus vm={ringingVm} />
    ),
  );

  let header: ReactNode = null;
  switch (headerStyle) {
    case HeaderStyle.AppBar: {
      // dont build a header here. The AppBar will take care of it.
      break;
    }
    case HeaderStyle.None:
      // Cosmetic header to fill out space while still affecting the bounds of
      // the grid. Not over an edge-to-edge layout (InterCom), whose grid it
      // would push down and up again as the controls come and go.
      header = showHeader && !edgeToEdge && (
        <div
          className={classNames(styles.header, styles.filler)}
          ref={headerRef}
        />
      );
      break;
    case HeaderStyle.Standard:
      header = (
        <Header
          className={classNames(styles.header, {
            [styles.overlay]: edgeToEdge,
            [styles.hidden]: !showHeader,
          })}
          ref={headerRef}
          disconnectedBanner={false} // This screen has its own 'reconnecting' toast
        >
          <LeftNav>
            <RoomHeaderInfo
              id={matrixInfo.roomId}
              name={matrixInfo.roomName}
              avatarUrl={matrixInfo.roomAvatar}
              encrypted={matrixInfo.e2eeSystem.kind !== E2eeType.NONE}
              participantCount={participantCount}
            />
          </LeftNav>
          <RightNav>
            {showControls && onShareClick !== null && (
              <InviteButton className={styles.invite} onClick={onShareClick} />
            )}
          </RightNav>
        </Header>
      );
  }

  const onDismissScreenShareToast = useCallback(
    () => vm.dismissScreenShareError(),
    [vm],
  );
  const screenShareToast = (
    <Toast
      onDismiss={onDismissScreenShareToast}
      open={screenShareError !== null}
      autoDismiss={5000}
      modal={false}
    >
      {t("error.screen_share_failed")}
    </Toast>
  );

  // A share started with the settings of the last one, of which an audio
  // source is gone: said in passing, the share runs
  const shareNotice = useBehavior(shareNotice$);
  const shareNoticeNames = (shareNotice ?? [])
    .map(missingSourceName)
    .filter((name) => name !== undefined);
  const shareNoticeToast = (
    <Toast
      onDismiss={() => shareNotice$.next(null)}
      open={shareNotice !== null && sharingScreenNow}
      autoDismiss={6000}
      modal={false}
    >
      {shareNotice !== null && shareNoticeNames.length === shareNotice.length
        ? t("screen_share_options.missing_sources", {
            sources: shareNoticeNames.join(", "),
          })
        : t("screen_share_options.missing_sources_unnamed", {
            count: shareNotice?.length ?? 0,
          })}
    </Toast>
  );

  // The reconnecting toast cannot be dismissed
  const onDismissReconnectingToast = useCallback(() => {}, []);
  // We need to use a non-modal toast to avoid trapping focus within the toast.
  // However, a non-modal toast will not render any background overlay on its
  // own, so we must render one manually.
  const reconnectingToast = (
    <>
      <div
        className={classNames(overlayStyles.bg, overlayStyles.animate)}
        data-state={reconnecting ? "open" : "closed"}
      />
      <Toast
        onDismiss={onDismissReconnectingToast}
        open={reconnecting}
        modal={false}
      >
        {t("common.reconnecting")}
      </Toast>
    </>
  );

  const earpieceOverlay = (
    <EarpieceOverlay
      show={earpieceMode && !reconnecting}
      onBackToVideoPressed={audioOutputSwitcher?.switch}
    />
  );

  // If the reconnecting toast or earpiece overlay obscures the media tiles, we
  // need to remove them from the accessibility tree and block focus.
  const contentObscured = reconnecting || earpieceMode;

  const Tile = useMemo(
    () =>
      function Tile({
        ref,
        className,
        style,
        targetWidth,
        targetHeight,
        model,
      }: TileProps<TileViewModel, HTMLDivElement>): ReactNode {
        const spotlightExpanded = useBehavior(vm.spotlightExpanded$);
        const onToggleExpanded = useBehavior(vm.toggleSpotlightExpanded$);
        const showSpotlightIndicators = useBehavior(
          vm.showSpotlightIndicators$,
        );
        const showSpeakingIndicators = useBehavior(vm.showSpeakingIndicators$);
        const showNameTags = useBehavior(vm.showNameTags$);
        const showRingingStatus = vm.ringingStatusLocation === "tile";
        const shareTile = model instanceof ShareTileViewModel;
        const showOutline = useBehavior(
          model instanceof GridTileViewModel
            ? model.showOutline$
            : constant(false),
        );

        return model instanceof GridTileViewModel ? (
          <GridTile
            ref={ref}
            vm={model}
            onOpenProfile={openProfile}
            targetWidth={targetWidth}
            targetHeight={targetHeight}
            className={classNames(className, styles.tile)}
            style={style}
            showSpeakingIndicators={showSpeakingIndicators}
            showNameTags={showNameTags}
            showRingingStatus={showRingingStatus}
            showOutline={showOutline}
            focusable={!contentObscured}
          />
        ) : (
          <SpotlightTile
            ref={ref}
            vm={model}
            // Expanding works on the spotlight, not on a share's own tile
            expanded={!shareTile && spotlightExpanded}
            onToggleExpanded={shareTile ? null : onToggleExpanded}
            targetWidth={targetWidth}
            targetHeight={targetHeight}
            showIndicators={!shareTile && showSpotlightIndicators}
            showNameTags={showNameTags}
            showRingingStatus={showRingingStatus}
            focusable={!contentObscured}
            className={classNames(className, styles.tile)}
            itemClassName={styles.spotlightItem}
            style={style}
          />
        );
      },
    [vm, openProfile, contentObscured],
  );

  const layouts = useMemo(() => {
    const inputs = { minBounds$: gridBounds$, controlsClearance$ };
    return {
      grid: makeGridLayout(inputs),
      "spotlight-landscape": makeSpotlightLandscapeLayout(inputs),
      "spotlight-portrait": makeSpotlightPortraitLayout(inputs),
      "spotlight-expanded": makeSpotlightExpandedLayout(inputs),
      "one-on-one-desktop": makeOneOnOneDesktopLayout(inputs),
      "one-on-one-mobile": makeOneOnOneMobileLayout(inputs),
      "equal-grid": makeEqualGridLayout(inputs),
    };
  }, [gridBounds$, controlsClearance$]);

  // The landscape spotlight's tile and the strip, where the controls are
  // drawn over them: how much of the tile's foot they cover, and how far in
  // from the sides the two are, which is where the controls are put
  const landscape =
    layout.type === "spotlight-landscape" && edgeToEdge
      ? arrangeSpotlightLandscape(
          gridBounds.width,
          gridBounds.height,
          layout.shares.length + layout.grid.length,
          controlsClearance,
        )
      : null;

  const renderContent = (): JSX.Element => {
    if (layout.type === "pip") {
      return (
        <SpotlightTile
          className={styles.tile}
          itemClassName={styles.spotlightItem}
          data-maximised
          vm={layout.spotlight}
          expanded
          onToggleExpanded={null}
          targetWidth={gridBounds.width}
          targetHeight={gridBounds.height}
          showIndicators={false}
          showNameTags={showNameTags}
          showRingingStatus={vm.ringingStatusLocation === "tile"}
          focusable={!contentObscured}
          aria-hidden={contentObscured}
          // A picture in a corner is too small to read into
          zoomable={false}
        />
      );
    }

    const layers = layouts[layout.type] as CallLayoutOutputs<Layout>;
    const fixedGrid = (
      <Grid
        key="fixed"
        className={styles.fixedGrid}
        style={{
          // If not edge-to-edge, consume the header insets right here.
          insetBlockStart: edgeToEdge ? 0 : topWithinRoot + headerBounds.height,
          height: edgeToEdge ? "100%" : gridBounds.height,
          // If edge-to-edge, compute new safe area insets that account for the
          // header and footer, passing them down to the tiles.
          "--call-view-safe-area-inset-top":
            edgeToEdge && headerStyle === HeaderStyle.AppBar && showHeader
              ? // An app bar lives outside the InCallView and consumes the
                // safe area insets itself
                `${topWithinRoot}px`
              : edgeToEdge && headerStyle === HeaderStyle.Standard
                ? // The header's place, whether it shows or not (InterCom)
                  `calc(env(safe-area-inset-top) + ${controlsClearance.top}px)`
                : undefined,
          "--call-view-safe-area-inset-bottom": !edgeToEdge
            ? undefined
            : landscape !== null
              ? // The part of the spotlight's tile under the controls
                `${landscape.spotlightClearance}px`
              : // The footer's place, whether it shows or not (InterCom)
                `calc(env(safe-area-inset-bottom) + ${controlsClearance.bottom}px)`,
        }}
        model={layout}
        Layout={layers.fixed}
        Tile={Tile}
        aria-hidden={contentObscured}
      />
    );
    const scrollingGrid = (
      <Grid
        key="scrolling"
        className={styles.scrollingGrid}
        model={layout}
        Layout={layers.scrolling}
        Tile={Tile}
        aria-hidden={contentObscured}
      />
    );

    // Put the right layer in the foreground for the requested layout
    switch (layers.foreground) {
      case "fixed":
        return (
          <>
            {scrollingGrid}
            {fixedGrid}
          </>
        );
      case "scrolling":
        return (
          <>
            {fixedGrid}
            {scrollingGrid}
          </>
        );
    }
  };

  const rageshakeRequestModalProps = useRageshakeRequestModal(
    matrixRoom.roomId,
  );

  useAppBarSecondaryButton(
    <SettingsIconButton
      key="settings"
      onClick={() => setSettingsOpen(true)}
      data-testid="settings-app-bar"
    />,
  );

  // Only hide the settings button if we have an AppBar header and we are showing the header
  const footer = footerVm !== null && (
    <CallFooter className={styles.footer} ref={footerRef} vm={footerVm} />
  );
  const connectedTransports = useBehavior(vm.connectedTransports$);
  // One click on a tile shows it large; another, or Escape, goes back
  const focusedMedia = useBehavior(vm.focusedMedia$);
  const tileFocus = useMemo<TileFocus>(
    () => ({ toggle: vm.toggleFocusedMedia, focused: focusedMedia }),
    [vm, focusedMedia],
  );
  const stripHasShares =
    (layout.type === "spotlight-landscape" ||
      layout.type === "spotlight-portrait") &&
    layout.shares.length > 0;
  useEffect(() => {
    // The strip may have been scrolled to reach the tile that was clicked,
    // and the shares are at its head, to be clicked back to
    if (focusedMedia !== null && stripHasShares && containerRef1.current)
      containerRef1.current.scrollTop = 0;
  }, [focusedMedia, stripHasShares]);
  useEffect(() => {
    if (focusedMedia === null) return;
    const onKeyDown = (e: KeyboardEvent): void => {
      // Escape is first of all for whatever is open: a menu, a dialog, a
      // tile that fills the screen
      if (e.key !== "Escape" || e.defaultPrevented) return;
      if (document.fullscreenElement) return;
      if (
        document.querySelector(
          "[role='dialog'], [role='menu'], [role='listbox']",
        ) !== null
      )
        return;
      vm.clearFocusedMedia();
    };
    window.addEventListener("keydown", onKeyDown);
    return (): void => window.removeEventListener("keydown", onKeyDown);
  }, [focusedMedia, vm]);

  const localMember = useBehavior(vm.localMember$);
  const localTransport = useBehavior(
    localMember?.transport$ ?? constant(undefined),
  );

  return (
    // The pointer handler here exists to control the visibility of the footer,
    // and the footer is also viewable by moving focus into it, so this is fine.
    // eslint-disable-next-line jsx-a11y/no-static-element-interactions
    <div
      className={classNames(styles.inRoom, {
        [styles.overflowing]: overflowing,
      })}
      ref={containerRef}
      style={
        landscape !== null
          ? {
              // The controls under the spotlight and the strip, not out at
              // the far sides of a wide call
              "--call-view-controls-inset-inline": `${landscape.inlineInset}px`,
            }
          : undefined
      }
      // Which layout the call has settled on, for tests and for anyone
      // wondering why the call looks the way it does at the size it was given
      data-layout={layout.type}
      onPointerUp={onViewPointerUp}
      onPointerMove={onPointerMove}
      onPointerOut={onPointerOut}
    >
      {header}
      {deafened && (
        <div
          className={styles.deafened}
          role="status"
          data-testid="deafened_indicator"
        >
          <VolumeOffSolidIcon aria-hidden width={20} height={20} />
          {t("deafened_indicator")}
        </div>
      )}
      {aloneState.kind === "alone" && (
        <AloneBanner
          deadline={aloneState.deadline}
          onStay={aloneTimer.stay}
          onLeave={onAloneLeave}
          lowered={deafened}
        />
      )}
      <MemberAudioRenderer members={remoteMembers} muted={muteAllAudio} />
      <TileFocusContext.Provider value={tileFocus}>
        {renderContent()}
      </TileFocusContext.Provider>
      <CallEventAudioRenderer vm={vm} muted={muteAllAudio} />
      <ReactionsAudioRenderer vm={vm} muted={muteAllAudio} />
      <RingingAudioRenderer vm={ringingVm} muted={muteAllAudio} />
      {reconnectingToast}
      {screenShareToast}
      {shareNoticeToast}
      {earpieceOverlay}
      <ReactionsOverlay vm={vm} />
      <DiagnosticsOverlay />
      {footer}
      {showModals && (
        <>
          <RageshakeRequestModal {...rageshakeRequestModalProps} />
          <SettingsModal
            client={client}
            roomId={matrixRoom.roomId}
            open={settingsOpen}
            onDismiss={(): void => setSettingsOpen(false)}
            tab={settingsTab}
            onTabChange={setSettingsTab}
            developerSettingsVm={developerSettingsVm}
            transports={connectedTransports.map((transport) => ({
              transport,
              local: transport === localTransport,
            }))}
          />
        </>
      )}
    </div>
  );
};

/**
 * How the microphone is to be captured, as the settings change. Where Strong
 * noise suppression could not start, the browser's is used instead.
 */
function audioCapture$(): Observable<AudioCaptureSettings> {
  return combineLatest([
    echoCancellationSetting.value$,
    noiseSuppressionLevel.value$,
    autoGainControlSetting.value$,
    getVoiceEngine().denoise$,
  ]).pipe(
    map(([echoCancellation, level, autoGainControl, denoise]) => ({
      echoCancellation,
      noiseSuppression: browserNoiseSuppression(
        level,
        getVoiceEngine().supported,
        denoise.error,
      ),
      autoGainControl,
    })),
  );
}

/**
 * How the tracks are captured and encoded, from Element Call's settings and
 * configuration. Shared with the legacy SDK bundle so that a widget built from
 * it behaves like the app.
 */
export function captureSettings(): CaptureSettings {
  const cameraSettings = advancedCamera.getValue()
    ? {
        resolution: {
          ...parseResolution(cameraResolution.getValue()),
          frameRate: cameraFramerate.getValue(),
        },
        maxBitrate: cameraBitrate.getValue(),
        maxFramerate: cameraFramerate.getValue(),
        codec: cameraCodec.getValue(),
      }
    : undefined;
  const screenShareSettings = advancedScreenShare.getValue()
    ? {
        resolution: {
          ...parseResolution(screenShareResolution.getValue()),
          frameRate: screenShareFramerate.getValue(),
        },
        maxBitrate: screenShareBitrate.getValue(),
        maxFramerate: screenShareFramerate.getValue(),
        codec: screenShareCodec.getValue(),
      }
    : // InterCom: left to the choices made in the share menu (see
      // `screenShareRequest`), which are read when a share starts
      undefined;
  return {
    audioProcessor: getVoiceEngine().processor,
    audio: {
      echoCancellation: echoCancellationSetting.getValue(),
      // Strong takes the noise out itself, after the capture: the browser's
      // suppression ahead of it would only take more of the voice with it
      noiseSuppression: browserNoiseSuppression(
        noiseSuppressionLevel.getValue(),
        getVoiceEngine().supported,
        undefined,
      ),
      autoGainControl: autoGainControlSetting.getValue(),
    },
    camera: cameraSettings,
    screenShare: screenShareSettings,
  };
}

/**
 * What the client needs from Element Call's configuration, settings and URL:
 * the SDK reads none of them itself. What to publish depends on the mute
 * switches and the devices, so the caller adds that. Shared with the legacy
 * SDK bundle so that a widget built from it behaves like the app.
 */
export function rtcSlotOptions(
  encryptionSystem: EncryptionSystem,
): RTCSlotOptions {
  return {
    encryptionSystem,
    // matrix_rtc_mode in config.json overrides the user's Developer Settings
    // choice. We merely sample the current mode here, so the user would need
    // to manually rejoin to switch to a different one.
    matrixRTCMode:
      (Config.get().matrix_rtc_mode as MatrixRTCMode | undefined) ??
      matrixRTCModeSetting.value$.value,
  };
}

export function rtcParticipationOptions(
  urlParams: ReturnType<typeof useUrlParams>,
): Omit<RTCParticipationOptions, "publish"> {
  const config = Config.get();
  const session = config.matrix_rtc_session;
  return {
    sendNotificationType: urlParams.sendNotificationType,
    callIntent: urlParams.callIntent,
    timings: {
      syncDisconnectGracePeriodMs: config.sync_disconnect_grace_period_ms,
      networkErrorRetryMs: session.network_error_retry_ms,
      membershipEventExpiryMs: session.membership_event_expiry_ms,
      keyRotationParticipantLimit: session.key_rotation_participant_limit,
      delayedLeave: session.delayed_leave,
      delegatedDelayedLeave: session.delegated_delayed_leave,
    },
    mediaQuality: config.media_quality,
    // Others' screen shares are received only once watched: see
    // state/watching
    optInSources: ["screenShare", "screenShareAudio"],
    transport: customTransport.value$.value ?? undefined,
    fallbackTransport: config.livekit && {
      type: "livekit",
      livekit_service_url: config.livekit.livekit_service_url,
    },
  };
}
