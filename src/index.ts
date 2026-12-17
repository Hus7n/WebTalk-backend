import { WebSocketServer, WebSocket } from "ws";
import express from "express";
import { createServer } from "http";

interface User {
  socket: WebSocket;
  room: string;
  id: string;
  displayName: string;
  isTyping: boolean;
}

const app = express();

app.get("/", (_req, res) => {
  res.status(200).send("WebTalk WebSocket server is running (chat + audio)");
});

const server = createServer(app);
const wss = new WebSocketServer({ server });

let allSockets: User[] = [];

function getRoomUsers(roomId: string) {
  return allSockets
    .filter((u) => u.room === roomId)
    .map((u) => ({ userId: u.id, displayName: u.displayName }));
}

function getTypingUsers(roomId: string) {
  return allSockets
    .filter((u) => u.room === roomId && u.isTyping)
    .map((u) => ({ userId: u.id, displayName: u.displayName }));
}

/** Broadcast current user count + participant list to all users in a room */
function broadcastUserCount(roomId: string) {
  const users = getRoomUsers(roomId);
  allSockets
    .filter((u) => u.room === roomId)
    .forEach((u) => {
      u.socket.send(
        JSON.stringify({
          type: "userCount",
          payload: { count: users.length, users },
        })
      );
    });
}

/** Broadcast typing state to all users in a room */
function broadcastTypingState(roomId: string) {
  const typingUsers = getTypingUsers(roomId);
  allSockets
    .filter((u) => u.room === roomId)
    .forEach((u) => {
      u.socket.send(
        JSON.stringify({
          type: "typing:state",
          payload: { typingUsers },
        })
      );
    });
}

function safeName(raw: unknown): string {
  return typeof raw === "string" && raw.trim() ? raw.trim().slice(0, 32) : "Guest";
}

/** Heartbeat for keeping connections alive */
function heartbeat(this: WebSocket) {
  // @ts-ignore
  this.isAlive = true;
}

wss.on("connection", (socket) => {
  // @ts-ignore
  socket.isAlive = true;
  socket.on("pong", heartbeat);

  socket.on("message", (message) => {
    let parsedMessage: any;
    try {
      parsedMessage = JSON.parse(message.toString());
    } catch {
      return;
    }

    // User joins a room
    if (parsedMessage.type === "join") {
      const roomId = parsedMessage.payload?.roomId;
      if (typeof roomId !== "string" || !roomId.trim()) return;

      // If this socket was already in a room, remove old entry first
      const existing = allSockets.find((u) => u.socket === socket);
      if (existing) {
        const oldRoom = existing.room;
        allSockets = allSockets.filter((u) => u.socket !== socket);
        broadcastUserCount(oldRoom);
        broadcastTypingState(oldRoom);
      }

      const userId = Math.random().toString(36).substring(2, 10);
      const displayName = safeName(parsedMessage.payload?.displayName);

      allSockets.push({
        socket,
        room: roomId,
        id: userId,
        displayName,
        isTyping: false,
      });

      socket.send(
        JSON.stringify({
          type: "id",
          payload: { senderId: userId },
        })
      );

      broadcastUserCount(roomId);
      return;
    }

    // Display-name rename broadcast
    if (parsedMessage.type === "user:rename") {
      const sender = allSockets.find((u) => u.socket === socket);
      if (!sender) return;

      sender.displayName = safeName(parsedMessage.payload?.displayName);
      broadcastUserCount(sender.room);
      broadcastTypingState(sender.room);
      return;
    }

    // Typing indicator update
    if (parsedMessage.type === "typing:update") {
      const sender = allSockets.find((u) => u.socket === socket);
      if (!sender) return;

      sender.isTyping = Boolean(parsedMessage.payload?.isTyping);
      broadcastTypingState(sender.room);
      return;
    }

    // Chat messaging inside a room
    if (parsedMessage.type === "chat") {
      const sender = allSockets.find((u) => u.socket === socket);
      if (!sender) return;

      const text = parsedMessage.payload?.message;
      if (typeof text !== "string") return;

      allSockets
        .filter((u) => u.room === sender.room)
        .forEach((u) => {
          u.socket.send(
            JSON.stringify({
              type: "chat",
              payload: {
                senderId: sender.id,
                senderName: sender.displayName,
                message: text,
              },
            })
          );
        });
      return;
    }

    // Audio messaging inside a room
    if (parsedMessage.type === "audio-message") {
      const sender = allSockets.find((u) => u.socket === socket);
      if (!sender) return;

      const audio = parsedMessage.payload?.audio;
      if (typeof audio !== "string") return;

      allSockets
        .filter((u) => u.room === sender.room)
        .forEach((u) => {
          u.socket.send(
            JSON.stringify({
              type: "audio-message",
              payload: {
                senderId: sender.id,
                senderName: sender.displayName,
                audio, // base64 data URL (or legacy blob string)
                audioDuration: parsedMessage.payload?.audioDuration,
                waveform: parsedMessage.payload?.waveform,
              },
            })
          );
        });
      return;
    }
  });

  socket.on("close", () => {
    const user = allSockets.find((u) => u.socket === socket);
    if (user) {
      const roomId = user.room;
      allSockets = allSockets.filter((u) => u.socket !== socket);

      broadcastUserCount(roomId);
      broadcastTypingState(roomId);
    }
  });
});

/** Ping/pong for dead connections */
const interval = setInterval(() => {
  wss.clients.forEach((ws: any) => {
    if (ws.isAlive === false) return ws.terminate();
    ws.isAlive = false;
    ws.ping();
  });
}, 30000);

wss.on("close", () => clearInterval(interval));

const PORT = process.env.PORT || 8080;
server.listen(PORT, () => {
  console.log(`Chat + Audio WS server running on ${PORT}`);
});
