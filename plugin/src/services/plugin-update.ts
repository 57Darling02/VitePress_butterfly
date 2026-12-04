import type { App } from "obsidian";

import { GitHubClient } from "./github";
import { THEME_SOURCE_REPO } from "./blog";

/** Runtime files Obsidian loads from a plugin directory. */
const PLUGIN_FILES = ["main.js", "manifest.json", "styles.css"];

export interface PluginRelease {
	readonly version: string;
	readonly contents: ReadonlyMap<string, string>;
}

export interface PluginUpdateResult {
	readonly currentVersion: string;
	readonly latestVersion: string;
	readonly updated: boolean;
}

/**
 * Downloads the newest plugin runtime from the theme repository's release.
 *
 * A release ships the template and the plugin together, so this is the same
 * channel users install from — no separate plugin repository to keep in sync.
 * Everything is fetched into memory first: writing a partially downloaded set
 * of files would leave a directory whose main.js and manifest.json disagree,
 * which is both hard to diagnose and hard to undo.
 */
export async function fetchPluginRelease(client: GitHubClient): Promise<PluginRelease> {
	const release = await client.getLatestRelease(THEME_SOURCE_REPO);

	const manifestAsset = release.assets.find((asset) => asset.name === "manifest.json");
	if (!manifestAsset) {
		throw new Error("最新版本缺少 manifest.json，请稍后重试。");
	}
	const manifestText = await client.downloadReleaseAsset(manifestAsset.downloadUrl);
	const version = readVersion(manifestText);
	if (!version) {
		throw new Error("最新版本的 manifest.json 无法解析。");
	}

	const contents = new Map<string, string>();
	for (const file of PLUGIN_FILES) {
		const asset = release.assets.find((candidate) => candidate.name === file);
		if (!asset) {
			throw new Error(`最新版本缺少 ${file}，请稍后重试。`);
		}
		contents.set(file, await client.downloadReleaseAsset(asset.downloadUrl));
	}

	return { version, contents };
}

/**
 * Replaces this plugin's runtime with the latest release.
 *
 * `data.json` is never touched, so settings survive. The caller is responsible
 * for telling the user that a reload is required: the running code stays in
 * memory until Obsidian restarts the plugin.
 */
export async function updatePluginRuntime(
	app: App,
	client: GitHubClient,
	pluginId: string,
	currentVersion: string,
): Promise<PluginUpdateResult> {
	const release = await fetchPluginRelease(client);
	if (release.version === currentVersion) {
		return { currentVersion, latestVersion: release.version, updated: false };
	}

	const directory = `${app.vault.configDir}/plugins/${pluginId}`;
	for (const [file, content] of release.contents) {
		await app.vault.adapter.write(`${directory}/${file}`, content);
	}

	return { currentVersion, latestVersion: release.version, updated: true };
}

function readVersion(manifestText: string): string | null {
	try {
		const parsed = JSON.parse(manifestText) as { version?: unknown };
		return typeof parsed.version === "string" ? parsed.version : null;
	} catch {
		return null;
	}
}
