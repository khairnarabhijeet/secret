import { useCallback, useEffect, useRef, useState, type ChangeEvent, type FormEvent, type TouchEvent } from "react";
import { RemoteTrackPublication, Room, RoomEvent, Track, type Participant } from "livekit-client";
import type { Socket } from "socket.io-client";
import type { GroupCallCredentials } from "./types";

interface LiveKitConferenceProps {
  call: GroupCallCredentials;
  socket: Socket | null;
  onLeave: () => void;
  onRetry: () => void;
  onConnectionFailure: () => void;
}

interface PresenterChangeRequest {
  requestId: string;
  requesterName: string;
  leaseId: string;
}

type ChatKind = "message" | "question" | "reaction";

interface MeetingChatMessage {
  id: string;
  kind: ChatKind;
  text: string;
  sentAt: number;
  senderName: string;
}

interface ReunionPresentation {
  fileName: string;
  videoTrack: MediaStreamTrack;
  audioTrack: MediaStreamTrack | null;
  audioUnavailable: boolean;
  cleanup: () => void;
}

type MeetingViewMode = "presenter" | "gallery";
type MeetingSidePanel = "participants" | "chat";

const VIEW_MODE_STORAGE_KEY = "friendconnect-view-mode";
const CHAT_TOPIC = "friendconnect-chat";
const MAX_CHAT_MESSAGES = 100;
const MAX_CHAT_MESSAGE_LENGTH = 500;
const MAX_REUNION_FILE_BYTES = 100 * 1024 * 1024;

export default function LiveKitConference({ call, socket, onLeave, onRetry, onConnectionFailure }: LiveKitConferenceProps) {
  const roomRef = useRef<Room | null>(null);
  const screenShareLeaseIdRef = useRef<string | null>(null);
  const touchStartRef = useRef<{ x: number; y: number } | null>(null);
  const reunionFileInputRef = useRef<HTMLInputElement>(null);
  const reunionPresentationRef = useRef<ReunionPresentation | null>(null);
  const [participants, setParticipants] = useState<Participant[]>([]);
  const [chatMessages, setChatMessages] = useState<MeetingChatMessage[]>([]);
  const [activeSidePanel, setActiveSidePanel] = useState<MeetingSidePanel | null>(null);
  const [status, setStatus] = useState("Connecting");
  const [cameraEnabled, setCameraEnabled] = useState(true);
  const [microphoneEnabled, setMicrophoneEnabled] = useState(true);
  const [screenSharePending, setScreenSharePending] = useState(false);
  const [screenShareGranted, setScreenShareGranted] = useState(false);
  const [screenShareStatus, setScreenShareStatus] = useState("");
  const [presenterChangeRequest, setPresenterChangeRequest] = useState<PresenterChangeRequest | null>(null);
  const [screenShareWarningOpen, setScreenShareWarningOpen] = useState(false);
  const [reunionPreparationPending, setReunionPreparationPending] = useState(false);
  const [reunionFileAccept, setReunionFileAccept] = useState("image/*,video/*");
  const [viewMode, setViewMode] = useState<MeetingViewMode>(() => (
    window.localStorage.getItem(VIEW_MODE_STORAGE_KEY) === "presenter" ? "presenter" : "gallery"
  ));
  const [error, setError] = useState<string | null>(null);
  const onAudioPlaybackBlocked = useCallback(() => setError("Tap the page to enable call audio."), []);
  const isConnected = status.toLowerCase() === "connected";
  const localParticipant = roomRef.current?.localParticipant;
  const isLocalScreenSharing = Boolean(localParticipant?.isScreenShareEnabled);
  const screenShareParticipant = participants.find((participant) => participant.isScreenShareEnabled);

  useEffect(() => {
    if (screenShareParticipant) {
      setViewMode("presenter");
      setActiveSidePanel("chat");
    }
  }, [screenShareParticipant?.identity]);

  const handleWorkspaceTouchStart = (event: TouchEvent<HTMLDivElement>) => {
    if (event.target instanceof Element && event.target.closest(".presentation-thumbnails, .meeting-sidebar, button, input, textarea")) {
      touchStartRef.current = null;
      return;
    }
    const touch = event.touches[0];
    if (touch) touchStartRef.current = { x: touch.clientX, y: touch.clientY };
  };

  const handleWorkspaceTouchEnd = (event: TouchEvent<HTMLDivElement>) => {
    const start = touchStartRef.current;
    const touch = event.changedTouches[0];
    touchStartRef.current = null;
    if (!start || !touch) return;
    const deltaX = touch.clientX - start.x;
    const deltaY = touch.clientY - start.y;
    if (Math.abs(deltaX) < 70 || Math.abs(deltaX) < Math.abs(deltaY) * 1.4) return;
    setActiveSidePanel(deltaX < 0 ? "chat" : "participants");
  };

  const cleanupReunionPresentation = useCallback(async () => {
    const presentation = reunionPresentationRef.current;
    if (!presentation) return;
    reunionPresentationRef.current = null;
    const participant = roomRef.current?.localParticipant;
    try {
      if (presentation.audioTrack && participant?.getTrackPublication(Track.Source.ScreenShareAudio)?.track) {
        await participant.unpublishTrack(presentation.audioTrack);
      }
    } catch {
      setError("Couldn't stop the reunion video audio track cleanly.");
    } finally {
      presentation.cleanup();
    }
  }, []);

  const startReunionPresentation = useCallback(async (leaseId: string) => {
    const participant = roomRef.current?.localParticipant;
    const presentation = reunionPresentationRef.current;
    if (!participant || !presentation) {
      if (screenShareLeaseIdRef.current === leaseId) {
        socket?.emit("group-call:screen-share:cancel", { leaseId });
        screenShareLeaseIdRef.current = null;
      }
      await cleanupReunionPresentation();
      setScreenShareGranted(false);
      setError("The selected reunion media is no longer available.");
      return;
    }
    if (screenShareLeaseIdRef.current !== leaseId || participant.isScreenShareEnabled) {
      await cleanupReunionPresentation();
      if (screenShareLeaseIdRef.current === leaseId && !participant.isScreenShareEnabled) {
        socket?.emit("group-call:screen-share:cancel", { leaseId });
        screenShareLeaseIdRef.current = null;
      }
      setScreenShareGranted(false);
      setError("The presenter slot is no longer available. Stop the current share and try again.");
      return;
    }

    setScreenSharePending(true);
    setScreenShareGranted(false);
    setScreenShareStatus(`Starting ${presentation.fileName}…`);
    try {
      if (presentation.audioTrack) {
        await participant.publishTrack(presentation.audioTrack, { source: Track.Source.ScreenShareAudio });
      }
      await participant.publishTrack(presentation.videoTrack, { source: Track.Source.ScreenShare });
      if (screenShareLeaseIdRef.current !== leaseId) {
        await participant.unpublishTrack(presentation.videoTrack);
        setError("Your presenter permission expired before the media started. Request to share again.");
        await cleanupReunionPresentation();
        return;
      }
      setScreenShareStatus(
        presentation.audioUnavailable
          ? `Presenting ${presentation.fileName} (video without audio)`
          : `Presenting ${presentation.fileName}`,
      );
      setError(null);
    } catch {
      try {
        const publishedVideo = participant.getTrackPublication(Track.Source.ScreenShare)?.track;
        if (publishedVideo) await participant.unpublishTrack(publishedVideo);
      } catch {
        setError("Couldn't clean up the partially started reunion presentation.");
      }
      await cleanupReunionPresentation();
      socket?.emit("group-call:screen-share:cancel", { leaseId });
      screenShareLeaseIdRef.current = null;
      setScreenShareGranted(false);
      setScreenShareStatus("");
      setError("Couldn't start the reunion presentation. Choose another image or video and try again.");
    } finally {
      setScreenSharePending(false);
    }
  }, [cleanupReunionPresentation, socket]);

  const requestPresenterSlot = (statusMessage = "Requesting permission to present…") => {
    if (!socket?.connected) {
      setError("The presenter coordinator is unavailable. Reconnect before requesting to share.");
      return false;
    }
    setError(null);
    setScreenShareStatus(statusMessage);
    setScreenSharePending(true);
    socket.emit("group-call:screen-share:request");
    return true;
  };

  const stopLocalScreenShareForReplacement = useCallback(async (request: PresenterChangeRequest) => {
    const participant = roomRef.current?.localParticipant;
    if (!participant || screenShareLeaseIdRef.current !== request.leaseId) return;

    setScreenSharePending(true);
    try {
      if (participant.isScreenShareEnabled) {
        await participant.setScreenShareEnabled(false);
      } else {
        socket?.emit("group-call:screen-share:stopped", { leaseId: request.leaseId });
        screenShareLeaseIdRef.current = null;
        setScreenShareGranted(false);
      }
      setScreenShareStatus("");
    } catch {
      socket?.emit("group-call:screen-share:stop-failed", {
        requestId: request.requestId,
        leaseId: request.leaseId,
      });
      setError("Couldn't stop the current screen share. The presenter change was cancelled.");
    } finally {
      setScreenSharePending(false);
    }
  }, [socket]);

  useEffect(() => {
    if (!socket) return;

    const onGranted = (payload: { leaseId: string }) => {
      screenShareLeaseIdRef.current = payload.leaseId;
      setScreenSharePending(false);
      setError(null);
      if (reunionPresentationRef.current) {
        void startReunionPresentation(payload.leaseId);
      } else {
        setScreenShareGranted(true);
        setScreenShareStatus("You're cleared to present. Choose what to share when ready.");
      }
    };
    const onPending = (payload: { presenterName: string }) => {
      setScreenShareStatus(`Waiting for ${payload.presenterName} to approve the presenter change.`);
    };
    const onDenied = (payload: { message: string }) => {
      setScreenSharePending(false);
      setScreenShareStatus("");
      void cleanupReunionPresentation();
      setError(payload.message);
    };
    const onRequested = (payload: PresenterChangeRequest) => setPresenterChangeRequest(payload);
    const onStop = (payload: PresenterChangeRequest) => {
      setPresenterChangeRequest(null);
      void stopLocalScreenShareForReplacement(payload);
    };
    const onExpired = () => {
      screenShareLeaseIdRef.current = null;
      setScreenShareGranted(false);
      setScreenSharePending(false);
      setScreenShareStatus("");
      void cleanupReunionPresentation();
      setError("Your presenter slot expired. Please request to share again.");
    };
    const onRequestCancelled = (payload: { requestId: string }) => {
      setPresenterChangeRequest((request) => request?.requestId === payload.requestId ? null : request);
    };

    socket.on("group-call:screen-share:granted", onGranted);
    socket.on("group-call:screen-share:pending", onPending);
    socket.on("group-call:screen-share:denied", onDenied);
    socket.on("group-call:screen-share:requested", onRequested);
    socket.on("group-call:screen-share:stop", onStop);
    socket.on("group-call:screen-share:expired", onExpired);
    socket.on("group-call:screen-share:request-cancelled", onRequestCancelled);
    return () => {
      socket.off("group-call:screen-share:granted", onGranted);
      socket.off("group-call:screen-share:pending", onPending);
      socket.off("group-call:screen-share:denied", onDenied);
      socket.off("group-call:screen-share:requested", onRequested);
      socket.off("group-call:screen-share:stop", onStop);
      socket.off("group-call:screen-share:expired", onExpired);
      socket.off("group-call:screen-share:request-cancelled", onRequestCancelled);
    };
  }, [cleanupReunionPresentation, socket, startReunionPresentation, stopLocalScreenShareForReplacement]);

  useEffect(() => () => {
    reunionPresentationRef.current?.cleanup();
    reunionPresentationRef.current = null;
  }, []);

  useEffect(() => {
    const room = new Room({
      adaptiveStream: true,
      dynacast: true,
      videoCaptureDefaults: { resolution: { width: 320, height: 180, frameRate: 15 } },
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
    room.on(RoomEvent.LocalTrackPublished, (publication) => {
      refreshParticipants();
      if (publication.source === Track.Source.ScreenShare) {
        const leaseId = screenShareLeaseIdRef.current;
        if (leaseId) socket?.emit("group-call:screen-share:started", { leaseId });
        setScreenShareGranted(false);
        setScreenSharePending(false);
        setScreenShareStatus("");
      }
    });
    room.on(RoomEvent.LocalTrackUnpublished, (publication) => {
      refreshParticipants();
      if (publication.source === Track.Source.ScreenShare) {
        const leaseId = screenShareLeaseIdRef.current;
        setScreenShareGranted(false);
        setScreenSharePending(false);
        void cleanupReunionPresentation().finally(() => {
          if (leaseId) socket?.emit("group-call:screen-share:stopped", { leaseId });
          if (screenShareLeaseIdRef.current === leaseId) screenShareLeaseIdRef.current = null;
          setScreenShareStatus("");
        });
      }
    });
    room.on(RoomEvent.DataReceived, (payload, sender, _kind, topic) => {
      if (topic !== CHAT_TOPIC) return;
      const message = parseMeetingChatPayload(new TextDecoder().decode(payload));
      if (!message) {
        setError("Received an unreadable chat message.");
        return;
      }
      setChatMessages((current) => [
        ...current,
        { ...message, senderName: sender?.name || "A participant" },
      ].slice(-MAX_CHAT_MESSAGES));
    });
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
  }, [call.serverUrl, call.token, cleanupReunionPresentation, onConnectionFailure, socket]);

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

  const toggleScreenShare = async () => {
    const participant = roomRef.current?.localParticipant;
    if (!participant || !isConnected || screenSharePending) return;

    if (!participant.isScreenShareEnabled && !screenShareGranted) {
      requestPresenterSlot();
      return;
    }

    const shouldShare = !participant.isScreenShareEnabled;
    const leaseId = screenShareLeaseIdRef.current;
    if (shouldShare && !leaseId) {
      setScreenShareGranted(false);
      setError("Your presenter permission expired. Request to share again.");
      return;
    }

    setScreenSharePending(true);
    setError(null);
    try {
      await participant.setScreenShareEnabled(shouldShare);
      if (shouldShare && leaseId !== screenShareLeaseIdRef.current) {
        await participant.setScreenShareEnabled(false);
        setError("Your presenter permission expired before sharing started. Request to share again.");
      }
    } catch (screenShareError) {
      const errorName = screenShareError instanceof Error ? screenShareError.name : "";
      if (errorName === "AbortError" || errorName === "NotAllowedError") {
        setError("Screen sharing was cancelled or blocked. Choose a screen, window, or tab to share.");
      } else {
        setError(shouldShare
          ? "Couldn't start screen sharing. Check your browser permissions and try again."
          : "Couldn't stop screen sharing. Please try again.");
      }
      if (shouldShare && leaseId) {
        socket?.emit("group-call:screen-share:cancel", { leaseId });
        screenShareLeaseIdRef.current = null;
        setScreenShareGranted(false);
        setScreenShareStatus("");
      }
    } finally {
      setScreenSharePending(false);
    }
  };

  const openReunionFilePicker = (accept: string) => {
    if (!isConnected || !socket?.connected) {
      setError("Reconnect to the group call before starting a Reunion Mode presentation.");
      return;
    }
    if (isLocalScreenSharing) {
      setError("Stop your current presentation before starting a Reunion Mode shortcut.");
      return;
    }
    setReunionFileAccept(accept);
    const fileInput = reunionFileInputRef.current;
    if (fileInput) {
      fileInput.accept = accept;
      fileInput.click();
    }
  };

  const handleReunionFileSelected = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.currentTarget.files?.[0];
    event.currentTarget.value = "";
    if (!file) return;
    if (!file.type.startsWith("image/") && !file.type.startsWith("video/")) {
      setError("Choose an image or video file for Reunion Mode.");
      return;
    }
    if (file.size > MAX_REUNION_FILE_BYTES) {
      setError("Reunion Mode files must be 100 MB or smaller.");
      return;
    }

    setReunionPreparationPending(true);
    setError(null);
    setScreenShareStatus(`Preparing ${file.name}…`);
    try {
      reunionPresentationRef.current = await prepareReunionPresentation(file);
      setReunionPreparationPending(false);
      const leaseId = screenShareLeaseIdRef.current;
      if (screenShareGranted && leaseId) {
        void startReunionPresentation(leaseId);
      } else if (!requestPresenterSlot(`Requesting permission to present ${file.name}…`)) {
        await cleanupReunionPresentation();
        setScreenShareStatus("");
      }
    } catch {
      await cleanupReunionPresentation();
      setScreenShareStatus("");
      setError("Couldn't prepare that file. Choose a supported image or video and try again.");
    } finally {
      setReunionPreparationPending(false);
    }
  };

  const sendChatMessage = async (kind: ChatKind, text: string) => {
    const normalizedText = kind === "reaction" ? text : text.trim();
    if (!normalizedText || normalizedText.length > MAX_CHAT_MESSAGE_LENGTH) {
      if (normalizedText.length > MAX_CHAT_MESSAGE_LENGTH) setError(`Chat messages must be ${MAX_CHAT_MESSAGE_LENGTH} characters or fewer.`);
      return;
    }

    const room = roomRef.current;
    if (!room || !isConnected) {
      setError("Chat is unavailable while the call is disconnected.");
      return;
    }

    const message = {
      id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
      kind,
      text: normalizedText,
      sentAt: Date.now(),
    };
    try {
      await room.localParticipant.publishData(
        new TextEncoder().encode(JSON.stringify(message)),
        { reliable: true, topic: CHAT_TOPIC },
      );
      setChatMessages((current) => [
        ...current,
        { ...message, senderName: room.localParticipant.name || "You" },
      ].slice(-MAX_CHAT_MESSAGES));
    } catch {
      setError("Couldn't send your message. Check the call connection and try again.");
    }
  };

  const respondToPresenterChange = (allow: boolean) => {
    if (!socket || !presenterChangeRequest) return;
    socket.emit("group-call:screen-share:decision", {
      requestId: presenterChangeRequest.requestId,
      allow,
    });
    setPresenterChangeRequest(null);
  };

  const changeViewMode = (nextMode: MeetingViewMode) => {
    setViewMode(nextMode);
    try {
      window.localStorage.setItem(VIEW_MODE_STORAGE_KEY, nextMode);
    } catch {
      setError("Couldn't save your view preference in this browser.");
    }
  };

  return (
    <div className="group-call-backdrop">
      <section className="group-call-window" role="dialog" aria-modal="true" aria-label="Group video call">
        {presenterChangeRequest && (
          <div className="presenter-change-backdrop">
            <section className="presenter-change-dialog" role="alertdialog" aria-modal="true" aria-labelledby="presenter-change-title">
              <span className="presenter-change-icon" aria-hidden="true">▣</span>
              <p className="presenter-change-eyebrow">PRESENTER CHANGE</p>
              <h2 id="presenter-change-title">{presenterChangeRequest.requesterName} wants to present.</h2>
              <p>Their screen will replace your current presentation if you allow the change.</p>
              <div className="presenter-change-actions">
                <button className="button button-primary" onClick={() => respondToPresenterChange(true)}>
                  Allow Presenter Change
                </button>
                <button className="button button-muted" onClick={() => respondToPresenterChange(false)}>
                  Keep Current Presenter
                </button>
              </div>
            </section>
          </div>
        )}
        {screenShareWarningOpen && (
          <div className="presenter-change-backdrop">
            <section className="presenter-change-dialog" role="alertdialog" aria-modal="true" aria-labelledby="screen-share-warning-title">
              <span className="presenter-change-icon" aria-hidden="true">!</span>
              <p className="presenter-change-eyebrow">BEFORE YOU SHARE</p>
              <h2 id="screen-share-warning-title">Check your screen first</h2>
              <p>You are about to share your screen. Please ensure no sensitive information is visible.</p>
              <div className="presenter-change-actions">
                <button className="button button-muted" onClick={() => setScreenShareWarningOpen(false)}>Cancel</button>
                <button
                  className="button button-primary"
                  onClick={() => {
                    setScreenShareWarningOpen(false);
                    void toggleScreenShare();
                  }}
                >
                  Continue
                </button>
              </div>
            </section>
          </div>
        )}
        <input
          ref={reunionFileInputRef}
          className="visually-hidden-file-input"
          type="file"
          accept={reunionFileAccept}
          onChange={(event) => void handleReunionFileSelected(event)}
          aria-label="Choose an image or video to present"
        />
        <header className="group-call-header">
          <div><strong>Group video call</strong><span>{participants.length} connected · {status}</span></div>
          <div className="group-call-header-actions">
            {status === "Connection failed" && <button className="button button-muted" onClick={onRetry}>Retry</button>}
            <div className="view-mode-switcher" role="group" aria-label="Meeting view mode">
              <button
                className={`button ${viewMode === "presenter" ? "is-selected" : ""}`}
                onClick={() => changeViewMode("presenter")}
                aria-pressed={viewMode === "presenter"}
              >
                Presenter View
              </button>
              <button
                className={`button ${viewMode === "gallery" ? "is-selected" : ""}`}
                onClick={() => changeViewMode("gallery")}
                aria-pressed={viewMode === "gallery"}
              >
                Gallery View
              </button>
            </div>
            <div className="meeting-panel-switcher" role="group" aria-label="Meeting panels">
              <button
                className={`button ${activeSidePanel === "participants" ? "is-selected" : ""}`}
                onClick={() => setActiveSidePanel((panel) => panel === "participants" ? null : "participants")}
                aria-pressed={activeSidePanel === "participants"}
              >
                Participants
              </button>
              <button
                className={`button ${activeSidePanel === "chat" ? "is-selected" : ""}`}
                onClick={() => setActiveSidePanel((panel) => panel === "chat" ? null : "chat")}
                aria-pressed={activeSidePanel === "chat"}
              >
                Chat
              </button>
            </div>
            <button className="button button-danger" onClick={onLeave}>Leave call</button>
          </div>
        </header>
        {screenShareParticipant && (
          <ActivePresenterBadge
            key={screenShareParticipant.identity}
            name={screenShareParticipant.name || screenShareParticipant.identity}
          />
        )}
        {error && <p className="group-call-error" role="alert">{error}</p>}
        {screenShareStatus && <p className="screen-share-status" role="status">{screenShareStatus}</p>}
        <div
          className={`meeting-workspace ${activeSidePanel ? "has-side-panel" : ""}`}
          onTouchStart={handleWorkspaceTouchStart}
          onTouchEnd={handleWorkspaceTouchEnd}
        >
          <main className="meeting-content">
            {viewMode === "presenter" ? (
              <div className="presentation-layout">
                <ScreenShareStage participant={screenShareParticipant ?? null} />
                <div className="presentation-thumbnails" aria-label="Participant video thumbnails">
                  {participants.map((participant) => (
                    <ParticipantTile
                      key={participant.identity}
                      participant={participant}
                      isLocal={participant.identity === roomRef.current?.localParticipant.identity}
                      onAudioPlaybackBlocked={onAudioPlaybackBlocked}
                    />
                  ))}
                </div>
              </div>
            ) : (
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
            )}
          </main>
          {activeSidePanel && (
            <aside className="meeting-sidebar" aria-label={activeSidePanel === "chat" ? "Meeting chat" : "Participants"}>
              <header className="meeting-sidebar-header">
                <strong>{activeSidePanel === "chat" ? "Meeting chat" : `Participants (${participants.length})`}</strong>
                <button className="meeting-panel-close" onClick={() => setActiveSidePanel(null)} aria-label="Close panel">×</button>
              </header>
              {activeSidePanel === "chat" ? (
                <MeetingChatPanel messages={chatMessages} onSend={sendChatMessage} />
              ) : (
                <MeetingParticipantsPanel participants={participants} localIdentity={localParticipant?.identity ?? ""} />
              )}
            </aside>
          )}
        </div>
        <div className="reunion-shortcuts" role="group" aria-label="Reunion Mode shortcuts">
          <span>REUNION MODE</span>
          <button className="button" onClick={() => openReunionFilePicker("image/*")} disabled={!isConnected || screenSharePending || reunionPreparationPending || isLocalScreenSharing}>
            Share Old Photos
          </button>
          <button className="button" onClick={() => openReunionFilePicker("image/*")} disabled={!isConnected || screenSharePending || reunionPreparationPending || isLocalScreenSharing}>
            Share Trip Plan
          </button>
          <button className="button" onClick={() => openReunionFilePicker("video/*")} disabled={!isConnected || screenSharePending || reunionPreparationPending || isLocalScreenSharing}>
            Share Video Memories
          </button>
        </div>
        <footer className="group-call-controls">
          <span>Up to 25 people</span>
          <div>
            <button
              className={`button ${isLocalScreenSharing ? "button-danger" : "button-share-screen"}`}
              onClick={() => {
                if (!isLocalScreenSharing && !screenShareGranted) setScreenShareWarningOpen(true);
                else void toggleScreenShare();
              }}
              disabled={!isConnected || screenSharePending || (!isLocalScreenSharing && !socket?.connected)}
              aria-pressed={isLocalScreenSharing}
            >
              {screenSharePending
                ? (screenShareGranted ? "Opening picker…" : "Waiting…")
                : isLocalScreenSharing
                  ? "Stop Sharing"
                  : screenShareGranted
                    ? "Choose Screen…"
                    : "Share Screen"}
            </button>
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

function ActivePresenterBadge({ name }: { name: string }) {
  const [elapsedSeconds, setElapsedSeconds] = useState(0);

  useEffect(() => {
    const startedAt = Date.now();
    const updateDuration = () => setElapsedSeconds(Math.floor((Date.now() - startedAt) / 1000));
    const timer = window.setInterval(updateDuration, 1000);
    return () => window.clearInterval(timer);
  }, []);

  return (
    <div className="screen-share-indicator">
      <span className="screen-share-indicator-dot" aria-hidden="true" />
      <strong role="status" aria-live="polite">{name} is sharing screen</strong>
      <span className="presenter-duration" aria-live="off">Presenting for {formatPresentationDuration(elapsedSeconds)}</span>
    </div>
  );
}

function formatPresentationDuration(totalSeconds: number) {
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
}

async function prepareReunionPresentation(file: File): Promise<ReunionPresentation> {
  const objectUrl = URL.createObjectURL(file);
  const canvas = document.createElement("canvas");
  canvas.width = 1280;
  canvas.height = 720;
  const context = canvas.getContext("2d");
  if (!context) {
    URL.revokeObjectURL(objectUrl);
    throw new Error("Canvas capture is unavailable.");
  }

  let image: HTMLImageElement | null = null;
  let video: HTMLVideoElement | null = null;
  let audioContext: AudioContext | null = null;
  let audioTrack: MediaStreamTrack | null = null;
  let capturedStream: MediaStream | null = null;
  let audioCaptureStream: MediaStream | null = null;
  let animationFrame = 0;
  const cleanup = () => {
    if (animationFrame) window.cancelAnimationFrame(animationFrame);
    capturedStream?.getTracks().forEach((track) => track.stop());
    audioCaptureStream?.getTracks().forEach((track) => track.stop());
    if (audioTrack?.readyState === "live") audioTrack.stop();
    if (audioContext && audioContext.state !== "closed") void audioContext.close();
    if (video) {
      video.pause();
      video.removeAttribute("src");
      video.load();
    }
    URL.revokeObjectURL(objectUrl);
  };

  try {
    if (file.type.startsWith("image/")) {
      image = new Image();
      image.src = objectUrl;
      await image.decode();
    } else {
      video = document.createElement("video");
      video.src = objectUrl;
      video.playsInline = true;
      video.loop = true;
      if (typeof AudioContext !== "undefined") {
        try {
          audioContext = new AudioContext();
          const source = audioContext.createMediaElementSource(video);
          const destination = audioContext.createMediaStreamDestination();
          source.connect(destination);
          audioTrack = destination.stream.getAudioTracks()[0] ?? null;
          await audioContext.resume();
        } catch {
          if (audioContext && audioContext.state !== "closed") void audioContext.close();
          audioContext = null;
          audioTrack = null;
        }
      }
      await video.play();
    }

    const renderFrame = () => {
      context.fillStyle = "#090a10";
      context.fillRect(0, 0, canvas.width, canvas.height);
      const source = video ?? image;
      const sourceWidth = video?.videoWidth ?? image?.naturalWidth ?? 0;
      const sourceHeight = video?.videoHeight ?? image?.naturalHeight ?? 0;
      if (source && sourceWidth > 0 && sourceHeight > 0) {
        const scale = Math.min(canvas.width / sourceWidth, canvas.height / sourceHeight);
        const width = sourceWidth * scale;
        const height = sourceHeight * scale;
        context.drawImage(source, (canvas.width - width) / 2, (canvas.height - height) / 2, width, height);
      }
      animationFrame = window.requestAnimationFrame(renderFrame);
    };
    renderFrame();
    capturedStream = canvas.captureStream(15);
    const videoTrack = capturedStream.getVideoTracks()[0];
    if (!videoTrack) throw new Error("Canvas did not create a video track.");

    const videoWithCapture = video as (HTMLVideoElement & { captureStream?: () => MediaStream }) | null;
    if (videoWithCapture && !audioTrack) {
      audioCaptureStream = videoWithCapture.captureStream?.() ?? null;
      audioTrack = audioCaptureStream?.getAudioTracks()[0] ?? null;
    }

    return {
      fileName: file.name,
      videoTrack,
      audioTrack,
      audioUnavailable: Boolean(video && (!audioTrack || (audioContext && audioContext.state !== "running"))),
      cleanup,
    };
  } catch (error) {
    cleanup();
    throw error;
  }
}

function ScreenShareStage({ participant }: { participant: Participant | null }) {
  const stageRef = useRef<HTMLElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const screenTrack = participant?.getTrackPublication(Track.Source.ScreenShare)?.track;
  const name = participant ? participant.name || participant.identity : null;
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [fullscreenError, setFullscreenError] = useState<string | null>(null);

  useEffect(() => {
    const updateFullscreenState = () => {
      setIsFullscreen(document.fullscreenElement === stageRef.current);
    };
    document.addEventListener("fullscreenchange", updateFullscreenState);
    updateFullscreenState();
    return () => document.removeEventListener("fullscreenchange", updateFullscreenState);
  }, []);

  useEffect(() => {
    const element = videoRef.current;
    if (!screenTrack || !element) return;
    screenTrack.attach(element);
    return () => { screenTrack.detach(element); };
  }, [screenTrack]);

  const toggleFullscreen = async () => {
    const stage = stageRef.current;
    if (!stage) return;
    try {
      if (document.fullscreenElement === stage) {
        await document.exitFullscreen();
      } else {
        await stage.requestFullscreen();
      }
      setFullscreenError(null);
    } catch {
      setFullscreenError("Couldn't open fullscreen. Check your browser's fullscreen permissions.");
    }
  };

  return (
    <section ref={stageRef} className="presentation-screen" aria-label={name ? `${name}'s shared screen` : "Shared screen"}>
      {screenTrack ? (
        <video ref={videoRef} autoPlay playsInline muted className="presentation-screen-video" />
      ) : (
        <p className="presentation-screen-placeholder">
          {name ? `Waiting for ${name}’s screen…` : "No screen is being shared."}
        </p>
      )}
      {name && <span className="presentation-screen-label">Shared screen</span>}
      {(name || isFullscreen) && (
        <button
          className="presentation-fullscreen-button"
          onClick={() => void toggleFullscreen()}
          aria-label={isFullscreen ? "Exit full screen" : "View full screen"}
          aria-pressed={isFullscreen}
        >
          {isFullscreen ? "Exit Full Screen" : "View Full Screen"}
        </button>
      )}
      {fullscreenError && <p className="presentation-fullscreen-error" role="alert">{fullscreenError}</p>}
    </section>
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
  const tileRef = useRef<HTMLElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const audioRef = useRef<HTMLAudioElement>(null);
  const [tileVisible, setTileVisible] = useState(true);
  const camera = participant.getTrackPublication(Track.Source.Camera);
  const videoTrack = camera?.track;
  const microphone = participant.getTrackPublication(Track.Source.Microphone);
  const audioTrack = microphone?.track;
  const videoEnabled = participant.isCameraEnabled && Boolean(videoTrack);
  const name = participant.name || participant.identity;

  useEffect(() => {
    const tile = tileRef.current;
    if (!tile || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(([entry]) => {
      if (entry) setTileVisible(entry.isIntersecting);
    }, { threshold: 0.01 });
    observer.observe(tile);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (camera instanceof RemoteTrackPublication) camera.setSubscribed(tileVisible);
  }, [camera, tileVisible]);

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
    <article ref={tileRef} className="participant-tile">
      <video ref={videoRef} autoPlay playsInline muted={isLocal} className={videoEnabled ? "participant-video" : "participant-video is-hidden"} />
      {!videoEnabled && <div className="participant-placeholder"><span>{name.slice(0, 1).toUpperCase()}</span></div>}
      {!isLocal && <audio ref={audioRef} autoPlay />}
      <span className="participant-name">{name}{isLocal ? " (you)" : ""}</span>
      {!participant.isMicrophoneEnabled && <span className="participant-mute" title="Microphone muted">Muted</span>}
    </article>
  );
}

function parseMeetingChatPayload(serialized: string): Omit<MeetingChatMessage, "senderName"> | null {
  let value: unknown;
  try {
    value = JSON.parse(serialized);
  } catch {
    return null;
  }
  if (typeof value !== "object" || value === null) return null;
  const record = value as Record<string, unknown>;
  if (
    typeof record.id !== "string" ||
    typeof record.text !== "string" ||
    record.text.length === 0 ||
    record.text.length > MAX_CHAT_MESSAGE_LENGTH ||
    typeof record.sentAt !== "number" ||
    !Number.isFinite(record.sentAt) ||
    (record.kind !== "message" && record.kind !== "question" && record.kind !== "reaction")
  ) return null;
  return {
    id: record.id,
    text: record.text,
    sentAt: record.sentAt,
    kind: record.kind,
  };
}

function MeetingChatPanel({
  messages,
  onSend,
}: {
  messages: MeetingChatMessage[];
  onSend: (kind: ChatKind, text: string) => Promise<void>;
}) {
  const [draft, setDraft] = useState("");
  const [questionMode, setQuestionMode] = useState(false);
  const messagesRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const container = messagesRef.current;
    if (container) container.scrollTop = container.scrollHeight;
  }, [messages.length]);

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const text = draft.trim();
    if (!text) return;
    void onSend(questionMode ? "question" : "message", text);
    setDraft("");
  };

  return (
    <div className="meeting-chat">
      <div className="chat-reactions" aria-label="Quick emoji reactions">
        {["❤️", "😂", "👍", "🎉"].map((emoji) => (
          <button key={emoji} type="button" onClick={() => void onSend("reaction", emoji)} aria-label={`Send ${emoji} reaction`}>
            {emoji}
          </button>
        ))}
      </div>
      <div className="meeting-chat-messages" ref={messagesRef} role="log" aria-live="polite">
        {messages.length === 0 && <p className="chat-empty">Say hello, react, or ask a question.</p>}
        {messages.map((message) => (
          <article key={message.id} className={`chat-message chat-message-${message.kind}`}>
            <header><strong>{message.senderName}</strong><time>{formatChatTime(message.sentAt)}</time></header>
            <p>{message.text}</p>
            {message.kind === "question" && <span className="chat-message-tag">QUESTION</span>}
          </article>
        ))}
      </div>
      <form className="meeting-chat-composer" onSubmit={submit}>
        <button
          type="button"
          className={`chat-question-toggle ${questionMode ? "is-selected" : ""}`}
          onClick={() => setQuestionMode((value) => !value)}
          aria-pressed={questionMode}
        >
          {questionMode ? "Question" : "Message"}
        </button>
        <textarea
          value={draft}
          onChange={(event) => setDraft(event.currentTarget.value)}
          maxLength={MAX_CHAT_MESSAGE_LENGTH}
          placeholder={questionMode ? "Ask the group a question…" : "Write a message…"}
          aria-label={questionMode ? "Ask a question" : "Write a message"}
          rows={2}
        />
        <button className="button button-primary" type="submit" disabled={!draft.trim()}>
          Send
        </button>
      </form>
    </div>
  );
}

function MeetingParticipantsPanel({
  participants,
  localIdentity,
}: {
  participants: Participant[];
  localIdentity: string;
}) {
  return (
    <ul className="meeting-participant-list">
      {participants.map((participant) => {
        const name = participant.name || participant.identity;
        return (
          <li key={participant.identity}>
            <span className="meeting-participant-avatar">{name.slice(0, 1).toUpperCase()}</span>
            <span className="meeting-participant-copy">
              <strong>{name}{participant.identity === localIdentity ? " (you)" : ""}</strong>
              <small>{participant.isScreenShareEnabled ? "Presenting" : participant.isMicrophoneEnabled ? "In the call" : "Muted"}</small>
            </span>
            {participant.isScreenShareEnabled && <span className="meeting-presenter-mark" aria-label="Presenter">▣</span>}
          </li>
        );
      })}
    </ul>
  );
}

function formatChatTime(timestamp: number) {
  return new Date(timestamp).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}
