import { Context, Effect, Layer, ManagedRuntime, Option, Semaphore } from "effect";
import extension from "../extension.js";
import { TraceStoreLayer, TraceStoreService, type TraceStore, type TraceStoreApi } from "./store.js";

// ---------------------------------------------------------------------------
// Session locks
// ---------------------------------------------------------------------------

export interface SessionLockApi {
  /**
   * Runs `effect` while holding `sessionId`'s lock, so read-modify-write work for
   * one session runs in order within this process. Different sessions never wait
   * on each other.
   */
  withSessionLock<A, E, R>(sessionId: string, effect: Effect.Effect<A, E, R>): Effect.Effect<A, E, R>;
}

export class SessionLockService extends Context.Service<SessionLockService, SessionLockApi>()(
  "eve-time-travel/SessionLockService",
) {}

/**
 * One single-permit `Semaphore` per active session, reference-counted so a
 * session's semaphore is dropped once nobody holds or awaits it.
 */
export const makeSessionLocks = (): SessionLockApi => {
  const locks = new Map<string, { readonly semaphore: Semaphore.Semaphore; users: number }>();
  return {
    withSessionLock: (sessionId, effect) =>
      Effect.suspend(() => {
        // Get-or-create and the reference count run synchronously, so concurrent fibers can't race here.
        let entry = locks.get(sessionId);
        if (!entry) {
          entry = { semaphore: Semaphore.makeUnsafe(1), users: 0 };
          locks.set(sessionId, entry);
        }
        entry.users += 1;
        const held = entry;
        return held.semaphore.withPermit(effect).pipe(
          Effect.ensuring(
            Effect.sync(() => {
              held.users -= 1;
              if (held.users === 0 && locks.get(sessionId) === held) locks.delete(sessionId);
            }),
          ),
        );
      }),
  };
};

export const SessionLockLayer = Layer.sync(SessionLockService, makeSessionLocks);

// ---------------------------------------------------------------------------
// Runtime
// ---------------------------------------------------------------------------

export type TimeTravelServices = TraceStoreService | SessionLockService;
export type TimeTravelRuntime = ManagedRuntime.ManagedRuntime<TimeTravelServices, never>;

let cached: { readonly key: string; readonly runtime: TimeTravelRuntime } | undefined;

/**
 * The runtime for this mount's bound config, providing `TraceStoreService` and
 * `SessionLockService`. Read `extension.config` lazily, inside handlers: it is
 * only bound once the consumer's mount has run. A config change builds a fresh
 * runtime and disposes the old one.
 */
export function getTimeTravelRuntime(): TimeTravelRuntime {
  const config = extension.config;
  const key = JSON.stringify(config);
  if (!cached || cached.key !== key) {
    const previous = cached?.runtime;
    cached = {
      key,
      runtime: ManagedRuntime.make(
        Layer.mergeAll(
          TraceStoreLayer({
            storage: config.storage,
            blobPrefix: config.blobPrefix,
            dataDir: config.dataDir,
            maxTraces: config.maxTraces,
            redactKeys: [...config.redactKeys],
          }),
          SessionLockLayer,
        ),
      ),
    };
    if (previous) void previous.dispose();
  }
  return cached.runtime;
}

/**
 * Runs a time-travel program on this mount's runtime. A typed failure rejects
 * with the tagged error itself, so its `message` is what eve reports.
 */
export function runTimeTravel<A, E>(effect: Effect.Effect<A, E, TimeTravelServices>): Promise<A> {
  return getTimeTravelRuntime().runPromise(effect);
}

/** Promise facade over this mount's {@link TraceStoreService}, for callers outside Effect. */
export function getTraceStore(): TraceStore {
  const run = <A, E>(f: (store: TraceStoreApi) => Effect.Effect<A, E>) => runTimeTravel(TraceStoreService.use(f));
  return {
    // Building the store layer only reads config (the Blob SDK loads lazily), so this can run synchronously.
    backend: () => getTimeTravelRuntime().runSync(TraceStoreService.useSync((s) => s.backend)),
    listTraces: () => run((s) => s.listTraces),
    getTrace: (sessionId) => run((s) => s.findTrace(sessionId).pipe(Effect.map(Option.getOrNull))),
    saveTrace: (trace) => run((s) => s.saveTrace(trace)),
    listForks: (parentSessionId) => run((s) => s.listForks(parentSessionId)),
    seedIfEmpty: () => run((s) => s.seedIfEmpty),
  };
}

/**
 * Promise facade over {@link SessionLockService}: runs `work` for one session in
 * order within this process, so two events of the same session never overwrite
 * each other's update. A rejection propagates unchanged.
 */
export function withSessionLock<T>(sessionId: string, work: () => Promise<T>): Promise<T> {
  return runTimeTravel(
    SessionLockService.use((locks) =>
      locks.withSessionLock(sessionId, Effect.tryPromise({ try: work, catch: (error) => error })),
    ),
  );
}
