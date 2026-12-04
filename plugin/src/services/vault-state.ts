import type { App } from "obsidian";

import type { PluginSettings } from "../settings";
import { GitHubApiError, GitHubClient, type GitHubRepositoryRef } from "./github";
import { ObsidianGitVaultGit } from "./vault-git";
import { inspectTemplateFiles } from "./template";
import { inspectVaultConfig } from "./vault-config";

export const DEFAULT_BRANCH = "main";

/** How the local branch relates to the cloud branch. */
export type SyncRelation = "in-sync" | "local-ahead" | "remote-ahead";

export interface PatState {
	readonly kind: "missing" | "invalid" | "valid";
	readonly login: string | null;
	readonly message: string | null;
}

export interface LocalGitState {
	/** `.git` exists in the vault. */
	readonly hasRepository: boolean;
	readonly remoteUrl: string | null;
	/** Remote URL parsed into a GitHub repository, when it points at GitHub. */
	readonly remoteRepository: GitHubRepositoryRef | null;
	readonly hasCommit: boolean;
	readonly headSha: string | null;
	readonly branch: string | null;
	readonly dirty: boolean;
}

/**
 * Everything that has to be true locally before a vault can be published.
 * Purely local: no network, so it can be probed on every refresh.
 */
/**
 * The Git engine plugin. Bundled and installed by this plugin, but probed
 * rather than assumed: a user may already run their own copy at any version.
 */
export interface GitEngineState {
	readonly installed: boolean;
	readonly enabled: boolean;
	readonly version: string | null;
	readonly ready: boolean;
}

export interface PreparationState {
	/** A Git repository exists in the vault. */
	readonly gitInitialized: boolean;
	/** Obsidian settings that differ from what VitePress needs. */
	readonly configChanges: readonly string[];
	/** Required files that do not exist yet. */
	readonly missingFiles: readonly string[];
	readonly ready: boolean;
}

export interface CloudState {
	readonly repository: GitHubRepositoryRef;
	readonly exists: boolean;
	readonly private: boolean;
	/** The repository has no `main` commit yet. */
	readonly empty: boolean;
	readonly headSha: string | null;
	readonly sync: SyncRelation;
	/** `BLOG_REPO` and `PAT` are present (values are never readable). */
	readonly secretsConfigured: boolean;
}

export interface BlogState {
	readonly repository: GitHubRepositoryRef;
	readonly exists: boolean;
	/** The shell `deploy.yml` exists. */
	readonly hasWorkflow: boolean;
	/** Theme commit the shell is pinned to. */
	readonly themeRef: string | null;
	/** `WIKI_URL` and `PAT` are present. */
	readonly secretsConfigured: boolean;
	readonly pagesConfigured: boolean;
}

/**
 * The single action the console offers next. Derived from probed state only,
 * so the console never asks the user to choose between mutually exclusive
 * outcomes it could have determined itself.
 */
/**
 * Cross-repository wiring. Only meaningful once both repositories exist,
 * because each side stores a secret that points at the other.
 */
export interface ConnectionState {
	readonly cloudSecrets: boolean;
	readonly blogSecrets: boolean;
	readonly pagesReady: boolean;
	/** Secrets were written for the repository names currently in use. */
	readonly namesMatch: boolean;
	readonly ready: boolean;
}

export type NextAction =
	| "verify-pat"
	| "install-git"
	| "prepare-local"
	| "choose-cloud"
	| "init-cloud"
	| "push-cloud"
	| "pull-cloud"
	| "init-blog"
	| "configure-blog"
	| "connect"
	| "ready";

export interface VaultState {
	readonly pat: PatState;
	readonly login: string | null;
	readonly local: LocalGitState;
	readonly gitEngine: GitEngineState;
	readonly preparation: PreparationState;
	readonly cloud: CloudState | null;
	readonly blog: BlogState | null;
	/** Null until both repositories exist. */
	readonly connection: ConnectionState | null;
	readonly next: NextAction;
	/** True when the console has nothing left to configure. */
	readonly ready: boolean;
}

export interface VaultStateDeps {
	readonly app: App;
	getSettings(): PluginSettings;
	saveSettings(changes: Partial<PluginSettings>): Promise<void>;
	/** Injected so tests can supply a stub client. */
	createClient?(pat: string): GitHubClient;
}

const GIT_PLUGIN_ID = "obsidian-git";

/** Obsidian's plugin registry is not part of the public API. */
interface AppWithPluginManager extends App {
	plugins?: {
		manifests?: Record<string, { version?: string } | undefined>;
		plugins?: Record<string, unknown>;
	};
}

const CLOUD_SECRETS = ["BLOG_REPO", "PAT"];
const BLOG_SECRETS = ["WIKI_URL", "PAT"];

/**
 * Reads the world instead of remembering it.
 *
 * Every console decision (create / push / pull / configure / ready) is
 * derived from live GitHub and local Git state. Nothing about repository
 * existence or progress is persisted, which is what makes network failures
 * and manual GitHub edits self-healing: the next probe simply observes the
 * new truth.
 */
export class VaultStateProbe {
	constructor(private readonly deps: VaultStateDeps) {}

	async probe(): Promise<VaultState> {
		const client = this.client();
		const [pat, local] = await Promise.all([this.probePat(client), this.probeLocalGit()]);
		const gitEngine = this.probeGitEngine();
		const preparation = await this.probePreparation(local);

		if (pat.kind !== "valid" || !client) {
			return {
				pat,
				login: null,
				local,
				gitEngine,
				preparation,
				cloud: null,
				blog: null,
				connection: null,
				next: "verify-pat",
				ready: false,
			};
		}

		const login = pat.login as string;
		const cloudName = this.resolveCloudName(login, local);
		const blogName = this.resolveBlogName(login);

		const [cloud, blog] = await Promise.all([
			cloudName ? this.probeCloud(client, { owner: login, name: cloudName }, local) : null,
			blogName ? this.probeBlog(client, { owner: login, name: blogName }) : null,
		]);

		// A cloud name inferred from the Git remote is worth remembering, so
		// the user never has to type a name the vault already knows.
		const settings = this.deps.getSettings();
		if (cloudName && !settings.cloudRepo.trim()) {
			await this.deps.saveSettings({ cloudRepo: cloudName });
		}
		if (blogName && !settings.blogRepo.trim()) {
			await this.deps.saveSettings({ blogRepo: blogName });
		}

		// Backfill the snapshot for connections written before it existed, so
		// an upgrade does not report a working setup as "pending". Trusting the
		// current names is the only available assumption: the stored values are
		// unreadable. Detecting later renames works from this point on.
		if (cloud && blog
			&& cloud.secretsConfigured && blog.secretsConfigured
			&& !this.deps.getSettings().linkedCloudRepo
			&& !this.deps.getSettings().linkedBlogRepo) {
			await this.deps.saveSettings({
				linkedCloudRepo: cloud.repository.name,
				linkedBlogRepo: blog.repository.name,
			});
		}

		const connection = toConnection(cloud, blog, {
			cloudRepo: this.deps.getSettings().linkedCloudRepo,
			blogRepo: this.deps.getSettings().linkedBlogRepo,
		});
		const next = decideNext({ pat, local, gitEngine, preparation, cloud, blog, connection });
		return {
			pat, login, local, gitEngine, preparation, cloud, blog, connection, next,
			ready: next === "ready",
		};
	}

	/** Presence of the Git engine plugin, read from Obsidian's plugin manager. */
	private probeGitEngine(): GitEngineState {
		const manager = (this.deps.app as AppWithPluginManager).plugins;
		const manifest = manager?.manifests?.[GIT_PLUGIN_ID];
		const enabled = Boolean(manager?.plugins?.[GIT_PLUGIN_ID]);
		return {
			installed: Boolean(manifest),
			enabled,
			version: manifest?.version ?? null,
			ready: Boolean(manifest) && enabled,
		};
	}

	/**
	 * Local-only check: the Git repository, Obsidian settings and the files a
	 * publishable vault needs. None of it touches the network.
	 */
	private async probePreparation(local: LocalGitState): Promise<PreparationState> {
		const [configChanges, missingFiles] = await Promise.all([
			inspectVaultConfig(this.deps.app).catch(() => []),
			inspectTemplateFiles(this.deps.app).catch(() => []),
		]);
		return {
			gitInitialized: local.hasRepository,
			configChanges: configChanges.map((change) => change.key),
			missingFiles,
			ready: local.hasRepository && configChanges.length === 0 && missingFiles.length === 0,
		};
	}

	// ------------------------------------------------------------------
	// PAT
	// ------------------------------------------------------------------

	private async probePat(client: GitHubClient | null): Promise<PatState> {
		const pat = this.deps.getSettings().pat.trim();
		if (!pat) {
			return { kind: "missing", login: null, message: null };
		}
		if (!client) {
			return { kind: "missing", login: null, message: null };
		}
		try {
			const user = await client.getAuthenticatedUser();
			return { kind: "valid", login: user.login, message: null };
		} catch (error) {
			return { kind: "invalid", login: null, message: describe(error) };
		}
	}

	private client(): GitHubClient | null {
		const pat = this.deps.getSettings().pat.trim();
		if (!pat) return null;
		return this.deps.createClient ? this.deps.createClient(pat) : new GitHubClient(pat);
	}

	// ------------------------------------------------------------------
	// Local Git
	// ------------------------------------------------------------------

	private async probeLocalGit(): Promise<LocalGitState> {
		const empty: LocalGitState = {
			hasRepository: false,
			remoteUrl: null,
			remoteRepository: null,
			hasCommit: false,
			headSha: null,
			branch: null,
			dirty: false,
		};

		const hasGitDir = await this.deps.app.vault.adapter
			.exists(".git")
			.catch(() => false);

		const git = ObsidianGitVaultGit.fromApp(this.deps.app);
		if (!git) return { ...empty, hasRepository: hasGitDir };

		try {
			await git.ensureReady();
		} catch {
			return { ...empty, hasRepository: hasGitDir };
		}

		const [remoteUrl, branch, headSha, dirty] = await Promise.all([
			git.remoteUrl("origin").catch(() => null),
			git.branchInfo().catch(() => null),
			git.resolveHead().catch(() => null),
			git.status().then((status) => status.all.length > 0).catch(() => false),
		]);

		return {
			// The engine is authoritative: hidden directory visibility varies by
			// platform, so a live branch means a repository even when `.git`
			// cannot be listed.
			hasRepository: hasGitDir || Boolean(branch?.current),
			remoteUrl,
			remoteRepository: remoteUrl ? parseGitHubRemote(remoteUrl) : null,
			hasCommit: Boolean(headSha),
			headSha,
			branch: branch?.current ?? null,
			dirty,
		};
	}

	// ------------------------------------------------------------------
	// Cloud repository
	// ------------------------------------------------------------------

	private async probeCloud(
		client: GitHubClient,
		repository: GitHubRepositoryRef,
		local: LocalGitState,
	): Promise<CloudState> {
		const info = await githubOrNull(client, repository);
		if (!info) {
			return {
				repository,
				exists: false,
				private: false,
				empty: true,
				headSha: null,
				sync: "in-sync",
				secretsConfigured: false,
			};
		}

		const [headSha, secretNames] = await Promise.all([
			client.getBranchRefSha(repository, DEFAULT_BRANCH),
			client.listSecretNames(repository).catch(() => [] as string[]),
		]);

		let sync: SyncRelation = "in-sync";
		if (headSha && local.headSha && headSha !== local.headSha) {
			// The local commit is only known to the remote when it is part of
			// the remote history; otherwise the local branch carries commits
			// the cloud has never seen.
			const known = await client.hasCommit(repository, local.headSha).catch(() => false);
			sync = known ? "remote-ahead" : "local-ahead";
		} else if (headSha && !local.headSha) {
			sync = "remote-ahead";
		} else if (!headSha && local.headSha) {
			sync = "local-ahead";
		}

		return {
			repository,
			exists: true,
			private: info.private,
			empty: !headSha,
			headSha,
			sync,
			secretsConfigured: CLOUD_SECRETS.every((name) => secretNames.includes(name)),
		};
	}

	// ------------------------------------------------------------------
	// Blog repository
	// ------------------------------------------------------------------

	private async probeBlog(
		client: GitHubClient,
		repository: GitHubRepositoryRef,
	): Promise<BlogState> {
		const info = await githubOrNull(client, repository);
		if (!info) {
			return {
				repository,
				exists: false,
				hasWorkflow: false,
				themeRef: null,
				secretsConfigured: false,
				pagesConfigured: false,
			};
		}

		const [workflow, secretNames, pagesBuildType] = await Promise.all([
			client.getFileContent(repository, ".github/workflows/deploy.yml").catch(() => null),
			client.listSecretNames(repository).catch(() => [] as string[]),
			client.getPagesBuildType(repository).catch(() => null),
		]);

		let themeRef: string | null = null;
		if (workflow) {
			const decoded = decodeBase64(workflow.content);
			themeRef = decoded.match(/ref:\s+([0-9a-f]{40})/)?.[1] ?? null;
		}

		return {
			repository,
			exists: true,
			hasWorkflow: Boolean(workflow),
			themeRef,
			secretsConfigured: BLOG_SECRETS.every((name) => secretNames.includes(name)),
			pagesConfigured: pagesBuildType === "workflow",
		};
	}

	// ------------------------------------------------------------------
	// Name resolution
	// ------------------------------------------------------------------

	/**
	 * The cloud repository name: the configured value, or the one the vault is
	 * already pushed to. A vault cloned from GitHub therefore needs no input.
	 */
	private resolveCloudName(login: string, local: LocalGitState): string | null {
		const configured = this.deps.getSettings().cloudRepo.trim();
		if (configured) return configured;
		const remote = local.remoteRepository;
		if (remote && remote.owner.toLowerCase() === login.toLowerCase()) {
			return remote.name;
		}
		return null;
	}

	/** The blog repository name defaults to the GitHub Pages convention. */
	private resolveBlogName(login: string): string | null {
		const configured = this.deps.getSettings().blogRepo.trim();
		return configured || `${login}.github.io`;
	}
}

/**
 * Pure state machine: the single source of truth for what the console offers.
 * Ordered by dependency, so each branch only fires when every earlier
 * condition already holds.
 */
export function decideNext(input: {
	pat: PatState;
	local: LocalGitState;
	gitEngine: GitEngineState;
	preparation: PreparationState;
	cloud: CloudState | null;
	blog: BlogState | null;
	connection: ConnectionState | null;
}): NextAction {
	const { pat, gitEngine, preparation, local, cloud, blog, connection } = input;

	if (pat.kind !== "valid") return "verify-pat";
	if (!gitEngine.ready) return "install-git";
	if (!preparation.ready) return "prepare-local";
	if (!cloud) return "choose-cloud";
	if (!cloud.exists) return "init-cloud";
	// A cloud repository with no main commit accepts the local history as is.
	if (cloud.empty) return "push-cloud";
	if (!local.hasCommit) return "pull-cloud";
	if (cloud.sync === "remote-ahead") return "pull-cloud";
	if (cloud.sync === "local-ahead") return "push-cloud";
	if (!blog) return "init-blog";
	if (!blog.exists) return "init-blog";
	if (!blog.hasWorkflow) return "configure-blog";
	// Secrets only make sense once both repositories hold their content.
	if (!connection?.ready) return "connect";
	return "ready";
}

/** Connection readiness, or null while a repository is still missing. */
export function toConnection(
	cloud: CloudState | null,
	blog: BlogState | null,
	linked: { cloudRepo: string; blogRepo: string },
): ConnectionState | null {
	if (!cloud?.exists || !blog?.exists) return null;

	// Secrets are unreadable, so a rename would otherwise look connected while
	// the stored values still point at the previous repository.
	const namesMatch = linked.cloudRepo === cloud.repository.name
		&& linked.blogRepo === blog.repository.name;

	return {
		cloudSecrets: cloud.secretsConfigured,
		blogSecrets: blog.secretsConfigured,
		pagesReady: blog.pagesConfigured,
		namesMatch,
		ready: cloud.secretsConfigured && blog.secretsConfigured && blog.pagesConfigured && namesMatch,
	};
}

/** Parses an HTTPS, token-embedded or SSH GitHub remote URL. */
export function parseGitHubRemote(url: string): GitHubRepositoryRef | null {
	const trimmed = url.trim();
	const https = trimmed.match(
		/^https?:\/\/(?:[^@/]+@)?github\.com\/([A-Za-z0-9._-]+)\/([A-Za-z0-9._-]+?)(?:\.git)?\/?$/i,
	);
	if (https) return { owner: https[1], name: https[2] };

	const ssh = trimmed.match(/^git@github\.com:([A-Za-z0-9._-]+)\/([A-Za-z0-9._-]+?)(?:\.git)?$/i);
	if (ssh) return { owner: ssh[1], name: ssh[2] };

	return null;
}

async function githubOrNull(
	client: GitHubClient,
	repository: GitHubRepositoryRef,
): Promise<{ private: boolean } | null> {
	try {
		const info = await client.getRepository(repository);
		return { private: info.private };
	} catch (error) {
		if (error instanceof GitHubApiError && error.status === 404) {
			return null;
		}
		throw error;
	}
}

function decodeBase64(value: string): string {
	return atob(value.replace(/\s+/g, ""));
}

function describe(error: unknown): string {
	return error instanceof Error && error.message ? error.message : String(error);
}
