/*
Copyright 2026 InterCom contributors

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { type VideoProcessor } from "@element-hq/matrixrtc-sdk";

import { rotatedSize, type ShareRotation } from "../state/shareRotation";

/**
 * Turns a frame onto a canvas of the turned size. One per pipeline: it keeps
 * its canvas and, for WebGL, its program across frames.
 */
interface RotationKernel {
  draw(frame: VideoFrame, rotation: ShareRotation): OffscreenCanvas;
  close(): void;
}

const VERTEX = `#version 300 es
in vec2 p;
uniform mat2 turn;
out vec2 uv;
void main() {
  // The output's point p shows the input's point turn * p (y up), which the
  // texture, uploaded top row first, has at y down
  uv = (turn * p) * vec2(0.5, -0.5) + 0.5;
  gl_Position = vec4(p, 0.0, 1.0);
}`;

const FRAGMENT = `#version 300 es
precision mediump float;
in vec2 uv;
uniform sampler2D picture;
out vec4 colour;
void main() { colour = texture(picture, uv); }`;

/**
 * A quarter turn is an exact remapping of pixels: sampled at the texel
 * centres with NEAREST, nothing is blurred. Measured in Chromium 152 at 60
 * fps it costs a little more than the 2D canvas with a GPU and far more
 * without one (SwiftShader: 30 fps at 1080p), so it is only used when asked
 * for.
 */
function webglKernel(): RotationKernel | undefined {
  const canvas = new OffscreenCanvas(1, 1);
  const gl = canvas.getContext("webgl2", {
    alpha: false,
    antialias: false,
    depth: false,
    stencil: false,
    preserveDrawingBuffer: false,
    powerPreference: "high-performance",
  });
  if (!gl) return undefined;
  const shader = (type: number, source: string): WebGLShader => {
    const s = gl.createShader(type)!;
    gl.shaderSource(s, source);
    gl.compileShader(s);
    return s;
  };
  const program = gl.createProgram();
  gl.attachShader(program, shader(gl.VERTEX_SHADER, VERTEX));
  gl.attachShader(program, shader(gl.FRAGMENT_SHADER, FRAGMENT));
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return undefined;
  gl.useProgram(program);
  const buffer = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
  gl.bufferData(
    gl.ARRAY_BUFFER,
    new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]),
    gl.STATIC_DRAW,
  );
  const position = gl.getAttribLocation(program, "p");
  gl.enableVertexAttribArray(position);
  gl.vertexAttribPointer(position, 2, gl.FLOAT, false, 0, 0);
  const turn = gl.getUniformLocation(program, "turn");
  const texture = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, texture);
  for (const [name, value] of [
    [gl.TEXTURE_MIN_FILTER, gl.NEAREST],
    [gl.TEXTURE_MAG_FILTER, gl.NEAREST],
    [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE],
    [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE],
  ])
    gl.texParameteri(gl.TEXTURE_2D, name, value);
  let turned: ShareRotation | undefined;
  return {
    draw: (frame, rotation): OffscreenCanvas => {
      const { width, height } = rotatedSize(
        { width: frame.displayWidth, height: frame.displayHeight },
        rotation,
      );
      if (canvas.width !== width || canvas.height !== height) {
        canvas.width = width;
        canvas.height = height;
        gl.viewport(0, 0, width, height);
      }
      if (turned !== rotation) {
        turned = rotation;
        // Clockwise on the screen is clockwise with y down: with y up the
        // output's point p shows the input's point turned by +rotation
        const a = (rotation * Math.PI) / 180;
        const c = Math.round(Math.cos(a));
        const s = Math.round(Math.sin(a));
        // Column-major: [[c, -s], [s, c]]
        gl.uniformMatrix2fv(turn, false, [c, s, -s, c]);
      }
      gl.texImage2D(
        gl.TEXTURE_2D,
        0,
        gl.RGBA,
        gl.RGBA,
        gl.UNSIGNED_BYTE,
        frame,
      );
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      return canvas;
    },
    close: (): void => {
      gl.deleteTexture(texture);
      gl.deleteBuffer(buffer);
      gl.deleteProgram(program);
      gl.getExtension("WEBGL_lose_context")?.loseContext();
    },
  };
}

/**
 * Skia turns the frame, on the GPU where it has one: with a GPU it holds
 * 1080p and 1440p at 60 fps for about 6 and 30 % of one core more than
 * sending the frame as it is; without one it still does better than WebGL.
 */
function canvas2dKernel(): RotationKernel {
  const canvas = new OffscreenCanvas(1, 1);
  const context = canvas.getContext("2d", { alpha: false })!;
  return {
    draw: (frame, rotation): OffscreenCanvas => {
      const w = frame.displayWidth;
      const h = frame.displayHeight;
      const size = rotatedSize({ width: w, height: h }, rotation);
      if (canvas.width !== size.width || canvas.height !== size.height) {
        canvas.width = size.width;
        canvas.height = size.height;
      }
      context.setTransform(1, 0, 0, 1, 0, 0);
      context.translate(size.width / 2, size.height / 2);
      context.rotate((rotation * Math.PI) / 180);
      context.imageSmoothingEnabled = false;
      context.drawImage(frame, -w / 2, -h / 2);
      return canvas;
    },
    close: (): void => {},
  };
}

export type RotationKernelKind = "webgl" | "canvas2d";

/** The 2D canvas unless WebGL is asked for (and there), as it costs the least. */
function makeKernel(kind: RotationKernelKind | undefined): RotationKernel {
  return (kind === "webgl" && webglKernel()) || canvas2dKernel();
}

/** Whether this browser can turn a track's frames: Chromium's breakout box. */
export function canRotateVideo(): boolean {
  return (
    typeof MediaStreamTrackProcessor === "function" &&
    typeof MediaStreamTrackGenerator === "function" &&
    typeof OffscreenCanvas === "function"
  );
}

/**
 * The frames of one track after another, turned, out of one track: the
 * output stays the same across a new capture (another screen picked), so
 * that every sender it was handed to keeps it.
 */
interface Pipeline {
  output: MediaStreamTrack;
  /** Takes the frames from this track from now on. */
  feed(track: MediaStreamTrack): void;
  stop(): void;
}

function startPipeline(
  rotation: () => ShareRotation,
  kind: RotationKernelKind | undefined,
): Pipeline {
  const generator = new MediaStreamTrackGenerator({ kind: "video" });
  const writer = generator.writable.getWriter();
  let kernel: RotationKernel | undefined;
  let reading: AbortController | undefined;
  let stopped = false;

  const turn = (frame: VideoFrame): VideoFrame => {
    const by = rotation();
    if (by === 0) return frame;
    try {
      kernel ??= makeKernel(kind);
      const canvas = kernel.draw(frame, by);
      return new VideoFrame(canvas, {
        timestamp: frame.timestamp,
        ...(frame.duration !== null && { duration: frame.duration }),
      });
    } finally {
      frame.close();
    }
  };

  const feed = (track: MediaStreamTrack): void => {
    reading?.abort();
    if (stopped) return;
    const current = new AbortController();
    reading = current;
    // The encoder reads the hint off the track it is given
    if (track.contentHint) generator.contentHint = track.contentHint;
    const reader = new MediaStreamTrackProcessor({
      track: track as MediaStreamVideoTrack,
      // A late frame is dropped rather than queued: a share stays current
      maxBufferSize: 1,
    }).readable.getReader();
    current.signal.addEventListener("abort", () => {
      reader.cancel().catch(() => undefined);
    });
    void (async (): Promise<void> => {
      for (;;) {
        const { value: frame, done } = await reader.read();
        if (done) return;
        if (current.signal.aborted) {
          frame.close();
          return;
        }
        // Written frames are closed by the generator
        await writer.write(turn(frame));
      }
    })().catch(() => {
      // The track ended, or the processor was stopped: the share is over
    });
  };

  return {
    output: generator,
    feed,
    stop: (): void => {
      stopped = true;
      reading?.abort();
      writer.close().catch(() => undefined);
      generator.stop();
      kernel?.close();
    },
  };
}

/** A processor that turns a screen share's picture, the turn changing as it runs. */
export interface RotationProcessor extends VideoProcessor {
  rotation: ShareRotation;
}

/**
 * Turns the frames of a track by a quarter turn or more, for a screen whose
 * capturer hands its picture over sideways. The turn can change while the
 * processor runs; the output then changes shape, which the encoder follows.
 * On a new capture (another screen picked) the processor is restarted and
 * goes on with the same output track; the caller sets its turn anew.
 */
export function createRotationProcessor(
  initial: ShareRotation,
  kind?: RotationKernelKind,
): RotationProcessor {
  let pipeline: Pipeline | undefined;
  const processor: RotationProcessor = {
    name: "lattice-rotate",
    rotation: initial,
    init: async (track) => {
      pipeline ??= startPipeline(() => processor.rotation, kind);
      pipeline.feed(track);
      return Promise.resolve(pipeline.output);
    },
    restart: async (track) => processor.init(track),
    destroy: async () => {
      pipeline?.stop();
      pipeline = undefined;
      return Promise.resolve();
    },
  };
  return processor;
}
