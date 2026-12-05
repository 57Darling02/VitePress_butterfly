import type { App } from "obsidian";

import { DEFAULT_BRANCH } from "./vault-state";
import { ObsidianGitVaultGit } from "./vault-git";

export interface LocalRepoIdentity {
	readonly name: string;
	readonly email: string;
}

/**
 * Initialises the Git repository that backs this vault.
 *
 * Creating a repository is a local operation with no network involved, so it
 * belongs to local preparation rather than to the cloud upload that happens to
 * need it. Idempotent: an existing repository only gets its committer identity
 * refreshed and its branch normalised to `main`.
 */
export async function ensureLocalRepository(
	app: App,
	identity: LocalRepoIdentity,
): Promise<void> {
	const git = ObsidianGitVaultGit.fromApp(app);
	if (!git) {
		throw new Error("未检测到已启用的 obsidian-git，请先在第三方插件中启用 Git 插件。");
	}
	await git.ensureReady();

	await git.init();
	await git.setConfig("user.name", identity.name);
	await git.setConfig("user.email", identity.email);

	const branch = await git.branchInfo();
	if (!branch.current) {
		throw new Error("本地 Git 未生成有效分支，请重启 Obsidian 后重试。");
	}

	if (branch.current !== DEFAULT_BRANCH) {
		if (branch.branches.includes(DEFAULT_BRANCH)) {
			throw new Error(
				`当前位于 ${branch.current} 分支，但本地已存在 main 分支；请先在 obsidian-git 中切换到 main 后重试。`,
			);
		}
		await git.createBranch(DEFAULT_BRANCH);
		await git.checkout(DEFAULT_BRANCH);
	}
}

/**
 * Commits whatever the vault currently contains, if anything is pending.
 *
 * Local preparation creates files that belong to the repository; leaving them
 * untracked makes a later `fetch` + `checkout` abort with "untracked working
 * tree files would be overwritten". Committing here also gives the vault a
 * first commit that can be merged with a remote history.
 */
export async function commitLocalChanges(app: App, message: string): Promise<boolean> {
	const git = ObsidianGitVaultGit.fromApp(app);
	if (!git) {
		throw new Error("未检测到已启用的 obsidian-git，请先在第三方插件中启用 Git 插件。");
	}
	await git.ensureReady();

	const status = await git.status();
	if (status.all.length === 0) return false;

	await git.commitAll(message);
	return true;
}
