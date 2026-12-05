import { Modal, type App } from "obsidian";

export interface ConfirmActionOptions {
	readonly title: string;
	readonly summary: string;
	readonly points?: readonly string[];
	readonly confirmLabel: string;
	readonly danger?: boolean;
}

export type CloudIntent = "create" | "push" | "pull";
export type BlogIntent = "create" | "configure";

/**
 * Confirmation for operations that create repositories or move content.
 *
 * Each action states which repository is touched and what happens to the
 * content already there, so "create a new repository" is never mistaken for
 * "overwrite an existing one".
 */
export function confirmAction(app: App, options: ConfirmActionOptions): Promise<boolean> {
	return new Promise((resolve) => {
		new ConfirmActionModal(app, options, resolve).open();
	});
}

export function confirmCloud(intent: CloudIntent, repository: string): ConfirmActionOptions {
	switch (intent) {
		case "create":
			return {
				title: "初始化云端仓库",
				summary: `将创建私密仓库 ${repository}，并上传当前 Vault 的内容。`,
				points: [
					"仓库创建为私密仓库",
					"本地初始化 Git、提交当前内容后推送",
					"Actions 变量与 Pages 在最后一步「连接」中统一配置",
				],
				confirmLabel: "初始化",
			};
		case "push":
			return {
				title: "上传到云端",
				summary: `将把本地提交推送到 ${repository}。`,
				points: [
					"只推送本地已有的提交",
					"如果云端存在本地没有的提交，推送会被拒绝，不会覆盖",
				],
				confirmLabel: "上传",
			};
		case "pull":
			return {
				title: "从云端拉取",
				summary: `将把 ${repository} 的内容拉取到本 Vault。`,
				points: [
					"本地同名文件会被云端版本替换",
					"只在本地存在的文件会保留",
				],
				confirmLabel: "拉取",
			};
	}
}

export function confirmBlog(intent: BlogIntent, repository: string): ConfirmActionOptions {
	switch (intent) {
		case "create":
			return {
				title: "初始化博客仓库",
				summary: `将创建公开仓库 ${repository}，并写入主题工作流。`,
				points: [
					"仓库创建为公开仓库（GitHub Pages 需要）",
					"写入 deploy.yml，主题版本钉定到当前 commit",
					"Actions 变量、Pages 与首次构建在最后一步「连接」中完成",
				],
				confirmLabel: "初始化",
			};
		case "configure":
			return {
				title: "更新博客主题",
				summary: `将把 ${repository} 的部署工作流钉定到最新主题版本。`,
				points: [
					"重写 .github/workflows/deploy.yml 的版本引用",
					"该仓库只有这一个文件，不涉及任何内容",
					"更新后会自动触发一次构建",
				],
				confirmLabel: "更新主题",
			};
	}
}

class ConfirmActionModal extends Modal {
	private settled = false;

	constructor(
		app: App,
		private readonly options: ConfirmActionOptions,
		private readonly resolve: (confirmed: boolean) => void,
	) {
		super(app);
	}

	onOpen(): void {
		this.modalEl.addClass("vpb-confirm-modal");
		this.contentEl.createEl("h3", { text: this.options.title });
		this.contentEl.createEl("p", { text: this.options.summary, cls: "vpb-confirm-summary" });

		if (this.options.points?.length) {
			const list = this.contentEl.createEl("ul", { cls: "vpb-confirm-points" });
			for (const point of this.options.points) {
				list.createEl("li", { text: point });
			}
		}

		const footer = this.contentEl.createDiv({ cls: "modal-button-container" });
		footer.createEl("button", { text: "取消", type: "button" })
			.addEventListener("click", () => this.finish(false));

		const confirm = footer.createEl("button", {
			text: this.options.confirmLabel,
			cls: this.options.danger ? "mod-warning" : "mod-cta",
			type: "button",
		});
		confirm.addEventListener("click", () => this.finish(true));
		window.setTimeout(() => confirm.focus(), 50);
	}

	onClose(): void {
		this.contentEl.empty();
		this.finish(false);
	}

	private finish(confirmed: boolean): void {
		if (this.settled) return;
		this.settled = true;
		this.resolve(confirmed);
		this.close();
	}
}

/** Confirmation for preparing this vault locally. */
export function confirmLocal(): ConfirmActionOptions {
	return {
		title: "初始化博客环境",
		summary: "将把当前 Vault 准备成可发布的博客环境。",
		points: [
			"创建 Git 仓库并设置提交身份",
			"从主题模板拉取站点配置、写作示例与触发工作流",
			"本地已有的同名文件不会被覆盖",
			"设置 Markdown 链接、相对路径与附件目录",
			"未安装 Git 插件时，自动安装内置的 Obsidian Git",
			"不修改已有笔记内容，也不访问 GitHub",
		],
		confirmLabel: "开始准备",
	};
}
