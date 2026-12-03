import { lazy, Suspense, useState, type FormEvent } from "react";
import { CallProvider, useCall } from "./CallProvider";

const LiveKitConference = lazy(() => import("./LiveKitConference"));

export default function App() {
  return (
    <CallProvider>
      <CallApp />
    </CallProvider>
  );
}

function CallApp() {
  const { name, call, connected, error, join, retry, releaseCall, leave } = useCall();

  if (!name) return <JoinPage error={error} onJoin={join} />;

  if (call) {
    return (
      <Suspense fallback={<main className="call-joining"><p>Preparing your group call…</p></main>}>
        <LiveKitConference call={call} onLeave={leave} onRetry={retry} onConnectionFailure={releaseCall} />
      </Suspense>
    );
  }

  return (
    <main className="call-joining">
      <div className="brand-mark">f</div>
      <p className="eyebrow">GROUP VIDEO CALL</p>
      <h1>Hi, {name}</h1>
      <p>{connected ? "Joining the shared call…" : "Connecting to FriendConnect…"}</p>
      {error && <p className="call-joining-error" role="alert">{error}</p>}
      {error && connected && <button className="button button-primary" onClick={retry}>Try again</button>}
      <button className="button button-muted" onClick={leave}>Leave</button>
    </main>
  );
}

function JoinPage({ error, onJoin }: { error: string | null; onJoin: (name: string) => boolean }) {
  const [value, setValue] = useState("");

  const submit = (event: FormEvent) => {
    event.preventDefault();
    onJoin(value);
  };

  return (
    <main className="join-page">
      <section className="join-card">
        <div className="brand-mark">f</div>
        <p className="eyebrow">ONE ROOM · UP TO 10 PEOPLE</p>
        <h1>Your people,<br />face to face.</h1>
        <p className="join-copy">Enter your name to join the group video call. Your camera and microphone start on by default.</p>
        <form onSubmit={submit} className="join-form">
          <label htmlFor="display-name">What should everyone call you?</label>
          <input
            id="display-name"
            autoComplete="nickname"
            maxLength={32}
            placeholder="Your name"
            value={value}
            onChange={(event) => setValue(event.target.value)}
          />
          {error && <p className="inline-error" role="alert">{error}</p>}
          <button className="button button-primary" type="submit">Join group call <span aria-hidden="true">→</span></button>
        </form>
        <p className="privacy-note"><span>✦</span> No account needed. Your browser will ask for camera and microphone access.</p>
      </section>
      <aside className="join-art" aria-label="A preview of the group call">
        <div className="call-preview-grid" aria-hidden="true">
          <div className="call-preview-tile"><span>A</span><strong>Alex</strong></div>
          <div className="call-preview-tile"><span>J</span><strong>Jamie</strong></div>
          <div className="call-preview-tile"><span>M</span><strong>Morgan</strong></div>
          <div className="call-preview-tile"><span>Y</span><strong>You</strong></div>
        </div>
        <div className="art-caption"><span className="online-dot" /> One shared call, up to 10 people.</div>
      </aside>
    </main>
  );
}
