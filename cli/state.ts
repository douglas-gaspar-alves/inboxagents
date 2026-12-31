import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { field, object, Problem, resources } from "./model.js";
import type { Resource, Target } from "./model.js";
import { home } from "./runtime.js";

export interface State {
	ids: Partial<Record<Resource, string>>;
	build?: string;
	deployment?: string;
	dns?: string;
	mailRule?: string;
	mailCatchAll?: string;
	mailEnabled?: boolean;
	sendingTag?: string;
	sendingEnabled?: boolean;
	sendAddress?: string;
}

export function stateFile(t: Target) {
	const directory = join(home(), t.account);
	const path = join(directory, `${t.name}.json`);
	const lock = `${path}.lock`;
	return {
		async read(): Promise<State> {
			let text: string;
			try {
				text = await readFile(path, "utf8");
			} catch (error) {
				if (error instanceof Error && "code" in error && error.code === "ENOENT") {
					return { ids: {} };
				}
				throw error;
			}
			const raw = object(JSON.parse(text));
			if (
				raw.version !== 1 ||
				raw.account !== t.account ||
				raw.host !== t.host ||
				raw.name !== t.name ||
				raw.zoneId !== t.zoneId
			) {
				throw new Problem(
					"STATE",
					"O nome já pertence a outra instalação. Confira a conta, o domínio e --name.",
				);
			}
			const ids = object(raw.ids);
			const state: State = { ids: {} };
			for (const key of resources) {
				if (key in ids) {
					state.ids[key] = field(ids, key);
				}
			}
			for (const key of [
				"build",
				"deployment",
				"dns",
				"mailRule",
				"mailCatchAll",
				"sendingTag",
				"sendAddress",
			] as const) {
				if (key in raw) {
					state[key] = field(raw, key);
				}
			}
			if (typeof raw.mailEnabled === "boolean") {
				state.mailEnabled = raw.mailEnabled;
			}
			if (typeof raw.sendingEnabled === "boolean") {
				state.sendingEnabled = raw.sendingEnabled;
			}
			return state;
		},
		async save(state: State) {
			const record = {
				version: 1,
				account: t.account,
				zoneId: t.zoneId,
				host: t.host,
				name: t.name,
				...state,
			};
			const temp = `${path}.${process.pid}.tmp`;
			await writeFile(temp, JSON.stringify(record), { mode: 0o600 });
			await rename(temp, path);
		},
		async locked<T>(apply: () => Promise<T>): Promise<T> {
			await mkdir(directory, { recursive: true, mode: 0o700 });
			try {
				await mkdir(lock, { mode: 0o700 });
			} catch {
				throw new Problem("LOCK", `Confira a permissão ou se há outra instalação ativa: ${lock}`);
			}
			try {
				return await apply();
			} finally {
				await rm(lock, { recursive: true });
			}
		},
	};
}
