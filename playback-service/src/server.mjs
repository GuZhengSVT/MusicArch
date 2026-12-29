import { createServer } from "node:http";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { handlePlaybackRequest } from "./bilibili.mjs";

const host = "127.0.0.1";
const port = Number(process.env.PORT ?? 8787);
const env = {
  ALLOWED_ORIGIN: process.env.ALLOWED_ORIGIN || "http://localhost:4173",
  ALLOW_LOCALHOST: process.env.ALLOW_LOCALHOST,
};

function isExpectedClientAbort(error, aborted) {
  if (aborted) return true;
  const code = error?.code;
  const name = error?.name;
  return (
    code === "ERR_STREAM_PREMATURE_CLOSE" ||
    code === "ECONNRESET" ||
    code === "EPIPE" ||
    code === "ABORT_ERR" ||
    name === "AbortError"
  );
}

const server = createServer(async (req, res) => {
  if (!req.url?.startsWith("/")) {
    res.writeHead(400).end();
    return;
  }
  if (!["GET", "HEAD", "OPTIONS"].includes(req.method)) {
    res.writeHead(405, { Allow: "GET, HEAD, OPTIONS" }).end();
    return;
  }

  const abortController = new AbortController();
  const abortUpstream = () => {
    if (!res.writableEnded && !abortController.signal.aborted) {
      abortController.abort(new Error("Client disconnected"));
    }
  };
  req.on("aborted", abortUpstream);
  res.on("close", abortUpstream);

  try {
    const request = new Request(`http://${host}:${port}${req.url}`, {
      method: req.method,
      headers: req.headers,
      signal: abortController.signal,
    });
    const response = await handlePlaybackRequest(request, env);
    if (abortController.signal.aborted || res.destroyed) {
      await response.body?.cancel().catch(() => undefined);
      return;
    }
    res.writeHead(response.status, Object.fromEntries(response.headers));
    if (response.body && req.method !== "HEAD") {
      await pipeline(Readable.fromWeb(response.body), res, {
        signal: abortController.signal,
      });
    } else {
      await response.body?.cancel().catch(() => undefined);
      res.end();
    }
  } catch (error) {
    if (isExpectedClientAbort(error, abortController.signal.aborted) || res.destroyed) {
      if (!res.destroyed) res.destroy();
      return;
    }
    console.error("Playback request failed:", error);
    if (res.headersSent) {
      res.destroy();
    } else {
      res.writeHead(502, { "Cache-Control": "no-store", "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: false, error: "Playback service failed" }));
    }
  } finally {
    req.off("aborted", abortUpstream);
    res.off("close", abortUpstream);
  }
});

server.listen(port, host, () => {
  console.log(`MusicArch Playback listening on http://${host}:${server.address().port}`);
});
