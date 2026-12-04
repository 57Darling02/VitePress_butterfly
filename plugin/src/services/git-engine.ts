import type { App } from "obsidian";

import askpassScript from "../../vendor/obsidian-git/askpass.vendored";
import manifestJson from "../../vendor/obsidian-git/manifest.vendored";
import stylesCss from "../../vendor/obsidian-git/styles.vendored";
import pluginJs from "../../vendor/obsidian-git/main.vendored";

const GIT_PLUGIN_ID = "obsidian-git";

/** Shape of Obsidian's plugin manager, which is not part of the public API. */
interface PluginManager {
	manifests?: Record<string, { version?: string } | undefined>;
	plugins?: Record<string, { gitManager?: unknown } | undefined>;
	loadManifests?(): Promise<void>;
	enablePluginAndSave?(id: string): Promise<void>;
}

interface AppWithPluginManager extends App {
	plugins?: PluginManager & {
		getPlugin?(id: string): unknown;
	};
}

export interface GitEngineResult {
	/** The plugin directory already existed. */
	readonly installed: boolean;
	/** The plugin is loaded and usable. */
	readonly enabled: boolean;
}

/**
 * Makes Obsidian Git available, installing the bundled copy when missing.
 *
 * The Git engine is the one dependency the publisher cannot provide itself,
 * and asking a first-time user to find and install a second plugin — then
 * remember to enable it — is where setups usually stall. A pinned copy is
 * shipped inside this plugin and written out on demand.
 *
 * Only installation is automated. An existing installation, at any version, is
 * never upgraded: the user may rely on it for scheduled syncs.
 */
export async function ensureGitEngine(app: App): Promise<GitEngineResult> {
	const manager = (app as AppWithPluginManager).plugins;
	if (!manager?.getPlugin) {
		throw new Error("当前环境无法访问插件管理器，请手动安装并启用 Obsidian Git。");
	}

	const alreadyInstalled = Boolean(manager.manifests?.[GIT_PLUGIN_ID]);
	if (!alreadyInstalled) {
		await writePluginFiles(app);
		// Obsidian only sees the new directory after rescanning.
		if (typeof manager.loadManifests !== "function") {
			throw new Error(
				"Git 插件文件已写入，但当前环境无法刷新插件列表。请重启 Obsidian 后重试。",
			);
		}
		await manager.loadManifests();
	}

	const loaded = Boolean(manager.plugins?.[GIT_PLUGIN_ID]);
	if (!loaded) {
		if (typeof manager.enablePluginAndSave !== "function") {
			throw new Error(
				"已写入 Git 插件文件，但无法自动启用。请在「设置 → 第三方插件」中启用 Obsidian Git 后重试。",
			);
		}
		await manager.enablePluginAndSave(GIT_PLUGIN_ID);
	}

	// Loading is asynchronous. A registered plugin object appears before its
	// onload finishes, so wait for `localStorage` — the last thing it sets up
	// and the first thing the Git engine needs — otherwise the next step fails
	// with "尚未初始化" and the user has to click again.
	for (let attempt = 0; attempt < 40; attempt += 1) {
		const plugin = manager.plugins?.[GIT_PLUGIN_ID] as { localStorage?: unknown } | undefined;
		if (plugin?.localStorage) {
			return { installed: alreadyInstalled, enabled: true };
		}
		await delay(100);
	}

	throw new Error(
		"Git 插件已安装但尚未完成初始化。请稍后重试，或在「设置 → 第三方插件」中打开一次 Obsidian Git。",
	);
}

async function writePluginFiles(app: App): Promise<void> {
	const adapter = app.vault.adapter;
	const pluginsDir = `${app.vault.configDir}/plugins`;
	const directory = `${pluginsDir}/${GIT_PLUGIN_ID}`;

	// A vault created from scratch has no plugins/ directory yet.
	await adapter.mkdir(pluginsDir).catch(() => undefined);
	await adapter.mkdir(directory).catch(() => undefined);

	const files: Array<[string, string]> = [
		["manifest.json", manifestJson],
		["main.js", pluginJs],
		["styles.css", stylesCss],
		["obsidian_askpass.sh", askpassScript],
		// Force the pure-JS backend. On desktop Obsidian Git defaults to
		// simple-git, which shells out to a `git` binary that Obsidian's
		// environment often cannot find; the resulting failure surfaces as
		// "Cannot read properties of undefined (reading 'init')". The JS
		// backend needs no system dependency and behaves the same everywhere.
		["data.json", JSON.stringify({ useSimpleGit: false }, null, 2)],
	];

	for (const [name, content] of files) {
		await adapter.write(`${directory}/${name}`, content);
	}
}

function delay(ms: number): Promise<void> {
	return new Promise((resolve) => window.setTimeout(resolve, ms));
}
