import timeTravel from "eve-time-travel";

// Mounts @eve/time-travel under the `time_travel__` namespace: durable trace capture,
// counterfactual step forking, trajectory diffing, and eval codegen for every session.
// `storage: "auto"` uses Vercel Blob when BLOB_READ_WRITE_TOKEN is set, else the local dataDir.
export default timeTravel({
  storage: "auto",
  blobPrefix: "eve-time-travel/",
  dataDir: ".data/time-travel",
});
