import logger from "../utils/logger.js";

const clients = new Map();
let clientSeq = 0;

/**
 * Registers an authenticated SSE client (Faculty, Admin, or Student) for real-time updates.
 */
export function registerSseClient(req, res, user) {
  const clientId = `sse-${++clientSeq}-${Date.now()}`;

  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "no-cache, no-transform");
  res.setHeader("Connection", "keep-alive");
  res.setHeader("X-Accel-Buffering", "no");
  if (typeof res.flushHeaders === "function") {
    res.flushHeaders();
  }

  res.write(`event: connected\ndata: ${JSON.stringify({ clientId, ts: Date.now() })}\n\n`);

  const heartbeat = setInterval(() => {
    try {
      res.write(`: heartbeat ${Date.now()}\n\n`);
    } catch {
      cleanup();
    }
  }, 25000);

  const clientInfo = {
    id: clientId,
    res,
    userId: user?._id?.toString?.() || "",
    role: String(user?.role || "").toLowerCase(),
    heartbeat,
  };
  clients.set(clientId, clientInfo);

  const cleanup = () => {
    clearInterval(heartbeat);
    clients.delete(clientId);
  };

  req.on("close", cleanup);
  req.on("error", cleanup);
  return clientId;
}

/**
 * Broadcasts a submission/evaluation lifecycle update to connected Faculty/Admin
 * clients and the owning Student client.
 */
export function emitSubmissionUpdate(payload = {}) {
  if (clients.size === 0) return;

  const data = JSON.stringify({
    ...payload,
    timestamp: payload.timestamp || new Date().toISOString(),
  });

  const targetStudentId = payload.studentId ? String(payload.studentId) : null;

  for (const [clientId, client] of clients.entries()) {
    try {
      if (
        client.role === "faculty" ||
        client.role === "admin" ||
        (client.role === "student" && targetStudentId && client.userId === targetStudentId)
      ) {
        client.res.write(`event: submission_update\ndata: ${data}\n\n`);
      }
    } catch (err) {
      logger.debug(`[SSE] Failed writing to client ${clientId}: ${err.message}`);
      clearInterval(client.heartbeat);
      clients.delete(clientId);
    }
  }
}

export function getConnectedSseClientCount() {
  return clients.size;
}

export default {
  registerSseClient,
  emitSubmissionUpdate,
  getConnectedSseClientCount,
};
