/*
Copyright 2026 Element Creations Ltd.

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import {
  LocalAudioTrack,
  type LocalTrack,
  type LocalTrackPublication,
  LocalVideoTrack,
  ParticipantEvent,
  type Room as LivekitRoom,
  Track,
  type TrackPublishOptions,
  type VideoEncoding,
} from "livekit-client";
import { type Logger } from "matrix-js-sdk/lib/logger";

import {
  type HandedOverTrack,
  type LocalMedia,
  type MediaSource,
  type PublishRequest,
  type ScreenShareAudioSource,
  type ScreenShareCaptureResult,
} from "../../media-api";
import { livekitSources, mediaSources } from "./LivekitMediaTrack";
import {
  screenShareAudioTrackName,
  screenShareTrackName,
  shareOfTrackName,
} from "../../utils/shares";
import { toLivekitProcessor } from "./videoProcessor";
import { setAudioProcessor } from "./audioProcessor";
import {
  audioCaptureOptions,
  screenShareAudioDeviceConstraints,
  screenShareAudioPublishOptions,
  screenShareCaptureOptions,
  screenSharePublishOptions,
  screenShareTrackConstraints,
  systemAudioCaptureOptions,
  videoCaptureOptions,
  videoPublishOptions,
} from "./publishOptions";

/** What the host asked to publish, kept across publishers for a reconnection. */
export interface DesiredPublication {
  request: PublishRequest;
  enabled: boolean;
}

/**
 * What the host asked for, by publication: a source, or for a screen share
 * beyond the first `screenShare:<n>` (see {@link desiredKey}).
 */
export type DesiredMedia = Map<string, DesiredPublication>;

type ScreenShareRequest = Extract<PublishRequest, { source: "screenShare" }>;

/** Which of the member's shares a request is: 1 unless it says otherwise. */
export function shareOfRequest(request: ScreenShareRequest): number {
  return request.share ?? 1;
}

/**
 * The key a request is remembered under: its source, and for a screen share
 * beyond the first its number too, so that each share is published again
 * after a reconnection with its own settings.
 */
export function desiredKey(source: MediaSource, share = 1): string {
  return (source === "screenShare" || source === "screenShareAudio") &&
    share > 1
    ? `screenShare:${share}`
    : source === "screenShareAudio"
      ? "screenShare"
      : source;
}

/** A lobby's tracks, moved out of its media, until each is published. */
export type HandedOverTracks = ReturnType<LocalMedia["takeTracks"]>;

/**
 * Publishes the local media on one LiveKit room, following the host's
 * requests.
 *
 * LiveKit publishes a track the moment it is created, but a member must not be
 * heard before it has joined the MatrixRTC session, nor after it has left. The
 * tracks are therefore kept, and their upstream paused, while `shouldPublish`
 * is false: the local preview stays live while nothing reaches the room.
 */
export class Publisher {
  public shouldPublish = false;
  /** Whether the initial requests have been published; `publish` is immediate from then on. */
  public started = false;
  private readonly room: LivekitRoom;

  /** A lobby's tracks, taken over at `start`; each leaves the map as it is published. */
  private captured: HandedOverTracks = new Map();

  /** Each screen share being started, so that a second request for it joins the first. */
  private readonly screenSharePending = new Map<
    number,
    Promise<LocalTrackPublication>
  >();
  /** The audio device opened to carry a screen share's audio, to be closed with it, by share. */
  private readonly screenShareAudioDevice = new Map<number, MediaStreamTrack>();
  /** The application's track sent as a screen share's audio: its to stop, never ours. By share. */
  private readonly screenShareAudioAppTrack = new Map<
    number,
    MediaStreamTrack
  >();

  /**
   * @param media - What a lobby opened ahead of the join, published in place
   * of capturing. Taken over only at `start`, so that a publisher torn down
   * before it publishes leaves the tracks to the next one.
   */
  public constructor(
    room: LivekitRoom,
    private readonly desired: DesiredMedia,
    private readonly logger: Logger,
    private readonly media?: LocalMedia,
  ) {
    this.room = room;
    room.setE2EEEnabled(room.options.e2ee !== undefined)?.catch((e: Error) => {
      this.logger.error("Failed to enable E2EE on the room", e);
    });
    this.onLocalTrackPublished = this.onLocalTrackPublished.bind(this);
    room.localParticipant.on(
      ParticipantEvent.LocalTrackPublished,
      this.onLocalTrackPublished,
    );
    this.onLocalTrackUnpublished = this.onLocalTrackUnpublished.bind(this);
    room.localParticipant.on(
      ParticipantEvent.LocalTrackUnpublished,
      this.onLocalTrackUnpublished,
    );
  }

  public async destroy(): Promise<void> {
    this.room.localParticipant.off(
      ParticipantEvent.LocalTrackPublished,
      this.onLocalTrackPublished,
    );
    this.room.localParticipant.off(
      ParticipantEvent.LocalTrackUnpublished,
      this.onLocalTrackUnpublished,
    );
    // Deleting the entry iterated over is safe in a Map
    for (const share of this.screenShareAudioDevice.keys())
      this.stopScreenShareAudioDevice(share);
    this.screenShareAudioAppTrack.clear();
    try {
      for (const { track } of this.publications())
        if (track) await this.room.localParticipant.unpublishTrack(track, true);
    } catch (e) {
      this.logger.error("Failed to stop the local tracks", e);
    }
  }

  /** Publishes what the host asked for, less what it has muted since. Safe to call more than once. */
  public start(): void {
    if (this.started) return;
    this.started = true;
    this.captured = this.media?.takeTracks() ?? new Map();
    // A track muted in the lobby joins muted
    for (const [source, { muted }] of this.captured) {
      const wanted = this.desired.get(desiredKey(source));
      if (wanted && muted) wanted.enabled = false;
    }
    const requests = [...this.desired.values()]
      .filter(
        ({ request, enabled }) => enabled || this.hasCaptured(request.source),
      )
      .map(({ request }) => request);
    const toCapture = new Set(
      requests
        .map((request) => request.source)
        .filter((source) => !this.hasCaptured(source)),
    );
    // Microphone and camera in one call so that the browser asks for
    // permission once; the room defaults carry their options. LiveKit
    // resolves these once the track is published, which may block on the
    // connection; LocalTrackPublished is what tells us a track exists.
    const captureBoth = toCapture.has("microphone") && toCapture.has("camera");
    if (captureBoth) {
      this.takeCaptureDefaults(requests);
      void this.room.localParticipant.enableCameraAndMicrophone();
    }
    // Screen shares one after the other: each may open the picker
    let shares: Promise<unknown> = Promise.resolve();
    for (const request of requests)
      if (request.source === "screenShare")
        shares = shares.then(async () =>
          this.publish(request).catch((e) => {
            this.logger.error(`Failed to publish the ${request.source}`, e);
          }),
        );
      else if (this.hasCaptured(request.source) || !captureBoth)
        this.publish(request).catch((e) => {
          this.logger.error(`Failed to publish the ${request.source}`, e);
        });
  }

  /**
   * Makes the requests the room's capture defaults. The room took its defaults
   * from the requests at the join, but one made since, such as a camera turned
   * on before the start, has options of its own: a video processor dropped
   * here would let the room see the camera before it is applied.
   */
  private takeCaptureDefaults(requests: PublishRequest[]): void {
    const options = this.room.options;
    for (const request of requests)
      if (request.source === "microphone")
        options.audioCaptureDefaults = {
          ...options.audioCaptureDefaults,
          ...audioCaptureOptions(request),
        };
      else if (request.source === "camera")
        options.videoCaptureDefaults = {
          ...options.videoCaptureDefaults,
          ...videoCaptureOptions(request),
        };
  }

  private hasCaptured(source: MediaSource): boolean {
    return (
      (source === "microphone" || source === "camera") &&
      this.captured.has(source)
    );
  }

  private takeCaptured(request: PublishRequest): HandedOverTrack | undefined {
    if (request.source === "screenShare") return undefined;
    const track = this.captured.get(request.source);
    this.captured.delete(request.source);
    return track;
  }

  /** A lobby's track as if this participant had captured it: LiveKit restarts and stops it as its own. */
  private async adopt(
    { track, constraints, muted, processor }: HandedOverTrack,
    request: PublishRequest,
  ): Promise<LocalTrackPublication> {
    const local =
      track.kind === "audio"
        ? new LocalAudioTrack(track, constraints, false)
        : new LocalVideoTrack(track, constraints, false);
    if (muted) await local.mute();
    if (processor && local instanceof LocalVideoTrack)
      await local.setProcessor(
        toLivekitProcessor(processor.processor, processor.processedTrack),
      );
    return this.room.localParticipant.publishTrack(local, {
      source: livekitSources[request.source],
      ...(request.source === "camera" && videoPublishOptions(request.capture)),
    });
  }

  /** Publishes one request and resolves with its publication once LiveKit has it. */
  public async publish(
    request: PublishRequest,
  ): Promise<LocalTrackPublication | undefined> {
    const participant = this.room.localParticipant;
    let publication: LocalTrackPublication | undefined;
    const captured = this.takeCaptured(request);
    if (captured) publication = await this.adopt(captured, request);
    else if (request.source === "microphone")
      publication = await participant.setMicrophoneEnabled(
        true,
        audioCaptureOptions(request),
      );
    else if (request.source === "camera")
      publication = await participant.setCameraEnabled(
        true,
        videoCaptureOptions(request),
        videoPublishOptions(request.capture),
      );
    else publication = await this.publishScreenShare(request);
    // The microphone's processor, before the upstream is resumed: while the
    // member has not joined, nothing has been sent without it
    if (
      request.source === "microphone" &&
      request.processor &&
      publication?.track instanceof LocalAudioTrack
    )
      await setAudioProcessor(publication.track, request.processor).catch(
        (e: unknown) => {
          this.logger.error("Failed to set the microphone's processor", e);
        },
      );
    // Until the member has joined, the upstream has to stay paused
    if (!this.shouldPublish) await this.pauseUpstreams();
    return publication;
  }

  /**
   * Captures and publishes a screen share. Done in two steps rather than
   * with LiveKit's `setScreenShareEnabled` so that the encoding can follow
   * the size the user picked, which is unknown until the capture, and so that
   * the audio can come from a device of its own.
   */
  private async publishScreenShare(
    request: ScreenShareRequest,
  ): Promise<LocalTrackPublication> {
    const share = shareOfRequest(request);
    let pending = this.screenSharePending.get(share);
    if (pending === undefined) {
      pending = this.captureAndPublishScreenShare(request).finally(() =>
        this.screenSharePending.delete(share),
      );
      this.screenSharePending.set(share, pending);
    }
    return pending;
  }

  /** The publication of one of our shares' picture, or of its sound. */
  private sharePublication(
    source: "screenShare" | "screenShareAudio",
    share: number,
  ): LocalTrackPublication | undefined {
    const livekitSource = livekitSources[source];
    return this.publications().find(
      (publication) =>
        publication.source === livekitSource &&
        shareOfTrackName(source, publication.trackName) === share,
    );
  }

  private async captureAndPublishScreenShare(
    request: ScreenShareRequest,
  ): Promise<LocalTrackPublication> {
    const participant = this.room.localParticipant;
    const share = shareOfRequest(request);
    const name = screenShareTrackName(share);
    const audioName = screenShareAudioTrackName(share);
    // Share 1 is published as before there were several: without a name
    const audioOptions =
      audioName === undefined
        ? screenShareAudioPublishOptions
        : { ...screenShareAudioPublishOptions, name: audioName };
    const published = (): boolean =>
      this.sharePublication("screenShare", share) !== undefined;
    const tracks = await participant.createScreenTracks(
      screenShareCaptureOptions(request),
    );
    const video = tracks.find(
      (track): track is LocalVideoTrack => track.kind === Track.Kind.Video,
    );
    const systemAudio = tracks.find((track) => track.kind === Track.Kind.Audio);
    if (video === undefined) {
      for (const track of tracks) track.stop();
      throw new Error("The screen capture has no video");
    }
    let publication: LocalTrackPublication;
    try {
      publication = await participant.publishTrack(video, {
        source: Track.Source.ScreenShare,
        ...(name !== undefined && { name }),
        ...screenSharePublishOptions(
          request.capture,
          video.mediaStreamTrack.getSettings(),
        ),
      });
    } catch (e) {
      for (const track of tracks) track.stop();
      throw e;
    }
    // LiveKit replaces the hint with `motion` for the codecs it publishes
    // with SVC (VP9, AV1), as a workaround for an old Chrome limit of 5 fps
    // on SVC screen shares. That switches the encoder's screen content mode
    // off, which for AV1 is the whole point of using it: measured in
    // Chromium 154 on scrolling text at 1440p, AV1 L1T3 runs at 29 fps either
    // way and needs about 0.1 Mbps with `detail` where `motion` takes 3 Mbps.
    // So the hint that was asked for is put back; a change of hint on a live
    // track reconfigures the encoder.
    const hint = request.capture?.contentHint;
    if (
      hint !== undefined &&
      "contentHint" in video.mediaStreamTrack &&
      video.mediaStreamTrack.contentHint !== hint
    )
      video.mediaStreamTrack.contentHint = hint;

    // The audio is an extra: the share goes ahead without it
    try {
      if (
        typeof request.audio === "object" &&
        request.audio.kind === "device"
      ) {
        const stream = await navigator.mediaDevices.getUserMedia({
          audio: screenShareAudioDeviceConstraints(request.audio.deviceId),
        });
        const [device] = stream.getAudioTracks();
        this.screenShareAudioDevice.set(share, device);
        // The share may have been stopped while the device was opened
        if (published()) await participant.publishTrack(device, audioOptions);
        else this.stopScreenShareAudioDevice(share);
      } else if (
        typeof request.audio === "object" &&
        request.audio.kind === "track"
      ) {
        // The picker may have offered audio of its own, which was not asked for
        systemAudio?.stop();
        if (published()) {
          this.screenShareAudioAppTrack.set(share, request.audio.track);
          await participant.publishTrack(request.audio.track, audioOptions);
        }
      } else if (systemAudio !== undefined)
        await participant.publishTrack(systemAudio, audioOptions);
    } catch (e) {
      this.logger.error("Failed to publish the screen share's audio", e);
      systemAudio?.stop();
      this.stopScreenShareAudioDevice(share);
    }
    return publication;
  }

  private stopScreenShareAudioDevice(share: number): void {
    this.screenShareAudioDevice.get(share)?.stop();
    this.screenShareAudioDevice.delete(share);
    this.screenShareAudioAppTrack.delete(share);
  }

  /**
   * Captures another screen or window for the share that is on, with the
   * browser's picker, and sends it in place of the one shared now: the
   * publication stays, and with it every viewer's subscription. Only the
   * picture changes; the share's audio carries on as it is. A processor on
   * the share (a rotation) is restarted on the new capture by LiveKit.
   * Rejects, changing nothing, where the user cancels the picker or nothing
   * is shared.
   */
  public async changeScreenShareSource(
    request: ScreenShareRequest,
  ): Promise<void> {
    const participant = this.room.localParticipant;
    const share = shareOfRequest(request);
    const current = this.sharePublication("screenShare", share)?.track;
    if (!isReplaceable(current))
      throw new Error("There is no screen share to change");
    const tracks = await participant.createScreenTracks(
      screenShareCaptureOptions({ ...request, audio: false }),
    );
    const video = tracks.find((track) => track.kind === Track.Kind.Video);
    // The picker's audio, which was not asked for, is never used
    for (const track of tracks) if (track !== video) track.stop();
    if (video === undefined) throw new Error("The screen capture has no video");
    // The share may have been stopped while the picker was open
    if (this.sharePublication("screenShare", share)?.track !== current) {
      video.stop();
      throw new Error("The screen share ended while another was picked");
    }
    const hint = request.capture?.contentHint;
    if (hint !== undefined && "contentHint" in video.mediaStreamTrack)
      video.mediaStreamTrack.contentHint = hint;
    try {
      // LiveKit's to stop from now on, the one before included
      await current.replaceTrack(video.mediaStreamTrack, {
        userProvidedTrack: false,
      });
    } catch (e) {
      video.stop();
      throw e;
    }
    await followBackupCodecs(current, video.mediaStreamTrack);
    // The encoding follows the size of what is shared now
    const options = screenSharePublishOptions(
      request.capture,
      video.mediaStreamTrack.getSettings(),
    );
    const encoding = options?.screenShareEncoding;
    const sender = current.sender;
    if (encoding !== undefined && sender !== undefined) {
      const params = sender.getParameters();
      const [first] = params.encodings ?? [];
      if (first !== undefined) {
        first.maxBitrate = encoding.maxBitrate;
        if (encoding.maxFramerate !== undefined)
          first.maxFramerate = encoding.maxFramerate;
        first.scaleResolutionDownBy =
          (encoding as RTCRtpEncodingParameters).scaleResolutionDownBy ?? 1;
        await sender.setParameters(params).catch((e: unknown) => {
          this.logger.error("Failed to re-encode the changed screen share", e);
        });
      }
    }
    if (request.capture !== undefined && isVideo(current))
      rememberShareEncoding(
        current,
        this.sharePublication("screenShare", share),
        options,
      );
  }

  /**
   * Changes how the screen share that is on is captured and encoded, on the
   * same publication: viewers keep watching. The capture is given the size
   * and frame rate of the request's settings (Chromium reconfigures a
   * screen's or a window's capture for them, up and down), its content hint
   * changes, and its encoding follows (bitrate, frame rate, scale, and what
   * gives way first). Resolves with what the capture gives now; where it does
   * not follow, only a new capture of the source gives more (see
   * {@link changeScreenShareSource}). Rejects where nothing is shared.
   */
  public async changeScreenShareQuality(
    request: ScreenShareRequest,
  ): Promise<ScreenShareCaptureResult> {
    const share = shareOfRequest(request);
    const publication = this.sharePublication("screenShare", share);
    const track = publication?.track;
    if (!isVideo(track)) throw new Error("There is no screen share to change");
    const capture = request.capture;
    const capturing = track.mediaStreamTrack;
    let followed = true;
    try {
      await capturing.applyConstraints(screenShareTrackConstraints(capture));
    } catch (e) {
      this.logger.warn("The screen share's capture refused the change", e);
      followed = false;
    }
    const settings = capturing.getSettings();
    const asked = capture?.resolution?.frameRate ?? capture?.maxFramerate;
    if (
      asked !== undefined &&
      settings.frameRate !== undefined &&
      settings.frameRate < asked - 1
    )
      followed = false;
    // A rotation's output is what is sent, and what the encoder is told of
    const hint = capture?.contentHint;
    if (hint !== undefined)
      for (const sent of [capturing, track.getProcessor()?.processedTrack])
        if (sent !== undefined && "contentHint" in sent)
          sent.contentHint = hint;
    const options = screenSharePublishOptions(capture, settings);
    const encoding = options?.screenShareEncoding;
    if (encoding !== undefined)
      await reencodeScreenShare(track, encoding).catch((e: unknown) => {
        this.logger.error("Failed to re-encode the screen share", e);
      });
    if (options?.degradationPreference !== undefined)
      await track
        .setDegradationPreference(options.degradationPreference)
        .catch((e: unknown) => {
          this.logger.warn("Failed to set what the share gives up first", e);
        });
    rememberShareEncoding(track, publication, options);
    return {
      followed,
      ...(settings.width !== undefined && { width: settings.width }),
      ...(settings.height !== undefined && { height: settings.height }),
      ...(settings.frameRate !== undefined && {
        frameRate: settings.frameRate,
      }),
    };
  }

  /**
   * Changes where the audio of the screen share that is on comes from: none
   * (its audio publication goes), the system's (a new capture of the shared
   * source with the system's sound, which the host may grant without a
   * picker), a device, or a track of the application's. The new audio takes
   * the place of the old on its publication where there is one, so viewers
   * keep it; the old is stopped unless it is the application's.
   * Rejects, leaving the audio as it was, where the new one cannot be opened.
   */
  public async setScreenShareAudio(
    audio: false | ScreenShareAudioSource,
    share = 1,
  ): Promise<void> {
    const participant = this.room.localParticipant;
    if (!this.sharePublication("screenShare", share))
      throw new Error("There is no screen share to change the audio of");
    const next = await openScreenShareAudio(audio);
    const own = next !== undefined && audio !== false && audio.kind !== "track";
    // The share may have been stopped while the audio was opened
    if (!this.sharePublication("screenShare", share)) {
      if (own) next.stop();
      return;
    }
    const current = this.sharePublication("screenShareAudio", share)?.track;
    const previous = current?.mediaStreamTrack;
    const previousIsApps =
      previous !== undefined &&
      previous === this.screenShareAudioAppTrack.get(share);
    const previousDevice = this.screenShareAudioDevice.get(share);
    const audioName = screenShareAudioTrackName(share);
    try {
      if (next === undefined) {
        if (current) await participant.unpublishTrack(current, !previousIsApps);
      } else if (isReplaceable(current)) {
        // Taken as the application's: LiveKit leaves the old one alone,
        // which is stopped below unless it is the application's
        await current.replaceTrack(next, { userProvidedTrack: true });
      } else {
        await participant.publishTrack(
          next,
          audioName === undefined
            ? screenShareAudioPublishOptions
            : { ...screenShareAudioPublishOptions, name: audioName },
        );
      }
    } catch (e) {
      if (own) next.stop();
      throw e;
    }
    if (previous !== undefined && previous !== next && !previousIsApps)
      previous.stop();
    if (previousDevice !== undefined && previousDevice !== next)
      previousDevice.stop();
    if (typeof audio === "object" && audio.kind === "device" && next)
      this.screenShareAudioDevice.set(share, next);
    else this.screenShareAudioDevice.delete(share);
    // A track of LiveKit's own making stops with the share; ours and the
    // application's are told apart from it only for stopping on a change
    if (typeof audio === "object" && audio.kind === "track")
      this.screenShareAudioAppTrack.set(share, audio.track);
    else this.screenShareAudioAppTrack.delete(share);
    if (!this.shouldPublish) await this.pauseUpstreams();
  }

  /**
   * A screen share ends without us where the user stops it from the
   * browser's or the desktop's own controls. Its audio, which LiveKit only
   * takes down with a share it stopped itself, must not outlive it.
   */
  private onLocalTrackUnpublished(publication: LocalTrackPublication): void {
    if (publication.source !== Track.Source.ScreenShare) return;
    const participant = this.room.localParticipant;
    const share = shareOfTrackName("screenShare", publication.trackName);
    const audio = this.sharePublication("screenShareAudio", share)?.track;
    if (audio)
      participant.unpublishTrack(audio, true).catch((e) => {
        this.logger.error("Failed to stop the screen share's audio", e);
      });
    this.stopScreenShareAudioDevice(share);
  }

  public async unpublish(source: MediaSource, share = 1): Promise<void> {
    const participant = this.room.localParticipant;
    // Takes the screen share audio with it. LiveKit's own
    // setScreenShareEnabled(false) does, for a lone share; beside others it
    // would take the first share it finds, whichever it is, so each share's
    // tracks are then taken down by hand
    if (source === "screenShare") {
      const others = this.publications().some(
        (publication) =>
          publication.source === Track.Source.ScreenShare &&
          shareOfTrackName("screenShare", publication.trackName) !== share,
      );
      if (share === 1 && !others) {
        await participant.setScreenShareEnabled(false);
        this.stopScreenShareAudioDevice(share);
        return;
      }
      const video = this.sharePublication("screenShare", share)?.track;
      const audio = this.sharePublication("screenShareAudio", share)?.track;
      const unpublished: Promise<unknown>[] = [];
      if (video) unpublished.push(participant.unpublishTrack(video));
      if (audio) unpublished.push(participant.unpublishTrack(audio));
      await Promise.all(unpublished);
      this.stopScreenShareAudioDevice(share);
      return;
    }
    const track = participant.getTrackPublication(
      livekitSources[source],
    )?.track;
    if (track) await participant.unpublishTrack(track, true);
  }

  /**
   * Mutes or unmutes a source and reports what resulted: the request where
   * it succeeded, the state LiveKit is left in where it did not (a denied
   * permission, a missing device).
   */
  public async setEnabled(
    source: MediaSource,
    enabled: boolean,
    share = 1,
  ): Promise<boolean> {
    const participant = this.room.localParticipant;
    const livekitSource = livekitSources[source];
    const find = (): LocalTrackPublication | undefined =>
      source === "screenShare" || source === "screenShareAudio"
        ? this.sharePublication(source, share)
        : participant.getTrackPublication(livekitSource);
    try {
      if (source === "microphone")
        await participant.setMicrophoneEnabled(enabled);
      else if (source === "camera") await participant.setCameraEnabled(enabled);
      else {
        const publication = find();
        if (!publication) return false;
        if (enabled) await publication.unmute();
        else await publication.mute();
      }
      // Unmuting restarts the upstream; until the member has joined, it has
      // to stay paused
      if (enabled && !this.shouldPublish) await this.pauseUpstreams();
      return enabled;
    } catch (e) {
      this.logger.error(`Failed to set ${source} enabled=${enabled}`, e);
      return !(find()?.isMuted ?? true);
    }
  }

  public async startPublishing(): Promise<void> {
    if (this.shouldPublish) return;
    this.shouldPublish = true;
    // Enabling a track does not resume an upstream that was paused while it
    // was already enabled, so it is done explicitly
    for (const { track } of this.publications())
      if (track?.isUpstreamPaused) await track.resumeUpstream();
  }

  public async stopPublishing(): Promise<void> {
    this.shouldPublish = false;
    await this.pauseUpstreams();
  }

  private onLocalTrackPublished(publication: LocalTrackPublication): void {
    this.logger.info(`Local ${publication.source} track published`);
    if (!this.shouldPublish)
      this.pauseUpstreams().catch((e) => {
        this.logger.error("Failed to pause the upstream", e);
      });
    // The host may have changed its mind while the track was being created
    const source = mediaSources[publication.source as Track.Source];
    const share =
      source === "screenShare" || source === "screenShareAudio"
        ? shareOfTrackName(source, publication.trackName)
        : 1;
    if (this.desired.get(desiredKey(source, share))?.enabled === false)
      void this.setEnabled(source, false, share);
  }

  private async pauseUpstreams(): Promise<void> {
    for (const { track } of this.publications())
      if (track && !track.isUpstreamPaused) await track.pauseUpstream();
  }

  private publications(): LocalTrackPublication[] {
    return [...this.room.localParticipant.trackPublications.values()];
  }

  /**
   * Works on a room that is still connecting too: LiveKit keeps the device
   * in the room's options and gives it to every participant that arrives.
   */
  public async setAudioOutputDevice(deviceId: string): Promise<void> {
    if (this.room.getActiveDevice("audiooutput") === deviceId) return;
    await this.room.switchActiveDevice("audiooutput", deviceId);
  }
}

/** A screen share's picture, as published. */
function isVideo(track: LocalTrack | undefined): track is LocalVideoTrack {
  return track !== undefined && track.kind === Track.Kind.Video;
}

/** A published track whose capture can be swapped under its publication. */
function isReplaceable(
  track: LocalTrack | undefined,
): track is LocalTrack & Pick<LocalTrack, "replaceTrack"> {
  return track !== undefined && typeof track.replaceTrack === "function";
}

/**
 * Sends a screen share at another bitrate, frame rate and scale, on every
 * sender of it (a backup codec's too). The full layer takes the encoding; a
 * lower one, should the share have any, keeps its scale and follows the
 * full layer's bitrate in proportion and its frame rate.
 */
async function reencodeScreenShare(
  track: LocalVideoTrack,
  encoding: VideoEncoding,
): Promise<void> {
  const scale =
    (encoding as RTCRtpEncodingParameters).scaleResolutionDownBy ?? 1;
  const senders = [
    track.sender,
    ...[...track.simulcastCodecs.values()].map(({ sender }) => sender),
  ];
  for (const sender of senders) {
    if (sender === undefined || sender.transport?.state === "closed") continue;
    const params = sender.getParameters();
    const encodings = params.encodings ?? [];
    const full = encodings.at(-1);
    if (full === undefined) continue;
    const ratio =
      full.maxBitrate !== undefined && full.maxBitrate > 0
        ? encoding.maxBitrate / full.maxBitrate
        : 1;
    for (const layer of encodings) {
      if (layer === full) {
        layer.maxBitrate = encoding.maxBitrate;
        layer.scaleResolutionDownBy = scale;
      } else if (layer.maxBitrate !== undefined)
        layer.maxBitrate = Math.round(layer.maxBitrate * ratio);
      if (encoding.maxFramerate !== undefined)
        layer.maxFramerate = encoding.maxFramerate;
    }
    await sender.setParameters(params);
  }
}

/**
 * Keeps a share's encoding as the one it is published with, which LiveKit
 * applies again of its own accord: on a new capture or a rotation (a size
 * that changed) and when it publishes the share again after a reconnection.
 */
function rememberShareEncoding(
  track: LocalVideoTrack,
  publication: LocalTrackPublication | undefined,
  options: TrackPublishOptions | undefined,
): void {
  if (options === undefined) return;
  const changed: TrackPublishOptions = {
    ...(options.screenShareEncoding !== undefined && {
      screenShareEncoding: options.screenShareEncoding,
    }),
    ...(options.degradationPreference !== undefined && {
      degradationPreference: options.degradationPreference,
    }),
  };
  track.publishOptions = { ...track.publishOptions, ...changed };
  if (publication !== undefined)
    publication.options = { ...publication.options, ...changed };
}

/**
 * A video track sent in a backup codec too (VP8 beside AV1, for viewers who
 * cannot decode AV1) sends a copy of its capture there, which LiveKit only
 * renews on a restart of its own: on a new capture it is renewed here, the
 * copy of the old one stopped, so that those viewers see the new one too.
 * A processor's output goes there as it is, as LiveKit sends it.
 */
async function followBackupCodecs(
  track: LocalTrack,
  capture: MediaStreamTrack,
): Promise<void> {
  if (!(track instanceof LocalVideoTrack)) return;
  const processed = track.getProcessor()?.processedTrack;
  for (const backup of track.simulcastCodecs.values()) {
    const old = backup.mediaStreamTrack;
    backup.mediaStreamTrack = capture.clone();
    old.stop();
    if (!backup.sender || backup.sender.transport?.state === "closed") continue;
    await backup.sender.replaceTrack(processed ?? backup.mediaStreamTrack);
  }
}

/**
 * Opens what a screen share's audio is to come from: nothing, the track the
 * application made, a device, or the system's sound from a new capture of
 * the screen (of which only the audio is kept). Rejects where it cannot be
 * opened, the user's refusal included.
 */
async function openScreenShareAudio(
  audio: false | ScreenShareAudioSource,
): Promise<MediaStreamTrack | undefined> {
  if (audio === false) return undefined;
  switch (audio.kind) {
    case "track":
      return audio.track;
    case "device": {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: screenShareAudioDeviceConstraints(audio.deviceId),
      });
      const [device] = stream.getAudioTracks();
      if (device === undefined) throw new Error("The device gave no audio");
      return device;
    }
    case "system": {
      const stream = await navigator.mediaDevices.getDisplayMedia(
        systemAudioCaptureOptions(),
      );
      // The picture is the share's already: only its sound is wanted
      for (const track of stream.getVideoTracks()) track.stop();
      const [sound] = stream.getAudioTracks();
      if (sound === undefined)
        throw new Error("The capture brought no system audio");
      return sound;
    }
  }
}
