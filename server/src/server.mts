import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import cors from "cors";
import express from "express";
import { AccessToken } from "livekit-server-sdk";
import { Server, type Socket } from "socket.io";
import type { ActiveUser } from "./types.js";

interface ServerOptions {
  clientOrigin?: string;
  livekitUrl?: string;
  livekitApiKey?: string;
  livekitApiSecret?: string;
  screenSharePolicy?: ScreenSharePolicy;
}

type ScreenSharePolicy = "approval" | "replace";

interface JoinPayload {
  name?: unknown;
}

interface PendingScreenShareRequest {
  requestId: string;
  requesterId: string;
  timer: ReturnType<typeof setTimeout>;
}

interface GroupCallRoom {
  roomName: string;
  participants: Map<string, "joining" | "joined">;
  screenShareOwnerId?: string;
  screenShareLeaseId?: string;
  screenShareStarted?: boolean;
  screenShareReservationTimer?: ReturnType<typeof setTimeout>;
  pendingScreenShareRequest?: PendingScreenShareRequest;
}

const MAX_GROUP_CALL_PARTICIPANTS = 25;

export function createFriendConnectServer(options: ServerOptions = {}) {
  const app = express();
  const httpServer = createServer(app);
  const corsOrigin = options.clientOrigin?.split(",").map((origin) => origin.trim()) ?? true;
  const livekitUrl = options.livekitUrl ?? process.env.LIVEKIT_URL;
  const livekitApiKey = options.livekitApiKey ?? process.env.LIVEKIT_API_KEY;
  const livekitApiSecret = options.livekitApiSecret ?? process.env.LIVEKIT_API_SECRET;
  const screenSharePolicy = parseScreenSharePolicy(options.screenSharePolicy ?? process.env.SCREEN_SHARE_POLICY ?? "approval");
  const io = new Server(httpServer, {
    cors: { origin: corsOrigin },
  });

  app.use(cors({ origin: corsOrigin }));
  app.get("/api/health", (_request, response) => {
    response.json({ status: "ok" });
  });

  const users = new Map<string, ActiveUser>();
  const groupCalls = new Map<string, GroupCallRoom>();
  const groupCallByUser = new Map<string, string>();

  const joinedUser = (socket: Socket) => users.get(socket.id);
  const liveKitConfigured = Boolean(livekitUrl && livekitApiKey && livekitApiSecret);
  const createGroupToken = async (user: ActiveUser, roomName: string) => {
    if (!livekitApiKey || !livekitApiSecret) throw new Error("LiveKit credentials are missing.");
    const token = new AccessToken(livekitApiKey, livekitApiSecret, {
      identity: user.id,
      name: user.name,
      ttl: "1h",
    });
    token.addGrant({
      roomJoin: true,
      room: roomName,
      canPublish: true,
      canSubscribe: true,
      canPublishData: true,
    });
    return token.toJwt();
  };
  const broadcastGroupCall = (room: GroupCallRoom, event: string, payload: unknown) => {
    for (const [participantId, status] of room.participants) {
      if (status === "joined") io.to(participantId).emit(event, payload);
    }
  };
  const clearPendingScreenShareRequest = (room: GroupCallRoom) => {
    if (!room.pendingScreenShareRequest) return undefined;
    clearTimeout(room.pendingScreenShareRequest.timer);
    const pendingRequest = room.pendingScreenShareRequest;
    delete room.pendingScreenShareRequest;
    return pendingRequest;
  };
  const grantScreenShare = (room: GroupCallRoom, participantId: string) => {
    if (room.participants.get(participantId) !== "joined" || !users.has(participantId)) {
      io.to(participantId).emit("group-call:screen-share:denied", { message: "You are no longer in the group call." });
      return;
    }

    clearPendingScreenShareRequest(room);
    const leaseId = randomUUID();
    room.screenShareOwnerId = participantId;
    room.screenShareLeaseId = leaseId;
    room.screenShareStarted = false;
    room.screenShareReservationTimer = setTimeout(() => {
      if (room.screenShareOwnerId !== participantId || room.screenShareLeaseId !== leaseId || room.screenShareStarted) return;
      io.to(participantId).emit("group-call:screen-share:expired");
      releaseScreenShare(room, participantId, leaseId);
    }, 60_000);
    io.to(participantId).emit("group-call:screen-share:granted", { leaseId });
  };
  const releaseScreenShare = (room: GroupCallRoom, participantId: string, leaseId: string) => {
    if (room.screenShareOwnerId !== participantId || room.screenShareLeaseId !== leaseId) return;
    if (room.screenShareReservationTimer) clearTimeout(room.screenShareReservationTimer);
    delete room.screenShareReservationTimer;
    delete room.screenShareOwnerId;
    delete room.screenShareLeaseId;
    delete room.screenShareStarted;
    const pendingRequest = room.pendingScreenShareRequest;
    if (pendingRequest) grantScreenShare(room, pendingRequest.requesterId);
  };
  const leaveGroupCall = (participantId: string, roomName: string) => {
    const room = groupCalls.get(roomName);
    if (!room || !room.participants.has(participantId)) return;
    if (room.pendingScreenShareRequest?.requesterId === participantId) {
      const pendingRequest = clearPendingScreenShareRequest(room);
      if (pendingRequest && room.screenShareOwnerId) {
        io.to(room.screenShareOwnerId).emit("group-call:screen-share:request-cancelled", {
          requestId: pendingRequest.requestId,
        });
      }
    }
    const ownedLeaseId = room.screenShareOwnerId === participantId ? room.screenShareLeaseId : undefined;
    room.participants.delete(participantId);
    groupCallByUser.delete(participantId);
    if (ownedLeaseId) releaseScreenShare(room, participantId, ownedLeaseId);
    const user = users.get(participantId);
    broadcastGroupCall(room, "group-call:participant-left", {
      userId: participantId,
      name: user?.name ?? "A participant",
      count: countJoinedParticipants(room),
    });
    if (room.participants.size === 0) {
      clearPendingScreenShareRequest(room);
      if (room.screenShareReservationTimer) clearTimeout(room.screenShareReservationTimer);
      groupCalls.delete(roomName);
    }
  };

  io.on("connection", (socket) => {
    socket.on("user:join", (payload: JoinPayload) => {
      const name = typeof payload?.name === "string" ? payload.name.trim() : "";
      if (!name || name.length > 32) {
        socket.emit("user:error", "Enter a name between 1 and 32 characters.");
        return;
      }
      users.set(socket.id, { id: socket.id, name });
      socket.emit("user:joined");
    });

    socket.on("group-call:join", async () => {
      const user = joinedUser(socket);
      if (!user) {
        socket.emit("group-call:error", "Enter your name before joining the call.");
        return;
      }
      if (!liveKitConfigured) {
        socket.emit("group-call:error", "Group calls aren't configured on this server yet.");
        return;
      }

      let roomName = groupCallByUser.get(socket.id);
      let room = roomName ? groupCalls.get(roomName) : undefined;
      const alreadyJoined = room?.participants.get(socket.id) === "joined";
      if (room?.participants.get(socket.id) === "joining") {
        socket.emit("group-call:error", "You're already joining the group call.");
        return;
      }
      if (!room || !room.participants.has(socket.id)) {
        if (roomName) groupCallByUser.delete(socket.id);
        room = [...groupCalls.values()][0];
        if (!room) {
          room = { roomName: randomUUID(), participants: new Map() };
          groupCalls.set(room.roomName, room);
        }
        roomName = room.roomName;
        if (room.participants.size >= MAX_GROUP_CALL_PARTICIPANTS) {
          socket.emit("group-call:error", `The group call is full (maximum ${MAX_GROUP_CALL_PARTICIPANTS} participants).`);
          return;
        }
        room.participants.set(socket.id, "joining");
        groupCallByUser.set(socket.id, room.roomName);
      }

      const activeRoomName = room.roomName;
      try {
        const token = await createGroupToken(user, activeRoomName);
        if (groupCalls.get(activeRoomName) !== room || !room.participants.has(socket.id) || !users.has(socket.id)) return;
        room.participants.set(socket.id, "joined");
        socket.emit("group-call:joined", {
          roomName: activeRoomName,
          serverUrl: livekitUrl,
          token,
          participantCount: countJoinedParticipants(room),
          screenSharePolicy,
        });
        if (!alreadyJoined) {
          broadcastGroupCall(room, "group-call:participant-joined", {
            userId: socket.id,
            name: user.name,
            count: countJoinedParticipants(room),
          });
        }
      } catch (error) {
        if (!alreadyJoined) leaveGroupCall(socket.id, activeRoomName);
        console.error("Could not create a group call token", error);
        socket.emit("group-call:error", "Couldn't join the group call. Check the LiveKit configuration.");
      }
    });

    socket.on("group-call:screen-share:request", () => {
      const roomName = groupCallByUser.get(socket.id);
      const room = roomName ? groupCalls.get(roomName) : undefined;
      if (!room || room.participants.get(socket.id) !== "joined") {
        socket.emit("group-call:screen-share:denied", { message: "Join the group call before requesting to present." });
        return;
      }
      if (room.screenShareOwnerId === socket.id) {
        socket.emit("group-call:screen-share:denied", { message: "You already have permission to present." });
        return;
      }
      if (room.pendingScreenShareRequest) {
        socket.emit("group-call:screen-share:denied", { message: "Another presenter change is already being handled." });
        return;
      }
      if (!room.screenShareOwnerId || !room.screenShareLeaseId) {
        grantScreenShare(room, socket.id);
        return;
      }
      if (!room.screenShareStarted) {
        socket.emit("group-call:screen-share:denied", {
          message: "Another participant is preparing to present. Try again in a moment.",
        });
        return;
      }

      const requestId = randomUUID();
      const ownerId = room.screenShareOwnerId;
      const requester = users.get(socket.id);
      const timer = setTimeout(() => {
        const pending = room.pendingScreenShareRequest;
        if (pending?.requestId !== requestId) return;
        clearPendingScreenShareRequest(room);
        io.to(socket.id).emit("group-call:screen-share:denied", {
          message: "The presenter change request expired. Please try again.",
        });
        if (room.screenShareOwnerId) {
          io.to(room.screenShareOwnerId).emit("group-call:screen-share:request-cancelled", { requestId });
        }
      }, 60_000);
      room.pendingScreenShareRequest = {
        requestId,
        requesterId: socket.id,
        timer,
      };
      socket.emit("group-call:screen-share:pending", {
        presenterName: users.get(ownerId)?.name ?? "the current presenter",
      });

      const requestPayload = {
        requestId,
        requesterName: requester?.name ?? "A participant",
        leaseId: room.screenShareLeaseId,
      };
      if (screenSharePolicy === "replace") {
        io.to(ownerId).emit("group-call:screen-share:stop", requestPayload);
      } else {
        io.to(ownerId).emit("group-call:screen-share:requested", requestPayload);
      }
    });

    socket.on("group-call:screen-share:decision", (payload: { requestId?: unknown; allow?: unknown }) => {
      const roomName = groupCallByUser.get(socket.id);
      const room = roomName ? groupCalls.get(roomName) : undefined;
      const pending = room?.pendingScreenShareRequest;
      if (
        !room ||
        !pending ||
        room.screenShareOwnerId !== socket.id ||
        typeof payload?.requestId !== "string" ||
        payload.requestId !== pending.requestId ||
        typeof payload.allow !== "boolean"
      ) return;

      if (!payload.allow) {
        const declined = clearPendingScreenShareRequest(room);
        if (declined) {
          io.to(declined.requesterId).emit("group-call:screen-share:denied", {
            message: "The current presenter chose to keep presenting.",
          });
        }
        return;
      }

      io.to(socket.id).emit("group-call:screen-share:stop", {
        requestId: pending.requestId,
        requesterName: users.get(pending.requesterId)?.name ?? "A participant",
        leaseId: room.screenShareLeaseId,
      });
    });

    socket.on("group-call:screen-share:started", (payload: { leaseId?: unknown }) => {
      const roomName = groupCallByUser.get(socket.id);
      const room = roomName ? groupCalls.get(roomName) : undefined;
      if (
        !room ||
        room.screenShareOwnerId !== socket.id ||
        typeof payload?.leaseId !== "string" ||
        payload.leaseId !== room.screenShareLeaseId
      ) return;
      room.screenShareStarted = true;
      if (room.screenShareReservationTimer) clearTimeout(room.screenShareReservationTimer);
      delete room.screenShareReservationTimer;
    });

    socket.on("group-call:screen-share:stopped", (payload: { leaseId?: unknown }) => {
      const roomName = groupCallByUser.get(socket.id);
      const room = roomName ? groupCalls.get(roomName) : undefined;
      if (!room || typeof payload?.leaseId !== "string") return;
      releaseScreenShare(room, socket.id, payload.leaseId);
    });

    socket.on("group-call:screen-share:stop-failed", (payload: { requestId?: unknown; leaseId?: unknown }) => {
      const roomName = groupCallByUser.get(socket.id);
      const room = roomName ? groupCalls.get(roomName) : undefined;
      const pending = room?.pendingScreenShareRequest;
      if (
        !room ||
        !pending ||
        room.screenShareOwnerId !== socket.id ||
        payload?.requestId !== pending.requestId ||
        payload?.leaseId !== room.screenShareLeaseId
      ) return;
      const failedRequest = clearPendingScreenShareRequest(room);
      if (failedRequest) {
        io.to(failedRequest.requesterId).emit("group-call:screen-share:denied", {
          message: "The current screen share could not be stopped. Please try again later.",
        });
      }
    });

    socket.on("group-call:screen-share:cancel", (payload: { requestId?: unknown; leaseId?: unknown }) => {
      const roomName = groupCallByUser.get(socket.id);
      const room = roomName ? groupCalls.get(roomName) : undefined;
      if (!room) return;
      if (typeof payload?.leaseId === "string") {
        releaseScreenShare(room, socket.id, payload.leaseId);
      }
      const pending = room.pendingScreenShareRequest;
      if (pending?.requesterId === socket.id && (payload?.requestId === undefined || payload.requestId === pending.requestId)) {
        clearPendingScreenShareRequest(room);
        if (room.screenShareOwnerId) {
          io.to(room.screenShareOwnerId).emit("group-call:screen-share:request-cancelled", {
            requestId: pending.requestId,
          });
        }
      }
    });

    socket.on("group-call:leave", () => {
      const roomName = groupCallByUser.get(socket.id);
      if (roomName) leaveGroupCall(socket.id, roomName);
    });

    socket.on("disconnect", () => {
      const groupRoomName = groupCallByUser.get(socket.id);
      if (groupRoomName) leaveGroupCall(socket.id, groupRoomName);
      users.delete(socket.id);
    });
  });

  return { app, httpServer, io };
}

function parseScreenSharePolicy(value: string): ScreenSharePolicy {
  if (value === "approval" || value === "replace") return value;
  throw new Error("SCREEN_SHARE_POLICY must be either 'approval' or 'replace'.");
}

function countJoinedParticipants(room: GroupCallRoom): number {
  let count = 0;
  for (const status of room.participants.values()) {
    if (status === "joined") count += 1;
  }
  return count;
}
