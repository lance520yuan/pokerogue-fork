import { initializeManifest } from "#app/global-manifest";

// The development server serves the source assets directly, without a build manifest.
if (import.meta.env.PROD) {
  try {
    const response = await fetch("./manifest.json", { cache: "no-cache" });
    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`);
    }
    const { manifest } = await response.json();
    initializeManifest(manifest);
  } catch (err) {
    console.warn("Could not load resource versions. Using unversioned URLs.", err);
  }
}
