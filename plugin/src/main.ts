import { Notice, Plugin, TFile } from "obsidian";

import { DEFAULT_SETTINGS, type PluginSettings } from "./settings";
import { ConsoleController } from "./services/console";
import { CONSOLE_VIEW_TYPE, ConsoleView } from "./ui/ConsoleView";
import { NewArticleModal, type NewArticleInput } from "./ui/NewArticleModal";
import { attachRibbonTip, type RibbonTip, type RibbonTipState } from "./ui/RibbonTip";
import { ConnectModal } from "./ui/ConnectModal";
import { RepoNameModal } from "./ui/RepoNameModal";
import { SiteConfigModal } from "./ui/SiteConfigModal";

export default class VitePressButterflyPlugin extends Plugin {
	settings!: PluginSettings;
	private controller!: ConsoleController;
	private ribbonTip?: RibbonTip;

	async onload(): Promise<void> {
		console.log(`[vpb] onload v${this.manifest.version}`);
		await this.loadSettings();

		this.controller = new ConsoleController({
			app: this.app,
			getSettings: () => this.settings,
			saveSettings: (changes) => this.updateSettings(changes),
			pluginVersion: this.manifest.version,
			pluginId: this.manifest.id,
		});

		this.registerView(
			CONSOLE_VIEW_TYPE,
			(leaf) => new ConsoleView(leaf, {
				app: this.app,
				controller: this.controller,
				pluginVersion: this.manifest.version,
				getSettings: () => this.settings,
				saveSettings: (changes) => this.updateSettings(changes),
				createArticle: (input) => this.createArticle(input),
			}),
		);

		const ribbonIcon = this.addRibbonIcon("rocket", "打开博客控制台", () => {
			void this.openConsole();
		});
		ribbonIcon.addClass("vpb-ribbon-icon");
		this.ribbonTip = attachRibbonTip(
			ribbonIcon,
			() => this.ribbonState(),
			() => void this.openConsole(),
		);

		// A fresh vault looks identical whether the plugin loaded or not: the
		// ribbon may be hidden, and nothing else advertises the console. One
		// notice while unconfigured is the only reliable way to point at it.
		if (!this.settings.pat.trim()) {
			new Notice("Ctrl+P 搜索「打开博客控制台」", 8_000);
		}

		this.addCommand({
			id: "open-console",
			name: "打开博客控制台",
			callback: () => void this.openConsole(),
		});
		this.addCommand({
			id: "connect",
			name: "连接 GitHub（PAT）",
			callback: () => this.openConnect(),
		});
		this.addCommand({
			id: "configure-repositories",
			name: "设置仓库名",
			callback: () => this.openConsole(),
		});
		this.addCommand({
			id: "trigger-deploy",
			name: "触发博客重建",
			callback: () => void this.runWithFeedback("触发部署", async () => {
				await this.controller.triggerDeploy("手动触发构建");
			}),
		});
		this.addCommand({
			id: "new-article",
			name: "新建博客文章",
			callback: () => {
				new NewArticleModal(this.app, (input) => this.createArticle(input)).open();
			},
		});
		this.addCommand({
			id: "configure-site",
			name: "配置博客",
			callback: () => {
				new SiteConfigModal(this.app, () => undefined).open();
			},
		});
	}

	// ------------------------------------------------------------------
	// Console
	// ------------------------------------------------------------------

	async openConsole(): Promise<void> {
		const existing = this.app.workspace.getLeavesOfType(CONSOLE_VIEW_TYPE)[0];
		if (existing) {
			await this.app.workspace.revealLeaf(existing);
			return;
		}

		// The right sidebar is the natural home on desktop; mobile has no
		// sidebar leaves, so it falls back to the active pane.
		const leaf = this.app.workspace.getRightLeaf(false) ?? this.app.workspace.getLeaf(false);
		await leaf.setViewState({ type: CONSOLE_VIEW_TYPE, active: true });
		await this.app.workspace.revealLeaf(leaf);
	}

	openConnect(): void {
		new ConnectModal({
			app: this.app,
			controller: this.controller,
			getSettings: () => this.settings,
			saveSettings: (changes) => this.updateSettings(changes),
			onChanged: () => {
				void this.refreshConsole();
			},
		}).open();
	}

	private async refreshConsole(): Promise<void> {
		for (const leaf of this.app.workspace.getLeavesOfType(CONSOLE_VIEW_TYPE)) {
			const view = leaf.view;
			if (view instanceof ConsoleView) {
				await view.refresh();
			}
		}
	}

	// ------------------------------------------------------------------
	// Settings
	// ------------------------------------------------------------------

	async loadSettings(): Promise<void> {
		const saved = (await this.loadData()) as Record<string, unknown> | null;
		const settings = { ...DEFAULT_SETTINGS };

		// Copy only keys this version knows about, so a new setting is picked up
		// automatically and settings removed from the type are dropped.
		for (const key of Object.keys(DEFAULT_SETTINGS) as Array<keyof PluginSettings>) {
			if (saved && key in saved && saved[key] !== undefined) {
				(settings as Record<string, unknown>)[key] = saved[key];
			}
		}

		this.settings = settings;
	}

	onunload(): void {
		this.ribbonTip?.destroy();
	}

	async updateSettings(changes: Partial<PluginSettings>): Promise<void> {
		let merged = { ...this.settings, ...changes };

		// The stored PAT secret is unreadable, so a new token can only be
		// reflected by rewriting the connection.
		if (changes.pat !== undefined && changes.pat.trim() !== this.settings.pat.trim()) {
			merged = { ...merged, linkedCloudRepo: "", linkedBlogRepo: "", lastDeploy: null };
		}

		this.settings = merged;
		await this.saveData(this.settings);
		this.ribbonTip?.refresh();
	}

	/** Local-only ribbon state: never probes the network. */
	private ribbonState(): RibbonTipState {
		const { pat, cloudRepo, blogRepo } = this.settings;
		if (!pat.trim()) {
			return { title: "等待配置 GitHub", action: "打开控制台", tone: "warn" };
		}
		if (!cloudRepo.trim() || !blogRepo.trim()) {
			return { title: "博客待配置", action: "打开控制台", tone: "warn" };
		}
		return { title: "博客已配置", action: "打开控制台", tone: "ok" };
	}

	// ------------------------------------------------------------------
	// Article creation
	// ------------------------------------------------------------------

	private async createArticle(input: NewArticleInput): Promise<void> {
		const title = input.title.trim();
		const name = sanitizePathSegment(title);
		if (!name) {
			throw new Error("无法从标题生成文件名。");
		}

		const folder = (input.directory ?? "")
			.split("/")
			.map(sanitizePathSegment)
			.filter((segment) => segment && segment !== "." && segment !== "..")
			.join("/");
		const path = folder ? `${folder}/${name}.md` : `${name}.md`;
		if (this.app.vault.getFileByPath(path)) {
			throw new Error(`文件已存在：${path}`);
		}

		// A JSON string is a valid YAML double-quoted scalar, so colons,
		// quotes and hashes in the title cannot break the frontmatter.
		const lines = [
			"---",
			`title: ${JSON.stringify(title)}`,
			`date: ${new Date().toISOString().slice(0, 10)}`,
			"layout: doc",
		];
		if (input.author?.trim()) lines.push(`author: ${JSON.stringify(input.author.trim())}`);
		if (input.cover?.trim()) lines.push(`cover: ${JSON.stringify(input.cover.trim())}`);
		if (input.tags?.length) {
			lines.push("tags:");
			for (const tag of input.tags) lines.push(`  - ${JSON.stringify(tag)}`);
		}
		if (input.description?.trim()) {
			lines.push(`description: ${JSON.stringify(input.description.trim())}`);
		}
		lines.push("---", "", `# ${title}`, "");

		if (folder) {
			await this.app.vault.createFolder(folder).catch(() => undefined);
		}
		const file = await this.app.vault.create(path, lines.join("\n"));
		await this.app.workspace.getLeaf(false).openFile(file as TFile);
	}

	private async runWithFeedback(name: string, action: () => Promise<unknown>): Promise<void> {
		try {
			await action();
		} catch (error) {
			new Notice(`${name}失败：${error instanceof Error ? error.message : String(error)}`, 8_000);
		}
	}
}

function sanitizePathSegment(value: string): string {
	return value
		.trim()
		.replace(/[\\/:*?"<>|#^[\]]/g, "-")
		.replace(/\s+/g, "-")
		.replace(/^-+|-+$/g, "");
}
