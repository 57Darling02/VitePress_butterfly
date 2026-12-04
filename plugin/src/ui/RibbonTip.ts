import { setIcon } from "obsidian";

export interface RibbonTipState {
	/** Status line, for example "博客待配置". */
	readonly title: string;
	/** Button label, for example "打开控制台". */
	readonly action: string;
	readonly tone: "neutral" | "warn" | "ok";
}

export interface RibbonTip {
	/** Re-renders an open card after the state changed. */
	refresh(): void;
	destroy(): void;
}

const HIDE_DELAY_MS = 180;

/**
 * Hover card for the ribbon icon.
 *
 * Obsidian's native tooltip is a plain `title` attribute: text only, no
 * interaction. The ribbon is the plugin's primary entry point, so it renders
 * its own card that can carry the current status *and* an actionable button.
 *
 * The icon itself keeps the same click behaviour, so the card never becomes
 * the only way in.
 */
export function attachRibbonTip(
	iconEl: HTMLElement,
	getState: () => RibbonTipState,
	onAction: () => void,
): RibbonTip {
	let card: HTMLElement | null = null;
	let hideTimer: number | undefined;

	// A cosmetic decoration must never be able to break plugin startup.
	if (typeof iconEl?.addEventListener !== "function") {
		return { refresh(): void {}, destroy(): void {} };
	}

	// Suppress the native tooltip: two overlapping tooltips are unusable.
	iconEl.removeAttribute("title");
	iconEl.setAttribute("aria-label", getState().title);

	const show = (): void => {
		window.clearTimeout(hideTimer);
		if (card) return;

		const state = getState();
		card = document.body.createDiv({ cls: `vpb-ribbon-tip is-${state.tone}` });

		const dot = card.createSpan({ cls: "vpb-ribbon-tip-dot" });
		dot.setAttribute("aria-hidden", "true");
		card.createSpan({ text: state.title, cls: "vpb-ribbon-tip-text" });

		const button = card.createEl("button", { cls: "vpb-ribbon-tip-action" });
		button.createSpan({ text: state.action });
		setIcon(button.createSpan({ cls: "vpb-ribbon-tip-icon" }), "arrow-right");

		button.addEventListener("click", (event) => {
			event.stopPropagation();
			hide();
			onAction();
		});

		position(card, iconEl);
		card.addEventListener("mouseenter", () => window.clearTimeout(hideTimer));
		card.addEventListener("mouseleave", hide);
	};

	const hide = (): void => {
		window.clearTimeout(hideTimer);
		hideTimer = window.setTimeout(() => {
			card?.remove();
			card = null;
		}, HIDE_DELAY_MS);
	};

	iconEl.addEventListener("mouseenter", show);
	iconEl.addEventListener("mouseleave", hide);
	iconEl.addEventListener("focus", show);
	iconEl.addEventListener("blur", hide);

	return {
		refresh(): void {
			if (!card) return;
			card.remove();
			card = null;
			show();
		},
		destroy(): void {
			window.clearTimeout(hideTimer);
			card?.remove();
			card = null;
			iconEl.removeEventListener("mouseenter", show);
			iconEl.removeEventListener("mouseleave", hide);
			iconEl.removeEventListener("focus", show);
			iconEl.removeEventListener("blur", hide);
		},
	};
}

/** Places the card to the right of the icon, clamped to the viewport. */
function position(card: HTMLElement, anchor: HTMLElement): void {
	const rect = anchor.getBoundingClientRect();
	const margin = 8;
	const cardRect = card.getBoundingClientRect();

	let top = rect.top + rect.height / 2 - cardRect.height / 2;
	top = Math.max(margin, Math.min(top, window.innerHeight - cardRect.height - margin));

	card.style.top = `${Math.round(top)}px`;
	card.style.left = `${Math.round(rect.right + margin)}px`;
}
