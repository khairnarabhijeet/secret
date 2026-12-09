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
  const { name, call, socket, connected, error, join, retry, releaseCall, leave } = useCall();

  if (!name) return <JoinPage error={error} onJoin={join} />;

  if (call) {
    return (
      <Suspense fallback={<main className="call-joining"><p>Preparing your group call…</p></main>}>
        <LiveKitConference call={call} socket={socket} onLeave={leave} onRetry={retry} onConnectionFailure={releaseCall} />
      </Suspense>
    );
  }

  return (
    <main className="call-joining">
      <div className="brand-mark">f</div>
      <p className="eyebrow">GROUP VIDEO CALL</p>
      <h1>Hi, {name}</h1>
      {connected ? (
        <p>Joining the shared call…</p>
      ) : (
        <GangConnectionStatus isRetrying={Boolean(error)} />
      )}
      {error && connected && <p className="call-joining-error" role="alert">{error}</p>}
      {error && connected && <button className="button button-primary" onClick={retry}>Try again</button>}
      <button className="button button-muted" onClick={leave}>Leave</button>
    </main>
  );
}

function GangConnectionStatus({ isRetrying }: { isRetrying: boolean }) {
  return (
    <div className="gang-connection" role="status" aria-live="polite">
      <div className="gang-connection-friends" aria-hidden="true">
        <span className="gang-connection-friend">📸</span>
        <span className="gang-connection-friend">🔗</span>
        <span className="gang-connection-friend">🍻</span>
        <span className="gang-connection-signal"><i /><i /><i /></span>
      </div>
      <div className="gang-connection-copy">
        <strong>{isRetrying ? "The gang's being fashionably late..." : "Connecting to the gang..."}</strong>
        <span>
          {isRetrying
            ? "We're still trying to reach everyone. Hang tight!"
            : "Manu's grabbing the camera, Jay's calling around, and Kutti's hunting for Wi-Fi."}
        </span>
      </div>
    </div>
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
      <header className="landing-topbar">
        <div className="landing-brand">
          <span className="landing-brand-mark" aria-hidden="true">SB</span>
          <span className="landing-brand-copy">
            <strong>SECRET BOYS GROUP</strong>
            <small>A friendship with no expiry date</small>
          </span>
        </div>
        <div className="landing-top-note"><span aria-hidden="true">✦</span> Est. in college. Still going.</div>
      </header>

      <div className="landing-main">
        <section className="landing-story">
          <p className="story-kicker"><span aria-hidden="true">✳</span> Some bonds just keep finding their way back</p>
          <h1>College ended<br />in <span>2001.</span><br />Friendship <em>never did.</em></h1>
          <p className="story-copy">Different cities. Same old jokes. No matter how far life takes us, there’s always a seat waiting with the gang.</p>

          <div className="memory-trail" aria-label="Places the gang has been">
            <span>Goa</span><i aria-hidden="true">•</i>
            <span>Alibag</span><i aria-hidden="true">•</i>
            <span>Lonavala</span><i aria-hidden="true">•</i>
            <span>Bangalore</span>
          </div>

          <div className="next-stop">
            <span className="next-stop-icon" aria-hidden="true">↗</span>
            <span className="next-stop-copy"><small>NEXT STOP</small><strong>Hyderabad</strong></span>
            <span className="next-stop-note">The story continues</span>
          </div>

          <form onSubmit={submit} className="join-form">
            <label htmlFor="display-name">Pull up a chair. What should we call you?</label>
            <div className="join-name-row">
              <input
                id="display-name"
                autoComplete="nickname"
                maxLength={32}
                placeholder="Your name"
                value={value}
                onChange={(event) => setValue(event.target.value)}
              />
              <button className="button button-primary" type="submit">Join the Gang <span aria-hidden="true">→</span></button>
            </div>
            {error && <p className="inline-error" role="alert">{error}</p>}
          </form>
          <p className="privacy-note"><span aria-hidden="true">♥</span> Just your name. No accounts. Just us.</p>
        </section>

        <aside className="crew-panel" aria-label="Friends who make the gang">
          <div className="crew-panel-heading">
            <div>
              <p className="crew-eyebrow">THE FRIENDS WHO FEEL LIKE HOME</p>
              <h2>The original<br />group chat.</h2>
            </div>
            <div className="crew-stamp" aria-label="Together since 2001"><span>TOGETHER</span><strong>’01</strong><span>AND ALWAYS</span></div>
          </div>

          <div className="featured-friends">
            <article className="friend-memory friend-memory-manu">
              <div className="memory-name"><span>📸 MANU</span><small>01</small></div>
              <h3>The Kashmiri Brahmin</h3>
              <p className="memory-detail">Photographer <i>·</i> Spiritual Thinker <i>·</i> Political Debater</p>
              <p className="memory-quote">“Wait guys, one photo first.”</p>
            </article>

            <article className="friend-memory friend-memory-jay">
              <div className="memory-name"><span>💪 JAY</span><small>02</small></div>
              <h3>Group Glue</h3>
              <p className="memory-detail">Cyber Security Sales <i>·</i> Fitness Enthusiast</p>
              <p className="memory-quote">Keeps everyone connected.</p>
            </article>

            <article className="friend-memory friend-memory-kutti">
              <div className="memory-name"><span>🍻 KUTTI</span><small>03</small></div>
              <h3>Cyber Security Wizard</h3>
              <p className="memory-detail">Never says no to:</p>
              <div className="memory-checks"><span>Party ✓</span><span>Friends ✓</span><span>Food ✓</span></div>
            </article>

            <article className="friend-memory friend-memory-bunty">
              <div className="memory-name"><span>❤️ BUNTY</span><small>04</small></div>
              <h3>The Care Taker</h3>
              <p className="memory-detail">Always checking:</p>
              <p className="memory-quote memory-questions">Reached home? <i>·</i> All okay? <i>·</i> Need help?</p>
            </article>
          </div>
          <p className="crew-panel-foot"><span aria-hidden="true">✦</span> Old friends. New stories. Always room for one more.</p>
        </aside>
      </div>

      <section className="gang-roster" aria-label="The Secret Boys Group">
        <div className="roster-heading"><span>THE WHOLE GANG</span><i aria-hidden="true" /><small>Nine names. A lifetime of stories.</small></div>
        <div className="roster-list">
          <div className="roster-friend"><span>📸</span><strong>Manu</strong><small>Spiritual Explorer</small></div>
          <div className="roster-friend"><span>🔗</span><strong>Jay</strong><small>The Connector</small></div>
          <div className="roster-friend"><span>❤️</span><strong>Rohan</strong><small>Simple Soul</small></div>
          <div className="roster-friend"><span>👑</span><strong>Lachoo</strong><small>Lachoo Rani</small></div>
          <div className="roster-friend"><span>☕</span><strong>Abhijeet</strong><small>Puneri Thinker</small></div>
          <div className="roster-friend"><span>💰</span><strong>Kutti</strong><small>Cyber Genius</small></div>
          <div className="roster-friend"><span>🤝</span><strong>Bhai</strong><small>Trustworthy Friend</small></div>
          <div className="roster-friend"><span>❤️</span><strong>Bunty</strong><small>Caretaker</small></div>
          <div className="roster-friend"><span>⏰</span><strong>Harshad</strong><small>Perpetually Late</small></div>
        </div>
      </section>

      <footer className="landing-footer"><span>Made of old memories and “when are we meeting?”</span><span>ALWAYS ROOM FOR ONE MORE STORY</span></footer>
    </main>
  );
}
