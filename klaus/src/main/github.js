const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

function parseRepo(input) {
	const s = String(input || "").trim().replace(/\.git$/, "").replace(/\/+$/, "");
	const m = s.match(/github\.com[/:]([\w.-]+)\/([\w.-]+)/i) || s.match(/^([\w.-]+)\/([\w.-]+)$/);
	if (!m) throw new Error(`"${input}" isn't a GitHub repo. Use owner/name, like ollama/ollama, or its github.com link.`);
	return { owner: m[1], repo: m[2], full: `${m[1]}/${m[2]}` };
}

// A github.com link may point at a file or folder: owner/repo/blob/branch/path or tree/branch/path.
function parseGithubLink(input) {
	const m = String(input || "").match(/github\.com\/([\w.-]+)\/([\w.-]+)\/(?:blob|tree)\/([^/]+)\/(.+)$/i);
	return m ? { repo: `${m[1]}/${m[2]}`, ref: m[3], path: decodeURIComponent(m[4]) } : null;
}

function createGithubTools({ fetchImpl = globalThis.fetch, approve, run, getConfig = () => ({}), platform = process.platform }) {
	async function api(url, accept = "application/vnd.github+json") {
		const headers = { Accept: accept, "User-Agent": "Klaus-assistant" };
		const token = getConfig().githubToken;
		if (token) headers.Authorization = `Bearer ${token}`;
		const res = await fetchImpl(url, { headers, signal: AbortSignal.timeout(20000) });
		if (res.status === 404) throw new Error("Not found on GitHub. Check the name, or it may be private.");
		if (res.status === 403 || res.status === 429) throw new Error("GitHub's hourly limit for anonymous use was reached. Try again later.");
		if (!res.ok) throw new Error(`GitHub returned HTTP ${res.status}`);
		return accept.includes("raw") ? res.text() : res.json();
	}

	const definitions = [
		{
			name: "github_search",
			description: "Search GitHub for open-source projects, e.g. 'pine script indicators', 'mt5 python bot', 'electron voice assistant'. Returns the best repos with stars and descriptions.",
			parameters: {
				type: "object",
				properties: {
					query: { type: "string" },
					language: { type: "string", description: "Optional, e.g. Python, TypeScript" },
				},
				required: ["query"],
			},
		},
		{
			name: "github_repo",
			description: "Look at a GitHub repo: description, stars, licence, its top-level files and its README.",
			parameters: { type: "object", properties: { repo: { type: "string", description: "owner/name or a github.com link" } }, required: ["repo"] },
		},
		{
			name: "github_read",
			description: "Read a file, or list a folder, from a GitHub repo without downloading it. Also accepts a github.com/.../blob/... link.",
			parameters: {
				type: "object",
				properties: {
					repo: { type: "string" },
					path: { type: "string", description: "File or folder path inside the repo, empty for the top" },
					ref: { type: "string", description: "Branch, tag or commit, default the main branch" },
				},
				required: ["repo"],
			},
		},
		{
			name: "clone_repo",
			description: "Download a whole GitHub repo with git to study, run or build on it. Defaults to ~/Projects/<name>. The user approves it.",
			parameters: {
				type: "object",
				properties: { repo: { type: "string" }, folder: { type: "string" } },
				required: ["repo"],
			},
		},
	];

	const handlers = {
		async github_search({ query, language }) {
			const q = encodeURIComponent(`${query}${language ? ` language:${language}` : ""}`);
			const data = await api(`https://api.github.com/search/repositories?q=${q}&sort=stars&order=desc&per_page=8`);
			if (!data.items?.length) return `No repos found for "${query}".`;
			return data.items
				.map((r, i) => `${i + 1}. ${r.full_name} (${r.stargazers_count.toLocaleString("en")} stars, ${r.language || "?"}, updated ${r.pushed_at?.slice(0, 10)})\n   ${r.description || "(no description)"}`)
				.join("\n");
		},

		async github_repo({ repo }) {
			const { full } = parseRepo(repo);
			const [info, contents] = await Promise.all([api(`https://api.github.com/repos/${full}`), api(`https://api.github.com/repos/${full}/contents`).catch(() => [])]);
			let readme = "";
			try {
				readme = await api(`https://api.github.com/repos/${full}/readme`, "application/vnd.github.raw");
			} catch {}
			const files = Array.isArray(contents) ? contents.map((c) => `${c.name}${c.type === "dir" ? "/" : ""}`).join(", ") : "";
			return [
				`${info.full_name}: ${info.description || "(no description)"}`,
				`${info.stargazers_count.toLocaleString("en")} stars, ${info.forks_count} forks, ${info.language || "?"}, licence ${info.license?.spdx_id || "none stated"}, default branch ${info.default_branch}, last push ${info.pushed_at?.slice(0, 10)}${info.archived ? ", ARCHIVED" : ""}.`,
				files ? `Top level: ${files}` : "",
				readme ? `\nREADME:\n${readme.slice(0, 7000)}${readme.length > 7000 ? "\n...[README continues]" : ""}` : "",
			]
				.filter(Boolean)
				.join("\n");
		},

		async github_read({ repo, path: p = "", ref }) {
			const link = parseGithubLink(repo);
			const target = link ? parseRepo(link.repo) : parseRepo(repo);
			const filePath = String(link ? link.path : p || "").replace(/^\/+/, "");
			const branch = link ? link.ref : ref;
			const q = branch ? `?ref=${encodeURIComponent(branch)}` : "";
			const encoded = filePath.split("/").map(encodeURIComponent).join("/");
			const meta = await api(`https://api.github.com/repos/${target.full}/contents/${encoded}${q}`);
			if (Array.isArray(meta)) {
				return `${target.full}/${filePath || ""}\n${meta.map((c) => `${c.type === "dir" ? "[folder] " : ""}${c.name}${c.type === "file" ? ` (${c.size} bytes)` : ""}`).join("\n")}`;
			}
			if (meta.size > 1024 * 1024) return `${filePath} is ${Math.round(meta.size / 1024)} KB, too big to read here. Use clone_repo to download the repo.`;
			const text = await api(`https://api.github.com/repos/${target.full}/contents/${encoded}${q}`, "application/vnd.github.raw");
			if (/\u0000/.test(text)) return `${filePath} is a binary file.`;
			return `${target.full}/${filePath}\n${text.length > 15000 ? `${text.slice(0, 15000)}\n...[file continues, ${text.length - 15000} more characters]` : text}`;
		},

		async clone_repo({ repo, folder }) {
			const { full, repo: name } = parseRepo(repo);
			const dest = folder ? path.resolve(String(folder).replace(/^~(?=$|[\\/])/, os.homedir())) : path.join(os.homedir(), "Projects", name);
			if (fs.existsSync(dest) && fs.readdirSync(dest).length) throw new Error(`${dest} already exists and isn't empty. Choose another folder.`);
			const ok = await approve("Download this repo?", `github.com/${full}\n\ninto ${dest}`);
			if (!ok) return "The user declined the download.";
			fs.mkdirSync(path.dirname(dest), { recursive: true });
			const quote = (s) => (platform === "win32" ? `'${s.replace(/'/g, "''")}'` : `'${s.replace(/'/g, "'\\''")}'`);
			const r = await run(`git clone --depth 1 ${quote(`https://github.com/${full}.git`)} ${quote(dest)}`, { platform, timeoutMs: 15 * 60000 });
			if (r.code !== 0) {
				if (/not recognized|not found|No such file/i.test(r.stderr) && !fs.existsSync(dest)) {
					return "git isn't installed. Install it with install_app Git, then try again.";
				}
				throw new Error(`git clone failed: ${r.stderr.trim().split("\n").slice(-3).join(" ")}`);
			}
			return `Downloaded github.com/${full} to ${dest}. Use project_tree and view_code to explore it.`;
		},
	};

	return { definitions, handlers };
}

module.exports = { createGithubTools, parseRepo, parseGithubLink };
