import { managedForkPool } from "/opt/review/restrict.mjs";

export default {
  root: "/job",
  cacheDir: "/tmp/vite",
  // No project PostCSS configuration or preprocessor plugin runs in the
  // coordinator. CSS is disabled by the trusted Vitest transform configuration.
  css: { postcss: { plugins: [] } },
  plugins: [
    {
      name: "managed-stylesheet-limit",
      enforce: "pre",
      load(id) {
        if (/\.(?:css|less|sass|scss|styl|stylus|pcss|postcss)(?:$|\?)/.test(id))
          throw new Error("The managed profile does not execute project stylesheet preprocessors.");
      },
    },
  ],
  resolve: {
    alias: [{ find: /^vitest$/, replacement: "/opt/review/node_modules/vitest/dist/index.js" }],
  },
  test: {
    include: [process.env.REVIEW_CHECK_PATH],
    exclude: ["**/node_modules/**"],
    environment: "node",
    css: false,
    globalSetup: [],
    setupFiles: [],
    // Vitest 4 reuses the already initialized root when this exact config path
    // is selected. No repository project/workspace config is discovered.
    projects: ["/opt/review/vitest.config.mjs"],
    coverage: { enabled: false },
    attachmentsDir: "/output/work/attachments",
    pool: managedForkPool(),
    maxWorkers: 1,
    minWorkers: 1,
    allowOnly: false,
    passWithNoTests: true,
    watch: false,
    reporters: ["/opt/review/reporter.mjs"],
  },
};
