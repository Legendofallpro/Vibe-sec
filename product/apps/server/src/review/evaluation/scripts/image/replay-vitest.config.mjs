// Trusted Vitest configuration for evaluation replays. The case project's own config is not used.
export default {
  cacheDir: "/work/.vite",
  resolve: {
    alias: [{ find: /^vitest$/, replacement: "/opt/eval/node_modules/vitest/dist/index.js" }],
  },
  test: {
    include: ["test/**/*.check.js"],
    environment: "node",
    watch: false,
    passWithNoTests: false,
    globalSetup: [],
    setupFiles: [],
    reporters: ["json"],
    outputFile: "/work/result.json",
  },
};
