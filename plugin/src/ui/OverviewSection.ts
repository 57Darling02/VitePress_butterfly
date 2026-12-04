import { App, Menu, Modal, Notice, setIcon } from "obsidian";

import type { PluginSettings } from "../settings";
import type { ConsoleController } from "../services/console";
import type { DeploymentSnapshot } from "../services/deployment";
import type { VaultState } from "../services/vault-state";
import { ObsidianGitVaultGit } from "../services/vault-git";
import { authenticatedGitHubUrl, errorMessage } from "../utils/repo";
import { confirmAction, confirmBlog, confirmCloud, confirmLocal } from "./ConfirmActionModal";
import { ConnectRepositoriesModal } from "./ConnectRepositoriesModal";
import { NewArticleModal, type NewArticleInput } from "./NewArticleModal";
import { SiteConfigModal } from "./SiteConfigModal";

export interface OverviewSectionDeps {
	readonly app: App;
	readonly controller: ConsoleController;
	getSettings(): PluginSettings;
	saveSettings(changes: Partial<PluginSettings>): Promise<void>;
	createArticle(input: NewArticleInput): Promise<void>;
	openConnect(): void;
	openRepoName(kind: "cloud" | "blog"): void;
	onChanged(): void;
}

type Tone = "neutral" | "progress" | "ok" | "warn" | "error";

interface ActionSpec {
	readonly label: string;
	readonly primary?: boolean;
	run(): void | Promise<void>;
}

interface PanelSpec {
	readonly title: string;
	readonly tag?: string;
	readonly tone: Tone;
	readonly status: string;
	readonly detail?: string;
	readonly footer?: string;
	readonly actions?: readonly ActionSpec[];
	/** Secondary actions behind an icon button at the end of the header. */
	readonly openMenu?: (event: MouseEvent) => void;
}

/**
 * The console panel.
 *
 * Three independent blocks, top to bottom: GitHub connectivity, the private
 * cloud repository, the public blog repository. Each block reports its own
 * state and offers only its own operations, so uploading content can never
 * create the blog site as a side effect. Writing, Git sync and content stats
 * appear underneath once both repositories are usable.
 */
export class OverviewSection {
	private state: VaultState | null = null;
	private error: string | null = null;
	private busy: string | null = null;
	private mountedKey = "";

	private statusEl?: HTMLElement;
	/** Settled items, rendered together in the status card. */
	private statusRows: Array<{ label: string; value: string }> = [];
	private githubEl?: HTMLElement;
	private gitEngineEl?: HTMLElement;
	private localEl?: HTMLElement;
	private cloudEl?: HTMLElement;
	private blogEl?: HTMLElement;
	private connectionEl?: HTMLElement;
	private sectionsEl?: HTMLElement;
	private gitStatusEl?: HTMLElement;

	constructor(private readonly deps: OverviewSectionDeps) {}

	render(container: HTMLElement): void {
		container.empty();
		this.statusEl = container.createDiv({ cls: "vpb-panel-slot" });
		this.githubEl = container.createDiv({ cls: "vpb-panel-slot" });
		this.gitEngineEl = container.createDiv({ cls: "vpb-panel-slot" });
		this.localEl = container.createDiv({ cls: "vpb-panel-slot" });
		this.cloudEl = container.createDiv({ cls: "vpb-panel-slot" });
		this.blogEl = container.createDiv({ cls: "vpb-panel-slot" });
		this.connectionEl = container.createDiv({ cls: "vpb-panel-slot" });
		this.sectionsEl = container.createDiv({ cls: "vpb-sections" });
		this.mountedKey = "";

		this.renderLoading();
		void this.refreshState();
	}

	/**
	 * Re-probes and re-renders only the panel whose repository changed.
	 * Renaming the cloud repository must not make the GitHub bar (or the blog
	 * panel) repaint.
	 */
	async refreshRepository(kind: "cloud" | "blog"): Promise<void> {
		// The probe that follows is a network round trip, so the panel being
		// re-resolved says so. The other blocks keep their DOM: this refresh
		// was triggered by one repository, not by a connection change.
		this.renderRepositoryLoading(kind);
		await this.reloadState();
		if (!this.state || this.state.pat.kind !== "valid") {
			this.renderPanels();
		} else if (kind === "cloud") {
			this.renderCloud();
		} else {
			this.renderBlog();
		}
		this.syncSections();
	}

	private renderRepositoryLoading(kind: "cloud" | "blog"): void {
		const el = kind === "cloud" ? this.cloudEl : this.blogEl;
		if (!el) return;
		el.empty();
		renderPanel(el, {
			title: kind === "cloud" ? "云端仓库" : "博客仓库",
			tag: kind === "cloud" ? "私密" : "公开",
			tone: "progress",
			status: "检测中…",
		});
	}

	/** Login of the last probe, or empty when not connected yet. */
	currentLogin(): string {
		return this.state?.login ?? "";
	}

	async refreshState(): Promise<void> {
		// A single probe resolves everything at once, so every block reports
		// "detecting" while it runs rather than pretending to be settled.
		this.renderLoading();
		await this.reloadState();
		this.renderPanels();
		this.syncSections();
		void this.refreshGitStatus();
	}

	/**
	 * Placeholder for all blocks during a global probe. Keeps the same panel
	 * geometry, so nothing jumps when the real state arrives.
	 */
	private renderLoading(): void {
		const known = this.statusRows.length > 0;
		const el = this.statusEl;

		// Keep the panel's shape: settled rows report that they are re-read
		// instead of being re-laid out as standalone bars.
		if (el) {
			el.empty();
			if (known) {
				const card = el.createDiv({ cls: "vpb-status-card" });
				const head = card.createDiv({ cls: "vpb-card-header" });
				head.createDiv({ cls: "vpb-status-title" }).createEl("strong", { text: "状态" });
				const list = card.createDiv({ cls: "vpb-status-list" });
				for (const row of this.statusRows) {
					const line = list.createDiv({ cls: "vpb-status-row" });
					line.createSpan({ cls: "vpb-status-dot is-pending" });
					line.createSpan({ text: row.label, cls: "vpb-status-row-label" });
					line.createSpan({ text: "检测中…", cls: "vpb-status-row-value" });
				}
			}
		}

		this.githubEl?.empty();
		if (!known && this.githubEl) {
			renderStatusBar(this.githubEl, { tone: "progress", label: "GitHub", value: "检测中…" });
		}
		this.gitEngineEl?.empty();
		this.localEl?.empty();
		this.cloudEl?.empty();
		this.blogEl?.empty();
		this.connectionEl?.empty();
	}

	private async reloadState(): Promise<void> {
		try {
			this.state = await this.deps.controller.state();
			this.error = null;
		} catch (error) {
			this.error = errorMessage(error);
		}
	}

	// ------------------------------------------------------------------
	// Panels
	// ------------------------------------------------------------------

	private renderPanels(): void {
		this.statusRows = [];
		const connected = this.state?.pat.kind === "valid";
		this.renderGitHub();

		if (!connected) {
			// Nothing below the connection card applies yet: no repository can
			// be named meaningfully before GitHub access is proven.
			this.gitEngineEl?.empty();
			this.localEl?.empty();
			this.cloudEl?.empty();
			this.blogEl?.empty();
			this.connectionEl?.empty();
			return;
		}
		this.renderGitEngine();
		this.renderLocal();
		this.renderCloud();
		this.renderBlog();
		this.renderConnection();
		this.renderStatusCard();
	}

	private renderGitHub(): void {
		const el = this.githubEl;
		if (!el) return;
		el.empty();

		const state = this.state;
		if (!state) {
			// A probe that never produced a state means detection failed; the
			// placeholder must not keep claiming it is still running.
			renderStatusBar(el, this.error
				? {
					tone: "error",
					label: "GitHub",
					value: "检测失败",
					action: { label: "重试", run: () => this.refreshState() },
				}
				: { tone: "progress", label: "GitHub", value: "检测中…" });
			return;
		}

		const pat = state.pat;
		const connect = { label: "连接 GitHub", run: () => this.deps.openConnect() };

		switch (pat.kind) {
			case "valid":
				this.addStatusRow("GitHub", `已连接 ${pat.login ?? ""}`);
				el.empty();
				return;
			case "invalid":
				renderStatusBar(el, {
					tone: "error",
					label: "GitHub",
					value: "PAT 无效",
					action: { label: "重试", primary: true, run: connect.run },
				});
				return;
			default:
				renderStatusBar(el, {
					tone: "neutral",
					label: "GitHub",
					value: "未连接",
					action: { label: connect.label, primary: true, run: connect.run },
				});
		}
	}

	/**
	 * The Git engine is a precondition, not part of the blog setup: installing
	 * a second plugin is a distinct action with its own failure mode, and
	 * bundling it into local preparation made a failed install look like a
	 * half-finished environment.
	 */
	private renderGitEngine(): void {
		const el = this.gitEngineEl;
		if (!el) return;
		el.empty();

		const state = this.state;
		if (!state) {
			renderStatusBar(el, { tone: "progress", label: "Git 引擎", value: "检测中…" });
			return;
		}

		const engine = state.gitEngine;
		if (engine.ready) {
			this.addStatusRow("Git 引擎", `已安装 ${engine.version ?? ""}`.trim());
			el.empty();
			return;
		}

		const installing = this.busy === "Git 引擎";
		renderPanel(el, {
			title: "Git 引擎",
			tone: installing ? "progress" : "warn",
			status: installing ? "正在安装…" : engine.installed ? "未启用" : "未安装",
			detail: installing
				? "写入插件文件并启用，通常几秒内完成。"
				: `内置 Obsidian Git${engine.version ? ` ${engine.version}` : ""}，纯 JS 后端，无需系统 git。`,
			actions: installing
				? []
				: [{
					label: engine.installed ? "启用 Git 引擎" : "安装 Git 引擎",
					primary: true,
					run: () => this.runInstallGitEngine(),
				}],
		});
	}

	private runInstallGitEngine(): void {
		void this.execute("Git 引擎", async () => {
			await this.deps.controller.installGitEngine();
		});
	}

	/**
	 * Local readiness: Obsidian settings plus the files a content repository
	 * needs. Kept separate from the cloud card so syncing with GitHub never
	 * implies rewriting files or editor settings on this machine.
	 */
	private renderLocal(): void {
		const el = this.localEl;
		if (!el) return;
		el.empty();

		const state = this.state;
		if (!state) {
			renderStatusBar(el, { tone: "progress", label: "本地准备", value: "检测中…" });
			return;
		}

		if (!state.gitEngine.ready) {
			renderPanel(el, {
				title: "本地准备",
				tone: "neutral",
				status: "等待 Git 引擎",
				detail: "需要 Git 引擎初始化仓库后才能继续。",
			});
			return;
		}

		const prep = state.preparation;
		if (prep.ready) {
			this.addStatusRow("本地准备", "已就绪");
			el.empty();
			return;
		}

		const items = [
			...(prep.gitInitialized ? [] : ["Git 仓库"]),
			...prep.configChanges.map(labelForConfigKey),
			...prep.missingFiles.map(labelForFile),
		];
		renderPanel(el, {
			title: "本地准备",
			tone: "warn",
			status: `缺少 ${items.length} 项`,
			detail: items.join(" · "),
			// Site configuration has nothing to edit before site_config.yml
			// exists, so it only appears once this step is done.
			footer: "将初始化 Git 仓库、创建发布文件，并把链接改为相对路径",
			actions: [
				{ label: "初始化博客环境", primary: true, run: () => this.runLocal() },
			],
		});
	}

	private openSiteConfig(): void {
		new SiteConfigModal(this.deps.app, () => this.deps.onChanged()).open();
	}

	private runLocal(reapply = false): void {
		void this.execute("本地准备", async () => {
			// Re-applying to an already prepared vault changes nothing unless
			// the user edited the settings by hand, so it needs no confirmation.
			if (!reapply && !(await confirmAction(this.deps.app, confirmLocal()))) {
				return;
			}
			const result = await this.deps.controller.prepareLocal(this.state?.login ?? undefined);
			if (result.templateFallback) {
				new Notice("未能获取在线模板，已创建最小配置。", 8_000);
			} else if (result.templateSkipped.length > 0) {
				new Notice(`已拉取模板，保留 ${result.templateSkipped.length} 个本地已有文件。`, 6_000);
			}
			if (result.restartRequired) {
				new Notice("已写入设置，重启 Obsidian 后生效", 8_000);
			}
		});
	}

	private renderCloud(): void {
		const el = this.cloudEl;
		if (!el) return;
		el.empty();

		const state = this.state;
		if (!state || state.pat.kind !== "valid") {
			renderPanel(el, {
				title: "云端仓库",
				tag: "私密",
				tone: "neutral",
				status: "等待 GitHub 连接",
				actions: [{ label: "设置名称", run: () => this.deps.openRepoName("cloud") }],
			});
			return;
		}

		const cloud = state.cloud;
		if (!cloud) {
			renderPanel(el, {
				title: "云端仓库",
				tag: "私密",
				tone: "warn",
				status: "未指定仓库",
				detail: "用于保存这个 Vault 的全部内容。",
				actions: [{
					label: "设置名称",
					primary: true,
					run: () => this.deps.openRepoName("cloud"),
				}],
			});
			return;
		}

		const name = cloud.repository.name;
		const menu = (event: MouseEvent): void => this.openCloudMenu(event);

		// Once the repository exists its name belongs to the status card; the
		// cards below only describe what still has to happen to it.
		if (cloud.exists) {
			this.addStatusRow("云端仓库", name);
		}

		if (!state.preparation.ready) {
			renderPanel(el, {
				title: "云端仓库",
				tag: "私密",
				tone: "neutral",
				status: "等待本地准备",
				detail: "本地文件与链接设置就位后才能上传。",
				openMenu: menu,
			});
			return;
		}

		if (!cloud.exists) {
			renderPanel(el, {
				title: "云端仓库",
				tag: "私密",
				tone: "progress",
				status: "尚未创建",
				detail: `将创建私密仓库 ${name}，并上传当前 Vault。`,
				actions: [{
					label: "初始化云端仓库",
					primary: true,
					run: () => this.runCloud("create", cloud.repository),
				}],
				openMenu: menu,
			});
			return;
		}

		if (cloud.empty) {
			renderPanel(el, {
				title: "云端仓库",
				tag: "私密",
				tone: "warn",
				status: "仓库为空",
				detail: "可上传当前 Vault 的内容。",
				actions: [{ label: "上传", primary: true, run: () => this.runCloud("push", cloud.repository) }],
				openMenu: menu,
			});
			return;
		}

		if (cloud.sync === "remote-ahead" || !state.local.hasCommit) {
			renderPanel(el, {
				title: "云端仓库",
				tag: "私密",
				tone: "warn",
				status: "云端有更新",
				detail: "云端有本地没有的内容。",
				actions: [
					{ label: "拉取到本地", primary: true, run: () => this.runCloud("pull", cloud.repository) },
					{ label: "以本地覆盖", run: () => this.runCloud("push", cloud.repository, true) },
				],
			});
			return;
		}

		if (cloud.sync === "local-ahead") {
			renderPanel(el, {
				title: "云端仓库",
				tag: "私密",
				tone: "warn",
				status: "有内容待上传",
				detail: "本地有尚未推送的提交。",
				actions: [{ label: "上传到云端", primary: true, run: () => this.runCloud("push", cloud.repository) }],
				openMenu: menu,
			});
			return;
		}

		// Content matches the remote: the name already sits in the status card.
		el.empty();
	}

	private renderBlog(): void {
		const el = this.blogEl;
		if (!el) return;
		el.empty();

		const state = this.state;
		if (!state || state.pat.kind !== "valid") {
			renderPanel(el, {
				title: "博客仓库",
				tag: "公开",
				tone: "neutral",
				status: "等待 GitHub 连接",
			});
			return;
		}

		const blog = state.blog;
		if (!blog) {
			renderPanel(el, {
				title: "博客仓库",
				tag: "公开",
				tone: "warn",
				status: "未指定仓库",
				actions: [{ label: "设置名称", run: () => this.deps.openRepoName("blog") }],
			});
			return;
		}

		const name = blog.repository.name;
		const menu = (event: MouseEvent): void => this.openBlogMenu(event);

		if (blog.exists) {
			this.addStatusRow("博客仓库", name);
		}

		if (!blog.exists) {
			renderPanel(el, {
				title: "博客仓库",
				tag: "公开",
				tone: "progress",
				status: "尚未创建",
				detail: `将创建公开仓库 ${name}，并写入主题工作流。`,
				actions: [{ label: "初始化博客仓库", primary: true, run: () => this.runBlog("create") }],
				openMenu: menu,
			});
			return;
		}

		if (!blog.hasWorkflow) {
			renderPanel(el, {
				title: "博客仓库",
				tag: "公开",
				tone: "warn",
				status: "缺少主题工作流",
				detail: "将写入 deploy.yml 并钉定当前主题版本。",
				actions: [{ label: "写入工作流", primary: true, run: () => this.runBlog("configure") }],
				openMenu: menu,
			});
			return;
		}

		el.empty();
	}

	/**
	 * Cross-repository wiring: written only once both repositories exist,
	 * because each side stores a secret pointing at the other.
	 */
	private renderConnection(): void {
		const el = this.connectionEl;
		if (!el) return;
		el.empty();

		const connection = this.state?.connection;
		if (!connection) return;   // One repository is still missing.

		if (connection.ready) {
			this.addStatusRow("连接", "已建立");
			el.empty();
			return;
		}

		const missing: string[] = [];
		if (!connection.cloudSecrets) missing.push("云端变量");
		if (!connection.blogSecrets) missing.push("博客变量");
		if (!connection.pagesReady) missing.push("Pages");

		renderPanel(el, {
			title: "连接",
			tone: "progress",
			status: "待建立",
			detail: `将写入 ${missing.join(" · ")}，并触发首次构建。`,
			actions: [{ label: "建立连接", primary: true, run: () => this.runConnection() }],
		});
	}

	/** Opens the dialog that collects Vercel credentials, then connects. */
	private runConnection(): void {
		new ConnectRepositoriesModal({
			app: this.deps.app,
			getSettings: this.deps.getSettings,
			saveSettings: this.deps.saveSettings,
			onConfirm: () => {
				void this.execute(
					"连接",
					async () => {
						const result = await this.deps.controller.connectRepositories();
						for (const warning of result.warnings) {
							new Notice(warning, 10_000);
						}
						new Notice(
							result.dispatched
								? "已建立连接并触发首次构建"
								: "已建立连接",
							6_000,
						);
					},
					() => this.settleConnection(),
				);
			},
		}).open();
	}

	private addStatusRow(label: string, value: string): void {
		this.statusRows.push({ label, value });
	}

	/**
	 * Summarises every settled item in one panel.
	 *
	 * Cards below only ever represent work still to do, so the interface gets
	 * shorter as setup progresses instead of accumulating settled rows that
	 * compete for attention with the next action.
	 */
	private renderStatusCard(): void {
		const el = this.statusEl;
		if (!el) return;
		el.empty();
		if (this.statusRows.length === 0) return;

		const card = el.createDiv({ cls: "vpb-status-card" });
		const head = card.createDiv({ cls: "vpb-card-header" });
		const title = head.createDiv({ cls: "vpb-status-title" });
		title.createEl("strong", { text: "状态" });

		const actions = head.createDiv({ cls: "vpb-card-actions" });
		this.iconButton(actions, "更多操作", "more-horizontal", (event) => {
			this.openStatusMenu(event);
		});

		const list = card.createDiv({ cls: "vpb-status-list" });
		for (const row of this.statusRows) {
			const line = list.createDiv({ cls: "vpb-status-row" });
			line.createSpan({ cls: "vpb-status-dot" });
			line.createSpan({ text: row.label, cls: "vpb-status-row-label" });
			line.createSpan({ text: row.value, cls: "vpb-status-row-value" });
		}
	}

	/** Every operation on an already settled part of the setup. */
	private openStatusMenu(event: MouseEvent): void {
		const menu = new Menu();
		const login = this.state?.login;
		const cloudName = this.state?.cloud?.repository.name;
		const blogName = this.state?.blog?.repository.name;

		// Nothing to edit until the site config file exists.
		if (this.state?.preparation.ready) {
			menu.addItem((item) => {
				item.setTitle("配置博客").setIcon("sliders-horizontal").onClick(() => this.openSiteConfig());
			});
		}
		menu.addItem((item) => {
			item.setTitle("重新应用本地配置").setIcon("refresh-cw").onClick(() => this.runLocal(true));
		});
		menu.addSeparator();

		menu.addItem((item) => {
			item.setTitle("更换 PAT").setIcon("key").onClick(() => this.deps.openConnect());
		});
		menu.addItem((item) => {
			item.setTitle("配置云端仓库名称").setIcon("pencil").onClick(() => this.deps.openRepoName("cloud"));
		});
		menu.addItem((item) => {
			item.setTitle("配置博客仓库名称").setIcon("pencil").onClick(() => this.deps.openRepoName("blog"));
		});

		if (this.state?.connection) {
			menu.addSeparator();
			menu.addItem((item) => {
				item.setTitle("重新写入连接变量").setIcon("link").onClick(() => this.runConnection());
			});
		}

		if (login && (cloudName || blogName)) {
			menu.addSeparator();
			if (cloudName) {
				menu.addItem((item) => {
					item.setTitle("打开云端仓库").setIcon("lock").onClick(() => {
						window.open(`https://github.com/${login}/${cloudName}`, "_blank");
					});
				});
			}
			if (blogName) {
				menu.addItem((item) => {
					item.setTitle("打开博客仓库").setIcon("globe").onClick(() => {
						window.open(`https://github.com/${login}/${blogName}`, "_blank");
					});
				});
			}
		}

		menu.addSeparator();
		menu.addItem((item) => {
			item.setTitle("更新插件").setIcon("download").onClick(() => this.runPluginUpdate());
		});
		menu.showAtMouseEvent(event);
	}

	/**
	 * Updates only the plugin runtime. The theme version is a separate action:
	 * it rewrites the blog shell's pinned ref and never touches this plugin.
	 */
	private runPluginUpdate(): void {
		void (async () => {
			const notice = new Notice("正在检查更新…", 0);
			try {
				const result = await this.deps.controller.updatePlugin();
				notice.hide();
				new Notice(
					result.updated
						? `已更新到 ${result.latestVersion}，重启 Obsidian 后生效`
						: `已是最新版本 ${result.currentVersion}`,
					result.updated ? 10_000 : 4_000,
				);
			} catch (error) {
				notice.hide();
				new Notice(`更新失败：${errorMessage(error)}`, 8_000);
			}
		})();
	}

	private appendRetry(el: HTMLElement): void {
		const row = el.createDiv({ cls: "vpb-panel-actions" });
		this.button(row, "重试", () => this.refreshState());
	}

	// ------------------------------------------------------------------
	// Operations
	// ------------------------------------------------------------------

	private runCloud(
		intent: "create" | "push" | "pull",
		repository: { owner: string; name: string },
		overwrite = false,
	): void {
		void this.execute(`云端仓库`, async () => {
			if (!(await confirmAction(this.deps.app, confirmCloud(intent, repository.name)))) {
				return;
			}
			await this.deps.controller.ensureCloud({ overwrite });
		});
	}

	private runBlog(intent: "create" | "configure"): void {
		void this.execute(`博客仓库`, async () => {
			const state = this.state;
			const repository = state?.blog?.repository;
			if (!repository) return;
			if (!(await confirmAction(this.deps.app, confirmBlog(intent, repository.name)))) {
				return;
			}
			await this.deps.controller.ensureBlog({ updateTheme: intent === "configure" });
			new Notice("已触发构建", 4_000);
		});
	}

	private async execute(
		label: string,
		work: () => Promise<void>,
		settle?: () => Promise<void>,
	): Promise<void> {
		if (this.busy) return;
		this.busy = label;
		this.renderBusy();
		try {
			await work();
		} catch (error) {
			new Notice(`${label}操作失败：${errorMessage(error)}`, 8_000);
		} finally {
			this.busy = null;
			if (settle) {
				await settle();
			} else {
				await this.refreshState();
			}
		}
	}

	/**
	 * Probes repeatedly until the connection reads back as established.
	 *
	 * Writing secrets and Pages returns before GitHub's read endpoints reflect
	 * it, so a single immediate probe can report the previous state and make a
	 * successful connection look broken. Polls briefly instead of trusting the
	 * first read.
	 */
	private async settleConnection(): Promise<void> {
		const deadline = Date.now() + 10_000;
		this.renderLoading();

		for (;;) {
			await this.reloadState();
			if (this.state?.connection?.ready) break;
			if (Date.now() >= deadline) {
				new Notice("GitHub 尚未返回最新状态，稍后点 ⋯ 刷新确认即可。", 8_000);
				break;
			}
			await delay(1_200);
			this.renderLoading();
		}

		this.renderPanels();
		this.syncSections();
		void this.refreshGitStatus();
	}

	private renderBusy(): void {
		const el = this.busy === "博客仓库"
			? this.blogEl
			: this.busy === "本地准备"
				? this.localEl
				: this.busy === "连接"
					? this.connectionEl
					: this.cloudEl;
		if (!el) return;
		el.empty();
		renderPanel(el, {
			title: this.busy ?? "",
			tone: "progress",
			status: "正在执行…",
			detail: "可以中断，重新点击会从当前状态继续。",
		});
	}

	// ------------------------------------------------------------------
	// Auxiliary sections (only when both repositories are usable)
	// ------------------------------------------------------------------

	private syncSections(): void {
		const el = this.sectionsEl;
		if (!el) return;
		const key = this.state?.ready ? "ready" : "";

		if (key === this.mountedKey) {
			// Same readiness: keep existing nodes, refresh only their content.
			if (key === "ready") this.refreshContentOverview();
			return;
		}

		el.empty();
		this.gitStatusEl = undefined;
		this.mountedKey = key;
		if (key !== "ready") return;

		this.renderWriting(el);
		this.renderGitSync(el);
		this.renderContentOverview(el);
	}

	private renderWriting(container: HTMLElement): void {
		const section = container.createDiv({ cls: "vpb-section" });
		section.createEl("h3", { text: "写作" });
		const row = section.createDiv({ cls: "vpb-button-row" });
		this.button(row, "配置博客", () => this.openSiteConfig());
		this.button(row, "新建文章", () => {
			new NewArticleModal(this.deps.app, (input) => this.deps.createArticle(input)).open();
		});
	}

	private renderGitSync(container: HTMLElement): void {
		const section = container.createDiv({ cls: "vpb-section" });
		const header = section.createDiv({ cls: "vpb-card-header" });
		header.createEl("h3", { text: "Git 同步" });
		const actions = header.createDiv({ cls: "vpb-card-actions" });
		this.iconButton(actions, "刷新 Git 状态", "refresh-cw", () => {
			void this.refreshGitStatus();
		});

		this.gitStatusEl = section.createDiv({ cls: "vpb-git-status" });
		this.gitStatusEl.setText("正在读取 Git 状态…");

		const row = section.createDiv({ cls: "vpb-button-row" });
		this.button(row, "拉取", async () => {
			const git = await this.git();
			await git.pull();
			await this.deps.saveSettings({ lastGitSyncAt: Date.now() });
			await this.refreshState();
		});
		this.button(row, "提交并推送", async () => {
			const git = await this.git();
			const status = await git.status();
			if (status.all.length === 0) {
				throw new Error("没有需要提交的内容。");
			}
			const message = await new CommitMessageModal(this.deps.app).waitForMessage();
			if (message === null) return;

			await git.commitAll(message);
			await git.pushCurrent();
			await this.deps.saveSettings({ lastGitSyncAt: Date.now() });
			await this.deps.controller.getDeployment().recordTrigger(`提交：${message}`);
			await this.deps.controller.refreshDeployment();
			await this.refreshState();
		});
	}

	private renderContentOverview(container: HTMLElement): void {
		const section = container.createDiv({ cls: "vpb-section" });
		section.createEl("h3", { text: "内容概览" });
		this.statGrid = section.createDiv({ cls: "vpb-stat-grid" });
		this.refreshContentOverview();
	}

	private statGrid?: HTMLElement;

	private refreshContentOverview(): void {
		const grid = this.statGrid;
		if (!grid) return;
		grid.empty();

		const files = this.deps.app.vault.getMarkdownFiles();
		const tags = new Set<string>();
		let articles = 0;

		for (const file of files) {
			const frontmatter = this.deps.app.metadataCache.getFileCache(file)?.frontmatter;
			if (frontmatter?.layout === "doc") articles += 1;
			const raw = frontmatter?.tags;
			if (Array.isArray(raw)) {
				for (const tag of raw) {
					if (typeof tag === "string") tags.add(tag);
				}
			} else if (typeof raw === "string") {
				raw.split(/[,\s]+/).filter(Boolean).forEach((tag) => tags.add(tag));
			}
		}

		this.stat(grid, `${files.length}`, "Markdown 文件");
		this.stat(grid, `${articles}`, "已发布文章");
		this.stat(grid, `${tags.size}`, "标签");
	}

	private stat(container: HTMLElement, value: string, label: string): void {
		const item = container.createDiv({ cls: "vpb-stat" });
		item.createEl("strong", { text: value });
		item.createEl("span", { text: label });
	}

	// ------------------------------------------------------------------
	// Git
	// ------------------------------------------------------------------

	async refreshGitStatus(): Promise<void> {
		const el = this.gitStatusEl;
		if (!el) return;

		const engine = ObsidianGitVaultGit.fromApp(this.deps.app);
		if (!engine) {
			el.setText("Git 引擎未就绪：请启用 obsidian-git 插件。");
			return;
		}

		try {
			await engine.ensureReady();
			const [status, branch, unpushed] = await Promise.all([
				engine.status(),
				engine.branchInfo(),
				engine.getUnpushedCommits().catch(() => 0),
			]);
			el.empty();

			const banner = el.createDiv({ cls: "vpb-git-banner" });
			banner.createSpan({ cls: "vpb-status-dot" });
			if (status.conflicted.length > 0) {
				banner.addClass("is-conflict");
				banner.createSpan({ text: `存在 ${status.conflicted.length} 项冲突，请先解决再提交` });
			} else if (status.changed.length > 0) {
				banner.addClass("is-changes");
				banner.createSpan({ text: `有 ${status.changed.length} 项改动待提交` });
			} else if (unpushed > 0) {
				banner.addClass("is-unpushed");
				banner.createSpan({ text: `有 ${unpushed} 个提交待推送` });
			} else {
				banner.addClass("is-clean");
				banner.createSpan({ text: "已同步，工作区干净" });
			}

			const syncAt = this.deps.getSettings().lastGitSyncAt;
			const syncText = syncAt
				? ` · 上次同步 ${new Date(syncAt).toLocaleString("zh-CN", {
					month: "2-digit",
					day: "2-digit",
					hour: "2-digit",
					minute: "2-digit",
				})}`
				: "";
			el.createEl("div", {
				text: `分支：${branch.current || "未知"}${syncText}`,
				cls: "vpb-muted",
			});
		} catch (error) {
			el.setText(`Git 状态读取失败：${errorMessage(error)}`);
		}
	}

	private async git(): Promise<ObsidianGitVaultGit> {
		const engine = ObsidianGitVaultGit.fromApp(this.deps.app);
		if (!engine) {
			throw new Error("未检测到 obsidian-git，请先在第三方插件中启用 Git 插件。");
		}
		const settings = this.deps.getSettings();
		const pat = settings.pat.trim();
		const cloudRepo = settings.cloudRepo.trim();
		const login = this.state?.login ?? "";
		if (!pat || !login || !cloudRepo) {
			throw new Error("请先完成 GitHub 连接与云端仓库配置。");
		}

		engine.setCredentials(login, pat);
		await engine.ensureReady();
		await engine.setRemote("origin", authenticatedGitHubUrl({ owner: login, name: cloudRepo }, pat));
		return engine;
	}

	// ------------------------------------------------------------------
	// Menu
	// ------------------------------------------------------------------

	private openCloudMenu(event: MouseEvent): void {
		const menu = new Menu();
		menu.addItem((item) => {
			item.setTitle("配置云端仓库名称").setIcon("pencil").onClick(() => {
				this.deps.openRepoName("cloud");
			});
		});
		const login = this.state?.login;
		const name = this.state?.cloud?.repository.name;
		if (login && name) {
			menu.addItem((item) => {
				item.setTitle("打开云端仓库").setIcon("lock").onClick(() => {
					window.open(`https://github.com/${login}/${name}`, "_blank");
				});
			});
		}
		menu.showAtMouseEvent(event);
	}

	private openBlogMenu(event: MouseEvent): void {
		const menu = new Menu();
		menu.addItem((item) => {
			item.setTitle("配置博客仓库名称").setIcon("pencil").onClick(() => {
				this.deps.openRepoName("blog");
			});
		});
		const login = this.state?.login;
		const name = this.state?.blog?.repository.name;
		if (login && name) {
			menu.addItem((item) => {
				item.setTitle("打开博客仓库").setIcon("globe").onClick(() => {
					window.open(`https://github.com/${login}/${name}`, "_blank");
				});
			});
		}
		menu.showAtMouseEvent(event);
	}

	openMoreMenu(event: MouseEvent): void {
		const menu = new Menu();
		menu.addItem((item) => {
			item.setTitle("重新连接 GitHub").setIcon("plug").onClick(() => this.deps.openConnect());
		});
		menu.addItem((item) => {
			item.setTitle("修改云端仓库名").setIcon("lock").onClick(() => this.deps.openRepoName("cloud"));
		});
		menu.addItem((item) => {
			item.setTitle("修改博客仓库名").setIcon("globe").onClick(() => this.deps.openRepoName("blog"));
		});
		menu.addSeparator();

		const login = this.state?.login;
		const settings = this.deps.getSettings();
		if (login && settings.cloudRepo.trim()) {
			menu.addItem((item) => {
				item.setTitle("打开云端仓库").setIcon("lock").onClick(() => {
					window.open(`https://github.com/${login}/${settings.cloudRepo.trim()}`, "_blank");
				});
			});
		}
		if (login && settings.blogRepo.trim()) {
			menu.addItem((item) => {
				item.setTitle("打开博客仓库").setIcon("globe").onClick(() => {
					window.open(`https://github.com/${login}/${settings.blogRepo.trim()}`, "_blank");
				});
			});
		}
		menu.showAtMouseEvent(event);
	}

	// ------------------------------------------------------------------
	// Helpers
	// ------------------------------------------------------------------

	button(container: HTMLElement, label: string, action: () => void | Promise<void>): HTMLButtonElement {
		const button = container.createEl("button", { text: label, cls: "vpb-action-button" });
		button.addEventListener("click", async () => {
			button.disabled = true;
			try {
				await action();
			} catch (error) {
				new Notice(errorMessage(error), 8_000);
			} finally {
				button.disabled = false;
			}
		});
		return button;
	}

	iconButton(
		container: HTMLElement,
		label: string,
		icon: string,
		action: (event: MouseEvent) => void,
	): void {
		const button = container.createEl("button", { cls: "vpb-icon-button", attr: { "aria-label": label } });
		setIcon(button, icon);
		button.addEventListener("click", action);
	}

	getDeploymentSnapshot(): DeploymentSnapshot {
		return this.deps.controller.getDeployment().getSnapshot();
	}
}

interface StatusBarSpec {
	readonly tone: Tone;
	readonly label: string;
	readonly value: string;
	/** Labelled action rendered at the end of the bar. */
	readonly action?: { label: string; primary?: boolean; run(): void };
	/** Extra actions behind an icon; may accompany a labelled action. */
	readonly openMenu?: (event: MouseEvent) => void;
}

/** One line per component: a dot, a label, the current state, then actions. */
function renderStatusBar(container: HTMLElement, spec: StatusBarSpec): void {
	const bar = container.createDiv({ cls: `vpb-status-bar is-${spec.tone}` });
	bar.createSpan({ cls: "vpb-status-dot" });
	bar.createSpan({ text: spec.label, cls: "vpb-status-bar-label" });
	bar.createSpan({ text: spec.value, cls: "vpb-status-bar-value" });

	if (spec.action) {
		const button = bar.createEl("button", {
			text: spec.action.label,
			cls: spec.action.primary ? "vpb-action-button is-primary" : "vpb-action-button",
		});
		button.addEventListener("click", () => spec.action?.run());
	}

	if (spec.openMenu) {
		const button = bar.createEl("button", {
			cls: "vpb-icon-button",
			attr: { "aria-label": "更多操作" },
		});
		setIcon(button, "more-horizontal");
		button.addEventListener("click", (event) => spec.openMenu?.(event));
	}
}

/**
 * One block of the console: a header with status, an optional explanation and
 * the operations that apply to this repository only.
 */
function renderPanel(container: HTMLElement, spec: PanelSpec): void {
	const panel = container.createDiv({ cls: `vpb-panel is-${spec.tone}` });

	const head = panel.createDiv({ cls: "vpb-panel-head" });
	const title = head.createDiv({ cls: "vpb-panel-title" });
	title.createSpan({ cls: "vpb-status-dot" });
	title.createEl("strong", { text: spec.title });
	if (spec.tag) {
		title.createSpan({ text: spec.tag, cls: "vpb-panel-tag" });
	}

	if (spec.actions?.length || spec.openMenu) {
		const actions = head.createDiv({ cls: "vpb-panel-actions" });
		for (const action of spec.actions ?? []) {
			const button = actions.createEl("button", {
				text: action.label,
				cls: action.primary ? "vpb-action-button is-primary" : "vpb-action-button",
			});
			button.addEventListener("click", () => {
				void action.run();
			});
		}
		if (spec.openMenu) {
			const more = actions.createEl("button", {
				cls: "vpb-icon-button",
				attr: { "aria-label": "更多操作" },
			});
			setIcon(more, "more-horizontal");
			more.addEventListener("click", (event) => spec.openMenu?.(event));
		}
	}

	const body = panel.createDiv({ cls: "vpb-panel-body" });
	body.createEl("div", { text: spec.status, cls: "vpb-panel-status" });
	if (spec.detail) {
		body.createEl("div", { text: spec.detail, cls: "vpb-panel-detail" });
	}
	if (spec.footer) {
		panel.createEl("div", { text: spec.footer, cls: "vpb-panel-footer" });
	}
}

/** Human labels for the Obsidian settings VitePress depends on. */
function labelForConfigKey(key: string): string {
	switch (key) {
		case "useMarkdownLinks":
			return "Markdown 链接";
		case "newLinkFormat":
			return "相对路径";
		case "alwaysUpdateLinks":
			return "链接自动更新";
		case "attachmentFolderPath":
			return "附件目录";
		case "showUnsupportedFiles":
			return "显示非 Markdown 文件";
		default:
			return key;
	}
}

function labelForFile(path: string): string {
	if (path === "site_config.yml") return "站点配置";
	if (path.startsWith("public/")) return "public 目录";
	if (path.endsWith("trigger.yml")) return "触发工作流";
	return path;
}

/** Asks for a commit message; resolves null when the user cancels. */
class CommitMessageModal extends Modal {
	private resolve?: (value: string | null) => void;

	waitForMessage(): Promise<string | null> {
		this.open();
		return new Promise((resolve) => {
			this.resolve = resolve;
		});
	}

	onOpen(): void {
		this.contentEl.createEl("h3", { text: "提交并发布" });
		const input = this.contentEl.createEl("input", {
			cls: "vpb-text-input",
			attr: { type: "text", placeholder: "提交说明" },
		});
		input.value = `更新笔记 ${new Date().toLocaleString("zh-CN")}`;

		const footer = this.contentEl.createDiv({ cls: "modal-button-container" });
		footer.createEl("button", { text: "取消", type: "button" }).addEventListener("click", () => {
			this.finish(null);
		});
		footer.createEl("button", { text: "提交并推送", cls: "mod-cta" }).addEventListener("click", () => {
			this.finish(input.value.trim() || "更新笔记");
		});
		window.setTimeout(() => input.select(), 50);
	}

	onClose(): void {
		this.finish(null);
	}

	private finish(value: string | null): void {
		const resolve = this.resolve;
		this.resolve = undefined;
		this.close();
		resolve?.(value);
	}
}

function delay(ms: number): Promise<void> {
	return new Promise((resolve) => window.setTimeout(resolve, ms));
}
