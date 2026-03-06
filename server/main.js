const http = require("node:http");
const path = require("node:path");
const fs = require("node:fs");
const os = require("node:os");
const crypto = require("node:crypto");
const { Worker } = require("node:worker_threads");
const { URL } = require("node:url");

const PORT = process.env.PORT ? Number(process.env.PORT) : 4000;
const PUBLIC_DIR = path.join(__dirname, "..", "public");
const UPLOAD_DIR = path.join(__dirname, "uploads");
const OUTPUT_DIR = path.join(__dirname, "output");
const MAX_UPLOAD_BYTES = 100 * 1024 * 1024;
const CHUNK_SIZE_BYTES = 512 * 1024;

fs.mkdirSync(UPLOAD_DIR, { recursive: true });
fs.mkdirSync(OUTPUT_DIR, { recursive: true });

const jobs = new Map();

function makeId() {
  return crypto.randomBytes(8).toString("hex");
}

function sendJson(res, statusCode, body) {
  const payload = JSON.stringify(body);
  res.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(payload),
  });
  res.end(payload);
}

function sendText(res, statusCode, text) {
  res.writeHead(statusCode, { "Content-Type": "text/plain; charset=utf-8" });
  res.end(text);
}

function readBody(req, limitBytes) {
  return new Promise((resolve, reject) => {
    let total = 0;
    const chunks = [];
    req.on("data", (chunk) => {
      total += chunk.length;
      if (total > limitBytes) {
        reject(new Error("Payload too large"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

function parseMultipart(bodyBuffer, boundary) {
  const bodyText = bodyBuffer.toString("latin1");
  const boundaryText = `--${boundary}`;
  const rawParts = bodyText.split(boundaryText).slice(1, -1);
  const files = [];

  for (const rawPart of rawParts) {
    const part = rawPart.trimStart();
    if (!part) continue;

    const splitIndex = part.indexOf("\r\n\r\n");
    if (splitIndex === -1) continue;

    const headerText = part.slice(0, splitIndex);
    let contentText = part.slice(splitIndex + 4);

    if (contentText.endsWith("\r\n")) {
      contentText = contentText.slice(0, -2);
    }

    const headers = headerText.split("\r\n");
    let filename = "";
    let contentType = "";

    for (const line of headers) {
      const lower = line.toLowerCase();
      if (lower.startsWith("content-disposition:")) {
        const match = /filename="([^"]*)"/.exec(line);
        if (match) filename = match[1];
      }
      if (lower.startsWith("content-type:")) {
        contentType = line.split(":").slice(1).join(":").trim();
      }
    }

    if (!filename) continue;

    files.push({
      filename,
      contentType,
      data: Buffer.from(contentText, "latin1"),
    });
  }

  return files;
}

function safeFilename(name) {
  const base = path.basename(name);
  return base.replace(/[^a-zA-Z0-9._-]/g, "_");
}

function addLog(job, message) {
  const entry = { at: new Date().toISOString(), message };
  job.logs.push(entry);
  if (job.logs.length > 200) job.logs.shift();
}

function createJob(files) {
  const jobId = makeId();
  const jobFiles = files.map((file) => {
    const fileId = makeId();
    const safeName = safeFilename(file.filename);
    const inputPath = path.join(UPLOAD_DIR, `${fileId}_${safeName}`);
    const outputPath = path.join(OUTPUT_DIR, `${fileId}_${safeName}.gz`);

    fs.writeFileSync(inputPath, file.data);

    return {
      id: fileId,
      name: safeName,
      inputPath,
      outputPath,
      status: "pending",
      progress: 0,
      originalBytes: file.data.length,
      compressedBytes: null,
      ms: null,
      workerId: null,
      threadId: null,
      error: null,
    };
  });

  const job = {
    id: jobId,
    createdAt: new Date().toISOString(),
    mode: null,
    state: "uploaded",
    startTime: null,
    endTime: null,
    totalMs: null,
    totalOriginalBytes: null,
    totalCompressedBytes: null,
    hasErrors: false,
    files: jobFiles,
    logs: [],
  };

  jobs.set(jobId, job);
  return job;
}

function summarizeJob(job) {
  return {
    id: job.id,
    createdAt: job.createdAt,
    mode: job.mode,
    state: job.state,
    startTime: job.startTime,
    endTime: job.endTime,
    totalMs: job.totalMs,
    totalOriginalBytes: job.totalOriginalBytes,
    totalCompressedBytes: job.totalCompressedBytes,
    hasErrors: job.hasErrors,
    files: job.files.map((file) => ({
      id: file.id,
      name: file.name,
      status: file.status,
      progress: file.progress,
      originalBytes: file.originalBytes,
      compressedBytes: file.compressedBytes,
      ms: file.ms,
      workerId: file.workerId,
      threadId: file.threadId,
      error: file.error,
    })),
    logs: job.logs,
  };
}

function runWorker(job, file, workerId) {
  return new Promise((resolve, reject) => {
    file.status = "running";
    file.progress = 0;
    file.workerId = workerId;

  const worker = new Worker(path.join(__dirname, "worker.js"), {
      workerData: {
        fileId: file.id,
        inputPath: file.inputPath,
        outputPath: file.outputPath,
        chunkSizeBytes: CHUNK_SIZE_BYTES,
        workerId,
      },
    });

    addLog(
      job,
      `Worker ${workerId} creado para ${file.name} (bytes=${file.originalBytes})`
    );
    addLog(job, `Worker ${workerId} inicio ${file.name}`);
    console.log(`[Main] Worker ${workerId} creado para ${file.name}`);

    worker.on("message", (msg) => {
      if (msg.event === "progress") {
        file.progress = msg.percent;
        file.threadId = msg.threadId;
      }

      if (msg.event === "done") {
        file.progress = 100;
        file.status = "done";
        file.threadId = msg.threadId;
        file.compressedBytes = msg.compressedBytes;
        file.ms = msg.ms;

        addLog(
          job,
          `Worker ${workerId} termino ${file.name} en ${msg.ms} ms (bytes=${file.originalBytes}, compressed=${file.compressedBytes})`
        );
        console.log(
          `[Main] Worker ${workerId} (threadId=${msg.threadId}) termino ${file.name} -> ${msg.ms} ms`
        );
      }

      if (msg.event === "error") {
        file.status = "error";
        file.error = msg.message || "Worker error";
        job.hasErrors = true;
        addLog(job, `Worker ${workerId} error en ${file.name}: ${file.error}`);
      }
    });

    worker.on("error", (err) => {
      file.status = "error";
      file.error = err.message;
      job.hasErrors = true;
      addLog(job, `Worker ${workerId} error en ${file.name}: ${file.error}`);
      reject(err);
    });

    worker.on("exit", (code) => {
      if (code !== 0) {
        const err = new Error(`Worker ${workerId} termino con codigo ${code}`);
        file.status = "error";
        file.error = err.message;
        job.hasErrors = true;
        addLog(job, `Worker ${workerId} error en ${file.name}: ${file.error}`);
        reject(err);
        return;
      }
      resolve();
    });
  });
}

function startJob(job, mode) {
  if (job.state === "running") return;

  job.mode = mode;
  job.state = "running";
  job.startTime = new Date().toISOString();
  job.endTime = null;
  job.totalMs = null;
  job.totalOriginalBytes = null;
  job.totalCompressedBytes = null;
  job.hasErrors = false;

  const concurrency = Math.max(1, os.cpus().length - 1);
  const queue = job.files.slice();
  let active = 0;
  let workerCounter = 0;

  addLog(job, `Inicio de trabajo con modo=${mode} y concurrencia=${concurrency}`);
  console.log(`[Main] Job ${job.id} iniciado modo=${mode} concurrencia=${concurrency}`);

  return new Promise((resolve) => {
    const next = () => {
      if (queue.length === 0 && active === 0) {
        job.state = job.hasErrors ? "done_with_errors" : "done";
        job.endTime = new Date().toISOString();
        const start = new Date(job.startTime).getTime();
        const end = new Date(job.endTime).getTime();
        job.totalMs = end - start;

        let totalOriginal = 0;
        let totalCompressed = 0;
        for (const file of job.files) {
          if (typeof file.originalBytes === "number") totalOriginal += file.originalBytes;
          if (typeof file.compressedBytes === "number") totalCompressed += file.compressedBytes;
        }
        job.totalOriginalBytes = totalOriginal;
        job.totalCompressedBytes = totalCompressed;

        addLog(job, `Trabajo finalizado. totalMs=${job.totalMs}`);
        console.log(`[Main] Job ${job.id} finalizado. totalMs=${job.totalMs}`);
        resolve();
        return;
      }

      while (active < concurrency && queue.length > 0) {
        const file = queue.shift();
        workerCounter += 1;
        active += 1;

        runWorker(job, file, workerCounter)
          .catch(() => {
            job.hasErrors = true;
          })
          .finally(() => {
            active -= 1;
            next();
          });
      }
    };

    next();
  });
}

function handleUpload(req, res) {
  const contentType = req.headers["content-type"] || "";
  const match = /boundary=(.+)$/.exec(contentType);
  if (!match) {
    sendJson(res, 400, { error: "Missing multipart boundary" });
    return;
  }

  readBody(req, MAX_UPLOAD_BYTES)
    .then((bodyBuffer) => {
      const files = parseMultipart(bodyBuffer, match[1]);
      if (files.length === 0) {
        sendJson(res, 400, { error: "No files found" });
        return;
      }

      const job = createJob(files);
      sendJson(res, 200, {
        jobId: job.id,
        files: job.files.map((f) => ({ id: f.id, name: f.name, size: f.originalBytes })),
      });
    })
    .catch((err) => {
      sendJson(res, 400, { error: err.message });
    });
}

function handleStart(req, res) {
  readBody(req, MAX_UPLOAD_BYTES)
    .then((bodyBuffer) => {
      let payload;
      try {
        payload = JSON.parse(bodyBuffer.toString("utf8") || "{}");
      } catch (err) {
        sendJson(res, 400, { error: "Invalid JSON" });
        return;
      }

      const jobId = payload.jobId;
      const mode = "parallel";
      const job = jobs.get(jobId);
      if (!job) {
        sendJson(res, 404, { error: "Job not found" });
        return;
      }

      if (job.state === "running") {
        sendJson(res, 409, { error: "Job already running" });
        return;
      }

      startJob(job, mode);
      sendJson(res, 200, { ok: true, jobId: job.id, mode, totalFiles: job.files.length });
    })
    .catch((err) => {
      sendJson(res, 400, { error: err.message });
    });
}

function handleStatus(req, res, urlObj) {
  const jobId = urlObj.searchParams.get("jobId");
  if (!jobId) {
    sendJson(res, 400, { error: "Missing jobId" });
    return;
  }

  const job = jobs.get(jobId);
  if (!job) {
    sendJson(res, 404, { error: "Job not found" });
    return;
  }

  sendJson(res, 200, summarizeJob(job));
}

function serveStatic(req, res, urlObj) {
  const pathname = urlObj.pathname === "/" ? "/index.html" : urlObj.pathname;
  const safePath = pathname.replace(/^\/+/, "");
  if (safePath.includes("..")) {
    sendText(res, 403, "Forbidden");
    return;
  }

  const filePath = path.join(PUBLIC_DIR, safePath);

  fs.readFile(filePath, (err, data) => {
    if (err) {
      sendText(res, 404, "Not found");
      return;
    }

    const ext = path.extname(filePath).toLowerCase();
    const contentType = {
      ".html": "text/html; charset=utf-8",
      ".css": "text/css; charset=utf-8",
      ".js": "application/javascript; charset=utf-8",
    }[ext] || "application/octet-stream";

    res.writeHead(200, { "Content-Type": contentType });
    res.end(data);
  });
}

const server = http.createServer((req, res) => {
  const urlObj = new URL(req.url, `http://${req.headers.host}`);

  if (req.method === "POST" && urlObj.pathname === "/api/upload") {
    handleUpload(req, res);
    return;
  }

  if (req.method === "POST" && urlObj.pathname === "/api/start") {
    handleStart(req, res);
    return;
  }

  if (req.method === "GET" && urlObj.pathname === "/api/status") {
    handleStatus(req, res, urlObj);
    return;
  }

  if (req.method === "GET") {
    serveStatic(req, res, urlObj);
    return;
  }

  sendText(res, 405, "Method not allowed");
});

server.listen(PORT, () => {
  console.log(`[Main] Server escuchando en http://localhost:${PORT}`);
});
