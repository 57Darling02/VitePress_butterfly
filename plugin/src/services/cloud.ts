import { Notice, type App } from "obsidian";

import type { PluginSettings } from "../settings";
import {
	GitHubApiError,
	GitHubClient,
	type GitHubRepositoryRef,
} from "./github";

import { ObsidianGitVaultGit } from "./vault-git";
import { DEFAULT_BRANCH, type VaultState } from "./vault-state";
import { authenticatedGitHubUrl, validateRepoName } from "../utils/repo";

export interface CloudActionResult {
	readonly repository: GitHubRepositoryRef;
	readonly created: boolean;
	readonly pushed: boolean;
	readonly pulled: boolean;
	readonly warning?: string;
}

export interface CloudRepositoryDeps {
	readonly app: App;
	getSettings(): PluginSettings;
	saveSettings(changes: Partial<PluginSettings>): Promise<void>;
	createClient(pat: string): GitHubClient;
}

/**
 * Makes the private cloud repository match this vault.
 *
 * All operations are idempotent and express a *goal* ("the vault is backed by
 * the cloud") rather than a step number. Which operation to run is decided by
 * `ensure()` from a fresh probe, so a retry after a network failure always
 * lands in the right branch without any persisted progress marker.
 */
export class CloudRepository {
	constructor(private readonly deps: CloudRepositoryDeps) {}

	/** Creates the repository when missing, then makes local and cloud agree. */
	async ensure(state: VaultState, options: { overwrite?: boolean } = {}): Promise<CloudActionResult> {
		const pat = this.requirePat();

		const cloud = state.cloud;
		if (!cloud) {
			throw new Error("还没有确定云端仓库名。请先填写或从本地 Git 远程自动识别。");
		}

		if (!cloud.exists) {
			return this.createAndUpload(cloud.repository, pat);
		}

		// An existing repository only needs its secrets when content already
		// agrees; every content-changing path is explicit.
		if (cloud.empty) {
			return this.upload(cloud.repository, pat, { force: false, created: false });
		}
		if (cloud.sync === "remote-ahead" || !state.local.hasCommit) {
			return this.download(cloud.repository, pat);
		}
		if (cloud.sync === "local-ahead" || options.overwrite) {
			return this.upload(cloud.repository, pat, {
				force: options.overwrite === true,
				created: false,
			});
		}
		return this.configure(cloud.repository);
	}

	/** Creates the private repository and uploads the vault. */
	private async createAndUpload(
		repository: GitHubRepositoryRef,
		pat: string,
	): Promise<CloudActionResult> {
		const client = this.deps.createClient(pat);
		// The local commit is prepared *before* the remote exists: a local Git
		// failure then never leaves an empty repository behind.
		const git = await this.prepareCommit(repository, pat);

		let created = false;
		try {
			await client.createRepository({ name: repository.name, private: true, autoInit: false });
			created = true;
		} catch (error) {
			// A timed-out creation can still have succeeded. Probing is the
			// whole point of this design: no marker is needed to recover.
			if (!(await this.repositoryExists(client, repository))) {
				throw error;
			}
		}

		await this.push(git, repository, pat, { force: false });
		return {
			repository,
			created,
			pushed: true,
			pulled: false,
		};
	}

	private async upload(
		repository: GitHubRepositoryRef,
		pat: string,
		options: { force: boolean; created: boolean },
	): Promise<CloudActionResult> {
		const client = this.deps.createClient(pat);
		const git = await this.prepareCommit(repository, pat);
		await this.push(git, repository, pat, { force: options.force });
		return {
			repository,
			created: options.created,
			pushed: true,
			pulled: false,
		};
	}

	/** Downloads the cloud history into a vault that has none (or is behind). */
	private async download(
		repository: GitHubRepositoryRef,
		pat: string,
	): Promise<CloudActionResult> {
		const client = this.deps.createClient(pat);
		const git = await this.requireGit(repository, pat);

		await git.init();
		await git.setRemote("origin", authenticatedGitHubUrl(repository, pat));
		await git.fetch("origin");

		if (await git.hasCommit()) {
			// Local history exists: merge the remote branch instead of checking
			// it out, which would either discard commits or abort on conflicts.
			await git.setConfig("branch.main.remote", "origin");
			await git.setConfig("branch.main.merge", `refs/heads/${DEFAULT_BRANCH}`);
			await git.pull();
		} else {
			// Empty vault: adopt the remote branch as the local one.
			await git.checkoutRemote(DEFAULT_BRANCH, "origin");
			await git.setConfig("branch.main.remote", "origin");
			await git.setConfig("branch.main.merge", `refs/heads/${DEFAULT_BRANCH}`);
		}

		return {
			repository,
			created: false,
			pushed: false,
			pulled: true,
		};
	}

	/** Writes `BLOG_REPO` and `PAT` without touching content. */
	/** Nothing to do: content already matches the remote. */
	private async configure(repository: GitHubRepositoryRef): Promise<CloudActionResult> {
		return {
			repository,
			created: false,
			pushed: false,
			pulled: false,
		};
	}

	// ------------------------------------------------------------------
	// Local Git
	// ------------------------------------------------------------------

	/** Commits the working tree and guarantees a `main` branch with a HEAD. */
	/**
	 * Commits the working tree so there is something to push.
	 *
	 * Repository creation, identity and branch normalisation belong to local
	 * preparation; this step only records the current state.
	 */
	private async prepareCommit(
		repository: GitHubRepositoryRef,
		pat: string,
	): Promise<ObsidianGitVaultGit> {
		const git = await this.requireGit(repository, pat);

		if (await git.hasCommit()) {
			const status = await git.status();
			if (status.all.length > 0) {
				await git.commitAll("chore: 同步云端仓库");
			}
		} else {
			try {
				await git.commitAll("chore: 初始化云端仓库");
			} catch {
				// Empty vault: handled by the check below.
			}
		}

		if (!(await git.hasCommit())) {
			throw new Error("当前 Vault 没有可上传的文件，请至少保留一个未被 .gitignore 排除的文件。");
		}

		const branch = await git.branchInfo();
		if (branch.current !== DEFAULT_BRANCH) {
			throw new Error(
				`当前位于 ${branch.current ?? "未知"} 分支，上传需要 main。请先在本地准备中完成初始化。`,
			);
		}
		return git;
	}

	private async push(
		git: ObsidianGitVaultGit,
		repository: GitHubRepositoryRef,
		pat: string,
		options: { force: boolean },
	): Promise<void> {
		try {
			await git.setRemote("origin", authenticatedGitHubUrl(repository, pat));
			if (options.force) {
				await this.forcePush(git, repository);
			} else {
				await git.updateUpstreamBranch(`origin/${DEFAULT_BRANCH}`);
			}
		} catch (error) {
			const suffix = options.force
				? "请重试；若仍失败，请检查远端仓库是否可写。"
				: "如果远端已有本地没有的提交，请改用「以本地覆盖远端」。";
			throw new Error(`云端上传中断：${errorText(error)}。${suffix}`);
		}

		// The push already succeeded; a reload failure must not make the user
		// repeat a successful upload.
		try {
			await git.reload();
		} catch {
			new Notice("内容已上传；obsidian-git 刷新失败，请稍后重启 Obsidian。", 8_000);
		}
	}

	/**
	 * Uploads the local commit to a temporary branch, then force-updates
	 * `main` through the GitHub ref API. Works with both obsidian-git engines
	 * without bundling another Git implementation.
	 */
	private async forcePush(
		git: ObsidianGitVaultGit,
		repository: GitHubRepositoryRef,
	): Promise<void> {
		const localSha = await git.resolveHead();
		const temporaryBranch = `vpb-sync-${DEFAULT_BRANCH}-${localSha.slice(0, 12)}`;
		const client = this.deps.createClient(this.requirePat());

		try {
			await client.deleteBranch(repository, temporaryBranch).catch((error: unknown) => {
				if (!(error instanceof GitHubApiError && error.status === 404)) {
					throw error;
				}
			});
			await git.push("origin", DEFAULT_BRANCH, temporaryBranch);
			await client.forceUpdateBranch(repository, DEFAULT_BRANCH, localSha);
			await git.setConfig("branch.main.remote", "origin");
			await git.setConfig("branch.main.merge", `refs/heads/${DEFAULT_BRANCH}`);
		} finally {
			// A failed cleanup is harmless: the retry removes this reserved
			// branch before uploading again.
			await client.deleteBranch(repository, temporaryBranch).catch(() => undefined);
		}
	}

	private async requireGit(
		repository: GitHubRepositoryRef,
		pat: string,
	): Promise<ObsidianGitVaultGit> {
		const git = ObsidianGitVaultGit.fromApp(this.deps.app);
		if (!git) {
			throw new Error("未检测到已启用的 obsidian-git，请先在第三方插件中启用 Git 插件。");
		}
		git.setCredentials(repository.owner, pat);
		await git.ensureReady();
		return git;
	}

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

function errorText(error: unknown): string {
	return error instanceof Error && error.message ? error.message : String(error);
}
