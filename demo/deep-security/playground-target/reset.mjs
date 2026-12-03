// Resets the in-memory seed and prints the digest Vibe-sec compares against.
import * as NodeHttp from "node:http";
import { SEED_DIGEST } from "./start.mjs";

const port = Number(process.argv[2] ?? 3000);
const resetOnce = () =>
  new Promise((resolve) => {
    const request = NodeHttp.request(
      { host: "127.0.0.1", port, path: "/reset", method: "POST", agent: false, timeout: 1000 },
      (response) => {
        response.resume();
        response.on("end", () => resolve(response.statusCode === 200));
      },
    );
    request.on("error", () => resolve(false));
    request.on("timeout", () => {
      request.destroy();
      resolve(false);
    });
    request.end();
  });
let reset = false;
for (let attempt = 0; attempt < 100 && !reset; attempt += 1) {
  reset = await resetOnce();
  if (!reset) await new Promise((resolve) => setTimeout(resolve, 50));
}
if (!reset) {
  process.stderr.write("reset could not reach the target\n");
  process.exitCode = 1;
} else {
  process.stdout.write(SEED_DIGEST);
}
