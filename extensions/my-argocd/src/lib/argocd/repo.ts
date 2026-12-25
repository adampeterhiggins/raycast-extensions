/** Turns a git remote into the pages people open from it. */

/** Handles `git@host:org/repo.git` and `ssh://` as well, which a browser can't open. */
export function repoWebUrl(repoUrl: string | undefined): string | undefined {
  if (!repoUrl) {
    return undefined;
  }
  const scp = /^[\w.-]+@([\w.-]+):(?!\/)(.+)$/.exec(repoUrl);
  const candidate = scp ? `https://${scp[1]}/${scp[2]}` : repoUrl;
  if (!URL.canParse(candidate)) {
    return undefined;
  }
  const url = new URL(candidate);
  if (!["https:", "http:", "ssh:"].includes(url.protocol)) {
    return undefined;
  }
  const scheme = url.protocol === "http:" ? "http" : "https";
  const host = url.protocol === "ssh:" ? url.hostname : url.host;
  return `${scheme}://${host}${url.pathname.replace(/\/+$/, "").replace(/\.git$/, "")}`;
}

/** Only for the two hosts whose addresses are known, by name, including self-hosted ones. */
function forge(base: string): "github" | "gitlab" | undefined {
  const { hostname } = new URL(base);
  return hostname.includes("github") ? "github" : hostname.includes("gitlab") ? "gitlab" : undefined;
}

export function commitUrl(repoUrl: string | undefined, revision: string | undefined): string | undefined {
  const base = repoWebUrl(repoUrl);
  const host = base && forge(base);
  if (!base || !host || !revision || !/^[0-9a-f]{7,40}$/i.test(revision)) {
    return undefined;
  }
  return `${base}${host === "gitlab" ? "/-" : ""}/commit/${revision}`;
}

export function sourceUrl(
  repoUrl: string | undefined,
  path: string | undefined,
  revision: string | undefined,
): string | undefined {
  const base = repoWebUrl(repoUrl);
  const host = base && forge(base);
  if (!base || !host || !path) {
    return base;
  }
  const folder = path.replace(/^\.?\/+|\/+$/g, "");
  return `${base}${host === "gitlab" ? "/-" : ""}/tree/${revision || "HEAD"}/${folder}`;
}
