/*
Copyright 2026 InterCom contributors

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { type FC, useCallback, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button, Menu, MenuItem, Tooltip } from "@vector-im/compound-web";
import {
  ChevronDownIcon,
  ChevronUpIcon,
  EditIcon,
  PlusIcon,
} from "@vector-im/compound-design-tokens/assets/web/icons";
import classNames from "classnames";

import { ShareScreenButton } from "../button";
import styles from "./MediaMuteAndSwitchButton.module.css";
import { useRootElement } from "../RootElementContext";
import { useHostOverlay } from "../useHostOverlay";

const MENU_MARGIN = 16;

interface Props {
  sharing: boolean;
  size: "md" | "lg";
  className?: string;
  /** Starts a share with the last settings, or stops every one that is on. */
  onShare: () => void;
  /**
   * Opens the share's settings (its audio sources while it is on). Without
   * it there is only the share button.
   */
  onSettings?: () => void;
  /**
   * The numbers of our shares that are on, while there are any: the chevron
   * then opens a menu to edit each and to start another.
   */
  shares?: number[];
  /** Opens Edit stream of one of our shares. */
  onEdit?: (share: number) => void;
  /** Starts one more share; absent while no other can be started. */
  onShareAnother?: () => void;
}

/**
 * The share button of the call's controls, in two parts like the microphone
 * and the camera: the button itself shares at once with what was used last
 * (and stops every share while sharing), the chevron beside it opens the
 * settings, or while sharing a menu: Edit stream of each share, and another
 * share beside those that are on.
 */
export const ShareSplitButton: FC<Props> = ({
  sharing,
  size,
  className,
  onShare,
  onSettings,
  shares = [],
  onEdit,
  onShareAnother,
}) => {
  const { t } = useTranslation();
  const rootElement = useRootElement();
  const [menuOpen, setMenuOpen] = useState(false);
  const onOpenChange = useCallback((open: boolean) => setMenuOpen(open), []);
  // In a host that keeps the call in a part of its window the menu may
  // reach out of that part: it is measured against the window then
  useHostOverlay(menuOpen, () => onOpenChange(false));
  const button = (
    <ShareScreenButton
      size={size}
      className={onSettings ? undefined : className}
      enabled={sharing}
      onClick={onShare}
      data-testid="incall_screenshare"
    />
  );
  if (onSettings === undefined) return button;
  const label = sharing
    ? t("screen_share_options.edit_button")
    : t("screen_share_options.settings_button");

  // While sharing, with something to choose between: a menu
  const menu = sharing && onEdit !== undefined && shares.length > 0;
  if (!menu)
    return (
      <div className={classNames(styles.container, className)}>
        {button}
        <Tooltip label={label}>
          <Button
            iconOnly
            className={classNames(styles.menuButton, {
              [styles.menuButtonSmall]: size === "md",
            })}
            Icon={ChevronUpIcon}
            kind="tertiary"
            size={size}
            aria-label={label}
            onClick={onSettings}
            data-testid="incall_screenshare_settings"
          />
        </Tooltip>
      </div>
    );

  const menuLabel = t("screen_share_options.menu_label");
  return (
    <div
      className={classNames(className, {
        [styles.container]: true,
        [styles.containerOpen]: menuOpen,
      })}
    >
      {button}
      <Menu
        title={menuLabel}
        showTitle={false}
        open={menuOpen}
        onOpenChange={onOpenChange}
        side="top"
        collisionBoundary={rootElement}
        collisionPadding={MENU_MARGIN}
        trigger={
          <Button
            iconOnly
            className={classNames({
              [styles.menuButton]: true,
              [styles.menuButtonSmall]: size === "md",
              [styles.chevronIconOpen]: menuOpen,
            })}
            Icon={menuOpen ? ChevronUpIcon : ChevronDownIcon}
            kind="tertiary"
            size={size}
            aria-label={menuLabel}
            data-testid="incall_screenshare_settings"
          />
        }
      >
        {shares.map((share) => (
          <MenuItem
            key={share}
            Icon={EditIcon}
            label={
              shares.length > 1
                ? t("screen_share_options.edit_share", { number: share })
                : t("screen_share_options.edit_button")
            }
            onSelect={() => onEdit?.(share)}
            data-testid={`incall_screenshare_edit_${share}`}
          />
        ))}
        {onShareAnother !== undefined && (
          <MenuItem
            Icon={PlusIcon}
            label={t("screen_share_options.share_another")}
            onSelect={onShareAnother}
            data-testid="incall_screenshare_another"
          />
        )}
      </Menu>
    </div>
  );
};
