import { Modal, Setting, type App } from "obsidian";

import type { PluginSettings } from "../settings";
import { errorMessage } from "../utils/repo";
import type { ConsoleController } from "../services/console";

export interface ConnectModalDeps {
	readonly app: App;
	readonly controller: ConsoleController;
	getSettings(): PluginSettings;
	saveSettings(changes: Partial<PluginSettings>): Promise<void>;
	/** Called when the dialog closes so the console re-probes. */
	onChanged(): void;
}

/**
 * GitHub connectivity only.
 *
 * Authentication and repository selection are separate concerns: this dialog
 * never asks for a repository name and never creates anything. Once a PAT is
 * verified, the console reports which repository is still missing and offers
 * exactly that step.
 */
export class ConnectModal extends Modal {
	private pat = "";
	private login: string | null = null;
	private error: string | null = null;
	private busy = false;
	private statusEl?: HTMLElement;
	private buttonEl?: HTMLButtonElement;

	constructor(private readonly deps: ConnectModalDeps) {
		super(deps.app);
	}

	onOpen(): void {
		this.pat = this.deps.getSettings().pat;
		this.login = null;
		this.error = null;
		this.render();

		// A stored PAT is usually still valid: verify it so the dialog opens in
		// its final state instead of asking the user to click again.
		if (this.pat.trim()) {
			void this.verify();
		}
	}

	onClose(): void {
		this.contentEl.empty();
		this.deps.onChanged();
	}

	private render(): void {
		this.contentEl.empty();
		this.contentEl.createEl("h3", { text: "连接 GitHub" });
		this.contentEl.createEl("p", {
			text: "插件需要读取与创建仓库的权限；PAT 只保存在本机。",
			cls: "vpb-muted",
		});

		new Setting(this.contentEl)
			.setName("GitHub PAT")
			.setDesc("Classic token，勾选 repo 与 workflow。")
			.addText((text) => {
				text.inputEl.type = "password";
				text.setPlaceholder("ghp_…")
					.setValue(this.pat)
					.onChange((value) => {
						this.pat = value.trim();
						this.login = null;
						this.renderStatusLine();
					});
				window.setTimeout(() => text.inputEl.focus(), 50);
			})
			.addButton((button) => {
				button.setButtonText("检测连通性");
				if (this.pat.trim()) button.setCta();
				button.onClick(() => {
					void this.verify();
				});
			});

		this.statusEl = this.contentEl.createDiv({ cls: "vpb-connect-status" });
		this.renderStatusLine();

		const footer = this.contentEl.createDiv({ cls: "modal-button-container" });
		footer.createEl("button", { text: "取消", type: "button" })
			.addEventListener("click", () => this.close());

		this.buttonEl = footer.createEl("button", { text: "完成", type: "button" });
		this.buttonEl.disabled = !this.login;
		this.buttonEl.addEventListener("click", () => {
			if (!this.login) return;
			this.close();
		});
	}

	private renderStatusLine(): void {
		const el = this.statusEl;
		if (!el) return;
		el.empty();

		if (this.error) {
			el.createEl("span", { text: this.error, cls: "vpb-error" });
			return;
		}
		if (this.busy) {
			el.createEl("span", { text: "正在验证 PAT…", cls: "vpb-muted" });
			return;
		}
		if (this.login) {
			el.createEl("span", { text: `✓ 已连接 ${this.login}`, cls: "vpb-connected-login" });
			return;
		}
		if (this.pat.trim()) {
			el.createEl("span", { text: "尚未验证，点「检测连通性」继续。", cls: "vpb-muted" });
		}
	}

	private async verify(): Promise<void> {
		if (this.busy) return;
		if (!this.pat.trim()) {
			this.error = "请先填写 PAT。";
			this.renderStatusLine();
			return;
		}

		this.busy = true;
		this.error = null;
		this.renderStatusLine();
		if (this.buttonEl) this.buttonEl.disabled = true;

		try {
			await this.deps.saveSettings({ pat: this.pat });
			const state = await this.deps.controller.state();
			if (state.pat.kind !== "valid") {
				this.error = state.pat.message ?? "PAT 校验失败。";
				this.login = null;
			} else {
				this.login = state.pat.login;
			}
		} catch (error) {
			this.error = errorMessage(error);
			this.login = null;
		} finally {
			this.busy = false;
			this.renderStatusLine();
			if (this.buttonEl) this.buttonEl.disabled = !this.login;
		}
	}
}
