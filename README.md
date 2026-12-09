# FriendConnect

FriendConnect is an anonymous group video call. Enter a display name and join the same shared call—no account or invitation required.

## Features

- One shared group call for up to 25 people.
- Joining with a name automatically connects to the call.
- Camera and microphone are enabled by default; the browser asks for permission when needed.
- Participants can mute their microphone, turn off their camera, or leave.
- Screen sharing includes presenter/gallery views, full-screen viewing, a presenter timer, and configurable one-at-a-time handoff.
- The presentation sidebar supports live chat, questions, and emoji reactions; mobile users can swipe between chat and participants.
- Reunion Mode can present selected images and videos. Video audio is shared when the browser supports audio capture.
- Calls use LiveKit's SFU with adaptive streaming and dynacast; off-screen remote camera thumbnails are unsubscribed.
- Camera capture defaults to 180p/15fps to reduce bandwidth for larger calls.
- No database or persistent user profiles.

## Run locally

Requirements: Node.js 20+ and npm 10+.

```powershell
npm install
Copy-Item server\.env.example server\.env
```

Set the LiveKit values in `server/.env`, then run:

```powershell
npm run dev
```

Open `http://localhost:5173` in two browser profiles or devices. Each participant enters a name and clicks **Join group call**; they will be placed into the same call automatically. Camera and microphone start on when permission is granted.

Camera/microphone access works on `localhost` during development. For other devices or a deployed site, use an HTTPS frontend URL and configure `CLIENT_ORIGIN` to match that exact origin.

Run tests and production builds:

```powershell
npm test
npm run build
```

## LiveKit configuration

Create a LiveKit Cloud project and copy its WebSocket URL, API key, and API secret into the backend environment:

| Variable | Description |
| --- | --- |
| `PORT` | Backend port; defaults to `3001` locally. |
| `CLIENT_ORIGIN` | Exact frontend origin allowed to connect, such as `http://localhost:5173`. |
| `LIVEKIT_URL` | LiveKit Cloud WebSocket URL, such as `wss://your-project.livekit.cloud`. |
| `LIVEKIT_API_KEY` | API key from the same LiveKit project. |
| `LIVEKIT_API_SECRET` | Matching API secret; keep it only in the backend environment. |
| `SCREEN_SHARE_POLICY` | Presenter takeover policy: `approval` (default; current presenter decides) or `replace` (automatically stop the current share). |

The URL, key, and secret must all come from the same LiveKit project. Restart the backend after changing environment values. Never expose the API secret in client-side `VITE_` variables.

Only one participant can hold the presenter slot at a time. Under `approval`, the active presenter can allow or decline a takeover. Under `replace`, a new request automatically stops the current presentation before granting the slot. Set the policy in the backend environment; this app does not have separate moderator accounts.

## Deployment

### Backend — Render

- Build command: `npm install --include=dev && npm run build --workspace=@friendconnect/server`
- Start command: `npm run start --workspace=@friendconnect/server`
- Public backend URL: `https://secret-m0gd.onrender.com`
- Set `CLIENT_ORIGIN` to the deployed HTTPS frontend origin.
- Set `LIVEKIT_URL`, `LIVEKIT_API_KEY`, and `LIVEKIT_API_SECRET` from one LiveKit Cloud project.
- Set the health check path to `/api/health`.

### Frontend — Vercel

Deploy the client workspace using the repository's `vercel.json`. Production builds connect to the Render backend URL above by default. Set `VITE_SOCKET_URL` in Vercel to override it, then redeploy.

## Limitations

- Display names are not verified; this MVP has no login or database.
- The call has a 25-participant limit and uses one in-memory backend instance.
- Reunion Mode accepts image/video files up to 100 MB; trip plans should be selected as images.
- Chat and presentation state are live-call only and aren't stored after participants leave.
- Call quality depends on participants' networks, devices, and LiveKit region; lag-free calls cannot be guaranteed.
