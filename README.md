# Compresion de PDFs con Worker Threads (Node.js puro)

### 1. Creacion de hilos
Archivo: `server/main.js`
```js
const worker = new Worker(path.join(__dirname, "worker.js"), {
  workerData: {
    fileId: file.id,
    inputPath: file.inputPath,
    outputPath: file.outputPath,
    chunkSizeBytes: CHUNK_SIZE_BYTES,
    workerId,
  },
});
```

### 2. Ejecucion de hilos
Archivo: `server/main.js`
```js
worker.on("message", (msg) => {
  if (msg.event === "progress") {
    file.progress = msg.percent;
  }
  if (msg.event === "done") {
    file.status = "done";
    file.compressedBytes = msg.compressedBytes;
  }
});
```

Archivo: `server/worker.js`
```js
parentPort.postMessage({ event: "progress", fileId, percent });
parentPort.postMessage({ event: "done", fileId, ms });
```

### 3. Resultado observado
Archivo: `server/main.js`
```js
job.totalMs = end - start;
job.totalOriginalBytes = totalOriginal;
job.totalCompressedBytes = totalCompressed;
```

En la UI se muestran:
- Tiempo total.
- Tamano original vs comprimido.
- Tiempo por archivo y estado final.

## Notas
- Los archivos comprimidos quedan en `server/output/`.
- Limite simple de subida: 100 MB por solicitud.
