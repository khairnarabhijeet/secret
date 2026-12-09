import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { io, type Socket } from "socket.io-client";
import type { GroupCallCredentials } from "./types";

interface CallContextValue {
  name: string | null;
  call: GroupCallCredentials | null;
  socket: Socket | null;
  connected: boolean;
  error: string | null;
  join: (name: string) => boolean;
  retry: () => void;
  releaseCall: () => void;
  leave: () => void;
}

const CallContext = createContext<CallContextValue | null>(null);

export function CallProvider({ children }: { children: ReactNode }) {
  const [name, setName] = useState(() => sessionStorage.getItem("friendconnect-name"));
  const [call, setCall] = useState<GroupCallCredentials | null>(null);
  const [socket, setSocket] = useState<Socket | null>(null);
  const [connected, setConnected] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!name) return;
    const socketUrl = import.meta.env.PROD
      ? "https://secret-m0gd.onrender.com"
      : import.meta.env.VITE_SOCKET_URL || undefined;
    const client = io(socketUrl, { autoConnect: false });
    setSocket(client);

    client.on("connect", () => {
      setConnected(true);
      setCall(null);
      setError(null);
      client.emit("user:join", { name });
    });
    client.on("disconnect", () => {
      setConnected(false);
      setCall(null);
    });
    client.on("connect_error", () => {
      setConnected(false);
      setError("Can't connect right now. Check your connection and try again.");
    });
    client.on("user:joined", () => client.emit("group-call:join"));
    client.on("user:error", setError);
    client.on("group-call:error", (message: string) => {
      setCall(null);
      setError(message);
    });
    client.on("group-call:joined", (credentials: GroupCallCredentials) => {
      setCall(credentials);
      setError(null);
    });
    client.connect();

    return () => {
      client.removeAllListeners();
      client.disconnect();
    };
  }, [name]);

  const join = useCallback((nextName: string) => {
    const normalized = nextName.trim();
    if (!normalized || normalized.length > 32) {
      setError("Enter a name between 1 and 32 characters.");
      return false;
    }
    sessionStorage.setItem("friendconnect-name", normalized);
    setCall(null);
    setName(normalized);
    setError(null);
    return true;
  }, []);

  const retry = useCallback(() => {
    if (!socket?.connected) {
      setError("Reconnecting to the server. Please try again when connected.");
      return;
    }
    setError(null);
    socket.emit("group-call:join");
  }, [socket]);

  const releaseCall = useCallback(() => {
    socket?.emit("group-call:leave");
  }, [socket]);

  const leave = useCallback(() => {
    socket?.emit("group-call:leave");
    sessionStorage.removeItem("friendconnect-name");
    setCall(null);
    setConnected(false);
    setError(null);
    setSocket(null);
    setName(null);
  }, [socket]);

  const value = useMemo(
    () => ({ name, call, socket, connected, error, join, retry, releaseCall, leave }),
    [name, call, socket, connected, error, join, retry, releaseCall, leave],
  );

  return <CallContext.Provider value={value}>{children}</CallContext.Provider>;
}

export function useCall() {
  const context = useContext(CallContext);
  if (!context) throw new Error("useCall must be used within CallProvider.");
  return context;
}
