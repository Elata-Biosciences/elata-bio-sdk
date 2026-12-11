import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import wasm from "vite-plugin-wasm";

export default defineConfig({
	plugins: [react(), wasm()],
	optimizeDeps: {
		exclude: [
			"@elata-biosciences/ppg-web",
			"@elata-biosciences/eeg-web",
			"@elata-biosciences/eeg-web-ble",
			"@elata-biosciences/rppg-web",
		],
	},
	build: {
		// The WASM glue uses top-level await, which needs an ES2022 target.
		target: "es2022",
	},
});
