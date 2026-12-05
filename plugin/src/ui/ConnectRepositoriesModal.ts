import { Modal, Setting, type App } from "obsidian";

import type { PluginSettings } from "../settings";

export interface ConnectRepositoriesModalDeps {
	readonly app: App;
	getSettings(): PluginSettings;
	saveSettings(changes: Partial<PluginSettings>): Promise<void>;
	/** Runs the connection after the dialog is confirmed and closed. */
	onConfirm(): void;
}

/**
 * Final setup step, and the only place Vercel credentials are collected.
 *
 * Writing the mutual secrets is the point where the two repositories start
 * referring to each other, so it is also the natural moment to ask for the
 * optional second deployment target — leaving it empty keeps GitHub Pages as
 * the only destination.
 */
export class ConnectRepositoriesModal extends Modal {
	private token = "";
	private orgId = "";
	private projectId = "";

	constructor(private readonly deps: ConnectRepositoriesModalDeps) {
		super(deps.app);
	}

	onOpen(): void {
		const settings = this.deps.getSettings();
		this.token = settings.vercelToken;
		this.orgId = settings.vercelOrgId;
		this.projectId = settings.vercelProjectId;

		this.contentEl.createEl("h3", { text: "建立仓库连接" });
		this.contentEl.createEl("p", {
			text: "两个仓库都已就位。这一步把博客壳对齐到当前主题，并写入互相指向的变量。",
			cls: "vpb-confirm-summary",
		});

		const list = this.contentEl.createEl("ul", { cls: "vpb-confirm-points" });
		for (const point of [
			"博客壳的部署工作流重写为当前主题版本",
			"云端仓库写入 BLOG_REPO 与 PAT（推送后通知博客）",
			"博客仓库写入 WIKI_URL 与 PAT（构建时拉取文章）",
			"启用两个仓库的 Actions 执行权限",
			"把博客的 Pages 来源设为 GitHub Actions",
			"触发一次构建",
		]) {
			list.createEl("li", { text: point });
		}

		this.renderVercel();

		const footer = this.contentEl.createDiv({ cls: "modal-button-container" });
		footer.createEl("button", { text: "取消", type: "button" })
			.addEventListener("click", () => this.close());
		footer.createEl("button", { text: "建立连接", cls: "mod-cta", type: "button" })
			.addEventListener("click", () => {
				void this.confirm();
			});
	}

	onClose(): void {
		this.contentEl.empty();
	}

	private renderVercel(): void {
		this.contentEl.createEl("h4", { text: "可选：Vercel 部署", cls: "vpb-modal-section" });
		this.contentEl.createEl("p", {
			text: "三项都填写才会启用；留空则只部署到 GitHub Pages。",
			cls: "vpb-muted",
		});

		new Setting(this.contentEl)
			.setName("Token")
			.setDesc("Vercel 账号设置中创建的访问令牌。")
			.addText((text) => {
				text.inputEl.type = "password";
				text.setPlaceholder("留空则不启用")
					.setValue(this.token)
					.onChange((value) => {
						this.token = value.trim();
					});
			});

		new Setting(this.contentEl)
			.setName("Org ID")
			.setDesc("Vercel 项目设置中的 Team ID；个人账号可在项目 Settings 里找到。")
			.addText((text) => {
				text.setPlaceholder("team_…")
					.setValue(this.orgId)
					.onChange((value) => {
						this.orgId = value.trim();
					});
			});

		new Setting(this.contentEl)
			.setName("Project ID")
			.setDesc("Vercel 项目的 Prj_ 开头标识。")
			.addText((text) => {
				text.setPlaceholder("prj_…")
					.setValue(this.projectId)
					.onChange((value) => {
						this.projectId = value.trim();
					});
			});
	}

	private async confirm(): Promise<void> {
		// Persist first: the connection step reads these back from settings.
		await this.deps.saveSettings({
			vercelToken: this.token,
			vercelOrgId: this.orgId,
			vercelProjectId: this.projectId,
		});
		this.close();
		this.deps.onConfirm();
	}
}
