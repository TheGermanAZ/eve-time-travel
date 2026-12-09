import { workflow } from "eve/tools/workflow";

// Code Mode: the model writes one JavaScript program that fans out over the scenario tools,
// joins and filters the raw payloads inside the QuickJS VM, and returns only a compact summary.
// Bulk log/service joins (and bloated payloads) stay out of the model's context window.
export default workflow({
  mode: "execute", // required when tools is true
  tools: true, // exposes tools.<name>, search(), and ctx.agent() to the program
});
