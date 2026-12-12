import { resolve } from "node:path";
import { buildContext, makeEmbedder, startIndexLoad, type ServerContext, type ServerOptions } from "./context.js";
import type { Embedder } from "../core/embedder.js";

/** The one model per distinct embedding config: model, quantized, workers, batch size and the RESOLVED pooling, prompt and int8. */
export class EmbedderCache {
  private byKey = new Map<string, Embedder>();

  get(notesPath: string, options: ServerOptions = {}): Embedder {
    const e = makeEmbedder(notesPath, options);
    const key = JSON.stringify([e.getModel(), options.quantized ?? false, options.workers ?? 0, options.batchSize ?? 0, e.getPooling(), e.getQueryPrompt(), e.isInt8()]);
    const hit = this.byKey.get(key);
    if (hit) return hit;
    this.byKey.set(key, e);
    return e;
  }

  /** How many models this process holds. */
  get size(): number {
    return this.byKey.size;
  }
}

export interface Lease {
  ctx: ServerContext;
  /** Give the context back; idempotent. */
  release(): void;
}

interface Entry {
  ctx: Promise<ServerContext>;
  refs: number;
  timer?: ReturnType<typeof setTimeout>;
}

const DEFAULT_IDLE_MS = 15 * 60_000;

function idleMsFromEnv(): number {
  const n = Number(process.env.SEMANTIC_MEMORY_CONTEXT_IDLE_MS);
  return Number.isFinite(n) && n >= 0 && process.env.SEMANTIC_MEMORY_CONTEXT_IDLE_MS ? n : DEFAULT_IDLE_MS;
}

/**
 * The contexts of one shared process: one per (notes folder, readOnly, locked, int8), made on the first acquire, refcounted by
 * connections, flushed and dropped after `idleMs` with none, made again on the next acquire. Never pooled or swapped.
 * `telemetry`, `projectRoot` and the other options come from whoever acquires first.
 */
export class ContextRegistry {
  readonly embedders = new EmbedderCache();
  private entries = new Map<string, Entry>();
  private closing = new Map<string, Promise<unknown>>();

  constructor(private idleMs: number = idleMsFromEnv()) {}

  private keyOf(notesPath: string, o: ServerOptions): string {
    return JSON.stringify([resolve(notesPath), !!o.readOnly, !!o.locked, !!o.int8]);
  }

  /** Folders with a loaded context. */
  get loaded(): number {
    return this.entries.size;
  }

  async acquire(notesPath: string, options: ServerOptions = {}): Promise<Lease> {
    const key = this.keyOf(notesPath, options);
    await this.closing.get(key); // an unload still flushing its index must finish before a new context reads the folder
    let entry = this.entries.get(key);
    if (!entry) {
      const created: Entry = {
        refs: 0,
        ctx: buildContext(notesPath, { ...options, embedder: options.embedder ?? this.embedders.get(notesPath, options) }).then((ctx) => {
          void startIndexLoad(ctx, options);
          return ctx;
        }),
      };
      created.ctx.catch(() => this.entries.get(key) === created && this.entries.delete(key));
      this.entries.set(key, entry = created);
    }
    entry.refs++;
    clearTimeout(entry.timer);
    const held = entry;
    const ctx = await held.ctx;
    let released = false;
    return {
      ctx,
      release: () => {
        if (released) return;
        released = true;
        if (--held.refs > 0) return;
        held.timer = setTimeout(() => this.unload(key, held, ctx), this.idleMs);
        held.timer.unref();
      },
    };
  }

  /** Flush every index and forget the contexts (a daemon on its way out). */
  async closeAll(): Promise<void> {
    const all = [...this.entries.values()];
    this.entries.clear();
    for (const e of all) clearTimeout(e.timer);
    await Promise.all([...all.map((e) => e.ctx.then((c) => c.flushIndex()).catch(() => {})), ...this.closing.values()]);
  }

  private unload(key: string, entry: Entry, ctx: ServerContext): void {
    if (entry.refs > 0 || this.entries.get(key) !== entry) return;
    this.entries.delete(key);
    const flush = ctx.flushIndex().catch(() => {}).finally(() => this.closing.delete(key));
    this.closing.set(key, flush);
  }
}
