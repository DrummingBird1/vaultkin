import { execSync } from "child_process";
import path from "path";

/** Build the extension once, so its tests never run on an old build. */
export default function globalSetup() {
  execSync("node scripts/build-extension.mjs", { cwd: path.resolve(__dirname, "..", "..") });
}
