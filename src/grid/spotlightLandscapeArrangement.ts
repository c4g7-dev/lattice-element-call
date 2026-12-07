/*
Copyright 2026 InterCom contributors

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

/**
 * How much of the call's top and bottom the controls cover when they are drawn
 * over the tiles (an edge-to-edge layout), whether or not they are showing at
 * the moment: what is laid out against it does not move when they come and go.
 */
export interface ControlsClearance {
  top: number;
  bottom: number;
}

export const noClearance: ControlsClearance = { top: 0, bottom: 0 };

/**
 * Where the spotlight and the strip of the landscape spotlight layout go. The
 * numbers are those of SpotlightLandscapeLayout.module.css: the gap, the
 * strip's tiles and the spotlight's widest and narrowest shape.
 */
export interface SpotlightLandscapeArrangement {
  /** The width of the spotlight's column. */
  spotlightWidth: number;
  /** How many tiles the strip has side by side. */
  stripColumns: number;
  /** The width of the strip's column. */
  stripWidth: number;
  /**
   * The space kept above and below the strip's tiles, which are centred in
   * what is left: they end above the controls, and a strip too long for the
   * call can be scrolled clear of them.
   */
  stripPadding: { start: number; end: number };
  /** The space either side of the spotlight and the strip, as one group. */
  inlineInset: number;
  /**
   * How much of the bottom of the spotlight's tile the controls cover: its
   * name and buttons are kept above that.
   */
  spotlightClearance: number;
}

export const gap = 20;
export const stripTileWidth = 180;
export const stripTileHeight = 135;
const spotlightMaxAspect = 17 / 9;
const spotlightMinAspect = 4 / 3;

/**
 * Arranges the large tile and the strip beside it in a space of the given
 * size, with the given number of tiles in the strip.
 *
 * The spotlight takes the width it can use: no more than its widest shape at
 * the full height. Width it cannot use goes first to more columns in the
 * strip, when the strip is too long for the height, and the rest is shared
 * equally either side, so that the spotlight and the strip stay side by side
 * with the usual gap between them instead of the strip being pushed to the
 * far edge.
 */
export function arrangeSpotlightLandscape(
  width: number,
  height: number,
  stripTiles: number,
  clearance: ControlsClearance = noClearance,
): SpotlightLandscapeArrangement {
  const spotlightNatural = height * spotlightMaxAspect;

  // As many rows as fit between the controls, at least one
  const rowsThatFit = Math.max(
    1,
    Math.floor(
      (height - clearance.top - clearance.bottom + gap) /
        (stripTileHeight + gap),
    ),
  );
  const columnsNeeded = Math.max(1, Math.ceil(stripTiles / rowsThatFit));
  // More columns only out of width that the spotlight could not use anyway
  const spare =
    width - 3 * gap - stripTileWidth - Math.min(spotlightNatural, width);
  const extraColumns = Math.max(0, Math.floor(spare / (stripTileWidth + gap)));
  const stripColumns = Math.min(columnsNeeded, 1 + extraColumns);
  const stripWidth = stripColumns * stripTileWidth + (stripColumns - 1) * gap;

  const spotlightWidth = Math.max(
    0,
    Math.min(width - 3 * gap - stripWidth, spotlightNatural),
  );
  const inlineInset = Math.max(
    gap,
    (width - spotlightWidth - gap - stripWidth) / 2,
  );

  // The strip's tiles: centred in the height, unless that puts them under
  // the controls, in which case as close to the middle as they can be
  const rows = stripTiles > 0 ? Math.ceil(stripTiles / stripColumns) : 0;
  const stripHeight = rows > 0 ? rows * stripTileHeight + (rows - 1) * gap : 0;
  let stripPadding: SpotlightLandscapeArrangement["stripPadding"];
  if (stripHeight > height - clearance.top - clearance.bottom) {
    // Too long: it starts below the controls at the top and scrolls clear of
    // those at the bottom
    stripPadding = { start: clearance.top, end: clearance.bottom };
  } else {
    // The tiles are centred between the two paddings
    const centred = (height - stripHeight) / 2;
    const top = Math.min(
      Math.max(centred, clearance.top),
      height - clearance.bottom - stripHeight,
    );
    stripPadding =
      top >= centred
        ? { start: 2 * top + stripHeight - height, end: 0 }
        : { start: 0, end: height - stripHeight - 2 * top };
  }

  // The spotlight's tile is as wide as its column and centred in the height
  const spotlightHeight = Math.min(height, spotlightWidth / spotlightMinAspect);
  const spotlightClearance = Math.max(
    0,
    clearance.bottom - (height - spotlightHeight) / 2,
  );

  return {
    spotlightWidth,
    stripColumns,
    stripWidth,
    stripPadding,
    inlineInset,
    spotlightClearance,
  };
}
