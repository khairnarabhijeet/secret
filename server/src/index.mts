import "dotenv/config";
import { createFriendConnectServer } from "./server.mjs";

const port = Number(process.env.PORT ?? 3001);
const { httpServer } = createFriendConnectServer({
  clientOrigin: process.env.CLIENT_ORIGIN,
});

httpServer.listen(port, () => {
  console.log(`FriendConnect server listening on port ${port}`);
});
