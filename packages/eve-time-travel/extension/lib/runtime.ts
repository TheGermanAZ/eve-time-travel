import extension from "../extension.js";
import { createTraceStore, type TraceStore } from "./store.js";

let cached: { key: string; store: TraceStore } | undefined;

/**
 * The trace store for this mount's bound config. Read `extension.config` lazily,
 * inside handlers: it is only bound once the consumer's mount has run.
 */
export function getTraceStore(): TraceStore {
  const config = extension.config;
  const key = JSON.stringify(config);
  if (!cached || cached.key !== key) {
    cached = {
      key,
      store: createTraceStore({
        storage: config.storage,
        blobPrefix: config.blobPrefix,
        dataDir: config.dataDir,
        maxTraces: config.maxTraces,
        redactKeys: [...config.redactKeys],
      }),
    };
  }
  return cached.store;
}

const locks = new Map<string, Promise<unknown>>();

/**
 * Runs read-modify-write work for one session in order within this process, so
 * two events of the same session never overwrite each other's update.
 */
export function withSessionLock<T>(sessionId: string, work: () => Promise<T>): Promise<T> {
  const previous = locks.get(sessionId) ?? Promise.resolve();
  const next = previous.catch(() => undefined).then(work);
  locks.set(sessionId, next);
  void next.finally(() => {
    if (locks.get(sessionId) === next) locks.delete(sessionId);
  }).catch(() => undefined);
  return next;
}
