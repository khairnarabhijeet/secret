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
}

interface JoinPayload {
  name?: unknown;
}

interface GroupCallRoom {
  roomName: string;
  participants: Map<string, "joining" | "joined">;
}

const MAX_GROUP_CALL_PARTICIPANTS = 10;

export function createFriendConnectServer(options: ServerOptions = {}) {
  const app = express();
  const httpServer = createServer(app);
  const corsOrigin = options.clientOrigin?.split(",").map((origin) => origin.trim()) ?? true;
  const livekitUrl = options.livekitUrl ?? process.env.LIVEKIT_URL;
  const livekitApiKey = options.livekitApiKey ?? process.env.LIVEKIT_API_KEY;
  const livekitApiSecret = options.livekitApiSecret ?? process.env.LIVEKIT_API_SECRET;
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
  const leaveGroupCall = (participantId: string, roomName: string) => {
    const room = groupCalls.get(roomName);
    if (!room || !room.participants.has(participantId)) return;
    room.participants.delete(participantId);
    groupCallByUser.delete(participantId);
    const user = users.get(participantId);
    broadcastGroupCall(room, "group-call:participant-left", {
      userId: participantId,
      name: user?.name ?? "A participant",
      count: countJoinedParticipants(room),
    });
    if (room.participants.size === 0) groupCalls.delete(roomName);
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

function countJoinedParticipants(room: GroupCallRoom): number {
  let count = 0;
  for (const status of room.participants.values()) {
    if (status === "joined") count += 1;
  }
  return count;
}
