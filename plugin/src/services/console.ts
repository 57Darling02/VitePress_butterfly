import type { App } from "obsidian";

import type { PluginSettings } from "../settings";
import { BlogRepository, type BlogActionResult } from "./blog";
import { CloudRepository, type CloudActionResult } from "./cloud";
import { RepositoryConnection, type ConnectionResult } from "./connection";
import { DeploymentMonitor } from "./deployment";
import { GitHubClient } from "./github";
import { ensureGitEngine, type GitEngineResult } from "./git-engine";
import { commitLocalChanges, ensureLocalRepository } from "./local-repo";
import { ensureTemplateFiles } from "./template";
import { fetchTemplateFiles, type TemplateFetchResult } from "./template-fetch";
import { updatePluginRuntime, type PluginUpdateResult } from "./plugin-update";
import { ensureVaultConfig, type VaultConfigResult } from "./vault-config";
import { VaultStateProbe, type VaultState } from "./vault-state";

export interface ConsoleDeps {
	readonly app: App;
	getSettings(): PluginSettings;
	saveSettings(changes: Partial<PluginSettings>): Promise<void>;
	pluginVersion: string;
	/** This plugin's manifest id, used to locate its own directory. */
	readonly pluginId: string;
	/** Injected by tests; production always talks to the real GitHub API. */
	readonly createClient?: (pat: string) => GitHubClient;
}

/**
 * Coordinates the console.
 *
 * Every operation starts from a fresh probe and touches exactly one target:
 * the GitHub connection, the cloud repository or the blog shell. There is no
 * persisted progress and no multi-step routine, so an interrupted action is
 * simply retried, and working on the cloud never has blog side effects.
 */
export class ConsoleController {
	private readonly probe: VaultStateProbe;
	private readonly cloud: CloudRepository;
	private readonly blog: BlogRepository;
	private readonly connection: RepositoryConnection;
	private readonly monitor: DeploymentMonitor;
	private readonly createClient: (pat: string) => GitHubClient;

	constructor(private readonly deps: ConsoleDeps) {
		const createClient = deps.createClient ?? ((pat: string): GitHubClient => new GitHubClient(pat));
		this.createClient = createClient;
		this.probe = new VaultStateProbe({ ...deps, createClient });
		this.cloud = new CloudRepository({ ...deps, createClient });
		this.blog = new BlogRepository({ ...deps, createClient });
		this.connection = new RepositoryConnection({ ...deps, createClient });
		this.monitor = new DeploymentMonitor({
			getSettings: deps.getSettings,
			saveSettings: deps.saveSettings,
			getBlog: () => this.blog,
			canQuery: () => this.canQuery(),
		});
	}

	/** Installed plugin version, shown in the status card. */
	get version(): string {
		return this.deps.pluginVersion;
	}

	/** Fresh probe of GitHub and local Git; never cached across calls. */
	state(): Promise<VaultState> {
		return this.probe.probe();
	}

	/** Installs and enables the bundled Git engine when it is missing. */
	async installGitEngine(): Promise<GitEngineResult> {
		return ensureGitEngine(this.deps.app);
	}

	/**
	 * Prepares this vault for publishing: Obsidian settings, the files a
	 * content repository needs, and the Git repository itself. Local only —
	 * no network, no remote changes.
	 */
	async prepareLocal(
		login?: string,
	): Promise<VaultConfigResult & {
		created: string[];
		templateSkipped: string[];
		templateFallback: boolean;
	}> {
		// Each step names itself on failure: a bare error is impossible to tell
		// apart from a file, settings or repository problem.
		const config = await step("对齐编辑器设置", () => ensureVaultConfig(this.deps.app));
		const template = await step("拉取模板", () => this.pullTemplate());
		// Guarantees the files publishing needs, including the ones the template
		// does not carry (public/.gitkeep keeps an empty directory in Git).
		const created = await step("补齐发布文件", () => ensureTemplateFiles(this.deps.app));

		// The committer identity only labels local commits; the login is used
		// when known so commits match the GitHub account that will receive them.
		const name = login?.trim() || "obsidian";
		await step("初始化 Git 仓库", () => ensureLocalRepository(this.deps.app, {
			name,
			email: `${name}@users.noreply.github.com`,
		}));
		// Files created above must be tracked before any remote operation:
		// otherwise the first fetch collides with them.
		await step("提交初始内容", () => commitLocalChanges(this.deps.app, "chore: 初始化博客环境"));

		return {
			...config,
			created: Array.from(new Set([...template.created, ...created])),
			templateSkipped: template.skipped,
			templateFallback: template.fallback,
		};
	}

	/**
	 * Pulls the vault template from the theme repository.
	 *
	 * Falls back to the locally generated minimum when the template cannot be
	 * reached: a network hiccup must not block setup on a vault that only needs
	 * the three required files.
	 */
	private async pullTemplate(): Promise<TemplateFetchResult & { fallback: boolean }> {
		const pat = this.deps.getSettings().pat.trim();
		if (!pat) {
			return { created: [], skipped: [], fallback: true };
		}
		try {
			const result = await fetchTemplateFiles(this.deps.app, this.createClient(pat));
			return { ...result, fallback: false };
		} catch {
			return { created: [], skipped: [], fallback: true };
		}
	}

	/**
	 * Makes only the cloud repository match this vault.
	 *
	 * Deliberately narrow: uploading content must never create the blog
	 * repository or rewrite the site, so each panel performs exactly the
	 * operation it advertises.
	 */
	async ensureCloud(options: { overwrite?: boolean } = {}): Promise<CloudActionResult> {
		const state = await this.requireConnected();
		return this.cloud.ensure(state, options);
	}

	/** Makes only the blog shell match the theme, then triggers a build. */
	async ensureBlog(options: { updateTheme?: boolean } = {}): Promise<BlogActionResult> {
		const state = await this.requireConnected();
		const result = await this.blog.ensure(state, options);
		await this.triggerDeploy("配置完成");
		return result;
	}

	/**
	 * Wires the two repositories together: mutual secrets, Pages, Actions
	 * permissions and the first build. Requires both to exist.
	 */
	/**
	 * Rewrites the variables that make the two repositories refer to each
	 * other, enables Actions and Pages, then triggers a build.
	 *
	 * Deliberately narrow: rewriting a connection is a routine repair after
	 * renaming a repository or changing the PAT, and must not silently move the
	 * site to a newer theme. That is what `updateAll` is for.
	 */
	async connectRepositories(): Promise<ConnectionResult> {
		const state = await this.requireConnected();
		const result = await this.connection.link(state);
		const settings = this.deps.getSettings();
		await this.deps.saveSettings({
			linkedCloudRepo: (state.cloud?.repository.name ?? settings.cloudRepo).trim(),
			linkedBlogRepo: (state.blog?.repository.name ?? settings.blogRepo).trim(),
		});
		// link() already dispatched the build; record it so the monitor polls.
		if (result.dispatched) {
			await this.monitor.recordTrigger("建立连接", Date.now());
			void this.monitor.refresh();
		}
		return result;
	}

	/**
	 * Moves the plugin runtime and the blog shell to the newest release.
	 *
	 * They ship from the same tag, so upgrading one without the other leaves a
	 * half-updated install: the shell would keep building with an older theme
	 * than the plugin was written against. The runtime is replaced first —
	 * if that fails, the shell is left untouched.
	 */
	async updateAll(): Promise<{
		plugin: PluginUpdateResult;
		theme: { updated: boolean; ref: string } | null;
	}> {
		const pat = this.deps.getSettings().pat.trim();
		if (!pat) throw new Error("请先连接 GitHub。");
		const client = this.createClient(pat);

		const plugin = await updatePluginRuntime(
			this.deps.app,
			client,
			this.deps.pluginId,
			this.deps.pluginVersion,
		);

		// Nothing to align when no blog shell exists yet.
		const state = await this.probe.probe();
		if (!state.blog?.hasWorkflow) {
			return { plugin, theme: null };
		}

		const before = state.blog.themeRef;
		const shell = await this.blog.ensure(state, { updateTheme: true });
		return { plugin, theme: { updated: before !== shell.themeRef, ref: shell.themeRef } };
	}

	async triggerDeploy(message: string): Promise<void> {
		const triggeredAt = await this.blog.triggerDeploy();
		await this.monitor.recordTrigger(message, triggeredAt);
		void this.monitor.refresh();
	}

	refreshDeployment(force = false) {
		return this.monitor.refresh(force);
	}

	getDeployment(): DeploymentMonitor {
		return this.monitor;
	}

	canQuery(): boolean {
		const settings = this.deps.getSettings();
		return Boolean(settings.pat.trim() && settings.blogRepo.trim());
	}

	private async requireConnected(): Promise<VaultState> {
		const state = await this.probe.probe();
		if (state.pat.kind !== "valid") {
			throw new Error(
				state.pat.kind === "missing"
					? "请先连接 GitHub。"
					: `PAT 校验失败：${state.pat.message ?? "未知错误"}`,
			);
		}
		if (!state.cloud) {
			throw new Error("请先设置云端仓库名。");
		}
		return state;
	}
}

/** Runs a preparation step, reporting which one failed. */
async function step<T>(label: string, work: () => Promise<T>): Promise<T> {
	try {
		return await work();
	} catch (error) {
		const message = error instanceof Error && error.message ? error.message : String(error);
		throw new Error(`${label}失败：${message}`);
	}
}
