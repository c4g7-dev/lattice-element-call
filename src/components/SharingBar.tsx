/*
Copyright 2026 InterCom contributors

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { type FC } from "react";
import { useTranslation } from "react-i18next";
import { Button, Tooltip } from "@vector-im/compound-web";
import {
  EditIcon,
  StopSolidIcon,
} from "@vector-im/compound-design-tokens/assets/web/icons";
import classNames from "classnames";

import styles from "./SharingBar.module.css";
import { type OwnShare } from "../state/CallViewModel/CallViewModel";
import { useBehavior } from "../useBehavior";
import { liveShares$ } from "../state/liveShare";
import { ShareViewers } from "../tile/ShareWatch";
import { sharedSourceName } from "./ScreenShareDialog";

interface Props {
  /** Our shares that are on; the bar shows only for two or more. */
  shares: OwnShare[];
  /** Opens Edit stream of one share; absent where no dialog can show. */
  onEdit?: (share: number) => void;
  className?: string;
}

/**
 * Our shares while we send several, above the call's controls: each with
 * what it shows, who sees it, its Edit stream and its own stop.
 */
export const SharingBar: FC<Props> = ({ shares, onEdit, className }) => {
  const { t } = useTranslation();
  const live = useBehavior(liveShares$);
  if (shares.length < 2) return null;
  return (
    <ul
      className={classNames(styles.bar, className)}
      aria-label={t("screen_share_options.sharing_bar")}
      data-testid="sharing_bar"
    >
      {shares.map((share) => {
        const controls = live.get(share.share);
        const source = controls && sharedSourceName(controls);
        return (
          <SharingBarItem
            key={share.share}
            share={share}
            source={source}
            onEdit={onEdit}
          />
        );
      })}
    </ul>
  );
};

const SharingBarItem: FC<{
  share: OwnShare;
  source?: string;
  onEdit?: (share: number) => void;
}> = ({ share, source, onEdit }) => {
  const { t } = useTranslation();
  const viewers = useBehavior(share.viewers$);
  const name = t("screen_share_options.share_name", { number: share.share });
  const edit = t("screen_share_options.edit_share", { number: share.share });
  const stop = t("screen_share_options.stop_share", { number: share.share });
  return (
    <li className={styles.item} data-testid={`sharing_bar_${share.share}`}>
      <span className={styles.label}>
        <span className={styles.name}>{name}</span>
        {source !== undefined && (
          <span className={styles.source} title={source}>
            {source}
          </span>
        )}
      </span>
      <ShareViewers viewers={viewers} placement="above" />
      {onEdit !== undefined && (
        <Tooltip label={edit}>
          <Button
            iconOnly
            kind="tertiary"
            size="md"
            Icon={EditIcon}
            aria-label={edit}
            onClick={() => onEdit(share.share)}
            data-testid={`sharing_bar_edit_${share.share}`}
          />
        </Tooltip>
      )}
      <Tooltip label={stop}>
        <Button
          iconOnly
          kind="tertiary"
          size="md"
          destructive
          Icon={StopSolidIcon}
          aria-label={stop}
          onClick={share.stop}
          data-testid={`sharing_bar_stop_${share.share}`}
        />
      </Tooltip>
    </li>
  );
};
