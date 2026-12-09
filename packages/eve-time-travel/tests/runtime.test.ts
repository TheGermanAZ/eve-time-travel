import { describe, expect, it } from "@effect/vitest";
import { Deferred, Effect, Fiber } from "effect";
import { SessionLockLayer, SessionLockService } from "../extension/lib/runtime";

/** Lets every runnable fiber take a few steps, without the clock (it.effect uses TestClock). */
const settle = Effect.gen(function* () {
  for (let i = 0; i < 20; i++) yield* Effect.yieldNow;
});

describe("SessionLockService", () => {
  it.effect("serializes work for one session while other sessions proceed", () =>
    Effect.gen(function* () {
      const locks = yield* SessionLockService;
      const gate = yield* Deferred.make<void>();
      const log: string[] = [];

      const first = yield* Effect.forkChild(
        locks.withSessionLock(
          "s1",
          Effect.gen(function* () {
            log.push("first:start");
            yield* Deferred.await(gate);
            log.push("first:end");
          }),
        ),
      );
      yield* settle;
      const second = yield* Effect.forkChild(locks.withSessionLock("s1", Effect.sync(() => log.push("second"))));
      const other = yield* Effect.forkChild(locks.withSessionLock("s2", Effect.sync(() => log.push("other"))));
      yield* settle;

      // s1's second job waits behind the first; s2 isn't blocked by s1.
      expect(log).toEqual(["first:start", "other"]);

      yield* Deferred.succeed(gate, undefined);
      yield* Fiber.join(first);
      yield* Fiber.join(second);
      yield* Fiber.join(other);
      expect(log).toEqual(["first:start", "other", "first:end", "second"]);
    }).pipe(Effect.provide(SessionLockLayer)),
  );

  it.effect("keeps concurrent read-modify-write updates of one session from losing writes", () =>
    Effect.gen(function* () {
      const locks = yield* SessionLockService;
      let stored = 0;
      // Read, yield (as a real store write would), then write back: racy without the lock.
      const increment = Effect.gen(function* () {
        const read = stored;
        yield* Effect.yieldNow;
        stored = read + 1;
      });
      yield* Effect.forEach(Array.from({ length: 50 }), () => locks.withSessionLock("hot-session", increment), {
        concurrency: "unbounded",
        discard: true,
      });
      expect(stored).toBe(50);
    }).pipe(Effect.provide(SessionLockLayer)),
  );

  it.effect("releases the lock when the guarded work fails", () =>
    Effect.gen(function* () {
      const locks = yield* SessionLockService;
      const error = yield* Effect.flip(locks.withSessionLock("s1", Effect.fail("boom" as const)));
      expect(error).toBe("boom");
      expect(yield* locks.withSessionLock("s1", Effect.succeed("next"))).toBe("next");
    }).pipe(Effect.provide(SessionLockLayer)),
  );
});
