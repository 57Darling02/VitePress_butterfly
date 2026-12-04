import type { BlogRepository } from "./blog";
import type { GitHubWorkflowRun } from "./github";
import type { DeploymentRecord, DeploymentStatus, PluginSettings } from "../settings";

export type DeploymentPhase =
	| "idle"
	| "waiting"
	| "building"
	| "success"
	| "failure"
	| "cancelled";

export interface DeploymentSnapshot {
	readonly phase: DeploymentPhase;
	readonly title: string;
	readonly detail: string;
	readonly updatedAt?: number;
	readonly runId?: number;
	readonly runUrl?: string;
}

export interface DeploymentMonitorDeps {
	getSettings(): PluginSettings;
	saveSettings(changes: Partial<PluginSettings>): Promise<void>;
	getBlog(): BlogRepository;
	/** True when the blog repository is configured and can be queried. */
	canQuery(): boolean;
}

const DEPLOY_WORKFLOW_PATH = ".github/workflows/deploy.yml";
const ACTIVE_RUN_STATUSES = new Set(["queued", "pending", "in_progress", "waiting", "requested"]);

/**
 * Tracks the Deploy Site workflow of the blog repository.
 *
 * Only deployment runs live here. Whether the vault and repositories are
 * configured is derived by `VaultStateProbe` instead of being remembered,
 * so this monitor never has to represent initialization progress.
 */
export class DeploymentMonitor {
	private snapshot: DeploymentSnapshot = {
		phase: "idle",
		title: "尚未构建",
		detail: "推送文章后会自动构建，也可以手动触发。",
	};

	constructor(private readonly deps: DeploymentMonitorDeps) {}

	getSnapshot(): DeploymentSnapshot {
		const last = this.deps.getSettings().lastDeploy;
		return last ? toSnapshot(last) : this.snapshot;
	}

	/** Records that a rebuild was requested (push, manual dispatch or setup). */
	async recordTrigger(message: string, triggeredAt = Date.now()): Promise<DeploymentSnapshot> {
		const settings = this.deps.getSettings();
		const record: DeploymentRecord = {
			repository: settings.blogRepo.trim(),
			workflow: DEPLOY_WORKFLOW_PATH,
			status: "waiting",
			triggeredAt,
			updatedAt: Date.now(),
			message,
		};
		await this.deps.saveSettings({ lastDeploy: record });
		return toSnapshot(record);
	}

	/**
	 * Fetches the latest run. Terminal states skip the network unless `force`
	 * is set, so polling only touches GitHub while a build is pending.
	 */
	async refresh(force = false): Promise<DeploymentSnapshot> {
		if (!this.deps.canQuery()) {
			return this.getSnapshot();
		}

		const last = this.deps.getSettings().lastDeploy;
		const settled = last && last.status !== "waiting" && last.status !== "building";
		if (!force && settled) {
			return this.getSnapshot();
		}

		try {
			const runs = await this.deps.getBlog().getDeploymentRuns();
			const since = last?.triggeredAt ?? 0;
			// A dispatch creates its run shortly after the trigger timestamp.
			// While waiting, never fall back to an older run: that would report
			// a stale deployment as the result of the current trigger.
			const run = since > 0
				? (runs.find((candidate) => Date.parse(candidate.createdAt) >= since) ?? null)
				: (runs[0] ?? null);
			if (!run) {
				return this.getSnapshot();
			}

			const record = fromWorkflowRun(run, last, this.deps.getSettings().blogRepo.trim());
			await this.deps.saveSettings({ lastDeploy: record });
			return toSnapshot(record);
		} catch (error) {
			if (last && (last.status === "waiting" || last.status === "building")) {
				return {
					...toSnapshot(last),
					detail: `部署状态暂时无法获取：${describe(error)}`,
				};
			}
			return this.getSnapshot();
		}
	}

}

function fromWorkflowRun(
	run: GitHubWorkflowRun,
	last: DeploymentRecord | null,
	repository: string,
): DeploymentRecord {
	const updatedAt = Date.parse(run.updatedAt) || Date.now();
	let status: DeploymentStatus;
	if (ACTIVE_RUN_STATUSES.has(run.status)) {
		status = "building";
	} else if (run.status === "completed" && run.conclusion === "success") {
		status = "success";
	} else if (run.status === "completed" && run.conclusion === "cancelled") {
		// A newer run may cancel this one (concurrency). A superseded run is
		// not a failure and must never surface as a deployment error.
		status = "cancelled";
	} else if (run.status === "completed") {
		status = "failure";
	} else {
		status = "building";
	}

	return {
		repository,
		workflow: DEPLOY_WORKFLOW_PATH,
		status,
		triggeredAt: last?.triggeredAt ?? updatedAt,
		updatedAt,
		runId: run.id,
		runUrl: run.htmlUrl,
		message: run.name,
	};
}

function toSnapshot(record: DeploymentRecord): DeploymentSnapshot {
	const common = {
		updatedAt: record.updatedAt,
		runId: record.runId,
		runUrl: record.runUrl,
	};

	switch (record.status) {
		case "waiting":
			return {
				...common,
				phase: "waiting",
				title: "等待构建",
				detail: record.message ? `已请求构建：${record.message}` : "已请求构建，等待 GitHub Actions 开始。",
			};
		case "building":
			return {
				...common,
				phase: "building",
				title: "部署中",
				detail: record.message ? `正在构建：${record.message}` : "GitHub Actions 正在构建站点。",
			};
		case "success":
			return {
				...common,
				phase: "success",
				title: "已部署",
				detail: record.message ? `最近部署成功：${record.message}` : "最近一次部署成功。",
			};
		case "failure":
			return {
				...common,
				phase: "failure",
				title: "部署失败",
				detail: record.message ? `最近部署失败：${record.message}` : "最近一次部署失败，请查看 Actions 日志。",
			};
		case "cancelled":
			return {
				...common,
				phase: "cancelled",
				title: "构建已取消",
				detail: record.message ? `构建被新请求取代：${record.message}` : "该次构建已被取消（通常因触发新构建）。",
			};
	}
}

function describe(error: unknown): string {
	return error instanceof Error && error.message ? error.message : String(error);
}
