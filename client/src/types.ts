export interface GroupCallCredentials {
  roomName: string;
  serverUrl: string;
  token: string;
  screenSharePolicy: "approval" | "replace";
}
