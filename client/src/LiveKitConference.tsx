import { useCallback, useEffect, useRef, useState } from "react";
import { Room, RoomEvent, Track, type Participant } from "livekit-client";
import type { GroupCallCredentials } from "./types";

interface LiveKitConferenceProps {
  call: GroupCallCredentials;
  onLeave: () => void;
  onRetry: () => void;
  onConnectionFailure: () => void;
}

export default function LiveKitConference({ call, onLeave, onRetry, onConnectionFailure }: LiveKitConferenceProps) {
  const roomRef = useRef<Room | null>(null);
  const [participants, setParticipants] = useState<Participant[]>([]);
  const [status, setStatus] = useState("Connecting");
  const [cameraEnabled, setCameraEnabled] = useState(true);
  const [microphoneEnabled, setMicrophoneEnabled] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const onAudioPlaybackBlocked = useCallback(() => setError("Tap the page to enable call audio."), []);
  const isConnected = status.toLowerCase() === "connected";

  useEffect(() => {
    const room = new Room({
      adaptiveStream: true,
      dynacast: true,
      videoCaptureDefaults: { resolution: { width: 640, height: 360, frameRate: 24 } },
    });
    roomRef.current = room;
    const refreshParticipants = () => {
      setParticipants([room.localParticipant, ...room.remoteParticipants.values()]);
    };
    room.on(RoomEvent.ParticipantConnected, refreshParticipants);
    room.on(RoomEvent.ParticipantDisconnected, refreshParticipants);
    room.on(RoomEvent.TrackSubscribed, refreshParticipants);
    room.on(RoomEvent.TrackUnsubscribed, refreshParticipants);
    room.on(RoomEvent.TrackMuted, refreshParticipants);
    room.on(RoomEvent.TrackUnmuted, refreshParticipants);
    room.on(RoomEvent.LocalTrackPublished, refreshParticipants);
    room.on(RoomEvent.LocalTrackUnpublished, refreshParticipants);
    room.on(RoomEvent.ConnectionStateChanged, (state) => setStatus(state));
    room.on(RoomEvent.Reconnecting, () => setStatus("Reconnecting"));
    room.on(RoomEvent.Reconnected, () => setStatus("Connected"));
    room.on(RoomEvent.Disconnected, () => setStatus("Disconnected"));

    let disposed = false;
    void (async () => {
      try {
        await room.connect(call.serverUrl, call.token);
      } catch (connectionError) {
        if (disposed) return;
        setError(getConnectionError(connectionError));
        setStatus("Connection failed");
        onConnectionFailure();
        return;
      }
      if (disposed) return;

      setStatus("Connected");
      const mediaErrors: string[] = [];
      try {
        await room.localParticipant.setCameraEnabled(true);
      } catch {
        if (disposed) return;
        setCameraEnabled(false);
        mediaErrors.push("camera");
      }
      try {
        await room.localParticipant.setMicrophoneEnabled(true);
      } catch {
        if (disposed) return;
        setMicrophoneEnabled(false);
        mediaErrors.push("microphone");
      }
      if (disposed) return;
      refreshParticipants();
      if (mediaErrors.length) {
        setError(`Couldn't enable your ${mediaErrors.join(" and ")}. Check browser permissions and device availability.`);
      }
    })();

    return () => {
      disposed = true;
      roomRef.current = null;
      room.disconnect();
    };
  }, [call.serverUrl, call.token, onConnectionFailure]);

  const toggleCamera = async () => {
    const next = !cameraEnabled;
    try {
      await roomRef.current?.localParticipant.setCameraEnabled(next);
      setCameraEnabled(next);
    } catch {
      setError("Couldn't change the camera setting. Check browser permissions and device availability.");
    }
  };

  const toggleMicrophone = async () => {
    const next = !microphoneEnabled;
    try {
      await roomRef.current?.localParticipant.setMicrophoneEnabled(next);
      setMicrophoneEnabled(next);
    } catch {
      setError("Couldn't change the microphone setting. Check browser permissions and device availability.");
    }
  };

  return (
    <div className="group-call-backdrop">
      <section className="group-call-window" role="dialog" aria-modal="true" aria-label="Group video call">
        <header className="group-call-header">
          <div><strong>Group video call</strong><span>{participants.length} connected · {status}</span></div>
          {status === "Connection failed" && <button className="button button-muted" onClick={onRetry}>Retry</button>}
          <button className="button button-danger" onClick={onLeave}>Leave call</button>
        </header>
        {error && <p className="group-call-error" role="alert">{error}</p>}
        <div className="group-video-grid">
          {participants.map((participant) => (
            <ParticipantTile
              key={participant.identity}
              participant={participant}
              isLocal={participant.identity === roomRef.current?.localParticipant.identity}
              onAudioPlaybackBlocked={onAudioPlaybackBlocked}
            />
          ))}
          {participants.length === 0 && (
            <p className="group-call-loading">
              {status === "Connection failed" ? "Couldn't join the group call." : "Connecting securely…"}
            </p>
          )}
        </div>
        <footer className="group-call-controls">
          <span>Up to 10 people</span>
          <div>
            <button className={`button ${microphoneEnabled ? "button-muted" : "button-danger"}`} onClick={() => void toggleMicrophone()} disabled={!isConnected}>
              {microphoneEnabled ? "Mute mic" : "Unmute mic"}
            </button>
            <button className={`button ${cameraEnabled ? "button-muted" : "button-danger"}`} onClick={() => void toggleCamera()} disabled={!isConnected}>
              {cameraEnabled ? "Turn camera off" : "Turn camera on"}
            </button>
            <button className="button button-danger" onClick={onLeave}>Leave</button>
          </div>
        </footer>
      </section>
    </div>
  );
}

function getConnectionError(error: unknown) {
  const status = getErrorStatus(error);
  if (status === 401) {
    return "LiveKit rejected the connection (401). Verify LIVEKIT_URL, LIVEKIT_API_KEY, and LIVEKIT_API_SECRET are from the same project.";
  }
  if (status === 403) {
    return "LiveKit denied access (403). Verify the room token and project credentials.";
  }
  const reason = getErrorReason(error);
  const detail = getSafeErrorDetail(error);
  return `Could not connect to LiveKit${status ? ` (${status})` : ""}${reason ? ` — ${reason}` : ""}. ${detail}`;
}

function getErrorStatus(error: unknown) {
  if (typeof error !== "object" || error === null || !("status" in error)) return undefined;
  return typeof error.status === "number" ? error.status : undefined;
}

function getErrorReason(error: unknown) {
  if (typeof error !== "object" || error === null || !("reasonName" in error)) return undefined;
  return typeof error.reasonName === "string" ? error.reasonName : undefined;
}

function getSafeErrorDetail(error: unknown) {
  const message = error instanceof Error ? error.message : String(error);
  const sanitized = message
    .replace(/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g, "[token redacted]")
    .replace(/([?&](?:access_token|token|api_key|api_secret)=)[^&\s]*/gi, "$1[redacted]");
  return sanitized.slice(0, 180) || "No additional error details.";
}

function ParticipantTile({
  participant,
  isLocal,
  onAudioPlaybackBlocked,
}: {
  participant: Participant;
  isLocal: boolean;
  onAudioPlaybackBlocked: () => void;
}) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const audioRef = useRef<HTMLAudioElement>(null);
  const camera = participant.getTrackPublication(Track.Source.Camera);
  const videoTrack = camera?.track;
  const microphone = participant.getTrackPublication(Track.Source.Microphone);
  const audioTrack = microphone?.track;
  const videoEnabled = participant.isCameraEnabled && Boolean(videoTrack);
  const name = participant.name || participant.identity;

  useEffect(() => {
    const element = videoRef.current;
    if (!videoTrack || !element) return;
    videoTrack.attach(element);
    return () => { videoTrack.detach(element); };
  }, [videoTrack]);

  useEffect(() => {
    const element = audioRef.current;
    if (isLocal || !audioTrack || !element) return;
    element.autoplay = true;
    audioTrack.attach(element);
    void element.play().catch(onAudioPlaybackBlocked);
    return () => { audioTrack.detach(element); };
  }, [audioTrack, isLocal, onAudioPlaybackBlocked]);

  return (
    <article className="participant-tile">
      <video ref={videoRef} autoPlay playsInline muted={isLocal} className={videoEnabled ? "participant-video" : "participant-video is-hidden"} />
      {!videoEnabled && <div className="participant-placeholder"><span>{name.slice(0, 1).toUpperCase()}</span></div>}
      {!isLocal && <audio ref={audioRef} autoPlay />}
      <span className="participant-name">{name}{isLocal ? " (you)" : ""}</span>
      {!participant.isMicrophoneEnabled && <span className="participant-mute" title="Microphone muted">Muted</span>}
    </article>
  );
}
