import assert from "node:assert/strict";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { after, test } from "node:test";
import { io as createClient, type Socket } from "socket.io-client";
import { createFriendConnectServer } from "../src/server.mjs";

const activeClients = new Set<Socket>();
after(() => {
  for (const client of activeClients) client.disconnect();
});

async function startServer(options: {
  livekitUrl?: string;
  livekitApiKey?: string;
  livekitApiSecret?: string;
  screenSharePolicy?: "approval" | "replace";
} = {}) {
  const instance = createFriendConnectServer(options);
  instance.httpServer.listen(0);
  await once(instance.httpServer, "listening");
  const { port } = instance.httpServer.address() as AddressInfo;

  return {
    origin: `http://127.0.0.1:${port}`,
    instance,
    async close() {
      for (const client of activeClients) client.disconnect();
      activeClients.clear();
      await new Promise<void>((resolve) => instance.io.close(() => resolve()));
    },
  };
}

async function connect(origin: string) {
  const client = createClient(origin, { autoConnect: false, transports: ["websocket"] });
  activeClients.add(client);
  const connected = once(client, "connect");
  client.connect();
  await connected;
  return client;
}

function nextEvent<T>(socket: Socket, event: string) {
  return new Promise<T>((resolve) => socket.once(event, resolve));
}

async function joinCall(client: Socket, name: string) {
  const registered = nextEvent(client, "user:joined");
  client.emit("user:join", { name });
  await registered;
  const joined = nextEvent<{ roomName: string; screenSharePolicy: string }>(client, "group-call:joined");
  client.emit("group-call:join");
  return joined;
}

test("health endpoint returns an ok status", async () => {
  const server = await startServer();
  try {
    const response = await fetch(`${server.origin}/api/health`);
    assert.deepEqual(await response.json(), { status: "ok" });
  } finally {
    await server.close();
  }
});

test("rejects invalid names and acknowledges valid participants", async () => {
  const server = await startServer();
  try {
    const client = await connect(server.origin);
    const invalidName = nextEvent<string>(client, "user:error");
    client.emit("user:join", { name: " " });
    assert.match(await invalidName, /Enter a name/);

    const joined = nextEvent(client, "user:joined");
    client.emit("user:join", { name: "Alice" });
    await joined;
  } finally {
    await server.close();
  }
});

test("automatically places each participant in the same SFU call", async () => {
  const server = await startServer({
    livekitUrl: "wss://test.livekit.cloud",
    livekitApiKey: "devkey",
    livekitApiSecret: "devsecret",
  });
  try {
    const [alice, bob] = await Promise.all([connect(server.origin), connect(server.origin)]);

    const aliceRegistered = nextEvent(alice, "user:joined");
    alice.emit("user:join", { name: "Alice" });
    await aliceRegistered;
    const aliceCall = nextEvent<{ roomName: string; serverUrl: string; token: string }>(alice, "group-call:joined");
    alice.emit("group-call:join");
    const firstCall = await aliceCall;
    assert.equal(firstCall.serverUrl, "wss://test.livekit.cloud");
    assert.match(firstCall.token, /^eyJ/);

    const bobRegistered = nextEvent(bob, "user:joined");
    bob.emit("user:join", { name: "Bob" });
    await bobRegistered;
    const bobCall = nextEvent<{ roomName: string; serverUrl: string; token: string; participantCount: number }>(
      bob,
      "group-call:joined",
    );
    const aliceUpdate = nextEvent<{ userId: string; count: number }>(alice, "group-call:participant-joined");
    bob.emit("group-call:join");
    const [secondCall, update] = await Promise.all([bobCall, aliceUpdate]);
    assert.equal(secondCall.roomName, firstCall.roomName);
    assert.equal(secondCall.serverUrl, firstCall.serverUrl);
    assert.match(secondCall.token, /^eyJ/);
    assert.equal(secondCall.participantCount, 2);
    assert.equal(update.userId, bob.id);
    assert.equal(update.count, 2);

    const left = nextEvent<{ userId: string; name: string; count: number }>(bob, "group-call:participant-left");
    alice.emit("group-call:leave");
    assert.deepEqual(await left, { userId: alice.id, name: "Alice", count: 1 });
  } finally {
    await server.close();
  }
});

test("screen-share approval keeps one presenter and grants a replacement only after stop", async () => {
  const server = await startServer({
    livekitUrl: "wss://test.livekit.cloud",
    livekitApiKey: "devkey",
    livekitApiSecret: "devsecret",
    screenSharePolicy: "approval",
  });
  try {
    const [alice, bob] = await Promise.all([connect(server.origin), connect(server.origin)]);
    const aliceCall = joinCall(alice, "Alice");
    const bobCall = joinCall(bob, "Bob");
    assert.equal((await aliceCall).screenSharePolicy, "approval");
    await bobCall;

    const aliceGrant = nextEvent<{ leaseId: string }>(alice, "group-call:screen-share:granted");
    alice.emit("group-call:screen-share:request");
    const firstLease = await aliceGrant;

    const reservationDenied = nextEvent<{ message: string }>(bob, "group-call:screen-share:denied");
    bob.emit("group-call:screen-share:request");
    assert.match((await reservationDenied).message, /preparing to present/);
    alice.emit("group-call:screen-share:started", firstLease);

    const requestNotice = nextEvent<{ requestId: string; requesterName: string; leaseId: string }>(
      alice,
      "group-call:screen-share:requested",
    );
    const waiting = nextEvent<{ presenterName: string }>(bob, "group-call:screen-share:pending");
    bob.emit("group-call:screen-share:request");
    const [notice, pending] = await Promise.all([requestNotice, waiting]);
    assert.equal(notice.requesterName, "Bob");
    assert.equal(pending.presenterName, "Alice");

    const denied = nextEvent<{ message: string }>(bob, "group-call:screen-share:denied");
    alice.emit("group-call:screen-share:decision", { requestId: notice.requestId, allow: false });
    assert.match((await denied).message, /keep presenting/);

    const nextNotice = nextEvent<{ requestId: string; leaseId: string }>(
      alice,
      "group-call:screen-share:requested",
    );
    const nextPending = nextEvent(bob, "group-call:screen-share:pending");
    bob.emit("group-call:screen-share:request");
    const [newNotice] = await Promise.all([nextNotice, nextPending]);

    const stopRequest = nextEvent<{ requestId: string; leaseId: string }>(alice, "group-call:screen-share:stop");
    alice.emit("group-call:screen-share:decision", { requestId: newNotice.requestId, allow: true });
    const stop = await stopRequest;
    assert.equal(stop.leaseId, firstLease.leaseId);

    const replacementGrant = nextEvent<{ leaseId: string }>(bob, "group-call:screen-share:granted");
    alice.emit("group-call:screen-share:stopped", { leaseId: firstLease.leaseId });
    assert.ok((await replacementGrant).leaseId);
  } finally {
    await server.close();
  }
});

test("replace screen-share policy stops the current presenter without an approval prompt", async () => {
  const server = await startServer({
    livekitUrl: "wss://test.livekit.cloud",
    livekitApiKey: "devkey",
    livekitApiSecret: "devsecret",
    screenSharePolicy: "replace",
  });
  try {
    const [alice, bob] = await Promise.all([connect(server.origin), connect(server.origin)]);
    const aliceCall = joinCall(alice, "Alice");
    const bobCall = joinCall(bob, "Bob");
    assert.equal((await aliceCall).screenSharePolicy, "replace");
    await bobCall;

    const aliceGrant = nextEvent<{ leaseId: string }>(alice, "group-call:screen-share:granted");
    alice.emit("group-call:screen-share:request");
    const lease = await aliceGrant;
    alice.emit("group-call:screen-share:started", lease);

    const stopRequest = nextEvent<{ requesterName: string; leaseId: string }>(alice, "group-call:screen-share:stop");
    const bobWaiting = nextEvent(bob, "group-call:screen-share:pending");
    bob.emit("group-call:screen-share:request");
    const [stop] = await Promise.all([stopRequest, bobWaiting]);
    assert.equal(stop.requesterName, "Bob");
    assert.equal(stop.leaseId, lease.leaseId);

    const bobGrant = nextEvent<{ leaseId: string }>(bob, "group-call:screen-share:granted");
    alice.emit("group-call:screen-share:stopped", { leaseId: lease.leaseId });
    assert.ok((await bobGrant).leaseId);
  } finally {
    await server.close();
  }
});

test("limits the shared call to twenty-five members and frees a slot when someone leaves", async () => {
  const server = await startServer({
    livekitUrl: "wss://test.livekit.cloud",
    livekitApiKey: "devkey",
    livekitApiSecret: "devsecret",
  });
  try {
    const clients = await Promise.all(Array.from({ length: 26 }, () => connect(server.origin)));
    let roomName = "";
    for (let index = 0; index < 25; index += 1) {
      const registered = nextEvent(clients[index], "user:joined");
      clients[index].emit("user:join", { name: `Person ${index}` });
      await registered;
      const joined = nextEvent<{ roomName: string }>(clients[index], "group-call:joined");
      clients[index].emit("group-call:join");
      const call = await joined;
      if (index === 0) roomName = call.roomName;
      else assert.equal(call.roomName, roomName);
    }

    const lastRegistered = nextEvent(clients[25], "user:joined");
    clients[25].emit("user:join", { name: "Person 25" });
    await lastRegistered;
    const limitError = nextEvent<string>(clients[25], "group-call:error");
    clients[25].emit("group-call:join");
    assert.match(await limitError, /full.*25 participants/);

    const slotOpened = nextEvent<{ count: number }>(clients[1], "group-call:participant-left");
    clients[0].disconnect();
    assert.equal((await slotOpened).count, 24);
    const twentySixthCall = nextEvent<{ roomName: string }>(clients[25], "group-call:joined");
    clients[25].emit("group-call:join");
    assert.equal((await twentySixthCall).roomName, roomName);
  } finally {
    await server.close();
  }
});

test("reports missing LiveKit configuration instead of silently joining", async () => {
  const server = await startServer();
  try {
    const client = await connect(server.origin);
    const registered = nextEvent(client, "user:joined");
    client.emit("user:join", { name: "Alice" });
    await registered;
    const error = nextEvent<string>(client, "group-call:error");
    client.emit("group-call:join");
    assert.match(await error, /aren't configured/);
  } finally {
    await server.close();
  }
});
