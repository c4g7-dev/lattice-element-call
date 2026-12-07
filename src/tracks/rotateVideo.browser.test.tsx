/*
Copyright 2026 InterCom contributors

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { afterEach, describe, expect, it } from "vitest";
import { LocalVideoTrack } from "livekit-client";
// The adapter the SDK hands a processor to LiveKit with
import { toLivekitProcessor } from "@element-hq/matrixrtc-sdk";

import {
  createRotationProcessor,
  type RotationKernelKind,
} from "./rotateVideo";
import { type ShareRotation } from "../state/shareRotation";

type Colour = "red" | "green" | "blue" | "white";
const RGB: Record<Colour, string> = {
  red: "#ff0000",
  green: "#00ff00",
  blue: "#0000ff",
  white: "#ffffff",
};

const stops: (() => void)[] = [];
afterEach(() => {
  for (const stop of stops.splice(0)) stop();
});

/**
 * A synthetic screen: four quadrants, red top left, green top right, blue
 * bottom left, white bottom right, redrawn at 30 fps.
 */
function screen(width: number, height: number): MediaStreamTrack {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d")!;
  const draw = (): void => {
    const w = width / 2;
    const h = height / 2;
    context.fillStyle = RGB.red;
    context.fillRect(0, 0, w, h);
    context.fillStyle = RGB.green;
    context.fillRect(w, 0, w, h);
    context.fillStyle = RGB.blue;
    context.fillRect(0, h, w, h);
    context.fillStyle = RGB.white;
    context.fillRect(w, h, w, h);
    // A pixel that changes, so that every frame is a new one
    context.fillStyle = `rgb(${Date.now() % 255},0,0)`;
    context.fillRect(0, 0, 1, 1);
  };
  draw();
  const timer = setInterval(draw, 33);
  const track = canvas.captureStream(30).getVideoTracks()[0];
  // As a screen share is sent: the encoder keeps the size
  track.contentHint = "detail";
  stops.push(() => {
    clearInterval(timer);
    track.stop();
  });
  return track;
}

function colourAt(data: Uint8ClampedArray): Colour | "?" {
  const [r, g, b] = data;
  const hi = (v: number): boolean => v > 170;
  const lo = (v: number): boolean => v < 85;
  if (hi(r) && hi(g) && hi(b)) return "white";
  if (hi(r) && lo(g) && lo(b)) return "red";
  if (lo(r) && hi(g) && lo(b)) return "green";
  if (lo(r) && lo(g) && hi(b)) return "blue";
  return "?";
}

interface Seen {
  width: number;
  height: number;
  /** Top left, top right, bottom left, bottom right. */
  corners: (Colour | "?")[];
}

/**
 * A frame of a track past the first few, as seen at its corners: the first
 * of the size wanted, where one is, within a few seconds of frames.
 */
async function look(
  track: MediaStreamTrack,
  skip = 3,
  size?: [number, number],
): Promise<Seen> {
  const reader = new MediaStreamTrackProcessor({
    track: track as MediaStreamVideoTrack,
  }).readable.getReader();
  try {
    for (let i = 0; ; i++) {
      const { value: frame, done } = await reader.read();
      if (done) throw new Error("The track ended");
      const wrongSize =
        size !== undefined &&
        (frame.displayWidth !== size[0] || frame.displayHeight !== size[1]);
      if (i < skip || (wrongSize && i < 150)) {
        frame.close();
        continue;
      }
      const width = frame.displayWidth;
      const height = frame.displayHeight;
      const canvas = new OffscreenCanvas(width, height);
      const context = canvas.getContext("2d")!;
      context.drawImage(frame, 0, 0);
      frame.close();
      const at = (x: number, y: number): Colour | "?" =>
        colourAt(context.getImageData(x, y, 1, 1).data);
      const inset = 8;
      return {
        width,
        height,
        corners: [
          at(inset, inset + 2),
          at(width - inset, inset),
          at(inset, height - inset),
          at(width - inset, height - inset),
        ],
      };
    }
  } finally {
    reader.releaseLock();
  }
}

// Where each quadrant of the picture ends up, turned clockwise
const TURNED: Record<ShareRotation, Colour[]> = {
  0: ["red", "green", "blue", "white"],
  90: ["blue", "red", "white", "green"],
  180: ["white", "blue", "green", "red"],
  270: ["green", "white", "red", "blue"],
};

describe.each<RotationKernelKind>(["webgl", "canvas2d"])(
  "turning a screen's picture (%s)",
  (kind) => {
    it.each<ShareRotation>([90, 180, 270])(
      "turns it %i° clockwise, sides and all",
      async (rotation) => {
        const processor = createRotationProcessor(rotation, kind);
        stops.push(() => void processor.destroy());
        const output = await processor.init(screen(640, 360));
        const seen = await look(output);
        expect(seen.corners).toEqual(TURNED[rotation]);
        expect([seen.width, seen.height]).toEqual(
          rotation === 180 ? [640, 360] : [360, 640],
        );
      },
    );

    it("follows a turn changed while it runs", async () => {
      const processor = createRotationProcessor(90, kind);
      stops.push(() => void processor.destroy());
      const output = await processor.init(screen(640, 360));
      expect((await look(output)).width).toBe(360);
      processor.rotation = 180;
      const seen = await look(output);
      expect(seen.corners).toEqual(TURNED[180]);
      expect(seen.width).toBe(640);
    });

    it("keeps its output for a new capture", async () => {
      const processor = createRotationProcessor(90, kind);
      stops.push(() => void processor.destroy());
      const output = await processor.init(screen(640, 360));
      await look(output);
      const again = await processor.restart(screen(1280, 720));
      expect(again).toBe(output);
      const seen = await look(output);
      expect([seen.width, seen.height]).toEqual([720, 1280]);
      expect(seen.corners).toEqual(TURNED[90]);
    });
  },
);

/** Two peer connections on this machine, the first sending to the second. */
async function loopback(track: MediaStreamTrack): Promise<{
  sender: RTCRtpSender;
  received: MediaStreamTrack;
  transceivers: () => number;
}> {
  const a = new RTCPeerConnection();
  const b = new RTCPeerConnection();
  stops.push(() => {
    a.close();
    b.close();
  });
  a.onicecandidate = (e): void => void b.addIceCandidate(e.candidate);
  b.onicecandidate = (e): void => void a.addIceCandidate(e.candidate);
  const received = new Promise<MediaStreamTrack>((resolve) => {
    b.ontrack = (e): void => resolve(e.track);
  });
  const sender = a.addTrack(track, new MediaStream([track]));
  await a.setLocalDescription();
  await b.setRemoteDescription(a.localDescription!);
  await b.setLocalDescription();
  await a.setRemoteDescription(b.localDescription!);
  return {
    sender,
    received: await received,
    transceivers: (): number => a.getTransceivers().length,
  };
}

describe("a turned screen share sent over WebRTC", () => {
  it("reaches the viewer upright, and goes on through another source picked in its place", async () => {
    const first = screen(640, 360);
    const track = new LocalVideoTrack(first, undefined, false);
    stops.push(() => track.stop());
    const { sender, received, transceivers } = await loopback(first);
    track.sender = sender;

    // Turned as the share controls do it, through LiveKit's processor path
    const processor = createRotationProcessor(90);
    await track.setProcessor(toLivekitProcessor(processor));
    expect(sender.track).toBe(track.getProcessor()?.processedTrack);
    let seen = await look(received, 10, [360, 640]);
    expect([seen.width, seen.height]).toEqual([360, 640]);
    expect(seen.corners).toEqual(TURNED[90]);

    // Another screen picked: the same sender, the same output track
    const output = sender.track;
    await track.replaceTrack(screen(1280, 720), { userProvidedTrack: false });
    expect(sender.track).toBe(output);
    expect(transceivers()).toBe(1);
    expect(first.readyState).toBe("ended");
    seen = await look(received, 10, [720, 1280]);
    expect([seen.width, seen.height]).toEqual([720, 1280]);

    // And untouched without the processor, still on the same sender
    await track.stopProcessor();
    seen = await look(received, 10, [1280, 720]);
    expect([seen.width, seen.height]).toEqual([1280, 720]);
    expect(seen.corners).toEqual(TURNED[0]);
    expect(transceivers()).toBe(1);
  });
});
