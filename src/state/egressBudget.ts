/*
Copyright 2026 InterCom contributors

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { BehaviorSubject } from "rxjs";

import { type Behavior } from "./Behavior";

/**
 * How much the media server may send for one of our tracks, to all of its
 * viewers together, and where that figure comes from:
 *
 * - `server`: the homeserver's `.well-known/matrix/client`
 *   (`io.lattice.media.server_egress_budget_mbps`), which the host reads and
 *   hands over in the `intercomEgressBudgetMbps` URL parameter. Lattice
 *   Server publishes 80 % of its uplink there, so the figure is used as it
 *   is, as a ceiling for all of our tracks together (see
 *   `serverMemberBudget`).
 * - `config`: `media_quality.server_egress_budget_mbps` of `config.json`, the
 *   server's uplink, of which 80 % is shared between the viewers of a screen
 *   share's automatic bitrate (see `screenShareLimitsForBudget`).
 */
export interface EgressBudget {
  mbps: number;
  source: "server" | "config";
}

/** The most a server may say it can send, 100 Gbit/s; anything more is a mistake. */
export const MAX_EGRESS_BUDGET_MBPS = 100_000;

/** The URL parameter the host hands the server's budget over in. */
export const EGRESS_BUDGET_URL_PARAM = "intercomEgressBudgetMbps";

/**
 * Reads the `intercomEgressBudgetMbps` URL parameter: a plain decimal number
 * of Mbit/s, above 0 and at most {@link MAX_EGRESS_BUDGET_MBPS}. Anything
 * else (a sign, an exponent, words, nothing) is no budget, which leaves the
 * call as it is without one.
 */
export function parseEgressBudgetMbps(
  value: string | null | undefined,
): number | undefined {
  const text = value?.trim();
  if (!text || !/^\d+(\.\d+)?$/.test(text)) return undefined;
  const mbps = Number(text);
  return Number.isFinite(mbps) && mbps > 0 && mbps <= MAX_EGRESS_BUDGET_MBPS
    ? mbps
    : undefined;
}

/**
 * The budget a call works with: the server's where the host handed one over,
 * otherwise the configuration's where it sets one, otherwise none.
 */
export function egressBudget(
  serverMbps: number | undefined,
  configMbps: number | undefined,
): EgressBudget | undefined {
  if (serverMbps !== undefined && serverMbps > 0)
    return { mbps: serverMbps, source: "server" };
  if (configMbps !== undefined && configMbps > 0)
    return { mbps: configMbps, source: "config" };
  return undefined;
}

/** The pixels of a 1080p frame, which the floor is given for. */
export const PIXELS_1080P = 1920 * 1080;

/** Below this a 1080p track stops being usable; other sizes in proportion. */
export const SERVER_BUDGET_FLOOR_1080P_BPS = 1_500_000;

/** The least the server's budget takes a track of this many pixels down to. */
export function serverBudgetFloor(pixels: number): number {
  const known = Number.isFinite(pixels) && pixels > 0 ? pixels : PIXELS_1080P;
  return Math.round((SERVER_BUDGET_FLOOR_1080P_BPS * known) / PIXELS_1080P);
}

/** One of our video tracks as the server's budget counts it. */
export interface BudgetedTrack {
  /** What it would be sent at without the budget: what the user chose, or the default. */
  chosen: number;
  /** The pixels of a frame as it is sent, for its floor. */
  pixels: number;
}

export interface MemberBudgetInputs {
  /** The members the SFU sends a copy to: everybody in the call but us. */
  viewers: number;
  budgetMbps: number;
  /** The screen share, while one is on. */
  share?: BudgetedTrack;
  /**
   * Further screen shares sent at the same time, beside `share`: a member
   * may send several, which divide the budget like any other track.
   */
  otherShares?: readonly BudgetedTrack[];
  /** The camera's full layer, while the camera is on. */
  camera?: BudgetedTrack;
  /**
   * What the shares' audio is sent at, all of it together, which the budget
   * leaves as it is; 0 for none.
   */
  audio?: number;
}

/** The bitrates our tracks' full layers are limited to; a track not given has none. */
export interface MemberBudget {
  share?: number;
  /** Those of `otherShares`, in their order. */
  otherShares?: number[];
  camera?: number;
}

/**
 * The bitrates of our tracks' full layers under the server's budget. The SFU
 * sends a copy of each of our tracks to every viewer, so all of them
 * together get the budget divided by the number of viewers (one at the
 * least). The share's audio is taken off that first, as it is; the share
 * and the camera divide the rest in proportion to what they would be sent
 * at. Neither goes below the floor that keeps its picture usable
 * ({@link serverBudgetFloor}), the other getting what is left then, and
 * neither above what was chosen: the budget only ever lowers.
 */
export function serverMemberBudget({
  viewers,
  budgetMbps,
  share,
  otherShares = [],
  camera,
  audio = 0,
}: MemberBudgetInputs): MemberBudget {
  const perViewer =
    (budgetMbps * 1_000_000) / Math.max(1, viewers) - Math.max(0, audio);
  const [shareBitrate, cameraBitrate, ...others] = splitBudget(perViewer, [
    share,
    camera,
    ...otherShares,
  ]);
  return {
    ...(shareBitrate !== undefined && { share: shareBitrate }),
    ...(otherShares.length > 0 && {
      otherShares: others.map((bitrate) => bitrate ?? 0),
    }),
    ...(cameraBitrate !== undefined && { camera: cameraBitrate }),
  };
}

/**
 * Divides `allowance` between the tracks in proportion to what each would
 * be sent at. A track whose part would fall below its floor gets the floor
 * (or what it chose, if that is less), and the others divide what is left.
 */
function splitBudget(
  allowance: number,
  tracks: readonly (BudgetedTrack | undefined)[],
): (number | undefined)[] {
  const result: (number | undefined)[] = tracks.map(() => undefined);
  let left = Math.max(0, allowance);
  let open = tracks.flatMap((track, index) =>
    track === undefined
      ? []
      : [
          {
            index,
            chosen: track.chosen,
            least: Math.min(track.chosen, serverBudgetFloor(track.pixels)),
          },
        ],
  );
  while (open.length > 0) {
    const total = open.reduce((sum, track) => sum + track.chosen, 0);
    if (total <= left) {
      for (const track of open) result[track.index] = Math.round(track.chosen);
      break;
    }
    const part = (chosen: number): number => (left * chosen) / total;
    const pinned = open.filter((track) => part(track.chosen) < track.least);
    if (pinned.length === 0) {
      for (const track of open)
        result[track.index] = Math.round(part(track.chosen));
      break;
    }
    for (const track of pinned) {
      result[track.index] = Math.round(track.least);
      left = Math.max(0, left - track.least);
    }
    open = open.filter((track) => !pinned.includes(track));
  }
  return result;
}

/**
 * The server's budget as the share dialog shows it: the budget, who would
 * watch, and the camera that a share would divide it with.
 */
export interface ServerShareBudget {
  mbps: number;
  viewers: number;
  camera?: BudgetedTrack;
  /** Our shares already on, which a further one divides the budget with. */
  shares?: BudgetedTrack[];
}

const serverShareBudgetSubject$ = new BehaviorSubject<ServerShareBudget | null>(
  null,
);

/**
 * The server's budget and the number of viewers a share would have now, for
 * the share dialog; null where the budget is not the server's or there is no
 * call.
 */
export const serverShareBudget$: Behavior<ServerShareBudget | null> =
  serverShareBudgetSubject$;

function sameTracks(a: BudgetedTrack[], b: BudgetedTrack[]): boolean {
  return (
    a.length === b.length &&
    a.every((t, i) => t.chosen === b[i].chosen && t.pixels === b[i].pixels)
  );
}

export function setServerShareBudget(budget: ServerShareBudget | null): void {
  const now = serverShareBudgetSubject$.value;
  if (
    now?.mbps === budget?.mbps &&
    now?.viewers === budget?.viewers &&
    now?.camera?.chosen === budget?.camera?.chosen &&
    now?.camera?.pixels === budget?.camera?.pixels &&
    sameTracks(now?.shares ?? [], budget?.shares ?? [])
  )
    return;
  serverShareBudgetSubject$.next(budget);
}

/**
 * What the server's budget currently lowers our tracks to, in bits per
 * second, for the host's connection card; a track the budget leaves alone has
 * nothing.
 */
export interface ServerLimits {
  share?: number;
  camera?: number;
}
