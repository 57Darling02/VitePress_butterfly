import { ItemView, setIcon, type App, type WorkspaceLeaf } from "obsidian";

import type { ConsoleController } from "../services/console";
import type { PluginSettings } from "../settings";
import { ConnectModal } from "./ConnectModal";
import { OverviewSection } from "./OverviewSection";
import { RepoNameModal, type RepositoryKind } from "./RepoNameModal";
import type { NewArticleInput } from "./NewArticleModal";

export const CONSOLE_VIEW_TYPE = "vitepress-butterfly-console";

export interface ConsoleDeps {
	readonly app: App;
	readonly controller: ConsoleController;
	/** Shown under the panel title so the installed version is verifiable. */
	readonly pluginVersion: string;
	getSettings(): PluginSettings;
	saveSettings(changes: Partial<PluginSettings>): Promise<void>;
	createArticle(input: NewArticleInput): Promise<void>;
}

const DEPLOYMENT_POLL_INTERVAL = 20_000;

/**
 * Single-panel console. It owns the deployment poll timer; the status card
 * and its flows live in `OverviewSection` / `ConnectModal` / `RepoNameModal`.
 */
export class ConsoleView extends ItemView {
	private section?: OverviewSection;
	private pollTimer?: number;

	constructor(leaf: WorkspaceLeaf, private readonly deps: ConsoleDeps) {
		super(leaf);
	}

	getViewType(): string {
		return CONSOLE_VIEW_TYPE;
	}

	getDisplayText(): string {
		return "VitePress Butterfly";
	}

	getIcon(): string {
		return "rocket";
	}

	async onOpen(): Promise<void> {
		await this.render();
		if (this.pollTimer === undefined) {
			this.pollTimer = window.setInterval(() => {
				void this.poll();
			}, DEPLOYMENT_POLL_INTERVAL);
		}
	}

	/** Re-renders the panel without restarting the poll timer. */
	async refresh(): Promise<void> {
		await this.render();
	}

	async onClose(): Promise<void> {
		if (this.pollTimer !== undefined) {
			window.clearInterval(this.pollTimer);
			this.pollTimer = undefined;
		}
	}

	private async render(): Promise<void> {
		const container = this.containerEl;
		container.empty();
		container.addClass("vpb-console");

		const header = container.createDiv({ cls: "vpb-console-header" });
		header.createEl("h2", { text: "VitePress Butterfly" });
		header.createEl("p", {
			text: `v${this.deps.pluginVersion} · ${__VPB_BUILD__}`,
			cls: "vpb-muted vpb-console-version",
		});

		// The menu lives on the panel header so the per-repository blocks stay
		// focused on their own operations.
		const actions = header.createDiv({ cls: "vpb-console-actions" });
		const more = actions.createEl("button", {
			cls: "vpb-icon-button",
			attr: { "aria-label": "更多操作" },
		});
		setIcon(more, "more-horizontal");
		more.addEventListener("click", (event) => {
			this.section?.openMoreMenu(event);
		});

		const content = container.createDiv({ cls: "vpb-console-content" });
		this.section = new OverviewSection({
			app: this.deps.app,
			controller: this.deps.controller,
			getSettings: this.deps.getSettings,
			saveSettings: this.deps.saveSettings,
			createArticle: this.deps.createArticle,
			openConnect: () => this.openConnect(),
			openRepoName: (kind) => this.openRepoName(kind),
			onChanged: () => {
				// Site config and article creation can change counters and Git
				// state, so they refresh the whole section.
				void this.section?.refreshState();
			},
		});
		this.section.render(content);
	}

	/** Authentication dialog: PAT only, no repository input. */
	openConnect(): void {
		new ConnectModal({
			app: this.deps.app,
			controller: this.deps.controller,
			getSettings: this.deps.getSettings,
			saveSettings: this.deps.saveSettings,
			onChanged: () => {
				// Authentication gates every panel below it, so this one is a
				// full section refresh.
				void this.section?.refreshState();
			},
		}).open();
	}

	/** Names one repository; the console then reports what that implies. */
	/**
	 * Opens immediately. The dialog only needs the login for its placeholder,
	 * which the section already holds: re-probing here would delay the dialog
	 * by a whole network round trip for data it does not act on.
	 */
	openRepoName(kind: RepositoryKind): void {
		new RepoNameModal({
			app: this.deps.app,
			kind,
			login: this.section?.currentLogin() ?? "",
			getSettings: this.deps.getSettings,
			saveSettings: this.deps.saveSettings,
			onChanged: (kind) => {
				void this.section?.refreshRepository(kind);
			},
		}).open();
	}

	private async poll(): Promise<void> {
		// Local Git status is cheap; it shares the deployment timer.
		void this.section?.refreshGitStatus();
		const before = this.deps.controller.getDeployment().getSnapshot().phase;
		const after = await this.deps.controller.refreshDeployment();
		if (after.phase !== before) {
			void this.section?.refreshState();
		}
	}
}
