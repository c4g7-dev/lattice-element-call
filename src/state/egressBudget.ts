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
 *   is, as a ceiling for the screen share and the camera alike.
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

export interface ServerBudgetInputs {
  /** What the track would be sent at without the budget: what the user chose, or the default. */
  chosen: number;
  /** The pixels of a frame as it is sent. */
  pixels: number;
  /** The members the SFU sends a copy to: everybody in the call but us. */
  viewers: number;
  budgetMbps: number;
}

/**
 * The bitrate of a track's full layer under the server's budget. The SFU
 * sends one copy to every viewer, so the track gets the budget divided by
 * the number of them (one at the least). It never goes below a floor that
 * keeps the picture usable ({@link serverBudgetFloor}), and never above what
 * was chosen: the budget only ever lowers.
 */
export function serverBudgetBitrate({
  chosen,
  pixels,
  viewers,
  budgetMbps,
}: ServerBudgetInputs): number {
  const perViewer = (budgetMbps * 1_000_000) / Math.max(1, viewers);
  return Math.round(
    Math.min(chosen, Math.max(perViewer, serverBudgetFloor(pixels))),
  );
}

/** The server's budget as the share dialog shows it: the budget and who would watch. */
export interface ServerShareBudget {
  mbps: number;
  viewers: number;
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

export function setServerShareBudget(budget: ServerShareBudget | null): void {
  const now = serverShareBudgetSubject$.value;
  if (now?.mbps === budget?.mbps && now?.viewers === budget?.viewers) return;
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
