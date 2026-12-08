/*
Copyright 2026 Element Creations Ltd.

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { EventEmitter } from "events";
import {
  ConnectionState,
  LocalParticipant,
  type LocalTrack,
  type LocalTrackPublication,
  LocalVideoTrack,
  ParticipantEvent,
  type Room as LivekitRoom,
  Track,
  type TrackPublishOptions,
} from "livekit-client";
import { logger } from "matrix-js-sdk/lib/logger";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import {
  type HandedOverTrack,
  type LocalMedia,
  type PublishRequest,
  type VideoCaptureSettings,
  type VideoProcessor,
} from "../../media-api";
import { flushPromises } from "../../utils/test";
import { type DesiredMedia, Publisher } from "./Publisher";
import { type LivekitProcessor } from "./videoProcessor";

describe("Publisher", () => {
  describe("setAudioOutputDevice", () => {
    it("switches the room's output while the room is still connecting", async () => {
      const { room, switchActiveDevice } = fakeRoom(ConnectionState.Connecting);
      const publisher = new Publisher(room, new Map(), logger);

      await publisher.setAudioOutputDevice("speaker");
      expect(switchActiveDevice).toHaveBeenCalledWith("audiooutput", "speaker");
    });

    it("leaves a room alone that already plays on the device", async () => {
      const { room, switchActiveDevice } = fakeRoom(
        ConnectionState.Connected,
        "speaker",
      );
      const publisher = new Publisher(room, new Map(), logger);

      await publisher.setAudioOutputDevice("speaker");
      expect(switchActiveDevice).not.toHaveBeenCalled();
    });

    it("rejects where the room cannot switch", async () => {
      const { room, switchActiveDevice } = fakeRoom(ConnectionState.Connected);
      switchActiveDevice.mockRejectedValue(new Error("no setSinkId"));
      const publisher = new Publisher(room, new Map(), logger);

      await expect(publisher.setAudioOutputDevice("speaker")).rejects.toThrow(
        "no setSinkId",
      );
    });
  });

  // The publisher drives a real LocalParticipant, so that LiveKit's own
  // bookkeeping of pending publications is part of what is tested; only the
  // device access and the signalling are faked.
  describe("publishing", () => {
    let participant: LocalParticipant;
    let room: LivekitRoom;
    let desired: DesiredMedia;
    let publisher: Publisher;
    // Resolved by default; a test takes hold of it to stretch the track creation
    let createTracksLock: Promise<void>;

    const microphone: PublishRequest = { source: "microphone" };
    const camera: PublishRequest = { source: "camera" };

    function want(...requests: PublishRequest[]): void {
      for (const request of requests)
        desired.set(request.source, { request, enabled: true });
    }

    function track(source: Track.Source): LocalTrack | undefined {
      return participant.getTrackPublication(source)?.track;
    }

    beforeEach(() => {
      createTracksLock = Promise.resolve();
      participant = fakeLocalParticipant(async () => createTracksLock);
      room = {
        options: {},
        setE2EEEnabled: () => undefined,
        localParticipant: participant,
      } as unknown as LivekitRoom;
      desired = new Map();
      publisher = new Publisher(room, desired, logger);
    });

    afterEach(async () => {
      await publisher.destroy();
    });

    it("creates no tracks where everything starts muted, to spare the permission prompt", async () => {
      want(microphone, camera);
      desired.get("microphone")!.enabled = false;
      desired.get("camera")!.enabled = false;

      publisher.start();
      await flushPromises();

      expect(participant.createTracks).not.toHaveBeenCalled();
    });

    it("creates both with the options of requests made since the join", async () => {
      const processor: VideoProcessor = {
        name: "effect",
        init: vi.fn(),
        restart: vi.fn(),
        destroy: vi.fn(),
      };
      want(microphone, { source: "camera", deviceId: "front", processor });

      publisher.start();
      await flushPromises();

      expect(room.options.videoCaptureDefaults).toMatchObject({
        deviceId: "front",
        processor: expect.objectContaining({ source: processor }),
      });
    });

    it("asks for the camera and the microphone in one call", async () => {
      const enableBoth = vi.spyOn(participant, "enableCameraAndMicrophone");
      want(microphone, camera);

      publisher.start();
      await flushPromises();

      expect(enableBoth).toHaveBeenCalledOnce();
      expect(participant.createTracks).toHaveBeenCalledOnce();
      expect(participant.createTracks).toHaveBeenCalledWith({
        audio: true,
        video: true,
      });
    });

    it.each([
      { enabled: microphone, muted: camera, options: { audio: true } },
      { enabled: camera, muted: microphone, options: { video: true } },
    ])(
      "creates only the $enabled.source where the $muted.source is muted",
      async ({ enabled, muted, options }) => {
        want(enabled, muted);
        desired.get(muted.source)!.enabled = false;

        publisher.start();
        await flushPromises();

        expect(participant.createTracks).toHaveBeenCalledOnce();
        expect(participant.createTracks).toHaveBeenCalledWith(options);
      },
    );

    it("starts again at most once", async () => {
      want(microphone);

      publisher.start();
      publisher.start();
      await flushPromises();

      expect(participant.createTracks).toHaveBeenCalledOnce();
    });

    it("keeps the upstream paused until the member publishes", async () => {
      want(microphone);

      publisher.start();
      await flushPromises();

      const microphoneTrack = track(Track.Source.Microphone);
      expect(microphoneTrack).toBeDefined();
      expect(microphoneTrack!.pauseUpstream).toHaveBeenCalled();
      expect(microphoneTrack!.isUpstreamPaused).toBe(true);
    });

    it("resumes the upstream once the member publishes", async () => {
      want(camera);
      publisher.start();
      await flushPromises();
      expect(track(Track.Source.Camera)!.isUpstreamPaused).toBe(true);

      await publisher.startPublishing();

      expect(track(Track.Source.Camera)!.isUpstreamPaused).toBe(false);
    });

    it("pauses the upstream again when the member stops publishing", async () => {
      want(camera);
      publisher.start();
      await flushPromises();
      await publisher.startPublishing();

      await publisher.stopPublishing();

      expect(track(Track.Source.Camera)!.isUpstreamPaused).toBe(true);
    });

    it("leaves a track published while it publishes, paused or not", async () => {
      want(microphone);
      await publisher.startPublishing();

      publisher.start();
      await flushPromises();

      expect(track(Track.Source.Microphone)!.isUpstreamPaused).toBe(false);
    });

    it("mutes and unmutes a track", async () => {
      want(microphone);
      publisher.start();
      await flushPromises();
      await publisher.startPublishing();

      await expect(publisher.setEnabled("microphone", false)).resolves.toBe(
        false,
      );
      expect(track(Track.Source.Microphone)!.isMuted).toBe(true);

      await expect(publisher.setEnabled("microphone", true)).resolves.toBe(
        true,
      );
      expect(track(Track.Source.Microphone)!.isMuted).toBe(false);
    });

    it("keeps the upstream paused when a track is unmuted before the member publishes", async () => {
      want(microphone);
      publisher.start();
      await flushPromises();
      await publisher.setEnabled("microphone", false);

      await publisher.setEnabled("microphone", true);

      expect(track(Track.Source.Microphone)!.isUpstreamPaused).toBe(true);
    });

    it("reports the state LiveKit is left in where a mute fails", async () => {
      want(camera);
      publisher.start();
      await flushPromises();
      vi.spyOn(participant, "setCameraEnabled").mockRejectedValueOnce(
        new Error("device gone"),
      );

      await expect(publisher.setEnabled("camera", false)).resolves.toBe(true);
    });

    it("reports a screen share that was never published as muted", async () => {
      await expect(publisher.setEnabled("screenShare", true)).resolves.toBe(
        false,
      );
    });

    // Creating the tracks takes a while, and the host may mute in the
    // meantime: LiveKit's setMicrophoneEnabled(false) does not see a track
    // that is still pending, so the publisher has to apply the mute once the
    // track is published.
    it("mutes a track that was muted while it was being created", async () => {
      want(microphone);
      const lock = Promise.withResolvers<void>();
      createTracksLock = lock.promise;

      publisher.start();
      await publisher.startPublishing();
      desired.get("microphone")!.enabled = false;
      void publisher.setEnabled("microphone", false);
      await flushPromises();
      expect(track(Track.Source.Microphone)).toBeUndefined();

      lock.resolve();
      await flushPromises();
      await flushPromises();

      const microphoneTrack = track(Track.Source.Microphone);
      expect(microphoneTrack).toBeDefined();
      expect(microphoneTrack!.isMuted).toBe(true);
    });

    it("publishes a request on its own once started", async () => {
      want(microphone);
      publisher.start();
      await flushPromises();

      const publication = await publisher.publish(camera);

      expect(publication?.source).toBe(Track.Source.Camera);
      expect(track(Track.Source.Camera)!.isUpstreamPaused).toBe(true);
    });

    it("unpublishes a source and stops its track", async () => {
      want(microphone, camera);
      publisher.start();
      await flushPromises();
      const cameraTrack = track(Track.Source.Camera)!;

      await publisher.unpublish("camera");

      expect(participant.unpublishTrack).toHaveBeenCalledWith(
        cameraTrack,
        true,
      );
      expect(track(Track.Source.Camera)).toBeUndefined();
      expect(track(Track.Source.Microphone)).toBeDefined();
    });

    describe("screen share", () => {
      function captured(
        settings: MediaTrackSettings,
        withAudio = false,
      ): LocalTrack[] {
        const video = Object.assign(fakeLocalTrack(Track.Source.ScreenShare), {
          kind: Track.Kind.Video,
          mediaStreamTrack: { getSettings: () => settings, contentHint: "" },
        });
        const audio = Object.assign(
          fakeLocalTrack(Track.Source.ScreenShareAudio),
          { kind: Track.Kind.Audio },
        );
        return withAudio ? [video, audio] : [video];
      }
      const sharp: PublishRequest = {
        source: "screenShare",
        audio: { kind: "device", deviceId: "monitor" },
        capture: {
          resolution: { width: 0, height: 0, frameRate: 30 },
          maxFramerate: 30,
          autoBitrate: {
            base: 4_000_000,
            bitsPerPixel: 3,
            min: 6_000_000,
            max: 30_000_000,
          },
          codec: "vp8",
          contentHint: "detail",
          simulcast: false,
          degradationPreference: "maintain-resolution",
        },
      };
      let device: MediaStreamTrack;
      let getUserMedia: ReturnType<typeof vi.fn>;

      beforeEach(() => {
        device = fakeMediaStreamTrack("audio");
        getUserMedia = vi.fn(async () =>
          Promise.resolve({ getAudioTracks: () => [device] }),
        );
        vi.stubGlobal("navigator", { mediaDevices: { getUserMedia } });
        // A raw device track takes its source from the options
        const publishTrack = vi.mocked(participant.publishTrack);
        const publishLocalTrack = publishTrack.getMockImplementation()!;
        publishTrack.mockImplementation(async (t, options) =>
          "source" in t
            ? publishLocalTrack(t, options)
            : publishLocalTrack(
                Object.assign(fakeLocalTrack(options!.source!), {
                  mediaStreamTrack: t,
                }),
                options,
              ),
        );
      });

      afterEach(() => {
        vi.unstubAllGlobals();
      });

      it("captures at the native size and publishes one sharp layer sized to it", async () => {
        const createScreenTracks = vi
          .spyOn(participant, "createScreenTracks")
          .mockResolvedValue(captured({ width: 2560, height: 1440 }));

        await publisher.publish(sharp);

        expect(createScreenTracks).toHaveBeenCalledWith(
          expect.objectContaining({
            resolution: { width: 0, height: 0 },
            contentHint: "detail",
            audio: false,
          }),
        );
        const [video, options] = vi.mocked(participant.publishTrack).mock
          .calls[0];
        expect(options).toEqual({
          source: Track.Source.ScreenShare,
          screenShareEncoding: {
            maxBitrate: 15_059_200,
            maxFramerate: 30,
            priority: "high",
          },
          videoCodec: "vp8",
          simulcast: false,
          degradationPreference: "maintain-resolution",
        });
        // Whatever LiveKit made of the hint while publishing, it is put back
        expect((video as LocalTrack).mediaStreamTrack.contentHint).toBe(
          "detail",
        );
      });

      it("publishes the chosen audio device as the screen share's audio", async () => {
        vi.spyOn(participant, "createScreenTracks").mockResolvedValue(
          captured({ width: 1920, height: 1080 }),
        );

        await publisher.publish(sharp);

        expect(getUserMedia).toHaveBeenCalledWith({
          audio: {
            deviceId: { exact: "monitor" },
            sampleRate: 48000,
            echoCancellation: false,
            autoGainControl: false,
            noiseSuppression: false,
            voiceIsolation: false,
            channelCount: 2,
          },
        });
        expect(participant.publishTrack).toHaveBeenLastCalledWith(device, {
          source: Track.Source.ScreenShareAudio,
          audioPreset: { maxBitrate: 192_000 },
          dtx: false,
          red: false,
          forceStereo: true,
        });
        expect(track(Track.Source.ScreenShareAudio)).toBeDefined();
      });

      it("publishes a track the application made as the screen share's audio, as it is", async () => {
        const tracks = captured({ width: 1920, height: 1080 }, true);
        vi.spyOn(participant, "createScreenTracks").mockResolvedValue(tracks);
        const mix = fakeMediaStreamTrack("audio");

        await publisher.publish({
          ...sharp,
          audio: { kind: "track", track: mix },
        });

        expect(getUserMedia).not.toHaveBeenCalled();
        expect(participant.publishTrack).toHaveBeenLastCalledWith(mix, {
          source: Track.Source.ScreenShareAudio,
          audioPreset: { maxBitrate: 192_000 },
          dtx: false,
          red: false,
          forceStereo: true,
        });
        expect(track(Track.Source.ScreenShareAudio)).toBeDefined();
        // The picker's own audio was not asked for
        const pickerAudio = tracks.find((t) => t.kind === Track.Kind.Audio)!;
        expect(pickerAudio.stop).toHaveBeenCalled();
      });

      it("publishes the picker's audio where it gave one", async () => {
        vi.spyOn(participant, "createScreenTracks").mockResolvedValue(
          captured({ width: 1920, height: 1080 }, true),
        );

        await publisher.publish({ source: "screenShare" });

        expect(getUserMedia).not.toHaveBeenCalled();
        expect(track(Track.Source.ScreenShareAudio)).toBeDefined();
      });

      it("shares without sound where the audio device cannot be opened", async () => {
        vi.spyOn(participant, "createScreenTracks").mockResolvedValue(
          captured({ width: 1920, height: 1080 }),
        );
        getUserMedia.mockRejectedValue(new Error("gone"));

        await expect(publisher.publish(sharp)).resolves.toBeDefined();
        expect(track(Track.Source.ScreenShare)).toBeDefined();
        expect(track(Track.Source.ScreenShareAudio)).toBeUndefined();
      });

      // element-hq/element-call#3820: a share stopped from the browser's own
      // controls took its video down and left its audio playing to the room
      it("takes the audio down when the share ends on its own", async () => {
        vi.spyOn(participant, "createScreenTracks").mockResolvedValue(
          captured({ width: 1920, height: 1080 }),
        );
        await publisher.publish(sharp);

        await participant.unpublishTrack(track(Track.Source.ScreenShare)!);
        await flushPromises();

        expect(track(Track.Source.ScreenShareAudio)).toBeUndefined();
        expect(device.stop).toHaveBeenCalled();
      });

      describe("while it is on", () => {
        let params: RTCRtpSendParameters;
        let setParameters: ReturnType<typeof vi.fn>;

        // A capture whose video can take another's place on its sender
        function replaceable(
          settings: MediaTrackSettings,
          withAudio = false,
        ): LocalTrack[] {
          const tracks = captured(settings, withAudio);
          params = {
            encodings: [{ maxBitrate: 1, maxFramerate: 30 }],
          } as RTCRtpSendParameters;
          setParameters = vi.fn().mockResolvedValue(undefined);
          Object.assign(tracks[0], {
            sender: { getParameters: () => params, setParameters },
          });
          if (withAudio)
            Object.assign(tracks[1], {
              mediaStreamTrack: fakeMediaStreamTrack("audio"),
            });
          return tracks;
        }

        it("shows another source in place of the shared one, on the same publication", async () => {
          const createScreenTracks = vi
            .spyOn(participant, "createScreenTracks")
            .mockResolvedValueOnce(replaceable({ width: 1920, height: 1080 }));
          await publisher.publish(sharp);
          const shared = track(Track.Source.ScreenShare)!;
          const published = vi.mocked(participant.publishTrack).mock.calls
            .length;
          const next = captured({ width: 2560, height: 1440 }, true);
          createScreenTracks.mockResolvedValueOnce(next);

          await publisher.changeScreenShareSource(sharp);

          expect(createScreenTracks).toHaveBeenLastCalledWith(
            expect.objectContaining({ audio: false }),
          );
          expect(shared.replaceTrack).toHaveBeenCalledWith(
            next[0].mediaStreamTrack,
            { userProvidedTrack: false },
          );
          // Nothing published or taken down: the viewers keep the share
          expect(participant.publishTrack).toHaveBeenCalledTimes(published);
          expect(participant.unpublishTrack).not.toHaveBeenCalled();
          expect(track(Track.Source.ScreenShare)).toBe(shared);
          // The picker's audio, not asked for, is let go of
          expect(next[1].stop).toHaveBeenCalled();
          // Encoded for the new size, with the hint asked for
          expect(next[0].mediaStreamTrack.contentHint).toBe("detail");
          expect(setParameters).toHaveBeenCalledOnce();
          expect(params.encodings[0]).toMatchObject({
            maxBitrate: 15_059_200,
            maxFramerate: 30,
            scaleResolutionDownBy: 1,
          });
        });

        it("changes nothing where the picker is closed", async () => {
          const createScreenTracks = vi
            .spyOn(participant, "createScreenTracks")
            .mockResolvedValueOnce(replaceable({ width: 1920, height: 1080 }));
          await publisher.publish(sharp);
          const shared = track(Track.Source.ScreenShare)!;
          createScreenTracks.mockRejectedValueOnce(
            new DOMException("Permission denied", "NotAllowedError"),
          );

          await expect(
            publisher.changeScreenShareSource(sharp),
          ).rejects.toThrow();
          expect(shared.replaceTrack).not.toHaveBeenCalled();
          expect(track(Track.Source.ScreenShare)).toBe(shared);
        });

        it("lets the new capture go where the share ended while the picker was open", async () => {
          const createScreenTracks = vi
            .spyOn(participant, "createScreenTracks")
            .mockResolvedValueOnce(replaceable({ width: 1920, height: 1080 }));
          await publisher.publish(sharp);
          const next = captured({ width: 2560, height: 1440 });
          createScreenTracks.mockImplementationOnce(async () => {
            await participant.unpublishTrack(track(Track.Source.ScreenShare)!);
            return next;
          });

          await expect(
            publisher.changeScreenShareSource(sharp),
          ).rejects.toThrow();
          expect(next[0].stop).toHaveBeenCalled();
        });

        describe("its quality", () => {
          // A share whose capture follows constraints as Chromium's does: up
          // to the source's own size, the frame rate asked for
          function following(
            source = { width: 2560, height: 1440 },
            maxFramerate = 120,
          ): {
            tracks: LocalTrack[];
            capture: MediaStreamTrack & {
              applyConstraints: ReturnType<typeof vi.fn>;
            };
            setDegradationPreference: ReturnType<typeof vi.fn>;
          } {
            const tracks = replaceable({ ...source, frameRate: 30 });
            let settings: MediaTrackSettings = { ...source, frameRate: 30 };
            const capture = {
              contentHint: "detail",
              getSettings: () => settings,
              applyConstraints: vi.fn(async (c: MediaTrackConstraints) => {
                const ideal = (v: unknown): number | undefined =>
                  typeof v === "number"
                    ? v
                    : (v as { ideal?: number } | undefined)?.ideal;
                const width = ideal(c.width);
                const height = ideal(c.height);
                const fit =
                  width && height
                    ? Math.max(1, source.width / width, source.height / height)
                    : 1;
                settings = {
                  width: Math.round(source.width / fit),
                  height: Math.round(source.height / fit),
                  frameRate: Math.min(maxFramerate, ideal(c.frameRate) ?? 30),
                };
                return Promise.resolve();
              }),
            } as unknown as MediaStreamTrack & {
              applyConstraints: ReturnType<typeof vi.fn>;
            };
            const setDegradationPreference = vi
              .fn()
              .mockResolvedValue(undefined);
            Object.assign(tracks[0], {
              mediaStreamTrack: capture,
              simulcastCodecs: new Map(),
              getProcessor: () => undefined,
              setDegradationPreference,
            });
            return { tracks, capture, setDegradationPreference };
          }
          const motion: VideoCaptureSettings = {
            resolution: { width: 0, height: 0, frameRate: 60 },
            maxFramerate: 60,
            autoBitrate: {
              base: 6_400_000,
              bitsPerPixel: 4.8,
              min: 10_000_000,
              max: 50_000_000,
            },
            codec: "vp8",
            contentHint: "motion",
            simulcast: false,
            degradationPreference: "balanced",
          };

          it("changes the capture and the encoding on the same publication", async () => {
            const { tracks, capture, setDegradationPreference } = following();
            vi.spyOn(participant, "createScreenTracks").mockResolvedValueOnce(
              tracks,
            );
            await publisher.publish(sharp);
            const shared = track(Track.Source.ScreenShare)!;
            const published = vi.mocked(participant.publishTrack).mock.calls
              .length;

            const result = await publisher.changeScreenShareQuality({
              source: "screenShare",
              capture: motion,
            });

            // The source's own size at 60 frames a second
            expect(capture.applyConstraints).toHaveBeenCalledWith({
              frameRate: { ideal: 60, max: 60 },
            });
            expect(result).toEqual({
              followed: true,
              width: 2560,
              height: 1440,
              frameRate: 60,
            });
            expect(capture.contentHint).toBe("motion");
            expect(params.encodings[0]).toMatchObject({
              maxBitrate: Math.round(6_400_000 + 2560 * 1440 * 4.8),
              maxFramerate: 60,
              scaleResolutionDownBy: 1,
            });
            expect(setDegradationPreference).toHaveBeenCalledWith("balanced");
            // Nothing published again, nothing captured again: the viewers
            // keep their subscription
            expect(participant.publishTrack).toHaveBeenCalledTimes(published);
            expect(participant.unpublishTrack).not.toHaveBeenCalled();
            expect(participant.createScreenTracks).toHaveBeenCalledOnce();
            expect(track(Track.Source.ScreenShare)).toBe(shared);
            // Kept for LiveKit's own re-encoding and a republish
            const publication = [
              ...participant.trackPublications.values(),
            ].find((p) => p.track === shared)!;
            expect(publication.options?.screenShareEncoding).toMatchObject({
              maxFramerate: 60,
            });
            expect(
              (shared as LocalVideoTrack).publishOptions?.degradationPreference,
            ).toBe("balanced");
          });

          it("asks a fixed size as a new capture is asked for it", async () => {
            const { tracks, capture } = following();
            vi.spyOn(participant, "createScreenTracks").mockResolvedValueOnce(
              tracks,
            );
            await publisher.publish(sharp);

            const result = await publisher.changeScreenShareQuality({
              source: "screenShare",
              capture: {
                ...motion,
                resolution: { width: 1280, height: 720, frameRate: 15 },
                maxFramerate: 15,
              },
            });

            expect(capture.applyConstraints).toHaveBeenCalledWith({
              width: { ideal: 1280 },
              height: { ideal: 720 },
              frameRate: 15,
            });
            expect(result).toMatchObject({ width: 1280, height: 720 });
            expect(params.encodings[0]).toMatchObject({ maxFramerate: 15 });
          });

          it("says where the capture gives less than asked", async () => {
            const { tracks } = following(undefined, 30);
            vi.spyOn(participant, "createScreenTracks").mockResolvedValueOnce(
              tracks,
            );
            await publisher.publish(sharp);

            const result = await publisher.changeScreenShareQuality({
              source: "screenShare",
              capture: motion,
            });

            expect(result).toMatchObject({ followed: false, frameRate: 30 });
          });

          it("says so where the capture refuses the new settings, and still re-encodes", async () => {
            const { tracks, capture } = following();
            capture.applyConstraints.mockRejectedValueOnce(
              new DOMException("No", "OverconstrainedError"),
            );
            vi.spyOn(participant, "createScreenTracks").mockResolvedValueOnce(
              tracks,
            );
            await publisher.publish(sharp);

            const result = await publisher.changeScreenShareQuality({
              source: "screenShare",
              capture: motion,
            });

            expect(result.followed).toBe(false);
            expect(params.encodings[0]).toMatchObject({ maxFramerate: 60 });
          });

          it("changes the share it names, and refuses where it is not on", async () => {
            const first = following();
            const second = following({ width: 1920, height: 1080 });
            vi.spyOn(participant, "createScreenTracks")
              .mockResolvedValueOnce(first.tracks)
              .mockResolvedValueOnce(second.tracks);
            await publisher.publish(sharp);
            await publisher.publish({ ...sharp, share: 2, audio: false });

            await publisher.changeScreenShareQuality({
              source: "screenShare",
              share: 2,
              capture: motion,
            });

            expect(second.capture.applyConstraints).toHaveBeenCalled();
            expect(first.capture.applyConstraints).not.toHaveBeenCalled();
            await expect(
              publisher.changeScreenShareQuality({
                source: "screenShare",
                share: 3,
                capture: motion,
              }),
            ).rejects.toThrow();
          });
        });

        it("refuses where nothing is shared", async () => {
          await expect(
            publisher.changeScreenShareSource(sharp),
          ).rejects.toThrow();
          await expect(
            publisher.changeScreenShareQuality(sharp),
          ).rejects.toThrow();
          await expect(publisher.setScreenShareAudio(false)).rejects.toThrow();
        });

        it("takes the picker's audio away for no sound", async () => {
          vi.spyOn(participant, "createScreenTracks").mockResolvedValue(
            replaceable({ width: 1920, height: 1080 }, true),
          );
          await publisher.publish({ source: "screenShare" });
          const audio = track(Track.Source.ScreenShareAudio)!;

          await publisher.setScreenShareAudio(false);

          expect(participant.unpublishTrack).toHaveBeenCalledWith(audio, true);
          expect(track(Track.Source.ScreenShareAudio)).toBeUndefined();
          expect(track(Track.Source.ScreenShare)).toBeDefined();
        });

        it("captures the system's sound again in place of the application's mix, without stopping the mix", async () => {
          vi.spyOn(participant, "createScreenTracks").mockResolvedValue(
            replaceable({ width: 1920, height: 1080 }),
          );
          const mix = fakeMediaStreamTrack("audio");
          await publisher.publish({
            ...sharp,
            audio: { kind: "track", track: mix },
          });
          const audio = track(Track.Source.ScreenShareAudio)!;
          const system = fakeMediaStreamTrack("audio");
          const pictureOnly = fakeMediaStreamTrack("video");
          const getDisplayMedia = vi.fn().mockResolvedValue({
            getAudioTracks: () => [system],
            getVideoTracks: () => [pictureOnly],
          });
          vi.stubGlobal("navigator", {
            mediaDevices: { getUserMedia, getDisplayMedia },
          });

          await publisher.setScreenShareAudio({ kind: "system" });

          expect(getDisplayMedia).toHaveBeenCalledWith(
            expect.objectContaining({ systemAudio: "include" }),
          );
          // The capture's picture is not wanted, only its sound
          expect(pictureOnly.stop).toHaveBeenCalled();
          expect(audio.replaceTrack).toHaveBeenCalledWith(system, {
            userProvidedTrack: true,
          });
          expect(mix.stop).not.toHaveBeenCalled();
          expect(track(Track.Source.ScreenShareAudio)).toBe(audio);
        });

        it("leaves the audio as it was where the system's sound does not come", async () => {
          vi.spyOn(participant, "createScreenTracks").mockResolvedValue(
            replaceable({ width: 1920, height: 1080 }, true),
          );
          await publisher.publish({ source: "screenShare" });
          const audio = track(Track.Source.ScreenShareAudio)!;
          const pictureOnly = fakeMediaStreamTrack("video");
          vi.stubGlobal("navigator", {
            mediaDevices: {
              getUserMedia,
              getDisplayMedia: vi.fn().mockResolvedValue({
                getAudioTracks: () => [],
                getVideoTracks: () => [pictureOnly],
              }),
            },
          });

          await expect(
            publisher.setScreenShareAudio({ kind: "system" }),
          ).rejects.toThrow();
          expect(pictureOnly.stop).toHaveBeenCalled();
          expect(audio.replaceTrack).not.toHaveBeenCalled();
          expect(track(Track.Source.ScreenShareAudio)).toBe(audio);
        });

        it("publishes the mix anew where the share had lost its sound", async () => {
          vi.spyOn(participant, "createScreenTracks").mockResolvedValue(
            replaceable({ width: 1920, height: 1080 }, true),
          );
          await publisher.publish({ source: "screenShare" });
          await publisher.setScreenShareAudio(false);
          const mix = fakeMediaStreamTrack("audio");

          await publisher.setScreenShareAudio({ kind: "track", track: mix });

          expect(participant.publishTrack).toHaveBeenLastCalledWith(mix, {
            source: Track.Source.ScreenShareAudio,
            audioPreset: { maxBitrate: 192_000 },
            dtx: false,
            red: false,
            forceStereo: true,
          });
          expect(track(Track.Source.ScreenShareAudio)).toBeDefined();
        });
      });

      it("joins a second request to the capture that is under way", async () => {
        const createScreenTracks = vi
          .spyOn(participant, "createScreenTracks")
          .mockResolvedValue(captured({ width: 1920, height: 1080 }));

        await Promise.all([
          publisher.publish({ source: "screenShare", audio: false }),
          publisher.publish({ source: "screenShare", audio: false }),
        ]);

        expect(createScreenTracks).toHaveBeenCalledOnce();
      });
    });

    it("unpublishes a screen share through LiveKit, so that its audio goes with it", async () => {
      await publisher.unpublish("screenShare");
      expect(participant.setScreenShareEnabled).toHaveBeenCalledWith(false);
    });

    describe("several screen shares", () => {
      function shareTracks(): LocalTrack[] {
        const video = Object.assign(fakeLocalTrack(Track.Source.ScreenShare), {
          kind: Track.Kind.Video,
          mediaStreamTrack: {
            getSettings: () => ({ width: 1920, height: 1080 }),
            contentHint: "",
          },
        });
        const audio = Object.assign(
          fakeLocalTrack(Track.Source.ScreenShareAudio),
          { kind: Track.Kind.Audio },
        );
        return [video, audio];
      }
      const named = (): { source?: Track.Source; name?: string }[] =>
        vi.mocked(participant.publishTrack).mock.calls.map(([, opts]) => ({
          source: opts?.source,
          name: opts?.name,
        }));
      const shares = (): string[] =>
        [...participant.trackPublications.values()]
          .filter(
            (p) =>
              p.source === Track.Source.ScreenShare ||
              p.source === Track.Source.ScreenShareAudio,
          )
          .map((p) => `${p.source}=${p.trackName}`);

      beforeEach(() => {
        vi.spyOn(participant, "createScreenTracks").mockImplementation(
          async () => Promise.resolve(shareTracks()),
        );
      });

      it("publishes the first as a lone share was, a further one by its number", async () => {
        await publisher.publish({ source: "screenShare" });
        await publisher.publish({ source: "screenShare", share: 2 });

        expect(named()).toEqual([
          { source: Track.Source.ScreenShare, name: undefined },
          { source: Track.Source.ScreenShareAudio, name: undefined },
          { source: Track.Source.ScreenShare, name: "screen:2" },
          { source: Track.Source.ScreenShareAudio, name: "screen_audio:2" },
        ]);
      });

      it("captures each share on its own, not joined to the one under way", async () => {
        await Promise.all([
          publisher.publish({ source: "screenShare" }),
          publisher.publish({ source: "screenShare", share: 2 }),
        ]);
        expect(participant.createScreenTracks).toHaveBeenCalledTimes(2);
      });

      it("stops one of two with its sound, the other going on", async () => {
        await publisher.publish({ source: "screenShare" });
        await publisher.publish({ source: "screenShare", share: 2 });

        await publisher.unpublish("screenShare", 1);

        expect(participant.setScreenShareEnabled).not.toHaveBeenCalled();
        expect(shares()).toEqual([
          "screen_share=screen:2",
          "screen_share_audio=screen_audio:2",
        ]);
        // The last one left is taken down as a lone share is
        await publisher.unpublish("screenShare", 2);
        expect(shares()).toEqual([]);
      });

      it("takes down only the sound of the share that ends on its own", async () => {
        await publisher.publish({ source: "screenShare" });
        await publisher.publish({ source: "screenShare", share: 2 });
        const second = [...participant.trackPublications.values()].find(
          (p) => p.trackName === "screen:2",
        )!;

        await participant.unpublishTrack(second.track!);

        expect(shares()).toEqual([
          "screen_share=unknown",
          "screen_share_audio=unknown",
        ]);
      });

      it("changes the sound of the share named", async () => {
        await publisher.publish({ source: "screenShare" });
        await publisher.publish({ source: "screenShare", share: 2 });

        await publisher.setScreenShareAudio(false, 2);

        expect(shares()).toEqual([
          "screen_share=unknown",
          "screen_share_audio=unknown",
          "screen_share=screen:2",
        ]);
      });
    });

    it("stops every track on destroy", async () => {
      want(microphone, camera);
      publisher.start();
      await flushPromises();
      const tracks = [
        track(Track.Source.Microphone),
        track(Track.Source.Camera),
      ];

      await publisher.destroy();

      for (const t of tracks)
        expect(participant.unpublishTrack).toHaveBeenCalledWith(t, true);
      expect(participant.trackPublications.size).toBe(0);
    });
  });
});

/** The slice of a LiveKit room the publisher touches at construction and for the output device. */
function fakeRoom(
  state: ConnectionState,
  activeOutput?: string,
): { room: LivekitRoom; switchActiveDevice: ReturnType<typeof vi.fn> } {
  const switchActiveDevice = vi.fn(async () => Promise.resolve(true));
  const room = {
    state,
    options: {},
    setE2EEEnabled: () => undefined,
    localParticipant: new EventEmitter(),
    getActiveDevice: () => activeOutput,
    switchActiveDevice,
  } as unknown as LivekitRoom;
  return { room, switchActiveDevice };
}

// A lobby's tracks come as the device's own MediaStreamTracks; LiveKit's
// track classes are real here so that what is published is what LiveKit will
// restart and stop as its own
describe("adopting a lobby's tracks", () => {
  // LiveKit wraps every track in a MediaStream, which jsdom does not have
  beforeAll(() => {
    globalThis.MediaStream = class {
      public constructor(private readonly tracks: MediaStreamTrack[]) {}
      public getTracks(): MediaStreamTrack[] {
        return this.tracks;
      }
    } as unknown as typeof MediaStream;
  });

  function setup(
    source: "microphone" | "camera",
    handed: HandedOverTrack,
  ): { participant: LocalParticipant; publisher: Publisher } {
    const participant = fakeLocalParticipant(async () => Promise.resolve());
    const room = {
      options: {},
      setE2EEEnabled: () => undefined,
      localParticipant: participant,
    } as unknown as LivekitRoom;
    const desired: DesiredMedia = new Map([
      [source, { request: { source }, enabled: true }],
    ]);
    const media = {
      takeTracks: () => new Map([[source, handed]]),
    } as unknown as LocalMedia;
    const publisher = new Publisher(room, desired, logger, media);
    return { participant, publisher };
  }

  it("publishes the lobby's track as its own rather than capturing", async () => {
    const handed = handedOver("video");
    const { participant, publisher } = setup("camera", handed);

    publisher.start();
    await flushPromises();

    expect(participant.createTracks).not.toHaveBeenCalled();
    const [published, options] = vi.mocked(participant.publishTrack).mock
      .calls[0] as [LocalVideoTrack, TrackPublishOptions];
    expect(published).toBeInstanceOf(LocalVideoTrack);
    expect(published.mediaStreamTrack).toBe(handed.track);
    expect(published.isUserProvided).toBe(false);
    expect(options.source).toBe(Track.Source.Camera);
  });

  it("adopts the processor's output without initialising it again", async () => {
    const setProcessor = vi
      .spyOn(LocalVideoTrack.prototype, "setProcessor")
      .mockResolvedValue(undefined);
    const processor = {
      name: "blur",
      init: vi.fn(),
      restart: vi.fn(),
      destroy: vi.fn(),
    } as unknown as VideoProcessor;
    const processedTrack = fakeMediaStreamTrack("video");
    const handed = handedOver("video", {
      processor: { processor, processedTrack },
    });
    const { publisher } = setup("camera", handed);

    publisher.start();
    await flushPromises();

    const adapter = setProcessor.mock.calls[0][0] as LivekitProcessor;
    await adapter.init({ kind: Track.Kind.Video, track: handed.track });
    expect(adapter.processedTrack).toBe(processedTrack);
    expect(adapter.source).toBe(processor);
    expect(processor.init).not.toHaveBeenCalled();
    setProcessor.mockRestore();
  });

  // A development build mounts, unmounts and mounts the call again: the first
  // publisher must not have taken the tracks the second one needs
  it("leaves the lobby's tracks alone until it starts", async () => {
    const participant = fakeLocalParticipant(async () => Promise.resolve());
    const room = {
      options: {},
      setE2EEEnabled: () => undefined,
      localParticipant: participant,
    } as unknown as LivekitRoom;
    const takeTracks = vi.fn(() => new Map());
    const media = { takeTracks } as unknown as LocalMedia;

    const publisher = new Publisher(room, new Map(), logger, media);
    await publisher.destroy();

    expect(takeTracks).not.toHaveBeenCalled();
  });

  it("joins muted where the lobby muted", async () => {
    const { participant, publisher } = setup(
      "microphone",
      handedOver("audio", { muted: true }),
    );

    publisher.start();
    await flushPromises();

    const [published] = vi.mocked(participant.publishTrack).mock.calls[0];
    expect((published as LocalTrack).isMuted).toBe(true);
  });
});

function fakeMediaStreamTrack(kind: "audio" | "video"): MediaStreamTrack {
  return {
    kind,
    id: `${kind}-track`,
    label: "",
    enabled: true,
    readyState: "live",
    getSettings: () => ({}),
    getConstraints: () => ({}),
    getCapabilities: () => ({}),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    stop: vi.fn(),
  } as unknown as MediaStreamTrack;
}

function handedOver(
  kind: "audio" | "video",
  extra: Partial<HandedOverTrack> = {},
): HandedOverTrack {
  return {
    track: fakeMediaStreamTrack(kind),
    constraints: { deviceId: "lobby" },
    muted: false,
    ...extra,
  };
}

function fakeLocalTrack(source: Track.Source): LocalTrack {
  const state = { isMuted: false, isUpstreamPaused: false };
  const track = {
    source,
    get isMuted() {
      return state.isMuted;
    },
    get isUpstreamPaused() {
      return state.isUpstreamPaused;
    },
    stop: vi.fn(),
    // What a published track's sender sends from now on
    replaceTrack: vi.fn(async (next: MediaStreamTrack) => {
      Object.assign(track, { mediaStreamTrack: next });
      return Promise.resolve(track);
    }),
    mute: vi.fn(async () => {
      state.isMuted = true;
      return Promise.resolve(track);
    }),
    unmute: vi.fn(async () => {
      state.isMuted = false;
      return Promise.resolve(track);
    }),
    pauseUpstream: vi.fn(async () => {
      state.isUpstreamPaused = true;
      return Promise.resolve();
    }),
    resumeUpstream: vi.fn(async () => {
      state.isUpstreamPaused = false;
      return Promise.resolve();
    }),
  };
  return track as unknown as LocalTrack;
}

/**
 * A real LocalParticipant on a fake engine: the track creation, publication
 * and unpublication are replaced so that no device or signalling is touched,
 * while the enable/disable logic and the pending publications stay LiveKit's.
 */
function fakeLocalParticipant(
  createTracksLock: () => Promise<void>,
): LocalParticipant {
  const engine = {
    client: { sendUpdateLocalMetadata: vi.fn() },
    on: vi.fn().mockReturnThis(),
    sendDataPacket: vi.fn(),
  };
  const participant = new LocalParticipant(
    "local-sid",
    "local-identity",
    // @ts-expect-error - an engine that answers nothing is enough here
    engine,
    {
      adaptiveStream: true,
      dynacast: false,
      audioCaptureDefaults: {},
      videoCaptureDefaults: {},
      stopLocalTrackOnUnpublish: true,
      reconnectPolicy: "always",
      disconnectOnPageLeave: true,
    },
    new Map(),
    {},
    {},
    {},
  );
  let nextSid = 0;

  vi.spyOn(participant, "createTracks").mockImplementation(async (opts) => {
    const tracks: LocalTrack[] = [];
    if (opts?.audio) tracks.push(fakeLocalTrack(Track.Source.Microphone));
    if (opts?.video) tracks.push(fakeLocalTrack(Track.Source.Camera));
    await createTracksLock();
    return tracks;
  });

  vi.spyOn(participant, "publishTrack").mockImplementation(async (t, opts) => {
    const track = t as LocalTrack;
    const publication = {
      track,
      // As the server names it: as asked, else "unknown"
      trackName: opts?.name ?? "unknown",
      source: track.source,
      trackSid: `TR_${nextSid++}`,
      get isMuted() {
        return track.isMuted;
      },
      mute: track.mute,
      unmute: track.unmute,
    } as Partial<LocalTrackPublication> as LocalTrackPublication;
    participant.trackPublications.set(publication.trackSid, publication);
    participant.emit(ParticipantEvent.LocalTrackPublished, publication);
    return Promise.resolve(publication);
  });

  vi.spyOn(participant, "unpublishTrack").mockImplementation(async (t) => {
    const publication = [...participant.trackPublications.values()].find(
      (p) => p.track === t,
    );
    if (publication === undefined) return undefined;
    participant.trackPublications.delete(publication.trackSid);
    participant.emit(ParticipantEvent.LocalTrackUnpublished, publication);
    return Promise.resolve(publication);
  });

  vi.spyOn(participant, "getTrackPublication").mockImplementation((source) =>
    [...participant.trackPublications.values()].find(
      (p) => p.source === source,
    ),
  );

  vi.spyOn(participant, "setScreenShareEnabled").mockResolvedValue(undefined);

  return participant;
}
