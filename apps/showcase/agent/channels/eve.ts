import { timingSafeEqual } from "node:crypto";
import { localDev, vercelOidc, withAuthChallenges } from "eve/channels/auth";
import { eveChannel, type EveAuthFn, type EveSessionAccess } from "eve/channels/eve";

/**
 * Route auth for the showcase.
 *
 * 1. `vercelOidc()`: the eve TUI, `eve eval --url`, and this project's other deployments.
 * 2. `demoVisitor()`: the browser UI. The Next.js app sets a visitor cookie (or sends a header)
 *    and every visitor becomes a `user` principal. When `EVE_TT_DEMO_KEY` is set, requests must
 *    also carry that key, which turns the open demo into a gated one without code changes.
 * 3. `localDevForEvals()`: `eve dev` and `eve eval` on localhost, with permission to stub tools
 *    so evals run offline. It returns `null` everywhere except a local dev server.
 * 4. `localDev()`: kept so eve treats local-dev callers as operators for `GET /eve/v1/info`.
 */

const DEMO_COOKIE = "eve_tt_demo";
const DEMO_HEADER = "x-eve-tt-demo";
const DEMO_KEY_COOKIE = "eve_tt_demo_key";
const DEMO_KEY_HEADER = "x-eve-tt-demo-key";
const DEMO_AUTHENTICATOR = "eve-tt-demo";
const VISITOR_ID = /^[A-Za-z0-9_-]{8,64}$/;

function readCookie(request: Request, name: string): string | undefined {
  const header = request.headers.get("cookie");
  if (!header) return undefined;
  for (const part of header.split(";")) {
    const separator = part.indexOf("=");
    if (separator === -1) continue;
    if (part.slice(0, separator).trim() === name) {
      try {
        return decodeURIComponent(part.slice(separator + 1).trim());
      } catch {
        return undefined;
      }
    }
  }
  return undefined;
}

function sameSecret(actual: string | undefined, expected: string): boolean {
  if (actual === undefined) return false;
  const left = Buffer.from(actual);
  const right = Buffer.from(expected);
  return left.length === right.length && timingSafeEqual(left, right);
}

/** Lightweight demo identity: a visitor id from a cookie or header, plus an optional shared key. */
function demoVisitor(): EveAuthFn {
  return withAuthChallenges(
    (request) => {
      const visitorId = request.headers.get(DEMO_HEADER) ?? readCookie(request, DEMO_COOKIE);
      if (!visitorId || !VISITOR_ID.test(visitorId)) return null;

      const requiredKey = process.env.EVE_TT_DEMO_KEY?.trim();
      if (requiredKey) {
        const presented =
          request.headers.get(DEMO_KEY_HEADER) ?? readCookie(request, DEMO_KEY_COOKIE);
        if (!sameSecret(presented ?? undefined, requiredKey)) return null;
      }

      return {
        authenticator: DEMO_AUTHENTICATOR,
        principalType: "user",
        principalId: `demo:${visitorId}`,
        attributes: { visitorId },
      };
    },
    [{ scheme: "Bearer" }],
  );
}

/** `localDev()` plus tool-stub permission, so `eve eval` can replace tools offline. */
function localDevForEvals(): EveAuthFn {
  const local = localDev();
  return async (request) => {
    const caller = await local(request);
    return caller ? { ...caller, allowToolStubs: true, allowAgentInfo: true } : null;
  };
}

/**
 * Members (the creator) always reach their sessions. Additionally admit:
 * - `service` principals (Vercel OIDC from this team): the time-travel UI's server routes and
 *   operators inspecting or forking a trace;
 * - demo visitors, so a shared trace link opens for anyone with a demo identity. Every
 *   tool returns synthetic data. Set `EVE_TT_SHARED_SESSIONS=0` to keep each visitor's sessions
 *   private to them.
 */
const sessionAccess: EveSessionAccess = (caller) => {
  if (caller.principalType === "service" || caller.principalType === "runtime") return true;
  if (caller.authenticator === DEMO_AUTHENTICATOR) {
    return process.env.EVE_TT_SHARED_SESSIONS !== "0";
  }
  return false;
};

export default eveChannel({
  auth: [vercelOidc(), demoVisitor(), localDevForEvals(), localDev()],
  sessionAccess,
});
