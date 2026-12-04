import { Modal, Setting, type App } from "obsidian";

import type { PluginSettings } from "../settings";
import { errorMessage, sanitizeRepoName, validateRepoName } from "../utils/repo";

export type RepositoryKind = "cloud" | "blog";

export interface RepoNameModalDeps {
	readonly app: App;
	readonly kind: RepositoryKind;
	/** Login of the verified PAT, used for placeholders and defaults. */
	readonly login: string;
	getSettings(): PluginSettings;
	saveSettings(changes: Partial<PluginSettings>): Promise<void>;
	/** Reports which repository was renamed so only that panel refreshes. */
	onChanged(kind: RepositoryKind): void;
}

/**
 * Names one repository.
 *
 * Records a string and nothing else: creating the repository stays an
 * explicit action on the console panel, where its effects are confirmed.
 */
export class RepoNameModal extends Modal {
	private value = "";
	private error: string | null = null;
	private errorEl?: HTMLElement;
	/** Only a real save should trigger a repaint of the panel behind. */
	private changed = false;

	constructor(private readonly deps: RepoNameModalDeps) {
		super(deps.app);
	}

	onOpen(): void {
		const isCloud = this.deps.kind === "cloud";
		this.value = isCloud
			? this.deps.getSettings().cloudRepo
			: this.deps.getSettings().blogRepo;

		this.contentEl.createEl("h3", {
			text: isCloud ? "配置云端仓库名称" : "配置博客仓库名称",
		});

		const fallback = this.defaultName();

		new Setting(this.contentEl)
			.setName("仓库名称")
			.setDesc(isCloud
				? `私密仓库，保存这个 Vault 的全部内容。留空则使用 ${fallback}。`
				: `公开仓库，用于构建和发布站点。留空则使用 ${fallback}。`)
			.addText((text) => {
				text.setPlaceholder(fallback)
					.setValue(this.value)
					.onChange((value) => {
						this.value = value.trim();
						this.error = null;
						this.renderError();
					});
				text.inputEl.addEventListener("keydown", (event) => {
					if (event.key === "Enter") {
						event.preventDefault();
						void this.save();
					}
				});
				window.setTimeout(() => text.inputEl.focus(), 50);
			});

		this.errorEl = this.contentEl.createDiv({ cls: "vpb-error" });

		const footer = this.contentEl.createDiv({ cls: "modal-button-container" });
		footer.createEl("button", { text: "取消", type: "button" })
			.addEventListener("click", () => this.close());
		footer.createEl("button", { text: "保存", cls: "mod-cta", type: "button" })
			.addEventListener("click", () => {
				void this.save();
			});
	}

	onClose(): void {
		this.contentEl.empty();
		if (this.changed) {
			this.deps.onChanged(this.deps.kind);
		}
	}

	/**
	 * Name used when the field is left empty. Sanitised for GitHub, so a vault
	 * called "我的笔记" still yields a legal default rather than an error.
	 */
	private defaultName(): string {
		if (this.deps.kind === "cloud") {
			return sanitizeRepoName(this.deps.app.vault.getName(), "my-blog-wiki");
		}
		return this.deps.login ? `${this.deps.login}.github.io` : "my-blog.github.io";
	}

	private renderError(): void {
		this.errorEl?.setText(this.error ?? "");
	}

	private async save(): Promise<void> {
		try {
			const name = validateRepoName(
				this.value.trim() || this.defaultName(),
				this.deps.kind === "cloud" ? "云端仓库" : "博客仓库",
			);
			await this.deps.saveSettings(
				this.deps.kind === "cloud" ? { cloudRepo: name } : { blogRepo: name },
			);
			this.changed = true;
			this.close();
		} catch (error) {
			this.error = errorMessage(error);
			this.renderError();
		}
	}
}
