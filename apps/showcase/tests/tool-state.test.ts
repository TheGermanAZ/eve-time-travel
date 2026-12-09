import { describe, expect, it } from "vitest";
import { type EveToolState, isEveToolPending, mapEveToolState } from "../app/_lib/tool-state";

describe("mapEveToolState", () => {
  it.each<[EveToolState, ReturnType<typeof mapEveToolState>]>([
    ["streaming", "input-streaming"],
    ["requested", "input-available"],
    ["running", "input-available"],
    ["approval", "approval-requested"],
    ["blocked", "approval-requested"],
    ["completed", "output-available"],
    ["failed", "output-error"],
    ["rejected", "output-denied"],
    ["cancelled", "output-error"],
  ])("maps eve %s to AI SDK %s", (eve, ai) => {
    expect(mapEveToolState(eve)).toBe(ai);
  });

  it("treats only unsettled calls as pending", () => {
    expect(isEveToolPending("running")).toBe(true);
    expect(isEveToolPending("approval")).toBe(true);
    expect(isEveToolPending("completed")).toBe(false);
    expect(isEveToolPending("rejected")).toBe(false);
  });
});
