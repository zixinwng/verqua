const DEFAULT_GITHUB_REPO_SLUG = "zixinwng/verqua";

const envRepoSlug = (import.meta.env.VITE_GITHUB_REPO_SLUG as string | undefined)?.trim();

export const GITHUB_REPO_SLUG = envRepoSlug || DEFAULT_GITHUB_REPO_SLUG;
export const GITHUB_REPO_URL = `https://github.com/${GITHUB_REPO_SLUG}`;
export const GITHUB_SELF_HOST_URL = `${GITHUB_REPO_URL}/blob/main/docs/guides/self-hosting.md`;
export const GITHUB_ARCHITECTURE_URL = `${GITHUB_REPO_URL}/blob/main/docs/guides/architecture.md`;
export const GITHUB_ISSUES_URL = `${GITHUB_REPO_URL}/issues`;

export const LICENSE_LABEL = "AGPL-3.0";
export const SDK_LICENSE_LABEL = "Apache-2.0";
