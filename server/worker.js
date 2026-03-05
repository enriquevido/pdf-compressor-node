const { parentPort, workerData, threadId } = require("node:worker_threads");
const { compressFileInChunks } = require("./compressor");

const fileId = workerData.fileId;
const inputPath = workerData.inputPath;
const outputPath = workerData.outputPath;
const chunkSizeBytes = workerData.chunkSizeBytes;
const workerId = workerData.workerId;

let lastPercent = -1;

parentPort.postMessage({
  event: "started",
  fileId,
  workerId,
  threadId,
});

try {
  const result = compressFileInChunks({
    inputPath,
    outputPath,
    chunkSizeBytes,
    onProgress: ({ processedBytes, totalBytes }) => {
      const percent = totalBytes === 0 ? 100 : Math.floor((processedBytes / totalBytes) * 100);
      if (percent !== lastPercent) {
        lastPercent = percent;
        parentPort.postMessage({
          event: "progress",
          fileId,
          workerId,
          threadId,
          processedBytes,
          totalBytes,
          percent,
        });
      }
    },
  });

  parentPort.postMessage({
    event: "done",
    fileId,
    workerId,
    threadId,
    originalBytes: result.originalBytes,
    compressedBytes: result.compressedBytes,
    ms: result.ms,
  });
} catch (err) {
  parentPort.postMessage({
    event: "error",
    fileId,
    workerId,
    threadId,
    message: err.message || "Worker error",
  });
}
