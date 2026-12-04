import { type App } from "obsidian";

import type { PluginSettings } from "../settings";
import {
	GitHubApiError,
	GitHubClient,
	type GitHubRepositoryRef,
	type GitHubWorkflowRun,
} from "./github";
import {
	BLOG_WORKFLOW_YAML,
	THEME_REF_PLACEHOLDER,
} from "./blog-workflow";
import {
	DEFAULT_BRANCH,
	type VaultState,
} from "./vault-state";
import { validateRepoName } from "../utils/repo";

export const DEPLOY_WORKFLOW_PATH = ".github/workflows/deploy.yml";

/** The theme repository: source of the theme, its releases and the plugin runtime. */
export const THEME_SOURCE_REPO: GitHubRepositoryRef = {
	owner: "57Darling02",
	name: "VitePress_butterfly",
};


export interface BlogActionResult {
	readonly repository: GitHubRepositoryRef;
	readonly created: boolean;
	readonly themeRef: string;
}

export interface BlogServiceDeps {
	readonly app: App;
	getSettings(): PluginSettings;
	saveSettings(changes: Partial<PluginSettings>): Promise<void>;
	createClient(pat: string): GitHubClient;
	pluginVersion: string;
}

/**
 * Makes the public blog shell match the theme.
 *
 * The shell holds exactly one file, so "configure" and "update the theme" are
 * the same operation: rewrite the pinned ref. There is no content to protect,
 * which is why an existing blog repository never needs a destructive choice.
 */
export class BlogRepository {
	constructor(private readonly deps: BlogServiceDeps) {}

	/** Creates or aligns the shell, writes secrets, enables Pages. */
	async ensure(state: VaultState, options: { updateTheme?: boolean } = {}): Promise<BlogActionResult> {
		const pat = this.requirePat();
		const login = state.login;
		if (!login) throw new Error("请先完成 PAT 连通性检测。");

		const blog = state.blog;
		if (!blog) throw new Error("还没有确定博客仓库名。");

		const client = this.deps.createClient(pat);
		const themeSha = await this.themeHead(client);
		let created = false;

		if (!blog.exists) {
			created = await this.createShell(client, blog.repository, themeSha);
		} else if (created === false && (options.updateTheme || !blog.hasWorkflow)) {
			await this.writeShell(client, blog.repository, themeSha);
		}

		return { repository: blog.repository, created, themeRef: themeSha };
	}

	/** Updates the pinned theme commit, then lets the content push rebuild. */
	async updateTheme(): Promise<{ themeSha: string }> {
		const pat = this.requirePat();
		const settings = this.deps.getSettings();
		const client = this.deps.createClient(pat);
		const login = (await client.getAuthenticatedUser()).login;
		const blog = { owner: login, name: validateRepoName(settings.blogRepo.trim(), "博客仓库") };

		const themeSha = await this.themeHead(client);
		if (this.isThemeSource(blog)) {
			throw new Error("当前博客仓库就是主题仓库（演示站模式），主题更新已禁用。");
		}
		await this.writeShell(client, blog, themeSha);
		return { themeSha };
	}

	/** Dispatches a rebuild; returns the trigger timestamp for run matching. */
	async triggerDeploy(): Promise<number> {
		const pat = this.requirePat();
		const settings = this.deps.getSettings();
		const client = this.deps.createClient(pat);
		const login = (await client.getAuthenticatedUser()).login;
		await client.dispatchRepositoryEvent(
			{ owner: login, name: validateRepoName(settings.blogRepo.trim(), "博客仓库") },
			"contents-updated",
		);
		return Date.now();
	}

	async getDeploymentRuns(): Promise<GitHubWorkflowRun[]> {
		const pat = this.requirePat();
		const settings = this.deps.getSettings();
		const client = this.deps.createClient(pat);
		const login = (await client.getAuthenticatedUser()).login;
		return client.getWorkflowRuns(
			{ owner: login, name: validateRepoName(settings.blogRepo.trim(), "博客仓库") },
			{ branch: DEFAULT_BRANCH, path: DEPLOY_WORKFLOW_PATH, perPage: 20 },
		);
	}

	/**
	 * Demo-site mode: the configured blog repository *is* the theme repository,
	 * so rewriting its workflow into the shell template would break it.
	 */
	isThemeSource(blog: GitHubRepositoryRef): boolean {
		return blog.name.toLowerCase() === THEME_SOURCE_REPO.name.toLowerCase()
			&& blog.owner.toLowerCase() === THEME_SOURCE_REPO.owner.toLowerCase();
	}

	// ------------------------------------------------------------------
	// Shell
	// ------------------------------------------------------------------

	/**
	 * Theme commit to pin.
	 *
	 * Prefers the newest published release: `main` carries unreleased work, and
	 * building an unpublished commit makes a deployed site impossible to
	 * correlate with any version. Falls back to the branch head while the theme
	 * repository has no release yet.
	 */
	private async themeHead(client: GitHubClient): Promise<string> {
		try {
			const release = await client.getLatestRelease(THEME_SOURCE_REPO);
			return (await client.getBranchHead(THEME_SOURCE_REPO, release.tagName)).sha;
		} catch {
			return (await client.getBranchHead(THEME_SOURCE_REPO, DEFAULT_BRANCH)).sha;
		}
	}

	/** Creates the repository, then commits the shell as its first content. */
	private async createShell(
		client: GitHubClient,
		repository: GitHubRepositoryRef,
		themeSha: string,
	): Promise<boolean> {
		try {
			await client.createRepository({ name: repository.name, private: false, autoInit: true });
			await this.writeShell(client, repository, themeSha);
			return true;
		} catch (error) {
			// A timed-out creation can still have succeeded; the next probe
			// observes the repository and the retry only writes the shell.
			if (await this.repositoryExists(client, repository)) {
				await this.writeShell(client, repository, themeSha);
				return false;
			}
			throw error;
		}
	}

	private async writeShell(
		client: GitHubClient,
		repository: GitHubRepositoryRef,
		themeSha: string,
	): Promise<void> {
		const shell = BLOG_WORKFLOW_YAML.replace(THEME_REF_PLACEHOLDER, themeSha);
		const existing = await client.getFileContent(repository, DEPLOY_WORKFLOW_PATH).catch(() => null);
		if (existing && decodeBase64(existing.content) === shell) {
			return;
		}
		await client.writeFileContent(
			repository,
			DEPLOY_WORKFLOW_PATH,
			shell,
			`chore: 钉定主题 ${themeSha.slice(0, 7)}`,
			existing?.sha,
		);
	}

	private async readPinnedRef(client: GitHubClient): Promise<string | null> {
		const settings = this.deps.getSettings();
		const login = (await client.getAuthenticatedUser()).login;
		const blog = { owner: login, name: validateRepoName(settings.blogRepo.trim(), "博客仓库") };
		const file = await client.getFileContent(blog, DEPLOY_WORKFLOW_PATH).catch(() => null);
		if (!file) return null;
		return decodeBase64(file.content).match(/ref:\s+([0-9a-f]{40})/)?.[1] ?? null;
	}

	// ------------------------------------------------------------------
	// Secrets
	// ------------------------------------------------------------------

	// ------------------------------------------------------------------
	// Helpers
	// ------------------------------------------------------------------

	private async repositoryExists(
		client: GitHubClient,
		repository: GitHubRepositoryRef,
	): Promise<boolean> {
		try {
			await client.getRepository(repository);
			return true;
		} catch (error) {
			if (error instanceof GitHubApiError && error.status === 404) {
				return false;
			}
			throw error;
		}
	}

	private requirePat(): string {
		const pat = this.deps.getSettings().pat.trim();
		if (!pat) throw new Error("请先填写 GitHub PAT。");
		return pat;
	}
}

function decodeBase64(value: string): string {
	return atob(value.replace(/\s+/g, ""));
}

function parseManifestVersion(source: string): string {
	try {
		const parsed = JSON.parse(source) as { version?: unknown };
		return typeof parsed.version === "string" ? parsed.version : "";
	} catch {
		return "";
	}
}

function errorText(error: unknown): string {
	return error instanceof Error && error.message ? error.message : String(error);
}
