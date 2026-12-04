import type { App, Vault } from "obsidian";

/**
 * Obsidian stores the per-vault settings here. The directory is configurable,
 * so it must come from the vault rather than being hardcoded.
 */
function appConfigPath(app: App): string {
	return `${app.vault.configDir}/app.json`;
}

/**
 * Runtime configuration setter. Present in Obsidian but not part of the
 * public typings, so it is probed before use and never assumed.
 */
interface VaultWithConfig extends Vault {
	setConfig?(key: string, value: unknown): void;
	getConfig?(key: string): unknown;
}

/**
 * Obsidian settings VitePress depends on.
 *
 * VitePress resolves content through plain Markdown, so links must be written
 * as `[text](./file.md)` and images as `![](./img.png)`. Obsidian's defaults
 * (`[[wiki links]]`) produce routes the theme cannot resolve, which is why a
 * vault that "works fine in Obsidian" can still fail to build.
 */
export const REQUIRED_APP_CONFIG = {
	useMarkdownLinks: true,
	newLinkFormat: "relative",
	alwaysUpdateLinks: true,
	attachmentFolderPath: "./附件",
	showUnsupportedFiles: true,
} as const;

type AppConfigValue = string | boolean | number;

export interface VaultConfigChange {
	readonly key: string;
	readonly current: AppConfigValue | undefined;
	readonly target: AppConfigValue;
}

export interface VaultConfigResult {
	readonly changes: VaultConfigChange[];
	/** Obsidian only applies `app.json` changes after a reload. */
	readonly restartRequired: boolean;
}

/** Reads the keys that differ from what VitePress needs. */
export async function inspectVaultConfig(app: App): Promise<VaultConfigChange[]> {
	const config = await readAppConfig(app);
	const vault = app.vault as VaultWithConfig;
	const changes: VaultConfigChange[] = [];

	for (const [key, target] of Object.entries(REQUIRED_APP_CONFIG)) {
		// Runtime value wins when available: that is what Obsidian actually
		// uses, and app.json is written with a debounce — reading only the file
		// reports settings as missing moments after they were applied.
		const live = vault.getConfig?.(key);
		const current = (live !== undefined ? live : config[key]) as AppConfigValue | undefined;
		if (current !== target) {
			changes.push({ key, current, target });
		}
	}
	return changes;
}

/**
 * Aligns the vault settings with VitePress, preserving every other key.
 * Idempotent: a vault that is already configured is left untouched.
 */
export async function ensureVaultConfig(app: App): Promise<VaultConfigResult> {
	const changes = await inspectVaultConfig(app);
	if (changes.length === 0) {
		return { changes, restartRequired: false };
	}

	// Apply at runtime first, so the new link behaviour takes effect without a
	// restart. Obsidian also schedules its own write of app.json here, but that
	// write is debounced and cannot be relied on before the next probe.
	const vault = app.vault as VaultWithConfig;
	let liveApplied = false;
	if (typeof vault.setConfig === "function") {
		try {
			for (const change of changes) {
				vault.setConfig(change.key, change.target);
			}
			liveApplied = true;
		} catch {
			// The file write below still applies on the next start.
		}
	}

	// Persist explicitly so a restart keeps the change and anything reading the
	// file sees it immediately.
	const config = await readAppConfig(app);
	for (const change of changes) {
		config[change.key] = change.target;
	}
	await app.vault.adapter.write(appConfigPath(app), `${JSON.stringify(config, null, 2)}\n`);

	return { changes, restartRequired: !liveApplied };
}

/**
 * Counts notes that still use wiki links, which VitePress cannot resolve.
 * Read-only: converting existing links rewrites user content, so it stays an
 * explicit action rather than part of initialization.
 */
export function countWikiLinks(app: App): number {
	let total = 0;
	for (const file of app.vault.getMarkdownFiles()) {
		const cache = app.metadataCache.getFileCache(file);
		if (!cache) continue;
		total += cache.links?.filter((link) => link.original.includes("[[")) .length ?? 0;
		total += cache.embeds?.filter((embed) => embed.original.includes("![[")).length ?? 0;
	}
	return total;
}

async function readAppConfig(app: App): Promise<Record<string, unknown>> {
	try {
		const raw = await app.vault.adapter.read(appConfigPath(app));
		const parsed: unknown = JSON.parse(raw);
		if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
			return parsed as Record<string, unknown>;
		}
	} catch {
		// A missing or malformed app.json is recreated from scratch.
	}
	return {};
}
