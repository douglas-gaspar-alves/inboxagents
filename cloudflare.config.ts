import { bindings, defineConfig, triggers } from "cf/config";
// oxlint-disable-next-line import/no-namespace -- cf-worker imports need the full module.
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

export default defineConfig({
	worker: {
		// Local resources only. The CLI fills in the target in a private copy of Build Output.
		name: "inboxagents-local",
		compatibilityDate: "2026-12-31",
		entrypoint,
		workersDev: false,
		previewUrls: false,
		observability: {
			enabled: true,
			redactQueryString: true,
			headSamplingRate: 0.1,
			traces: { enabled: true, headSamplingRate: 0.01 },
		},
		triggers: [
			triggers.queue({ name: "inboxagents-local-events", maxBatchSize: 10 }),
			triggers.email({ addresses: ["inbox@example.org"] }),
		],
		env: {
			DB: bindings.d1({ name: "inboxagents-local-db", id: "00000000-0000-4000-a000-000000000000" }),
			MAIL: bindings.kv({ id: "00000000000000000000000000000000" }),
			EVENTS: bindings.queue({ name: "inboxagents-local-events" }),
			EMAIL: bindings.sendEmail({ allowedSenderAddresses: ["inbox@example.org"] }),
			INBOX_HOST: bindings.text("inbox.localhost"),
			ACCESS_AUD: bindings.text("local-only"),
			MAIL_DOMAIN: bindings.text("example.org"),
			MAIL_ADDRESS: bindings.text("inbox@example.org"),
			MAIL_CATCH_ALL: bindings.text("false"),
			MAIL_FROM: bindings.text("inbox@example.org"),
			EMAIL_SENDING: bindings.text("true"),
			ADMIN_EMAIL: bindings.text("admin@example.org"),
		},
	},
});
