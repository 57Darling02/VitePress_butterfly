import type { GitHubRepositoryRef } from "../services/github";

const REPO_NAME_PATTERN = /^[A-Za-z0-9._-]+$/;

/** Validates a GitHub repository name typed by the user. */
export function validateRepoName(value: string, label: string): string {
	const name = value.trim();
	if (!name) {
		throw new Error(`请先填写${label}名。`);
	}
	if (!REPO_NAME_PATTERN.test(name)) {
		throw new Error(`${label}名只能包含字母、数字、点、下划线和连字符。`);
	}
	return name;
}

/** Turns an arbitrary vault name into a GitHub-legal repository name. */
export function sanitizeRepoName(value: string, fallback: string): string {
	const cleaned = value
		.trim()
		.replace(/[^A-Za-z0-9._-]/g, "-")
		.replace(/^-+|-+$/g, "");
	return cleaned || fallback;
}

/**
 * Origin URL with the PAT embedded.
 *
 * Obsidian-git resolves credentials through a credential helper on desktop,
 * which can pop an account picker even when a PAT is configured. An
 * authenticated URL always wins over the helper, so every Git operation the
 * plugin triggers uses the verified token.
 */
export function authenticatedGitHubUrl(repository: GitHubRepositoryRef, pat: string): string {
	const owner = encodeURIComponent(repository.owner);
	const token = encodeURIComponent(pat);
	return `https://${owner}:${token}@github.com/${repository.owner}/${repository.name}.git`;
}

export function errorMessage(error: unknown): string {
	return error instanceof Error && error.message ? error.message : String(error);
}
