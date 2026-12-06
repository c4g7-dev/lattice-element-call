/*
Copyright 2024 New Vector Ltd.

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { type CSSProperties, type FC, type ReactNode } from "react";
import classNames from "classnames";

import { type Bounds, type CallLayout } from "./CallLayout";
import {
  arrangeSpotlightLandscape,
  type ControlsClearance,
  noClearance,
} from "./spotlightLandscapeArrangement";
import { type SpotlightLandscapeLayout as SpotlightLandscapeLayoutModel } from "../state/layout-types.ts";
import styles from "./SpotlightLandscapeLayout.module.css";
import { useUpdateLayout, useVisibleTiles } from "./Grid";
import { type MediaViewModel } from "../state/media/MediaViewModel.ts";
import { type Behavior, constant } from "../state/Behavior.ts";
import { useBehavior } from "../useBehavior.ts";

/**
 * An implementation of the "spotlight landscape" layout, in which the spotlight
 * tile takes up most of the space on the left, and the grid of participants is
 * shown as a scrolling rail on the right (after any screen shares that have a
 * tile of their own).
 */
export const makeSpotlightLandscapeLayout: CallLayout<
  SpotlightLandscapeLayoutModel
> = ({ minBounds$, controlsClearance$ }) => ({
  foreground: "scrolling",

  fixed: function SpotlightLandscapeLayoutFixed({
    ref,
    model,
    Slot,
  }): ReactNode {
    useUpdateLayout();
    const style = useArrangement(minBounds$, controlsClearance$, model);

    return (
      <div ref={ref} className={styles.layer} style={style}>
        <div className={styles.spotlight}>
          <Slot
            className={styles.slot}
            id="spotlight"
            model={model.spotlight.vm}
          />
        </div>
        <div className={styles.grid} />
      </div>
    );
  },

  scrolling: function SpotlightLandscapeLayoutScrolling({
    ref,
    model,
    Slot,
  }): ReactNode {
    useUpdateLayout();
    useVisibleTiles(model.setVisibleTiles);
    const style = useArrangement(minBounds$, controlsClearance$, model);

    return (
      <div ref={ref} className={styles.layer} style={style}>
        <SpotlightSlot media$={model.spotlight.vm.media$} />
        <div className={styles.grid}>
          {model.shares.map((share) => (
            <Slot
              key={share.id}
              className={styles.slot}
              id={share.id}
              model={share.vm}
            />
          ))}
          {model.grid.map((m) => (
            <Slot key={m.id} className={styles.slot} id={m.id} model={m} />
          ))}
        </div>
      </div>
    );
  },
});

const noControlsClearance$ = constant(noClearance);

/**
 * The spotlight and the strip as one group, the strip clear of the controls
 * (InterCom): the same in both layers, so that the slots of the one line up
 * with those of the other.
 */
function useArrangement(
  minBounds$: Behavior<Bounds>,
  controlsClearance$: Behavior<ControlsClearance> | undefined,
  model: SpotlightLandscapeLayoutModel,
): CSSProperties {
  const { width, height } = useBehavior(minBounds$);
  const clearance = useBehavior(controlsClearance$ ?? noControlsClearance$);
  const a = arrangeSpotlightLandscape(
    width,
    height,
    model.shares.length + model.grid.length,
    clearance,
  );
  return {
    "--spotlight-width": `${a.spotlightWidth}px`,
    "--strip-width": `${a.stripWidth}px`,
    "--strip-padding-start": `${a.stripPadding.start}px`,
    "--strip-padding-end": `${a.stripPadding.end}px`,
  } as CSSProperties;
}

interface SpotlightSlotProps {
  media$: Behavior<MediaViewModel[]>;
}

// This component isolates the subscription to the spotlight media so that it
// can change without causing the whole layout to re-render
const SpotlightSlot: FC<SpotlightSlotProps> = ({ media$ }) => {
  const withIndicators = useBehavior(media$).length > 1;
  return (
    <div
      className={classNames(styles.spotlight, {
        [styles.withIndicators]: withIndicators,
      })}
    />
  );
};
