import tailwindcss from "@tailwindcss/vite";
import path from "node:path";
import { defineConfig } from "vite";

/** The web UI, built into the folder the UI server serves (dist/server/ui): flat, as its file names are taken. */
export default defineConfig({
    root: import.meta.dirname,
    plugins: [tailwindcss()],
    resolve: { alias: { "@": path.resolve(import.meta.dirname, "src") } },
    build: {
        outDir: path.resolve(import.meta.dirname, "..", "dist", "server", "ui"),
        emptyOutDir: true,
        assetsDir: "",
        chunkSizeWarningLimit: 800,
        rollupOptions: {
            // Every part here runs in the browser: "use client" says nothing to a page built whole.
            onwarn: (warning, warn) => (warning.code === "MODULE_LEVEL_DIRECTIVE" ? undefined : warn(warning)),
            output: { entryFileNames: "app.js", chunkFileNames: "[name].js", assetFileNames: "[name][extname]" },
        },
    },
    // `npx vite ui`: the page from its sources, the rest from a UI server that runs.
    server: { proxy: { "/api": "http://127.0.0.1:1986", "/ws": { target: "ws://127.0.0.1:1986", ws: true } } },
});
