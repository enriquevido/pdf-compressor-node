const fs = require("node:fs");
const path = require("node:path");
const zlib = require("node:zlib");

function compressFileInChunks(options) {
  const inputPath = options.inputPath;
  const outputPath = options.outputPath;
  const chunkSizeBytes = options.chunkSizeBytes || 512 * 1024;
  const onProgress = options.onProgress;

  const data = fs.readFileSync(inputPath);
  const totalBytes = data.length;
  let processedBytes = 0;

  fs.mkdirSync(path.dirname(outputPath), { recursive: true });
  fs.writeFileSync(outputPath, Buffer.alloc(0));

  const start = Date.now();

  for (let offset = 0; offset < totalBytes; offset += chunkSizeBytes) {
    const end = Math.min(offset + chunkSizeBytes, totalBytes);
    const chunk = data.subarray(offset, end);

    const gzChunk = zlib.gzipSync(chunk, { level: 9 });
    fs.appendFileSync(outputPath, gzChunk);

    processedBytes += chunk.length;
    if (onProgress) {
      onProgress({ processedBytes, totalBytes });
    }
  }

  const ms = Date.now() - start;
  const compressedBytes = fs.statSync(outputPath).size;

  return {
    originalBytes: totalBytes,
    compressedBytes,
    ms,
  };
}

module.exports = {
  compressFileInChunks,
};
