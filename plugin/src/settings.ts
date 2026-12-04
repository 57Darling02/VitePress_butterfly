export type DeploymentStatus = "waiting" | "building" | "success" | "failure" | "cancelled";

/** A deployment record is scoped to one repository and one workflow. Display only. */
export interface DeploymentRecord {
	repository: string;
	workflow: string;
	status: DeploymentStatus;
	triggeredAt: number;
	updatedAt: number;
	message?: string;
	runId?: number;
	runUrl?: string;
}

/**
 * Persisted plugin settings.
 *
 * Everything here is *input* (what the user typed) or a *display cache*
 * (the last known deployment run). Whether a repository exists, whether it
 * is empty or whether secrets are configured is never stored: it is probed
 * from GitHub on demand, so the console can never disagree with reality.
 */
export interface PluginSettings {
	pat: string;
	/** Repository name of the private cloud that backs this vault. */
	cloudRepo: string;
	/** Repository name of the public blog shell. */
	blogRepo: string;
	/** Optional Vercel deployment secrets; all three are required to enable. */
	vercelToken: string;
	vercelOrgId: string;
	vercelProjectId: string;
	/**
	 * Repository names captured when the mutual secrets were written.
	 *
	 * GitHub never returns secret values, so the only way to know whether a
	 * stored secret still points at the *current* repository is to remember
	 * what was written. Used solely to decide whether a rewrite is needed.
	 */
	linkedCloudRepo: string;
	linkedBlogRepo: string;
	/** Last known Deploy Site run, refreshed by the monitor. */
	lastDeploy: DeploymentRecord | null;
	/** Timestamp of the most recent pull / commit-and-push from the console. */
	lastGitSyncAt: number | null;
}

export const DEFAULT_SETTINGS: PluginSettings = {
	pat: "",
	cloudRepo: "",
	blogRepo: "",
	vercelToken: "",
	vercelOrgId: "",
	vercelProjectId: "",
	linkedCloudRepo: "",
	linkedBlogRepo: "",
	lastDeploy: null,
	lastGitSyncAt: null,
};
