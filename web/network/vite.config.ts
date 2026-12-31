import { defineConfig } from "vite";
import tailwindcss from "@tailwindcss/vite";
export default defineConfig({
  base: "./",
  plugins: [tailwindcss()],
  server: {
    proxy: { "/api": process.env.API_ORIGIN || "http://127.0.0.1:3000" },
  },
  build: {
    outDir: "../public/agent-network",
    emptyOutDir: true,
    target: "es2022",
    rollupOptions: {
      onwarn(warning, warn) {
        if (
          warning.code === "MODULE_LEVEL_DIRECTIVE" &&
          warning.message.includes("use client")
        )
          return;
        warn(warning);
      },
      output: {
        entryFileNames: "network.js",
        codeSplitting: {
          groups: [
            { name: "three-core", test: /three.core\.js/, priority: 4 },
            { name: "three-renderer", test: /three.module\.js/, priority: 3 },
            {
              name: "motion",
              test: /framer-motion|motion-dom|motion-utils|gsap/,
              priority: 2,
            },
            {
              name: "react",
              test: /node_modules[\\/]react(-dom)?[\\/]/,
              priority: 5,
            },
            {
              name: "r3f",
              test: /@react-three|postprocessing|camera-controls/,
              priority: 1,
            },
          ],
        },
      },
    },
  },
  worker: { format: "es" },
});
