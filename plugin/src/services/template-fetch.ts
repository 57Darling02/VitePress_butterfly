import type { App } from "obsidian";

import { GitHubClient, type GitHubRepositoryRef } from "./github";

/** The theme repository holds the vault template under `template/`. */
const TEMPLATE_SOURCE: GitHubRepositoryRef = {
	owner: "57Darling02",
	name: "VitePress_butterfly",
};
const TEMPLATE_BRANCH = "main";
const TEMPLATE_PREFIX = "template/";
/** Obsidian configuration is per-device and must never be copied in. */
const EXCLUDED_PREFIX = `${TEMPLATE_PREFIX}.obsidian/`;

const BINARY_EXTENSIONS = new Set([
	".png", ".jpg", ".jpeg", ".gif", ".webp", ".bmp", ".ico", ".avif",
	".woff", ".woff2", ".ttf", ".otf", ".pdf", ".zip",
]);

export interface TemplateFetchResult {
	/** Files written to the vault. */
	readonly created: string[];
	/** Files left alone because the vault already had them. */
	readonly skipped: string[];
}

/**
 * Copies the published vault template into this vault.
 *
 * The template is the single source of truth for what a fresh content vault
 * looks like, so the plugin does not have to ship copies of `site_config.yml`
 * or the trigger workflow.
 *
 * Two rules keep this safe on a vault that is already in use:
 *  - existing files are never overwritten, so a user's own `README.md` or
 *    notes are not replaced by template content;
 *  - `.obsidian/` is excluded even if it reappears upstream, because copying
 *    editor settings would clobber the local configuration.
 *
 * Paths are fetched through the Git API rather than a clone, so the local
 * repository's history starts with the user's own first commit.
 */
export async function fetchTemplateFiles(
	app: App,
	client: GitHubClient,
): Promise<TemplateFetchResult> {
	const entries = await client.getTree(TEMPLATE_SOURCE, TEMPLATE_BRANCH);
	const files = entries.filter((entry) => entry.type === "blob"
		&& entry.path.startsWith(TEMPLATE_PREFIX)
		&& !entry.path.startsWith(EXCLUDED_PREFIX));

	const created: string[] = [];
	const skipped: string[] = [];

	for (const file of files) {
		const relative = file.path.slice(TEMPLATE_PREFIX.length);
		if (!relative || relative.endsWith("/")) continue;

		if (await app.vault.adapter.exists(relative)) {
			skipped.push(relative);
			continue;
		}

		const base64 = await client.getBlobBase64(TEMPLATE_SOURCE, file.sha);
		await ensureParentFolder(app, relative);

		if (isBinary(relative)) {
			await app.vault.adapter.writeBinary(relative, base64ToBytes(base64).buffer as ArrayBuffer);
		} else {
			await app.vault.adapter.write(relative, decodeUtf8(base64ToBytes(base64)));
		}
		created.push(relative);
	}

	return { created, skipped };
}

async function ensureParentFolder(app: App, path: string): Promise<void> {
	const index = path.lastIndexOf("/");
	if (index < 0) return;
	const folder = path.slice(0, index);
	if (await app.vault.adapter.exists(folder)) return;
	await app.vault.createFolder(folder).catch(() => undefined);
}

function isBinary(path: string): boolean {
	const dot = path.lastIndexOf(".");
	if (dot < 0) return false;
	return BINARY_EXTENSIONS.has(path.slice(dot).toLowerCase());
}

function base64ToBytes(base64: string): Uint8Array {
	const binary = atob(base64);
	const bytes = new Uint8Array(binary.length);
	for (let index = 0; index < binary.length; index += 1) {
		bytes[index] = binary.charCodeAt(index);
	}
	return bytes;
}

function decodeUtf8(bytes: Uint8Array): string {
	return new TextDecoder("utf-8").decode(bytes);
}
