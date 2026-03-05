const fileInput = document.getElementById("fileInput");
const startBtn = document.getElementById("startBtn");
const statusMessage = document.getElementById("statusMessage");

const jobIdEl = document.getElementById("jobId");
const jobStateEl = document.getElementById("jobState");
const jobModeEl = document.getElementById("jobMode");
const jobTimeEl = document.getElementById("jobTime");
const jobSizeEl = document.getElementById("jobSize");
const jobCompressedEl = document.getElementById("jobCompressed");
const filesList = document.getElementById("filesList");
const logArea = document.getElementById("logArea");

let currentJobId = null;
let pollTimer = null;

function setStatus(text, isError) {
  statusMessage.textContent = text;
  statusMessage.classList.toggle("error", Boolean(isError));
}

function formatBytes(bytes) {
  if (bytes === null || bytes === undefined) return "-";
  if (bytes === 0) return "0 B";
  const units = ["B", "KB", "MB", "GB"]; 
  let value = bytes;
  let i = 0;
  while (value >= 1024 && i < units.length - 1) {
    value /= 1024;
    i += 1;
  }
  return `${value.toFixed(2)} ${units[i]}`;
}

function renderStatus(data) {
  jobIdEl.textContent = data.id || "-";
  jobStateEl.textContent = data.state || "-";
  jobModeEl.textContent = data.mode || "-";
  jobTimeEl.textContent = data.totalMs ? `${data.totalMs} ms` : "-";
  jobSizeEl.textContent = formatBytes(data.totalOriginalBytes);
  jobCompressedEl.textContent = formatBytes(data.totalCompressedBytes);

  filesList.innerHTML = "";
  data.files.forEach((file) => {
    const item = document.createElement("div");
    item.className = "file";

    const header = document.createElement("div");
    header.className = "file-header";
    header.innerHTML = `
      <div class="file-name">${file.name}</div>
      <div class="file-meta">Estado: ${file.status}</div>
    `;

    const progress = document.createElement("div");
    progress.className = "progress";
    const bar = document.createElement("div");
    bar.className = "bar";
    bar.style.width = `${file.progress || 0}%`;
    progress.appendChild(bar);

    const details = document.createElement("div");
    details.className = "file-details";
    const workerInfo = file.workerId ? `Worker #${file.workerId}` : "-";
    const threadInfo = file.threadId ? `threadId=${file.threadId}` : "-";
    const msInfo = file.ms ? `${file.ms} ms` : "-";
    const sizeInfo = `${formatBytes(file.originalBytes)} -> ${formatBytes(file.compressedBytes)}`;
    details.textContent = `${workerInfo} | ${threadInfo} | ${sizeInfo} | ${msInfo}`;

    const error = document.createElement("div");
    error.className = "file-error";
    error.textContent = file.error ? `Error: ${file.error}` : "";

    item.appendChild(header);
    item.appendChild(progress);
    item.appendChild(details);
    item.appendChild(error);

    filesList.appendChild(item);
  });

  logArea.textContent = data.logs.map((entry) => `[${entry.at}] ${entry.message}`).join("\n");
}

async function uploadFiles(files) {
  const formData = new FormData();
  Array.from(files).forEach((file) => formData.append("files", file));

  const response = await fetch("/api/upload", {
    method: "POST",
    body: formData,
  });

  if (!response.ok) {
    const error = await response.json().catch(() => ({ error: "Upload error" }));
    throw new Error(error.error || "Upload error");
  }

  return response.json();
}

async function startJob(jobId) {
  const response = await fetch("/api/start", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ jobId }),
  });

  if (!response.ok) {
    const error = await response.json().catch(() => ({ error: "Start error" }));
    throw new Error(error.error || "Start error");
  }

  return response.json();
}

async function fetchStatus(jobId) {
  const response = await fetch(`/api/status?jobId=${encodeURIComponent(jobId)}`);
  if (!response.ok) {
    const error = await response.json().catch(() => ({ error: "Status error" }));
    throw new Error(error.error || "Status error");
  }
  return response.json();
}

function stopPolling() {
  if (pollTimer) clearInterval(pollTimer);
  pollTimer = null;
}

function startPolling(jobId) {
  stopPolling();
  pollTimer = setInterval(async () => {
    try {
      const status = await fetchStatus(jobId);
      renderStatus(status);
      if (status.state === "done" || status.state === "done_with_errors") {
        stopPolling();
        setStatus("Proceso finalizado.");
      }
    } catch (err) {
      stopPolling();
      setStatus(err.message, true);
    }
  }, 600);
}

startBtn.addEventListener("click", async () => {
  if (!fileInput.files || fileInput.files.length === 0) {
    setStatus("Selecciona al menos un PDF.", true);
    return;
  }

  startBtn.disabled = true;
  setStatus("Subiendo archivos...");

  try {
    const uploadResult = await uploadFiles(fileInput.files);
    currentJobId = uploadResult.jobId;
    setStatus("Iniciando procesamiento...");
    await startJob(currentJobId);

    setStatus("Procesando...");
    startPolling(currentJobId);
  } catch (err) {
    setStatus(err.message, true);
  } finally {
    startBtn.disabled = false;
  }
});
