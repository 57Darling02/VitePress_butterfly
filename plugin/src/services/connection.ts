import type { App } from "obsidian";

import type { PluginSettings } from "../settings";
import { GitHubApiError, GitHubClient, type GitHubRepositoryRef } from "./github";
import type { VaultState } from "./vault-state";
import { validateRepoName } from "../utils/repo";

export interface ConnectionResult {
	readonly cloudSecrets: boolean;
	readonly blogSecrets: boolean;
	readonly pagesReady: boolean;
	readonly vercelConfigured: boolean;
	readonly dispatched: boolean;
	readonly warnings: string[];
}

export interface ConnectionDeps {
	readonly app: App;
	getSettings(): PluginSettings;
	createClient(pat: string): GitHubClient;
}

/**
 * Wires the two repositories together.
 *
 * The secrets are mutually referential — the cloud repository needs
 * `BLOG_REPO` to dispatch a build, the blog repository needs `WIKI_URL` to
 * fetch content — so they are written only once both repositories exist and
 * hold their content. Writing them earlier produces a half-connected state
 * that silently breaks when either name changes.
 *
 * Everything a user would otherwise have to click through on github.com is
 * done here: secrets, Pages source, and Actions permissions.
 */
export class RepositoryConnection {
	constructor(private readonly deps: ConnectionDeps) {}

	async link(state: VaultState): Promise<ConnectionResult> {
		const cloud = state.cloud;
		const blog = state.blog;
		if (!cloud?.exists || !blog?.exists) {
			throw new Error("两个仓库都存在后才能建立连接。");
		}

		const pat = this.requirePat();
		const client = this.deps.createClient(pat);
		const login = state.login ?? (await client.getAuthenticatedUser()).login;
		const warnings: string[] = [];

		const cloudSecrets = await this.writeCloudSecrets(client, cloud.repository, login, blog.repository.name, pat);
		const blogSecrets = await this.writeBlogSecrets(client, blog.repository, login, cloud.repository.name, pat);

		// Actions must be allowed before anything can be dispatched. A policy
		// can still forbid it, which is reported rather than swallowed.
		for (const repository of [cloud.repository, blog.repository]) {
			try {
				await client.ensureActionsEnabled(repository);
			} catch (error) {
				warnings.push(
					`${repository.name} 无法自动启用 Actions：${describe(error)}。请在仓库 Settings → Actions 中允许执行工作流。`,
				);
			}
		}

		let pagesReady = blog.pagesConfigured;
		if (!pagesReady) {
			try {
				await client.configurePages(blog.repository);
				pagesReady = true;
			} catch (error) {
				warnings.push(`Pages 未能自动配置：${describe(error)}。请在仓库 Settings → Pages 中选择 GitHub Actions。`);
			}
		}

		let dispatched = false;
		try {
			await client.dispatchRepositoryEvent(blog.repository, "contents-updated");
			dispatched = true;
		} catch (error) {
			warnings.push(`首次构建触发失败：${describe(error)}。可稍后在控制台重新触发。`);
		}

		return {
			cloudSecrets,
			blogSecrets,
			pagesReady,
			vercelConfigured: this.vercelConfigured(),
			dispatched,
			warnings,
		};
	}

	private async writeCloudSecrets(
		client: GitHubClient,
		cloud: GitHubRepositoryRef,
		login: string,
		blogName: string,
		pat: string,
	): Promise<boolean> {
		try {
			await client.setActionsSecrets(cloud, {
				BLOG_REPO: `${login}/${validateRepoName(blogName, "博客仓库")}`,
				PAT: pat,
			});
			return true;
		} catch (error) {
			if (error instanceof GitHubApiError && error.status === 404) {
				throw new Error("云端仓库不存在或无权访问，请重新检测后重试。");
			}
			throw error;
		}
	}

	private async writeBlogSecrets(
		client: GitHubClient,
		blog: GitHubRepositoryRef,
		login: string,
		cloudName: string,
		pat: string,
	): Promise<boolean> {
		const secrets: Record<string, string> = {
			WIKI_URL: `https://github.com/${login}/${validateRepoName(cloudName, "云端仓库")}.git`,
			PAT: pat,
		};
		// Optional Vercel deployment: all three or nothing, so a manual Vercel
		// configuration in the repository stays untouched.
		const settings = this.deps.getSettings();
		if (this.vercelConfigured()) {
			secrets.VERCEL_TOKEN = settings.vercelToken.trim();
			secrets.VERCEL_ORG_ID = settings.vercelOrgId.trim();
			secrets.VERCEL_PROJECT_ID = settings.vercelProjectId.trim();
		}

		try {
			await client.setActionsSecrets(blog, secrets);
			return true;
		} catch (error) {
			if (error instanceof GitHubApiError && error.status === 404) {
				throw new Error("博客仓库不存在或无权访问，请重新检测后重试。");
			}
			throw error;
		}
	}

	private vercelConfigured(): boolean {
		const settings = this.deps.getSettings();
		return Boolean(
			settings.vercelToken.trim()
			&& settings.vercelOrgId.trim()
			&& settings.vercelProjectId.trim(),
		);
	}

	private requirePat(): string {
		const pat = this.deps.getSettings().pat.trim();
		if (!pat) throw new Error("请先连接 GitHub。");
		return pat;
	}
}

function describe(error: unknown): string {
	return error instanceof Error && error.message ? error.message : String(error);
}
