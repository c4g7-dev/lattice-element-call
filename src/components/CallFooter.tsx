/*
Copyright 2026 Element Creations Ltd.

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { type FC, type JSX, type Ref, useMemo, useRef } from "react";
import classNames from "classnames";

import LogoMark from "../icons/LogoMark.svg?react";
import LogoType from "../icons/LogoType.svg?react";
import {
  EndCallButton,
  SettingsButton,
  ReactionToggleButton,
  LoudspeakerButton,
  SettingsIconButton,
  type ReactionData,
} from "../button";
import styles from "./CallFooter.module.css";
import { type Behavior } from "../state/Behavior";
import { type ViewModel } from "../state/ViewModel";
import { useBehavior } from "../useBehavior";
import { type LayoutSwitchViewModel } from "../state/LayoutSwitchViewModel";
import { LayoutSwitch } from "../room/LayoutSwitch";
import { type MediaMenuViewModel } from "./MediaMenuViewModel";
import { MediaMenuButton } from "./MediaMenuButton";
import { EditStreamDialog, ScreenShareDialog } from "./ScreenShareDialog";
import { ShareSplitButton } from "./ShareSplitButton";
import { SharingBar } from "./SharingBar";
import { useShareControls } from "./useShareControls";
import {
  editedShare$,
  editShare,
  setShareDialog,
  shareDialog$,
} from "../state/quickShare";
import { type OwnShare } from "../state/CallViewModel/CallViewModel";
import { useDialogOverHost } from "../useHostOverlay";
import { ShareViewers } from "../tile/ShareWatch";
import { type NamedViewer } from "../state/watching/watching";
import { useMergedRefs } from "../useMergedRefs";
import { useControlsFit } from "./useControlsFit";

export interface AudioOutputSwitcher {
  targetOutput: string;
  switch: () => void;
}

/**
 * The Snapshot combines all fields required to populate the view.
 *
 * It is a combination of Actions and State.
 * All Actions and State will be wrappen in behaviors.
 * This has the advantage, that actions can mutate.
 * (example: a device gets disconnected, the swicht action is not possible anymore, the actions becomes undefined)
 * With it being reactive we can use the existance of the action to update the rendering without
 * requiring additional state.
 *
 * Comment: It might not make sense to seperate the two interfaces. Hence the seperation
 * just happens on the syntax level with the `type = ... & ...` notation.
 */
export type FooterSnapshot = FooterActions & FooterState;
export interface FooterActions {
  toggleScreenSharing: (() => void) | undefined;
  /** Also controls if the settings button is visible */
  openSettings: (() => void) | undefined;
  /** Also controls if the hangup button is visible */
  hangup: (() => void) | undefined;
}

// we do not use any ? optional properties so that the vm type is including all fields.
export interface FooterState {
  audioMenuVm: MediaMenuViewModel;
  cameraMenuVm: MediaMenuViewModel;
  showFooter: boolean;

  /* This is needed for WindowMode = "flat" */
  hideControls: boolean;
  /** The footer should be used as an overlay.
   * (Over the Call Grid) This saves spaces on small screens. */
  asOverlay: boolean;
  showModals: boolean;

  buttonSize: "md" | "lg";
  showLogo: boolean;

  /** Also controls if the layout switch is visible */
  layoutSwitchVm: LayoutSwitchViewModel | null;

  sharingScreen: boolean;
  /** Who sees our share, beside the share button while we share. */
  shareViewers: NamedViewer[];
  /** Our shares that are on: with two or more, the bar that lists them. */
  ownShares: OwnShare[];
  /** Starts one more share beside those on; null where none can start. */
  shareAnother: (() => void) | null;

  /** Also controls if the audio output button is visible */
  audioOutputSwitcher: AudioOutputSwitcher | undefined;

  reactionIdentifier: string | undefined;
  reactionData: ReactionData | undefined;

  // debug stuff
  debugTileLayout: boolean;
  tileStoreGeneration: number | undefined;
}

export interface FooterProps {
  className?: string;
  ref?: Ref<HTMLDivElement>;
  children?: JSX.Element | JSX.Element[] | false;
  vm: ViewModel<FooterSnapshot>;
}

export const CallFooter: FC<FooterProps> = ({
  className,
  ref,
  children,
  vm,
}) => {
  const asOverlay = useBehavior(vm.asOverlay$);
  const showFooter = useBehavior(vm.showFooter$);
  const hideControls = useBehavior(vm.hideControls$);
  const showModals = useBehavior(vm.showModals$);
  const layoutSwitchVm = useBehavior(vm.layoutSwitchVm$);
  const audioMenuVm = useBehavior(vm.audioMenuVm$);
  const cameraMenuVm = useBehavior(vm.cameraMenuVm$);
  const openSettings = useBehavior(vm.openSettings$);
  const sharingScreen = useBehavior(vm.sharingScreen$);
  const shareViewers = useBehavior(vm.shareViewers$);
  const ownShares = useBehavior(vm.ownShares$);
  const shareAnother = useBehavior(vm.shareAnother$);
  const editedShare = useBehavior(editedShare$);
  const toggleScreenSharing = useBehavior(vm.toggleScreenSharing$);
  const reactionIdentifier = useBehavior(vm.reactionIdentifier$);
  const reactionData = useBehavior(vm.reactionData$);
  const audioOutputSwitcher = useBehavior(vm.audioOutputSwitcher$);
  const hangup = useBehavior(vm.hangup$);
  const debugTileLayout = useBehavior(vm.debugTileLayout$);
  const designedButtonSize = useBehavior(vm.buttonSize$);
  const showLogo = useBehavior(vm.showLogo$);

  // InterCom: the controls give way, step by step, to fit a narrow window
  // (a phone held upright, a call in a side panel) rather than run off it
  const footerRef = useRef<HTMLDivElement>(null);
  const mergedRef = useMergedRefs(ref, footerRef);
  const density = useControlsFit(
    footerRef,
    [
      openSettings !== undefined,
      toggleScreenSharing !== undefined,
      sharingScreen,
      shareViewers?.length ?? 0,
      ownShares?.length ?? 0,
      reactionIdentifier !== undefined && showModals,
      audioOutputSwitcher !== undefined,
      hangup !== undefined,
      layoutSwitchVm !== undefined,
      hideControls,
      showLogo,
      designedButtonSize,
    ].join(),
  );
  const buttonSize = density >= 1 ? "md" : designedButtonSize;

  const shareDialog = useBehavior(shareDialog$);
  const shareControls = useShareControls(
    toggleScreenSharing,
    sharingScreen ?? false,
    showModals,
  );
  // The share's dialogs, asked for here or by the host (the chevron of its
  // panel): over the host's whole window wherever the call is, a picture in a
  // corner included, without the call being moved to show them
  const shareDialogWanted =
    (sharingScreen === true && shareDialog === "audio") ||
    (toggleScreenSharing !== undefined &&
      !sharingScreen &&
      shareDialog === "settings");
  const showShareDialog = useDialogOverHost(shareDialogWanted, showModals, () =>
    setShareDialog(null),
  );
  const buttons: JSX.Element[] = [];

  if (openSettings !== undefined) {
    // Add the settings button to the center group so it's visible on small
    // screens. On larger screens the SettingsIconButton with
    // showForScreenWidth="wide" in the settingsLogoContainer is used instead.
    buttons.push(
      <SettingsButton
        key="settings"
        showForScreenWidth="narrow"
        onClick={openSettings}
        data-testid="settings-bottom-center"
        size={buttonSize}
      />,
    );
  }

  buttons.push(
    <MediaMenuButton
      key="audio"
      kind="audio"
      vm={audioMenuVm}
      size={buttonSize}
    />,
    <MediaMenuButton
      key="video"
      kind="video"
      vm={cameraMenuVm}
      size={buttonSize}
    />,
  );

  if (toggleScreenSharing !== undefined) {
    buttons.push(
      <ShareSplitButton
        size={buttonSize}
        key="share_screen"
        className={styles.shareScreen}
        sharing={sharingScreen ?? false}
        // The button shares at once with what was used last (and asks the
        // first time); the chevron opens the settings, or, while sharing,
        // the sources of the share's audio
        onShare={() => shareControls.press("button")}
        onSettings={showModals ? shareControls.openSettings : undefined}
        // While sharing, a menu: Edit stream of each share, and another
        shares={(ownShares ?? []).map(({ share }) => share)}
        onEdit={showModals ? editShare : undefined}
        onShareAnother={shareAnother ?? undefined}
      />,
    );
    // You are sharing: and who is watching
    if (sharingScreen)
      buttons.push(
        <ShareViewers
          key="share_viewers"
          viewers={shareViewers ?? []}
          placement="above"
          className={styles.shareViewers}
        />,
      );
  }

  // Reaction button contains a pretty large menu, so treat it like a modal
  if (reactionIdentifier && reactionData && showModals) {
    buttons.push(
      <ReactionToggleButton
        size={buttonSize}
        reactionData={reactionData}
        key="raise_hand"
        className={styles.raiseHand}
        identifier={reactionIdentifier}
      />,
    );
  }

  // In this PR we just move the button to the bottom bar. We do not yet update its appearance
  const audioOutputButton = useMemo(() => {
    if (audioOutputSwitcher === undefined) return null;
    return (
      <LoudspeakerButton
        size={buttonSize}
        onClick={() => audioOutputSwitcher.switch()}
        loudspeakerModeEnabled={audioOutputSwitcher.targetOutput === "earpiece"}
      />
    );
  }, [audioOutputSwitcher, buttonSize]);

  if (audioOutputButton) buttons.push(audioOutputButton);

  if (hangup)
    buttons.push(
      <EndCallButton
        size={buttonSize}
        key="end_call"
        onClick={hangup}
        data-testid="incall_leave"
      />,
    );

  const logoDebugContainer = (
    <div className={styles.logo}>
      {showLogo && (
        <>
          <LogoMark width={24} height={24} aria-hidden />
          <LogoType
            width={80}
            height={11}
            aria-label={import.meta.env.VITE_PRODUCT_NAME || "Element Call"}
          />
        </>
      )}
      {debugTileLayout ? (
        <TilesDebugInfo generation$={vm.tileStoreGeneration$} />
      ) : undefined}
    </div>
  );

  // Our shares while we send several: a row of the footer of its own, so
  // that the call makes room for it as for the rest of the footer
  const sharingBar = !hideControls && (ownShares?.length ?? 0) > 1;
  return (
    <div
      ref={mergedRef}
      data-testid="footer-container"
      data-density={density}
      className={classNames(className, styles.footer, {
        [styles.overlay]: asOverlay,
        [styles.hidden]: !showFooter,
        [styles.withSharingBar]: sharingBar,
        [styles.compact]: density >= 1,
        [styles.withoutViewers]: density >= 2,
        [styles.withoutRaiseHand]: density >= 3,
        [styles.withoutLayout]: density >= 4,
        [styles.withoutShare]: density >= 5,
      })}
    >
      <div className={styles.settingsLogoContainer}>
        {openSettings !== undefined && (
          <SettingsIconButton
            key="settings"
            kind="secondary"
            showForScreenWidth="wide"
            onClick={openSettings}
            data-testid="settings-bottom-left"
          />
        )}
        {children}
        {(showLogo || debugTileLayout) && logoDebugContainer}
      </div>
      {sharingBar && (
        <SharingBar
          shares={ownShares ?? []}
          onEdit={showModals ? editShare : undefined}
          className={styles.sharingBar}
        />
      )}
      {!hideControls && <div className={styles.buttons}>{buttons}</div>}
      {!hideControls && layoutSwitchVm && (
        <LayoutSwitch vm={layoutSwitchVm} className={styles.layout} />
      )}
      {shareDialogWanted && showShareDialog && shareDialog === "audio" && (
        <EditStreamDialog
          open
          // The share asked for while it is on, else the first that is
          share={
            ownShares?.some(({ share }) => share === editedShare)
              ? editedShare
              : (ownShares?.[0]?.share ?? 1)
          }
          numbered={(ownShares?.length ?? 0) > 1}
          onDismiss={() => setShareDialog(null)}
        />
      )}
      {toggleScreenSharing !== undefined &&
        shareDialogWanted &&
        showShareDialog &&
        shareDialog === "settings" && (
          <ScreenShareDialog
            open
            onDismiss={() => setShareDialog(null)}
            onShare={() => {
              setShareDialog(null);
              toggleScreenSharing();
            }}
          />
        )}
    </div>
  );
};

interface TilesDebugInfoProps {
  generation$: Behavior<number | undefined>;
}

// Isolated in its own component since the layout generation updates frequently
// and we can avoid re-rendering the footer this way
const TilesDebugInfo: FC<TilesDebugInfoProps> = ({ generation$ }) => {
  const generation = useBehavior(generation$);
  return `Tiles generation: ${generation}`;
};
