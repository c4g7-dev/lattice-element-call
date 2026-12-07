/*
Copyright 2026 Element Creations Ltd.

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { type FC, useId } from "react";
import { useTranslation } from "react-i18next";
import { Button, Text } from "@vector-im/compound-web";
import { VisibilityOnIcon } from "@vector-im/compound-design-tokens/assets/web/icons";
import classNames from "classnames";

import styles from "./ShareWatch.module.css";
import { type NamedViewer } from "../state/watching/watching";
import { Avatar } from "../Avatar";

interface ShareViewersProps {
  viewers: NamedViewer[];
  className?: string;
  /** Where the list opens from the eye: below it on a tile, above it in the footer. */
  placement?: "below" | "above";
  focusable?: boolean;
}

/**
 * The eye and how many see a share; pointed at or focused, who they are.
 */
export const ShareViewers: FC<ShareViewersProps> = ({
  viewers,
  className,
  placement = "below",
  focusable = true,
}) => {
  const { t } = useTranslation();
  const listId = useId();
  const count = viewers.length;
  return (
    <div
      className={classNames(styles.viewers, className)}
      data-placement={placement}
      data-testid="share_viewers"
    >
      <button
        type="button"
        className={styles.eye}
        aria-label={
          count === 0 ? t("watching.none") : t("watching.count", { count })
        }
        aria-describedby={listId}
        tabIndex={focusable ? undefined : -1}
        // A click on the tile focuses its media: not this one
        onClick={(e) => e.stopPropagation()}
        onDoubleClick={(e) => e.stopPropagation()}
      >
        <VisibilityOnIcon width={16} height={16} aria-hidden />
        <span data-testid="share_viewers_count">{count}</span>
      </button>
      <div id={listId} role="tooltip" className={styles.list}>
        <Text as="span" size="sm" weight="semibold">
          {t("watching.list_title")}
        </Text>
        {count === 0 ? (
          <Text as="span" size="sm" className={styles.empty}>
            {t("watching.none")}
          </Text>
        ) : (
          <ul>
            {viewers.map((viewer) => (
              <li key={viewer.userId}>
                <Text as="span" size="sm">
                  {viewer.you ? t("watching.you") : viewer.name}
                </Text>
                {viewer.olderApp && (
                  <Text as="span" size="xs" className={styles.older}>
                    {t("watching.older_app")}
                  </Text>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
};

interface StreamPromptProps {
  userId: string;
  displayName: string;
  mxcAvatarUrl: string | undefined;
  onWatch: () => void;
  focusable: boolean;
  /** The tile's smaller side, which sizes the avatar; a small tile has room for the button only. */
  size: number;
}

/**
 * In place of a share nobody here watches yet: whose it is, and the button
 * that starts receiving it.
 */
export const StreamPrompt: FC<StreamPromptProps> = ({
  userId,
  displayName,
  mxcAvatarUrl,
  onWatch,
  focusable,
  size,
}) => {
  const { t } = useTranslation();
  const compact = size < 200;
  return (
    <div
      className={styles.prompt}
      data-compact={compact}
      data-testid="stream_prompt"
    >
      {!compact && (
        <>
          <Avatar
            id={userId}
            name={displayName}
            src={mxcAvatarUrl}
            size={Math.round(Math.min(96, size * 0.22))}
          />
          <Text as="span" size="md" weight="semibold" className={styles.title}>
            {t("watching.is_streaming", { name: displayName })}
          </Text>
        </>
      )}
      <Button
        className={styles.watch}
        kind="primary"
        size={compact ? "md" : "lg"}
        Icon={VisibilityOnIcon}
        onClick={(e) => {
          e.stopPropagation();
          onWatch();
        }}
        onDoubleClick={(e) => e.stopPropagation()}
        tabIndex={focusable ? undefined : -1}
        data-testid="watch_stream"
      >
        {t("watching.watch")}
      </Button>
    </div>
  );
};
