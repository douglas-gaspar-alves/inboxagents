import { cloudflare } from "@cloudflare/vite-plugin";
import lint from "@cloudflare/oxlint-config/vite-plus";
import { defineConfig } from "vite-plus";

export default defineConfig({
	plugins: [cloudflare()],
	fmt: { useTabs: true, ignorePatterns: ["tools/cf/npm-shrinkwrap.json"] },
	lint: {
		extends: [lint],
		env: lint.env,
		ignorePatterns: [...lint.ignorePatterns, ".cloudflare/**", "dist/**"],
		overrides: [{ files: ["cli/**/*.ts"], rules: { "@nkzw/no-instanceof": "off" } }],
	},
});
