export default {
  root: "/job",
  cacheDir: "/tmp/vite",
  resolve: {
    alias: [{ find: /^vitest$/, replacement: "/opt/review/node_modules/vitest/dist/index.js" }],
  },
  test: {
    include: [process.env.REVIEW_CHECK_PATH],
    exclude: ["**/node_modules/**"],
    environment: "node",
    pool: "forks",
    maxWorkers: 1,
    minWorkers: 1,
    allowOnly: false,
    passWithNoTests: true,
    watch: false,
    reporters: ["/opt/review/reporter.mjs"],
    outputFile: "/output/vitest.json",
  },
};
