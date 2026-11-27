const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawn } = require("node:child_process");

const SKIP_DIRS = new Set(["node_modules", ".git", "dist", "build", ".next", "out", "coverage", "venv", ".venv", "__pycache__", "target", ".cache", ".idea"]);
const MAX_VIEW_LINES = 400;

function expandPath(input, base = os.homedir()) {
	let p = String(input || "").trim().replace(/^["']|["']$/g, "");
	if (!p) return base;
	if (p === "~" || p.startsWith("~/") || p.startsWith("~\\")) p = path.join(os.homedir(), p.slice(1));
	if (!path.isAbsolute(p)) p = path.join(base, p);
	return path.normalize(p);
}

function globToRegex(glob) {
	const re = String(glob)
		.split(",")
		.map((g) => g.trim())
		.filter(Boolean)
		.map((g) => g.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*\*/g, "\u0000").replace(/\*/g, "[^/\\\\]*").replace(/\?/g, ".").replace(/\u0000/g, ".*"))
		.join("|");
	return new RegExp(`(^|[/\\\\])(${re})$`, "i");
}

function walk(root, onFile, { maxFiles = 20000, maxDepth = 12 } = {}) {
	let seen = 0;
	const stack = [{ dir: root, depth: 0 }];
	while (stack.length && seen < maxFiles) {
		const { dir, depth } = stack.pop();
		let entries = [];
		try {
			entries = fs.readdirSync(dir, { withFileTypes: true });
		} catch {
			continue;
		}
		entries.sort((a, b) => b.name.localeCompare(a.name));
		for (const e of entries) {
			const full = path.join(dir, e.name);
			if (e.isDirectory()) {
				if (depth < maxDepth && !SKIP_DIRS.has(e.name) && !(e.name.startsWith(".") && e.name !== ".github")) stack.push({ dir: full, depth: depth + 1 });
			} else if (e.isFile()) {
				seen++;
				if (onFile(full) === false) return;
			}
		}
	}
}

function lineDiff(oldText, newText, file) {
	const minus = String(oldText).split("\n").map((l) => `- ${l}`);
	const plus = String(newText).split("\n").map((l) => `+ ${l}`);
	return [`${file}`, "", ...minus, ...plus].join("\n");
}

function createCodingTools({ approve, guardWrite = () => {}, platform = process.platform } = {}) {
	const processes = new Map();
	let seq = 0;

	const definitions = [
		{
			name: "view_code",
			description: "Read a code or text file with line numbers, optionally only some lines. Use before editing so you quote text exactly.",
			parameters: {
				type: "object",
				properties: {
					path: { type: "string" },
					start_line: { type: "number" },
					end_line: { type: "number" },
				},
				required: ["path"],
			},
		},
		{
			name: "edit_file",
			description:
				"Change part of a file by replacing old_text with new_text. old_text must match the file exactly, including spaces and indentation, and appear only once unless replace_all is true. Use view_code first. The user approves each edit.",
			parameters: {
				type: "object",
				properties: {
					path: { type: "string" },
					old_text: { type: "string" },
					new_text: { type: "string" },
					replace_all: { type: "boolean" },
				},
				required: ["path", "old_text", "new_text"],
			},
		},
		{
			name: "search_code",
			description: "Search inside files in a folder for text or a regular expression, like grep. Returns file:line: text. Skips node_modules, .git and build folders.",
			parameters: {
				type: "object",
				properties: {
					pattern: { type: "string" },
					folder: { type: "string" },
					files: { type: "string", description: "Only files matching this, e.g. '*.js' or '*.ts,*.tsx'" },
					regex: { type: "boolean", description: "Treat pattern as a regular expression" },
				},
				required: ["pattern", "folder"],
			},
		},
		{
			name: "project_tree",
			description: "Show the folders and files of a project, to understand its layout. Skips node_modules, .git and build folders.",
			parameters: {
				type: "object",
				properties: { folder: { type: "string" }, depth: { type: "number", description: "Default 3" } },
				required: ["folder"],
			},
		},
		{
			name: "start_process",
			description:
				"Start a long-running command in the background, such as a dev server ('npm run dev') or a watcher, and keep it running. Returns an id for check_process and stop_process. The user approves it.",
			parameters: {
				type: "object",
				properties: { command: { type: "string" }, cwd: { type: "string" } },
				required: ["command", "cwd"],
			},
		},
		{
			name: "check_process",
			description: "See the latest output of a background process and whether it is still running.",
			parameters: { type: "object", properties: { id: { type: "number" } }, required: ["id"] },
		},
		{
			name: "stop_process",
			description: "Stop a background process.",
			parameters: { type: "object", properties: { id: { type: "number" } }, required: ["id"] },
		},
	];

	const handlers = {
		async view_code({ path: p, start_line, end_line }) {
			const file = expandPath(p);
			const text = fs.readFileSync(file, "utf8");
			if (text.includes("\u0000")) throw new Error("That is a binary file");
			const lines = text.split("\n");
			const from = Math.max(1, Number(start_line) || 1);
			const to = Math.min(lines.length, Number(end_line) || from + MAX_VIEW_LINES - 1, from + MAX_VIEW_LINES - 1);
			const width = String(to).length;
			const body = lines
				.slice(from - 1, to)
				.map((l, i) => `${String(from + i).padStart(width)}  ${l}`)
				.join("\n");
			const more = to < lines.length ? `\n... ${lines.length - to} more lines (ask for start_line ${to + 1})` : "";
			return `${file} (${lines.length} lines)\n${body}${more}`;
		},

		async edit_file({ path: p, old_text, new_text, replace_all }) {
			const file = expandPath(p);
			const text = fs.readFileSync(file, "utf8");
			const oldT = String(old_text ?? "");
			if (!oldT) throw new Error("old_text is empty. To create a file use write_file.");
			const count = text.split(oldT).length - 1;
			if (count === 0) {
				const loose = text.replace(/[ \t]+/g, " ").includes(oldT.replace(/[ \t]+/g, " "));
				throw new Error(`old_text was not found in ${path.basename(file)}${loose ? " (it differs only in spaces or tabs; copy it exactly from view_code)" : ""}. Use view_code to see the current text.`);
			}
			if (count > 1 && !replace_all) throw new Error(`old_text appears ${count} times. Include more surrounding lines so it is unique, or set replace_all.`);
			guardWrite(file);
			const ok = await approve(`Edit ${path.basename(file)}?`, lineDiff(oldT, new_text, file).slice(0, 4000));
			if (!ok) return "The user declined this edit.";
			const updated = replace_all ? text.split(oldT).join(String(new_text ?? "")) : text.replace(oldT, () => String(new_text ?? ""));
			fs.writeFileSync(file, updated);
			return `Edited ${file}${replace_all && count > 1 ? ` (${count} places)` : ""}.`;
		},

		async search_code({ pattern, folder, files, regex }) {
			const root = expandPath(folder);
			let re;
			try {
				re = regex ? new RegExp(pattern, "i") : new RegExp(String(pattern).replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");
			} catch (err) {
				throw new Error(`Bad regular expression: ${err.message}`);
			}
			const only = files ? globToRegex(files) : null;
			const hits = [];
			let filesWithHits = 0;
			walk(root, (file) => {
				if (only && !only.test(file)) return;
				let st;
				try {
					st = fs.statSync(file);
				} catch {
					return;
				}
				if (st.size > 1024 * 1024) return;
				let text;
				try {
					text = fs.readFileSync(file, "utf8");
				} catch {
					return;
				}
				if (text.includes("\u0000")) return;
				let found = false;
				text.split("\n").forEach((line, i) => {
					if (hits.length < 80 && re.test(line)) {
						hits.push(`${path.relative(root, file)}:${i + 1}: ${line.trim().slice(0, 200)}`);
						found = true;
					}
				});
				if (found) filesWithHits++;
				if (hits.length >= 80) return false;
			});
			if (!hits.length) return `No matches for "${pattern}" in ${root}.`;
			return `${hits.length}${hits.length >= 80 ? "+" : ""} matches in ${filesWithHits} files under ${root}:\n${hits.join("\n")}`;
		},

		async project_tree({ folder, depth = 3 }) {
			const root = expandPath(folder);
			const max = Math.max(1, Math.min(6, Number(depth) || 3));
			const lines = [root];
			let count = 0;
			const visit = (dir, level, prefix) => {
				let entries = [];
				try {
					entries = fs.readdirSync(dir, { withFileTypes: true });
				} catch {
					return;
				}
				entries = entries
					.filter((e) => !SKIP_DIRS.has(e.name) && !(e.name.startsWith(".") && ![".github", ".env.example", ".gitignore"].includes(e.name)))
					.sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name));
				for (const e of entries) {
					if (++count > 300) return;
					lines.push(`${prefix}${e.name}${e.isDirectory() ? "/" : ""}`);
					if (e.isDirectory() && level < max) visit(path.join(dir, e.name), level + 1, `${prefix}  `);
				}
			};
			visit(root, 1, "  ");
			if (count > 300) lines.push("  ... (more files not shown)");
			return lines.join("\n");
		},

		async start_process({ command, cwd }) {
			const dir = expandPath(cwd);
			if (!fs.existsSync(dir)) throw new Error(`No folder at ${dir}`);
			const ok = await approve("Start this in the background?", `${command}\n\nin ${dir}`);
			if (!ok) return "The user declined starting it.";
			const isWin = platform === "win32";
			const child = spawn(isWin ? "powershell.exe" : process.env.SHELL || "/bin/bash", isWin ? ["-NoProfile", "-Command", command] : ["-lc", command], {
				cwd: dir,
				windowsHide: true,
				detached: !isWin,
			});
			const id = ++seq;
			const entry = { id, command, cwd: dir, child, output: "", running: true, code: null, started: Date.now() };
			const add = (d) => {
				entry.output = (entry.output + d).slice(-20000);
			};
			child.stdout.on("data", add);
			child.stderr.on("data", add);
			child.on("exit", (code) => {
				entry.running = false;
				entry.code = code;
			});
			child.on("error", (err) => {
				entry.running = false;
				add(`\n${err.message}`);
			});
			processes.set(id, entry);
			await new Promise((r) => setTimeout(r, 2500));
			return `Started process ${id}: ${command}\n${entry.running ? "Running." : `It already exited with code ${entry.code}.`}\nFirst output:\n${entry.output.slice(-1500) || "(none yet)"}`;
		},

		async check_process({ id }) {
			const e = processes.get(Number(id));
			if (!e) throw new Error(`No background process ${id}`);
			const mins = Math.round((Date.now() - e.started) / 60000);
			return `Process ${id} (${e.command}) ${e.running ? `running for ${mins} min` : `exited with code ${e.code}`}.\nLatest output:\n${e.output.slice(-3000) || "(none)"}`;
		},

		async stop_process({ id }) {
			const e = processes.get(Number(id));
			if (!e) throw new Error(`No background process ${id}`);
			stopOne(e);
			processes.delete(e.id);
			return `Stopped process ${id}.`;
		},
	};

	function stopOne(e) {
		if (!e.running) return;
		try {
			if (platform === "win32") spawn("taskkill", ["/pid", String(e.child.pid), "/T", "/F"], { windowsHide: true });
			else process.kill(-e.child.pid, "SIGTERM");
		} catch {
			e.child.kill();
		}
	}

	return {
		definitions,
		handlers,
		stopAll() {
			for (const e of processes.values()) stopOne(e);
			processes.clear();
		},
	};
}

module.exports = { createCodingTools, globToRegex, lineDiff };
