import { AutoTokenizer } from "@huggingface/transformers";
import { readFile, writeFile, mkdir, rename, unlink } from "node:fs/promises";
import { join, dirname } from "node:path";
import { existsSync, createWriteStream } from "node:fs";
import { homedir } from "node:os";
import { Readable } from "node:stream";
import { pipeline as streamPipeline } from "node:stream/promises";
import { Worker } from "node:worker_threads";
import { MODEL_CONFIG_FILES, poolAndNormalizeMany, resolveEmbedSettings, type EmbedSettings } from "./pooling.js";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { sweepTmp } from "./model-cache.js";

// MiniLM-L6-v2 is the default: ~3 min to index 2,853 chunks on CPU vs ~16 min for nomic.
// nomic-embed-text-v1.5 gives higher quality embeddings but is much slower on CPU.
export const DEFAULT_MODEL = "sentence-transformers/all-MiniLM-L6-v2";
export const CACHE_DIR = join(homedir(), ".semantic-sidekick", "models");
// Default to 1 worker (serial). Worker threads only help on memory-rich machines
// (each worker loads its own ONNX session). On typical dev machines
// with <4 GB free RAM, parallel workers cause swap thrashing and are slower.
// Enable with --workers N when you have sufficient RAM.
const DEFAULT_WORKERS = 1;
// batch=16 is optimal for MiniLM on CPU (short sequences, low padding waste).
// For larger models (nomic 768d), batch=1 is faster due to padding overhead.
const DEFAULT_BATCH_SIZE = 16;
// Quantized ONNX: faster on CPU but not all models have a quantized variant.
// MiniLM fp32 is already fast enough; nomic benefits from quantized.
// Falls back to fp32 automatically if quantized file is not available.
const DEFAULT_QUANTIZED = false;

// Full-precision ONNX model subpaths
const ONNX_MODEL_PATHS: Record<string, string> = {
  "nomic-ai/nomic-embed-text-v1.5": "onnx/model.onnx",
  "sentence-transformers/all-MiniLM-L6-v2": "onnx/model.onnx",
};

// Quantized (int8) ONNX model subpaths — faster on CPU, ~same quality
const ONNX_QUANTIZED_MODEL_PATHS: Record<string, string> = {
  "nomic-ai/nomic-embed-text-v1.5": "onnx/model_quantized.onnx",
  "sentence-transformers/all-MiniLM-L6-v2": "onnx/model_quantized.onnx",
};

// Opt-in int8 files (MiniLM only). quint8_avx2 runs on any x64 with AVX2; the default model stays fp32.
const ONNX_INT8_PATHS: Record<string, Record<string, string>> = {
  "sentence-transformers/all-MiniLM-L6-v2": { x64: "onnx/model_quint8_avx2.onnx", arm64: "onnx/model_qint8_arm64.onnx" },
};

export interface OrtSession {
  run(feeds: Record<string, unknown>): Promise<Record<string, { data: Float32Array; dims: number[] }>>;
  inputNames: string[];
  outputNames: string[];
}

export interface OrtModule {
  InferenceSession: {
    create(path: string, options?: Record<string, unknown>): Promise<OrtSession>;
  };
  Tensor: new (type: string, data: ArrayLike<number | bigint>, dims: number[]) => unknown;
}

type RuntimeLabel = "native" | "wasm";

export async function resolveOnnxRuntime(): Promise<{ ort: OrtModule; label: RuntimeLabel }> {
  try {
    let ort: unknown = await import("onnxruntime-node");
    // Under the shared daemon (plugin install, node_modules symlinked to the plugin data dir) the ESM namespace of this CJS package can come
    // back from a half-evaluated copy with no InferenceSession (found by hand with Claude Code, 1.36.0 Phase 13); the CJS copy is whole.
    if (!(ort as Partial<OrtModule>).InferenceSession) ort = createRequire(import.meta.url)("onnxruntime-node");
    return { ort: ort as OrtModule, label: "native" };
  } catch {
    const ort = await import("onnxruntime-web");
    return { ort: ort as unknown as OrtModule, label: "wasm" };
  }
}

// Download to a process-unique temp file, then atomically rename onto the
// final path. Two concurrent downloaders won't corrupt each other's partial
// writes — the worst case is one wasted download (rename is last-writer-wins
// but each rename installs a complete, valid file). Without this, multiple
// processes calling Embedder.init() against the same cache (e.g. parallel
// vitest workers, or multiple semantic-sidekick servers on a fresh install) race
// on a single shared writeStream and produce a corrupt ONNX file that fails
// Protobuf parsing on load.
export async function downloadFile(url: string, destPath: string): Promise<void> {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`Download failed (${response.status}): ${url}`);
  if (!response.body) throw new Error(`No response body: ${url}`);
  const tempPath = `${destPath}.${process.pid}.${Date.now()}.tmp`;
  try {
    const fileStream = createWriteStream(tempPath);
    await streamPipeline(Readable.fromWeb(response.body as never), fileStream);
    await rename(tempPath, destPath);
  } catch (err) {
    try { await unlink(tempPath); } catch { /* temp may not exist */ }
    throw err;
  }
}

/**
 * Fetch the sentence-transformers pooling/prompt configs next to the model. A 404 is cached as `{}` (the model
 * declares none: mean, no prompt); a network failure leaves the file absent so the next start retries, and an
 * offline start uses whatever is cached.
 */
async function fetchModelConfigs(model: string, modelDir: string): Promise<void> {
  for (const rel of MODEL_CONFIG_FILES) {
    const dest = join(modelDir, rel);
    if (existsSync(dest)) continue;
    try {
      const res = await fetch(`https://huggingface.co/${model}/resolve/main/${rel}`, { signal: AbortSignal.timeout(10_000) });
      if (!res.ok && res.status !== 404) continue;
      await mkdir(dirname(dest), { recursive: true });
      const tmp = `${dest}.${process.pid}.${Date.now()}.tmp`;
      await writeFile(tmp, res.ok ? await res.text() : "{}");
      await rename(tmp, dest);
    } catch {
      /* offline: mean pooling, no prompt, until the files can be fetched */
    }
  }
}

export class Embedder {
  private model: string;
  private session: OrtSession | null = null;
  private tokenizer: Awaited<ReturnType<typeof AutoTokenizer.from_pretrained>> | null = null;
  private ort: OrtModule | null = null;
  private dimensions = 0;
  private runtimeLabel: RuntimeLabel = "wasm";
  private initialized = false;
  private numWorkers: number;
  private batchSize: number;
  private quantized: boolean;
  private modelPath = "";
  private overrides: Partial<EmbedSettings>;
  private settings: EmbedSettings;

  constructor(
    model: string = DEFAULT_MODEL,
    numWorkers: number = DEFAULT_WORKERS,
    batchSize: number = DEFAULT_BATCH_SIZE,
    quantized: boolean = DEFAULT_QUANTIZED,
    overrides: Partial<EmbedSettings> = {}
  ) {
    this.overrides = overrides;
    this.settings = { pooling: overrides.pooling ?? "mean", queryPrompt: overrides.queryPrompt ?? "", int8: overrides.int8 === true };
    this.model = model;
    this.numWorkers = numWorkers;
    this.batchSize = batchSize;
    this.quantized = quantized;
    if (this.settingsReady()) this.settings = resolveEmbedSettings(this.modelDir(), overrides);
  }

  private modelDir(): string {
    return join(CACHE_DIR, this.model.replace(/\//g, "--"));
  }

  /** True when pooling, prompt and int8 are known without loading the model (the model's config files are cached), so a warm start can serve before init. */
  settingsReady(): boolean {
    return this.initialized || MODEL_CONFIG_FILES.every((f) => existsSync(join(this.modelDir(), f)));
  }

  private initing: Promise<void> | null = null;

  /** One shared embedder is initialised by several contexts at once: they must share the one session. */
  init(): Promise<void> {
    if (this.initialized) return Promise.resolve();
    return (this.initing ??= this.load().finally(() => { this.initing = null; }));
  }

  private async load(): Promise<void> {

    const modelDir = this.modelDir();
    await mkdir(modelDir, { recursive: true });
    await sweepTmp(modelDir);

    // Resolve ONNX runtime (native C++ or WASM fallback)
    const { ort, label } = await resolveOnnxRuntime();
    this.ort = ort;
    this.runtimeLabel = label;

    // Download ONNX model if not cached. Tries quantized first if requested,
    // falls back to fp32 if the quantized file is not available for this model.
    const int8Path = this.overrides.int8 ? ONNX_INT8_PATHS[this.model]?.[process.arch] : undefined;
    if (this.overrides.int8 && !int8Path) throw new Error(`int8 is not available for ${this.model} on ${process.arch}`);
    let useQuantized = this.quantized && !int8Path;
    // a model without a quantized file (MiniLM) leaves only model.onnx cached: use it, or every start re-downloads it (and fails offline)
    if (useQuantized && !existsSync(join(modelDir, "model_quantized.onnx")) && existsSync(join(modelDir, "model.onnx"))) {
      useQuantized = false;
    }
    const modelFileName = int8Path ? int8Path.split("/").pop()! : useQuantized ? "model_quantized.onnx" : "model.onnx";
    this.modelPath = join(modelDir, modelFileName);
    const modelPath = this.modelPath;
    if (!existsSync(modelPath)) {
      const pathMap = useQuantized ? ONNX_QUANTIZED_MODEL_PATHS : ONNX_MODEL_PATHS;
      const onnxSubpath = int8Path ?? pathMap[this.model] ?? (useQuantized ? "onnx/model_quantized.onnx" : "onnx/model.onnx");
      const url = `https://huggingface.co/${this.model}/resolve/main/${onnxSubpath}`;
      process.stderr.write(`Downloading ONNX model: ${this.model} (${int8Path ? "int8" : useQuantized ? "quantized" : "fp32"})...\n`);
      try {
        await downloadFile(url, modelPath);
      } catch (err: any) {
        if (useQuantized && err?.message?.includes("404")) {
          // Quantized not available for this model — fall back to fp32
          process.stderr.write(`Quantized model not available, falling back to fp32\n`);
          useQuantized = false;
          this.modelPath = join(modelDir, "model.onnx");
          const fp32Subpath = ONNX_MODEL_PATHS[this.model] ?? "onnx/model.onnx";
          const fp32Url = `https://huggingface.co/${this.model}/resolve/main/${fp32Subpath}`;
          process.stderr.write(`Downloading ONNX model: ${this.model} (fp32)...\n`);
          await downloadFile(fp32Url, this.modelPath);
        } else {
          throw err;
        }
      }
      process.stderr.write(`Model downloaded to ${modelDir}\n`);
    }
    await fetchModelConfigs(this.model, modelDir);
    this.settings = resolveEmbedSettings(modelDir, this.overrides);

    // Load tokenizer (uses HF transformers tokenizer infrastructure)
    this.tokenizer = await AutoTokenizer.from_pretrained(this.model, {
      cache_dir: CACHE_DIR,
    });

    // Create ONNX inference session (use this.modelPath — may have been updated by fallback)
    this.session = await ort.InferenceSession.create(this.modelPath, {
      executionProviders: [label === "native" ? "cpu" : "wasm"],
    });

    // Determine dimensions from a test embedding
    const test = await this.embed("test");
    this.dimensions = test.length;
    this.initialized = true;

    const modelShort = this.model.split("/").pop() ?? this.model;
    process.stderr.write(`Embedder ready (${modelShort}, ${label}, ${this.dimensions}d, batch=${this.batchSize})\n`);
  }

  async embed(text: string): Promise<Float32Array> {
    if (!this.session || !this.tokenizer || !this.ort)
      throw new Error("Embedder not initialized. Call init() first.");

    // Tokenize
    const encoded = await this.tokenizer(text, {
      padding: true,
      truncation: true,
      max_length: 512,
      return_tensor: false,
    });

    const inputIdsRaw: number[] = Array.from(encoded.input_ids);
    const attentionMaskRaw: number[] = Array.from(encoded.attention_mask);
    const seqLen = inputIdsRaw.length;

    // Build ONNX input tensors (most models expect int64)
    const inputIds = new this.ort.Tensor(
      "int64",
      BigInt64Array.from(inputIdsRaw.map(BigInt)),
      [1, seqLen]
    );
    const attentionMask = new this.ort.Tensor(
      "int64",
      BigInt64Array.from(attentionMaskRaw.map(BigInt)),
      [1, seqLen]
    );

    const feeds: Record<string, unknown> = { input_ids: inputIds, attention_mask: attentionMask };

    // Some models need token_type_ids
    if (this.session.inputNames.includes("token_type_ids")) {
      feeds.token_type_ids = new this.ort.Tensor(
        "int64",
        new BigInt64Array(seqLen),
        [1, seqLen]
      );
    }

    // Run inference
    const output = await this.session.run(feeds);
    const outputTensor = output[this.session.outputNames[0]];
    const hiddenSize = outputTensor.dims[outputTensor.dims.length - 1];

    return poolAndNormalizeMany(outputTensor.data, attentionMaskRaw, 1, seqLen, hiddenSize, this.settings.pooling)[0];
  }

  // Embed a sub-batch of texts (length <= batchSize) in a single ONNX forward pass.
  //
  // Tokenizes each text individually (well-defined output format for all HF versions),
  // then manually pads to the longest sequence in the batch and builds a [n, seqLen]
  // tensor for one ONNX call. The speedup is from batching the ONNX inference —
  // individual tokenization is negligible (<1ms each).
  private async embedSubBatch(texts: string[]): Promise<Float32Array[]> {
    if (!this.session || !this.tokenizer || !this.ort)
      throw new Error("Embedder not initialized. Call init() first.");

    const n = texts.length;

    // Tokenize each text individually — avoids ambiguous batch tokenizer output format
    const encodings = await Promise.all(
      texts.map((text) =>
        this.tokenizer!(text, {
          padding: false,
          truncation: true,
          max_length: 512,
          return_tensor: false,
        })
      )
    );

    // Extract flat token arrays and find max sequence length for this batch
    const tokenized = encodings.map((enc) => ({
      ids: Array.from(enc.input_ids) as number[],
      mask: Array.from(enc.attention_mask) as number[],
    }));
    const seqLen = Math.max(...tokenized.map((t) => t.ids.length));

    // Build flat padded tensors [n * seqLen] — pad with 0 (PAD token, zero attention)
    const flatIds = new BigInt64Array(n * seqLen);
    const flatMask = new BigInt64Array(n * seqLen);
    const flatMaskNums = new Array<number>(n * seqLen).fill(0);

    for (let i = 0; i < n; i++) {
      const { ids, mask } = tokenized[i];
      for (let j = 0; j < ids.length; j++) {
        flatIds[i * seqLen + j] = BigInt(ids[j]);
        flatMask[i * seqLen + j] = BigInt(mask[j]);
        flatMaskNums[i * seqLen + j] = mask[j];
      }
      // Positions beyond ids.length remain 0 (padding)
    }

    // Build batched ONNX tensors [n, seqLen]
    const inputIds = new this.ort.Tensor("int64", flatIds, [n, seqLen]);
    const attentionMask = new this.ort.Tensor("int64", flatMask, [n, seqLen]);

    const feeds: Record<string, unknown> = { input_ids: inputIds, attention_mask: attentionMask };

    if (this.session.inputNames.includes("token_type_ids")) {
      feeds.token_type_ids = new this.ort.Tensor(
        "int64",
        new BigInt64Array(n * seqLen),
        [n, seqLen]
      );
    }

    // Single forward pass → output shape [n, seqLen, hiddenSize]
    const output = await this.session.run(feeds);
    const outputTensor = output[this.session.outputNames[0]];
    const hiddenSize = outputTensor.dims[outputTensor.dims.length - 1];

    return poolAndNormalizeMany(outputTensor.data, flatMaskNums, n, seqLen, hiddenSize, this.settings.pooling);
  }

  async embedBatch(
    texts: string[],
    onProgress?: (embedded: number, total: number, subBatch?: Float32Array[]) => Promise<void> | void
  ): Promise<Float32Array[]> {
    // Workers path (disabled by default; kept for --workers N users)
    if (this.numWorkers > 1 && texts.length >= this.numWorkers * 2) {
      return this.embedBatchParallel(texts, onProgress);
    }

    // True batched inference: slice into sub-batches and run one ONNX call each
    const results: Float32Array[] = [];
    for (let i = 0; i < texts.length; i += this.batchSize) {
      const subBatch = texts.slice(i, i + this.batchSize);
      const embeddings = await this.embedSubBatch(subBatch);
      results.push(...embeddings);
      await onProgress?.(Math.min(i + subBatch.length, texts.length), texts.length, embeddings);
    }
    return results;
  }

  private async embedBatchParallel(
    texts: string[],
    onProgress?: (embedded: number, total: number, subBatch?: Float32Array[]) => Promise<void> | void
  ): Promise<Float32Array[]> {
    // Resolve worker script path. With tsup splitting, embedder code may land
    // in a top-level chunk (dist/chunk-*.js) rather than dist/core/index.js,
    // so we try two locations: adjacent to this chunk, and dist/core/ relative
    // to the package root (two levels up from a dist/ chunk file).
    const thisDir = dirname(fileURLToPath(import.meta.url));
    let workerPath = join(thisDir, "embed-worker.js");
    if (!existsSync(workerPath)) {
      // Chunk file at dist/ level — worker is in dist/core/
      workerPath = join(thisDir, "core", "embed-worker.js");
    }

    if (!existsSync(workerPath)) {
      // Fallback to serial batched if worker script not found
      process.stderr.write("Worker script not found, falling back to batched embedding\n");
      return this.embedBatch(texts, onProgress);
    }

    // Split texts into chunks for each worker
    const chunkSize = Math.ceil(texts.length / this.numWorkers);
    const chunks: { texts: string[]; startIndex: number }[] = [];
    for (let i = 0; i < texts.length; i += chunkSize) {
      chunks.push({ texts: texts.slice(i, i + chunkSize), startIndex: i });
    }

    const allResults = new Array<Float32Array>(texts.length);
    let totalDone = 0;

    const workerPromises = chunks.map((chunk) => {
      return new Promise<void>((resolve, reject) => {
        const worker = new Worker(workerPath, {
          workerData: {
            modelPath: this.modelPath,
            modelName: this.model,
            cacheDir: CACHE_DIR,
            runtimeLabel: this.runtimeLabel,
            batchSize: this.batchSize,
            pooling: this.settings.pooling,
          },
        });

        worker.on("message", (msg: any) => {
          if (msg.type === "ready") {
            worker.postMessage({ type: "embed", texts: chunk.texts, startIndex: chunk.startIndex });
          } else if (msg.type === "progress") {
            totalDone++;
            onProgress?.(totalDone, texts.length);
          } else if (msg.type === "result") {
            for (let i = 0; i < msg.embeddings.length; i++) {
              allResults[chunk.startIndex + i] = new Float32Array(msg.embeddings[i]);
            }
            worker.terminate();
            resolve();
          } else if (msg.type === "error") {
            worker.terminate();
            reject(new Error(msg.error));
          }
        });

        worker.on("error", (err) => {
          worker.terminate();
          reject(err);
        });
      });
    });

    await Promise.all(workerPromises);
    return allResults;
  }

  /** A search query: the model's query prompt (if any) in front. Documents go through embed / embedBatch, never this. */
  async embedQuery(text: string): Promise<Float32Array> {
    await this.init(); // a warm start serves before the model is loaded
    return this.embed(this.settings.queryPrompt + text);
  }

  getPooling(): EmbedSettings["pooling"] {
    return this.settings.pooling;
  }

  isInt8(): boolean {
    return this.settings.int8;
  }

  getQueryPrompt(): string {
    return this.settings.queryPrompt;
  }

  getDimensions(): number {
    return this.dimensions;
  }

  getModel(): string {
    return this.model;
  }

  getRuntime(): RuntimeLabel | "unknown" {
    return this.initialized ? this.runtimeLabel : "unknown"; // not loaded yet (warm start, no query)
  }

  /**
   * One file, `embeddings.bin`: u32 header length, a JSON header `{keys, dims}`, zero padding to a 4-byte boundary, then one
   * float32 body (keys.length * dims). Written by temp + rename, so a reader never sees half a file.
   */
  async saveEmbeddings(
    embeddings: Map<string, Float32Array>,
    indexPath: string
  ): Promise<void> {
    const keys = [...embeddings.keys()];
    const dims = keys.length ? embeddings.get(keys[0])!.length : 0;
    const head = Buffer.from(JSON.stringify({ keys, dims }));
    const start = 4 + head.length + ((4 - ((4 + head.length) % 4)) % 4);
    const buf = Buffer.alloc(start + keys.length * dims * 4);
    buf.writeUInt32LE(head.length, 0);
    head.copy(buf, 4);
    const body = new Float32Array(buf.buffer, buf.byteOffset + start, keys.length * dims);
    keys.forEach((k, i) => {
      const v = embeddings.get(k)!;
      if (v.length !== dims) throw new Error(`embedding ${k} has ${v.length} dimensions, expected ${dims}`);
      body.set(v, i * dims);
    });
    const tmp = join(indexPath, `embeddings.bin.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`);
    await writeFile(tmp, buf);
    await rename(tmp, join(indexPath, "embeddings.bin"));
  }

  /** Reads `embeddings.bin`; without it, a 1.34.0 `embeddings.json` (read in place, never rewritten here). */
  async loadEmbeddings(
    indexPath: string
  ): Promise<Map<string, Float32Array>> {
    const map = new Map<string, Float32Array>();
    const binPath = join(indexPath, "embeddings.bin");
    if (existsSync(binPath)) {
      const buf = await readFile(binPath);
      const { keys, dims } = JSON.parse(buf.toString("utf-8", 4, 4 + buf.readUInt32LE(0))) as { keys: string[]; dims: number };
      const start = 4 + buf.readUInt32LE(0);
      const aligned = start + ((4 - (start % 4)) % 4);
      if (buf.length !== aligned + keys.length * dims * 4) throw new Error("embeddings.bin is truncated");
      // readFile may hand back a pooled Buffer: the offset keeps the 4-byte alignment only if we copy when it is off
      const body = (buf.byteOffset + aligned) % 4 === 0
        ? new Float32Array(buf.buffer, buf.byteOffset + aligned, keys.length * dims)
        : new Float32Array(buf.buffer.slice(buf.byteOffset + aligned, buf.byteOffset + buf.length));
      keys.forEach((k, i) => map.set(k, body.subarray(i * dims, (i + 1) * dims)));
      return map;
    }
    const filePath = join(indexPath, "embeddings.json");
    if (!existsSync(filePath)) return map;

    const entries: Array<{ key: string; data: number[] }> = JSON.parse(await readFile(filePath, "utf-8"));
    for (const entry of entries) map.set(entry.key, new Float32Array(entry.data));
    return map;
  }
}
