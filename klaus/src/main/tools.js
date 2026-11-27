const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFile, spawn } = require("node:child_process");
const { parsePoint } = require("./vision");

const UA =
	"Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36";

function truncate(text, max = 4000) {
	const s = String(text ?? "");
	return s.length > max ? `${s.slice(0, max)}\n...[truncated ${s.length - max} chars]` : s;
}

function expandPath(input) {
	if (!input) return os.homedir();
	let p = String(input).trim().replace(/^["']|["']$/g, "");
	if (p === "~" || p.startsWith("~/") || p.startsWith("~\\")) {
		p = path.join(os.homedir(), p.slice(1));
	}
	if (!path.isAbsolute(p)) p = path.join(os.homedir(), p);
	return path.normalize(p);
}

function runProcess(command, { cwd, timeoutMs = 60000, platform = process.platform } = {}) {
	const isWin = platform === "win32";
	const file = isWin ? "powershell.exe" : process.env.SHELL || "/bin/bash";
	const args = isWin ? ["-NoProfile", "-NonInteractive", "-Command", command] : ["-lc", command];
	return new Promise((resolve) => {
		execFile(
			file,
			args,
			{ cwd: cwd || os.homedir(), timeout: timeoutMs, maxBuffer: 5 * 1024 * 1024, windowsHide: true },
			(error, stdout, stderr) => {
				resolve({
					code: error ? (typeof error.code === "number" ? error.code : 1) : 0,
					timedOut: Boolean(error?.killed),
					stdout: String(stdout || ""),
					stderr: String(stderr || error?.message || ""),
				});
			},
		);
	});
}

function decodeEntities(s) {
	return s
		.replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
		.replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(Number.parseInt(n, 16)))
		.replace(/&nbsp;/g, " ")
		.replace(/&quot;/g, '"')
		.replace(/&#39;|&apos;/g, "'")
		.replace(/&lt;/g, "<")
		.replace(/&gt;/g, ">")
		.replace(/&amp;/g, "&");
}

function htmlToText(html) {
	return decodeEntities(
		String(html)
			.replace(/<(script|style|noscript|svg|head)[\s\S]*?<\/\1>/gi, " ")
			.replace(/<br\s*\/?>|<\/(p|div|li|h[1-6]|tr|section|article)>/gi, "\n")
			.replace(/<[^>]+>/g, " "),
	)
		.replace(/[ \t\f\v]+/g, " ")
		.replace(/\n\s*\n+/g, "\n\n")
		.trim();
}

function parseDuckDuckGo(html) {
	const results = [];
	const blocks = String(html).split(/class="result__body|class="result results_links/);
	for (const block of blocks.slice(1)) {
		const link = block.match(/class="result__a"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/);
		if (!link) continue;
		let url = decodeEntities(link[1]);
		const uddg = url.match(/[?&]uddg=([^&]+)/);
		if (uddg) url = decodeURIComponent(uddg[1]);
		if (url.startsWith("//")) url = `https:${url}`;
		if (/duckduckgo\.com\/y\.js/.test(url)) continue;
		const snippet = block.match(/class="result__snippet"[^>]*>([\s\S]*?)<\/(a|div)>/);
		results.push({
			title: htmlToText(link[2]),
			url,
			snippet: snippet ? htmlToText(snippet[1]) : "",
		});
		if (results.length >= 6) break;
	}
	return results;
}

const MATH_NAMES = new Set([
	"sqrt", "cbrt", "sin", "cos", "tan", "asin", "acos", "atan", "log", "log10", "log2",
	"ln", "exp", "abs", "round", "floor", "ceil", "pow", "min", "max", "pi", "e",
]);

function calculate(expression) {
	const expr = String(expression || "").replace(/\s+/g, " ").trim();
	if (!expr) throw new Error("Empty expression");
	if (!/^[0-9a-z+\-*/%^().,\s]+$/i.test(expr)) throw new Error("Only numbers, operators and maths functions are allowed");
	const words = expr.match(/[a-z]+\d*/gi) || [];
	for (const w of words) {
		if (!MATH_NAMES.has(w.toLowerCase())) throw new Error(`Unknown name: ${w}`);
	}
	const js = expr
		.replace(/\^/g, "**")
		.replace(/[a-z]+\d*/gi, (w) => {
			const name = w.toLowerCase();
			if (name === "pi") return "M.PI";
			if (name === "e") return "M.E";
			if (name === "ln") return "M.log";
			return `M.${name}`;
		});
	const value = new Function("M", `"use strict"; return (${js});`)(Math);
	if (typeof value !== "number" || Number.isNaN(value)) throw new Error("Not a number");
	return value;
}

function cpuSnapshot() {
	return os.cpus().map((c) => {
		const t = c.times;
		return { idle: t.idle, total: t.user + t.nice + t.sys + t.idle + t.irq };
	});
}

async function cpuPercent(ms = 250) {
	const a = cpuSnapshot();
	await new Promise((r) => setTimeout(r, ms));
	const b = cpuSnapshot();
	let idle = 0;
	let total = 0;
	for (let i = 0; i < a.length; i++) {
		idle += b[i].idle - a[i].idle;
		total += b[i].total - a[i].total;
	}
	return total > 0 ? Math.round((1 - idle / total) * 100) : 0;
}

function formatBytes(n) {
	const units = ["B", "KB", "MB", "GB", "TB"];
	let i = 0;
	let v = n;
	while (v >= 1024 && i < units.length - 1) {
		v /= 1024;
		i++;
	}
	return `${v.toFixed(v < 10 && i > 0 ? 1 : 0)} ${units[i]}`;
}

function looksLikeUrl(s) {
	return /^(https?:\/\/|www\.)/i.test(s) || /^[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,}(\/\S*)?$/i.test(s);
}

function psQuote(s) {
	return `'${String(s).replace(/'/g, "''")}'`;
}

function findLinuxDesktopEntry(name) {
	const dirs = [
		"/usr/share/applications",
		"/usr/local/share/applications",
		path.join(os.homedir(), ".local/share/applications"),
		"/var/lib/flatpak/exports/share/applications",
		"/var/lib/snapd/desktop/applications",
	];
	const needle = name.toLowerCase();
	for (const dir of dirs) {
		let files = [];
		try {
			files = fs.readdirSync(dir).filter((f) => f.endsWith(".desktop"));
		} catch {
			continue;
		}
		for (const f of files) {
			if (f.toLowerCase().includes(needle)) return f.replace(/\.desktop$/, "");
			try {
				const text = fs.readFileSync(path.join(dir, f), "utf8");
				const m = text.match(/^Name=(.+)$/m);
				if (m && m[1].toLowerCase().includes(needle)) return f.replace(/\.desktop$/, "");
			} catch {}
		}
	}
	return null;
}

async function openApp(name, platform) {
	if (platform === "win32") {
		const script = [
			`$n = ${psQuote(name)}`,
			"$app = Get-StartApps | Where-Object { $_.Name -like \"*$n*\" } | Select-Object -First 1",
			'if ($app) { Start-Process ("shell:AppsFolder\\" + $app.AppID); "Opened " + $app.Name }',
			'else { Start-Process -FilePath $n; "Opened " + $n }',
		].join("; ");
		const r = await runProcess(script, { platform, timeoutMs: 20000 });
		if (r.code !== 0) throw new Error(r.stderr.trim() || `Could not open ${name}`);
		return r.stdout.trim() || `Opened ${name}`;
	}
	if (platform === "darwin") {
		const r = await runProcess(`open -a ${JSON.stringify(name)}`, { platform, timeoutMs: 20000 });
		if (r.code !== 0) throw new Error(r.stderr.trim() || `Could not open ${name}`);
		return `Opened ${name}`;
	}
	const entry = findLinuxDesktopEntry(name);
	const child = entry
		? spawn("gtk-launch", [entry], { detached: true, stdio: "ignore" })
		: spawn(name.toLowerCase().replace(/\s+/g, "-"), [], { detached: true, stdio: "ignore" });
	await new Promise((resolve, reject) => {
		child.once("error", () => reject(new Error(`Could not find an app called ${name}`)));
		child.once("spawn", resolve);
	});
	child.unref();
	return `Opened ${entry || name}`;
}

function walkSearch(root, query, { maxResults = 30, maxVisited = 20000, maxDepth = 6 } = {}) {
	const needle = query.toLowerCase();
	const skip = new Set(["node_modules", ".git", "AppData", "Library", "$Recycle.Bin", "Windows", "proc", ".cache"]);
	const results = [];
	let visited = 0;
	const stack = [{ dir: root, depth: 0 }];
	while (stack.length && results.length < maxResults && visited < maxVisited) {
		const { dir, depth } = stack.pop();
		let entries = [];
		try {
			entries = fs.readdirSync(dir, { withFileTypes: true });
		} catch {
			continue;
		}
		for (const e of entries) {
			visited++;
			const full = path.join(dir, e.name);
			if (e.name.toLowerCase().includes(needle)) {
				results.push(`${e.isDirectory() ? "[folder] " : ""}${full}`);
				if (results.length >= maxResults) break;
			}
			if (e.isDirectory() && depth < maxDepth && !skip.has(e.name) && !e.name.startsWith(".")) {
				stack.push({ dir: full, depth: depth + 1 });
			}
		}
	}
	return results;
}

// TradingView script pages carry the Pine source inside a JSON string, or as page text for some layouts.
function extractPine(html) {
	const s = String(html);
	const markers = ["//@version=", "\\/\\/@version="];
	for (const marker of markers) {
		const at = s.indexOf(marker);
		if (at < 0) continue;
		let q = at - 1;
		while (q >= 0 && at - q < 200 && s[q] !== '"') q--;
		if (q >= 0 && s[q] === '"') {
			const m = /"((?:[^"\\]|\\.)*)"/y;
			m.lastIndex = q;
			const hit = m.exec(s);
			if (hit) {
				try {
					const decoded = JSON.parse(`"${hit[1]}"`);
					if (decoded.includes("@version=")) return decoded.slice(decoded.indexOf("//@version=")).trim();
				} catch {}
			}
		}
		const text = htmlToText(s.slice(at));
		const end = text.search(/\n\s*\n\s*\n/);
		return (end > 0 ? text.slice(0, end) : text.slice(0, 12000)).trim();
	}
	return null;
}

function parseWingetSearch(out) {
	const lines = String(out).replace(/\r/g, "").split("\n");
	const header = lines.findIndex((l) => /\bName\b/.test(l) && /\bId\b/.test(l));
	if (header < 0) return [];
	const h = lines[header];
	const idCol = h.indexOf("Id");
	const verCol = h.indexOf("Version");
	const rest = lines.slice(header + 1).filter((l) => l.trim() && !/^-+$/.test(l.trim()));
	// Ids can run past their column, so read whole tokens from where the column starts.
	return rest
		.map((l) => {
			const tokens = l.slice(idCol).trim().split(/\s+/);
			const id = tokens[0] || "";
			return {
				name: l.slice(0, idCol).trim(),
				id,
				version: tokens[1] || "",
				truncated: /\u2026|\.\.\.$/.test(id) || /\u2026/.test(l.slice(0, idCol)),
			};
		})
		.filter((r) => r.id && r.name);
}

const DEFINITIONS = [
	{
		name: "run_command",
		description:
			"Run a shell command on the laptop (PowerShell on Windows, bash on macOS and Linux) and return its output. Use for anything other tools can't do: installing software, git, system settings, killing processes, checking disk space and so on. The user approves each command.",
		parameters: {
			type: "object",
			properties: {
				command: { type: "string", description: "The exact command to run" },
				cwd: { type: "string", description: "Working folder, optional, defaults to the home folder" },
				timeout_seconds: { type: "number", description: "How long to allow, default 120, up to 1800 for installs and builds" },
			},
			required: ["command"],
		},
	},
	{
		name: "open",
		description: "Open an app by name (e.g. 'Spotify', 'Chrome', 'Calculator'), a website URL, or a file or folder path.",
		parameters: {
			type: "object",
			properties: { target: { type: "string", description: "App name, URL, or file path" } },
			required: ["target"],
		},
	},
	{
		name: "web_search",
		description: "Search the web for current information: news, prices, facts, how-tos. Returns titles, links and snippets.",
		parameters: {
			type: "object",
			properties: { query: { type: "string" } },
			required: ["query"],
		},
	},
	{
		name: "read_webpage",
		description: "Download a web page and return its readable text. Use after web_search to read a result in full.",
		parameters: {
			type: "object",
			properties: { url: { type: "string" } },
			required: ["url"],
		},
	},
	{
		name: "list_folder",
		description: "List the files and folders inside a folder. Paths may start with ~ for the home folder.",
		parameters: {
			type: "object",
			properties: { path: { type: "string", description: "Folder path, e.g. ~/Desktop" } },
			required: ["path"],
		},
	},
	{
		name: "find_files",
		description: "Find files or folders whose name contains some text, searching inside a folder and its subfolders.",
		parameters: {
			type: "object",
			properties: {
				name: { type: "string", description: "Part of the file name to look for" },
				folder: { type: "string", description: "Where to search, defaults to the home folder" },
			},
			required: ["name"],
		},
	},
	{
		name: "read_file",
		description: "Read a text file and return its contents.",
		parameters: {
			type: "object",
			properties: { path: { type: "string" } },
			required: ["path"],
		},
	},
	{
		name: "write_file",
		description: "Create or overwrite a text file, or append to it. The user approves each write.",
		parameters: {
			type: "object",
			properties: {
				path: { type: "string" },
				content: { type: "string" },
				append: { type: "boolean", description: "Add to the end instead of replacing" },
			},
			required: ["path", "content"],
		},
	},
	{
		name: "calculate",
		description: "Evaluate a maths expression exactly, e.g. '(1500*0.075)+sqrt(16)'. Use instead of doing arithmetic yourself.",
		parameters: {
			type: "object",
			properties: { expression: { type: "string" } },
			required: ["expression"],
		},
	},
	{
		name: "system_info",
		description: "Get the laptop's current CPU use, memory use, uptime, operating system and free disk space.",
		parameters: { type: "object", properties: {} },
	},
	{
		name: "clipboard",
		description: "Read the clipboard, or put text on it.",
		parameters: {
			type: "object",
			properties: {
				action: { type: "string", enum: ["read", "write"] },
				text: { type: "string", description: "Text to copy, for write" },
			},
			required: ["action"],
		},
	},
	{
		name: "set_reminder",
		description: "Remind the user about something after a number of minutes, with a notification and a spoken alert.",
		parameters: {
			type: "object",
			properties: {
				minutes: { type: "number" },
				message: { type: "string" },
			},
			required: ["minutes", "message"],
		},
	},
	{
		name: "type_text",
		description:
			"Type text with the keyboard into whatever app window is in front, as if the user typed it: documents, chat boxes, search bars, forms. Open or focus_app the right app first. The user approves it.",
		parameters: {
			type: "object",
			properties: {
				text: { type: "string", description: "Exactly what to type. Use \\n for new lines." },
				press_enter: { type: "boolean", description: "Press Enter afterwards, e.g. to send a message or run a search" },
			},
			required: ["text"],
		},
	},
	{
		name: "press_keys",
		description:
			"Press a key or keyboard shortcut in the app in front. Examples: 'enter', 'escape', 'tab', 'ctrl+s', 'ctrl+a', 'alt+tab', 'alt+f4', 'pagedown', 'volumeup', 'mute', 'playpause'. Use 'mod' for Ctrl on Windows and Linux or Cmd on Mac, e.g. 'mod+s'. One shortcut per call.",
		parameters: {
			type: "object",
			properties: { keys: { type: "string" } },
			required: ["keys"],
		},
	},
	{
		name: "read_screen",
		description:
			"Look at the user's screen and read it. Use it to see what app is open, read text, check a page, or answer a question about something on screen. Optionally ask a specific question.",
		parameters: {
			type: "object",
			properties: { question: { type: "string", description: "What to find out from the screen, optional" } },
		},
	},
	{
		name: "read_selected_text",
		description:
			"Get the text the user has highlighted in any app. Use when they say 'this', 'the selected text', 'answer this question', 'reply to this', 'summarise this' or 'read this out'.",
		parameters: { type: "object", properties: {} },
	},
	{
		name: "click",
		description:
			"Click something on screen. Describe it in target (e.g. 'the blue Send button', 'the search box', 'the YouTube tab') and it is found by looking at the screen. Use read_screen first if unsure what is visible.",
		parameters: {
			type: "object",
			properties: {
				target: { type: "string", description: "What to click, described in words" },
				x: { type: "number", description: "Exact screen x, only if known" },
				y: { type: "number", description: "Exact screen y, only if known" },
				button: { type: "string", enum: ["left", "right"] },
				double: { type: "boolean", description: "Double-click" },
			},
		},
	},
	{
		name: "open_tradingview",
		description: "Open a TradingView chart for a symbol and timeframe in the browser, e.g. symbol 'OANDA:XAUUSD' or 'EURUSD', interval 'H1'. Then use read_screen to read prices or indicator values from it.",
		parameters: {
			type: "object",
			properties: {
				symbol: { type: "string" },
				interval: { type: "string", enum: ["M1", "M5", "M15", "M30", "H1", "H4", "D1", "W1"] },
			},
			required: ["symbol"],
		},
	},
	{
		name: "get_pine_source",
		description: "Get the Pine Script source code of a public TradingView indicator or strategy from its page (tradingview.com/script/...), so you can explain it or translate it.",
		parameters: { type: "object", properties: { url: { type: "string" } }, required: ["url"] },
	},
	{
		name: "save_pine_script",
		description:
			"Save a Pine Script you wrote for the user to their Documents/Klaus/Pine folder and copy it to the clipboard, ready to paste into TradingView's Pine Editor.",
		parameters: {
			type: "object",
			properties: { name: { type: "string" }, code: { type: "string", description: "Full Pine Script, starting with //@version=6" } },
			required: ["name", "code"],
		},
	},
	{
		name: "install_app",
		description: "Find and install an app the user needs (winget on Windows, Homebrew on Mac, apt or snap on Linux). The user approves the exact app first.",
		parameters: { type: "object", properties: { name: { type: "string", description: "App name, e.g. 'TradingView', 'VLC', 'Python 3'" } }, required: ["name"] },
	},
	{
		name: "scroll",
		description: "Scroll the page or document in the app in front.",
		parameters: {
			type: "object",
			properties: {
				direction: { type: "string", enum: ["up", "down", "left", "right"] },
				amount: { type: "number", description: "How far, 1 to 50, default 5" },
			},
			required: ["direction"],
		},
	},
	{
		name: "download_file",
		description: "Download a file from a web address to the laptop, by default into the Downloads folder.",
		parameters: {
			type: "object",
			properties: {
				url: { type: "string" },
				folder: { type: "string", description: "Where to save it, default ~/Downloads" },
				filename: { type: "string", description: "Name to save it as, optional" },
			},
			required: ["url"],
		},
	},
	{
		name: "schedule_task",
		description:
			"Do something later or on a repeating schedule. The instruction is carried out by you at that time, exactly as if the user said it then. Examples of when: 'in 20 minutes', 'at 7pm', 'tomorrow at 9', 'every day at 8:00', 'every weekday at 7am', 'every monday at 10', 'every 2 hours'.",
		parameters: {
			type: "object",
			properties: {
				instruction: { type: "string", description: "What to do, as a full request, e.g. 'Read me the top 3 headlines about the naira'" },
				when: { type: "string" },
			},
			required: ["instruction", "when"],
		},
	},
	{
		name: "list_scheduled_tasks",
		description: "List the tasks scheduled for later.",
		parameters: { type: "object", properties: {} },
	},
	{
		name: "cancel_scheduled_task",
		description: "Cancel a scheduled task by its number or words from it.",
		parameters: {
			type: "object",
			properties: { which: { type: "string" } },
			required: ["which"],
		},
	},
	{
		name: "focus_app",
		description: "Bring an app that is already open to the front, by app name or window title, e.g. 'Chrome', 'WhatsApp', 'Word'.",
		parameters: {
			type: "object",
			properties: { name: { type: "string" } },
			required: ["name"],
		},
	},
	{
		name: "wait",
		description: "Wait a few seconds, e.g. for an app or web page to finish loading before typing or reading the screen.",
		parameters: {
			type: "object",
			properties: { seconds: { type: "number" } },
			required: ["seconds"],
		},
	},
	{
		name: "remember",
		description: "Save a lasting fact about the user or their preferences, so you know it in future conversations.",
		parameters: {
			type: "object",
			properties: { fact: { type: "string" } },
			required: ["fact"],
		},
	},
	{
		name: "forget",
		description: "Delete a saved memory, by its number in the memory list or by words it contains.",
		parameters: {
			type: "object",
			properties: { which: { type: "string" } },
			required: ["which"],
		},
	},
];

function createTools(deps = {}) {
	const platform = deps.platform || process.platform;
	const confirm = deps.confirm || (async () => false);
	const getConfig = deps.getConfig || (() => ({}));
	const fetchImpl = deps.fetchImpl || globalThis.fetch;
	const opener = deps.opener || {};
	const clipboard = deps.clipboard;
	const memory = deps.memory;
	const notify = deps.notify || (() => {});
	const input = deps.input;
	const screen = deps.screen;
	const vision = deps.vision;
	const releaseFocus = deps.releaseFocus || (async () => {});
	const scheduler = deps.scheduler;
	const extensions = [deps.trading, ...(deps.extensions || [])].filter(Boolean);
	const guardWrite = deps.guardWrite || (() => {});
	const onBeginTask = deps.onBeginTask || (() => {});
	const sleep = deps.sleep || ((ms) => new Promise((r) => setTimeout(r, ms)));
	const timers = new Set();
	let taskApproved = false;

	// kind "input" covers typing, key presses and clicks, which the user can let through without asking.
	async function approve(title, detail, kind = "system") {
		const cfg = getConfig();
		if (cfg.autoApprove || taskApproved) return true;
		if (kind === "input" && cfg.confirmInput === false) return true;
		const answer = await confirm({ title, detail, allowTask: true });
		if (answer === "task") taskApproved = true;
		return Boolean(answer);
	}

	function needInput() {
		if (!input) throw new Error("Keyboard and mouse control is not available");
		return input;
	}

	async function lookAtScreen(prompt) {
		if (!screen || !vision) throw new Error("Screen reading is not available");
		await releaseFocus();
		const shot = await screen.capture();
		const answer = await vision(prompt, shot.base64);
		return { shot, answer };
	}

	async function withClipboard(text, fn) {
		const saved = clipboard.readText();
		try {
			if (text !== undefined) clipboard.writeText(text);
			return await fn();
		} finally {
			setTimeout(() => clipboard.writeText(saved), 400);
		}
	}

	async function getText(url) {
		const res = await fetchImpl(url, {
			headers: { "User-Agent": UA, Accept: "text/html,application/xhtml+xml,*/*" },
			signal: AbortSignal.timeout(15000),
		});
		if (!res.ok) throw new Error(`HTTP ${res.status} from ${url}`);
		return { text: await res.text(), type: res.headers.get("content-type") || "" };
	}

	async function diskFree() {
		if (!fs.statfsSync) return null;
		try {
			const s = fs.statfsSync(os.homedir());
			return { free: s.bavail * s.bsize, total: s.blocks * s.bsize };
		} catch {
			return null;
		}
	}

	const handlers = {
		async run_command({ command, cwd, timeout_seconds }) {
			if (!command) throw new Error("No command given");
			const ok = await approve("Run this command?", command + (cwd ? `\n\nin ${cwd}` : ""));
			if (!ok) return "The user declined to run this command. Ask what they want instead.";
			const limit = Math.max(10, Math.min(1800, Number(timeout_seconds) || 120));
			const r = await runProcess(command, { cwd: cwd ? expandPath(cwd) : undefined, platform, timeoutMs: limit * 1000 });
			const out = [`exit code: ${r.code}${r.timedOut ? ` (stopped after ${limit}s; use start_process for long-running things)` : ""}`];
			if (r.stdout.trim()) out.push(`output:\n${truncate(r.stdout.trim(), 3500)}`);
			if (r.stderr.trim()) out.push(`errors:\n${truncate(r.stderr.trim(), 1500)}`);
			return out.join("\n");
		},

		async open({ target }) {
			const t = String(target || "").trim();
			if (!t) throw new Error("Nothing to open");
			const ok = await approve("Open this?", t, "input");
			if (!ok) return "The user declined opening it.";
			if (looksLikeUrl(t)) {
				const url = /^https?:\/\//i.test(t) ? t : `https://${t}`;
				await opener.openExternal(url);
				return `Opened ${url}`;
			}
			const p = expandPath(t);
			if (/[\\/]/.test(t) || t.startsWith("~")) {
				if (!fs.existsSync(p)) throw new Error(`No file or folder at ${p}`);
				const err = await opener.openPath(p);
				if (err) throw new Error(err);
				return `Opened ${p}`;
			}
			return openApp(t, platform);
		},

		async web_search({ query }) {
			if (!query) throw new Error("No query");
			const q = encodeURIComponent(query);
			let results = [];
			try {
				const { text } = await getText(`https://html.duckduckgo.com/html/?q=${q}`);
				results = parseDuckDuckGo(text);
			} catch {}
			if (!results.length) {
				const { text } = await getText(
					`https://en.wikipedia.org/w/api.php?action=query&list=search&format=json&srlimit=5&srsearch=${q}`,
				);
				const data = JSON.parse(text);
				results = (data.query?.search || []).map((r) => ({
					title: r.title,
					url: `https://en.wikipedia.org/wiki/${encodeURIComponent(r.title.replace(/ /g, "_"))}`,
					snippet: htmlToText(r.snippet),
				}));
			}
			if (!results.length) return "No results found.";
			return results.map((r, i) => `${i + 1}. ${r.title}\n   ${r.url}\n   ${r.snippet}`).join("\n");
		},

		async read_webpage({ url }) {
			const u = /^https?:\/\//i.test(url) ? url : `https://${url}`;
			const { text, type } = await getText(u);
			const body = /html/i.test(type) || /<html/i.test(text) ? htmlToText(text) : text;
			return truncate(body, 6000);
		},

		async list_folder({ path: p }) {
			const dir = expandPath(p);
			const entries = fs.readdirSync(dir, { withFileTypes: true });
			const lines = entries.slice(0, 200).map((e) => {
				if (e.isDirectory()) return `[folder] ${e.name}`;
				let size = "";
				try {
					size = ` (${formatBytes(fs.statSync(path.join(dir, e.name)).size)})`;
				} catch {}
				return `${e.name}${size}`;
			});
			const more = entries.length > 200 ? `\n...and ${entries.length - 200} more` : "";
			return `${dir}\n${lines.join("\n") || "(empty)"}${more}`;
		},

		async find_files({ name, folder }) {
			if (!name) throw new Error("No name to search for");
			const root = expandPath(folder);
			const found = walkSearch(root, name);
			return found.length ? found.join("\n") : `Nothing named like "${name}" under ${root}`;
		},

		async read_file({ path: p }) {
			const file = expandPath(p);
			const stat = fs.statSync(file);
			if (stat.isDirectory()) return handlers.list_folder({ path: file });
			if (stat.size > 2 * 1024 * 1024) throw new Error(`File is too large to read (${formatBytes(stat.size)})`);
			const buf = fs.readFileSync(file);
			if (buf.includes(0)) throw new Error("That looks like a binary file, not text");
			return truncate(buf.toString("utf8"), 8000);
		},

		async write_file({ path: p, content, append }) {
			const file = expandPath(p);
			const verb = append ? "Append to" : fs.existsSync(file) ? "Overwrite" : "Create";
			guardWrite(file);
			const ok = await approve(`${verb} this file?`, `${file}\n\n${truncate(content, 400)}`);
			if (!ok) return "The user declined this file change.";
			fs.mkdirSync(path.dirname(file), { recursive: true });
			if (append) fs.appendFileSync(file, String(content ?? ""));
			else fs.writeFileSync(file, String(content ?? ""));
			return `${append ? "Appended to" : "Saved"} ${file}`;
		},

		async calculate({ expression }) {
			const value = calculate(expression);
			return `${expression} = ${Number.isInteger(value) ? value : Number(value.toPrecision(12))}`;
		},

		async system_info() {
			const total = os.totalmem();
			const used = total - os.freemem();
			const disk = await diskFree();
			const lines = [
				`OS: ${os.type()} ${os.release()} (${os.arch()})`,
				`Computer: ${os.hostname()}`,
				`CPU: ${os.cpus()[0]?.model?.trim() || "unknown"}, ${os.cpus().length} threads, ${await cpuPercent()}% busy`,
				`Memory: ${formatBytes(used)} of ${formatBytes(total)} used (${Math.round((used / total) * 100)}%)`,
				`Uptime: ${Math.floor(os.uptime() / 3600)}h ${Math.floor((os.uptime() % 3600) / 60)}m`,
			];
			if (disk) lines.push(`Disk: ${formatBytes(disk.free)} free of ${formatBytes(disk.total)}`);
			return lines.join("\n");
		},

		async clipboard({ action, text }) {
			if (!clipboard) throw new Error("Clipboard is not available");
			if (action === "write") {
				clipboard.writeText(String(text ?? ""));
				return "Copied to the clipboard.";
			}
			return truncate(clipboard.readText() || "(the clipboard is empty)", 4000);
		},

		async set_reminder({ minutes, message }) {
			const m = Number(minutes);
			if (!Number.isFinite(m) || m <= 0 || m > 24 * 60) throw new Error("Minutes must be between 0 and 1440");
			const timer = setTimeout(() => {
				timers.delete(timer);
				notify(String(message || "Reminder"));
			}, m * 60000);
			timers.add(timer);
			const at = new Date(Date.now() + m * 60000).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
			return `Reminder set for ${at}: ${message}`;
		},

		async type_text({ text, press_enter }) {
			const s = String(text ?? "");
			if (!s) throw new Error("No text to type");
			const ok = await approve(
				"Type this text?",
				`${truncate(s, 600)}${press_enter ? "\n\n...then press Enter" : ""}\n\nIt goes into the window that was active before Klaus.`,
				"input",
			);
			if (!ok) return "The user declined the typing.";
			const kb = needInput();
			await releaseFocus();
			if (s.length > 300 && clipboard) {
				await withClipboard(s, async () => {
					await kb.pressKeys("mod+v");
					await sleep(150);
				});
			} else {
				await kb.typeText(s);
			}
			if (press_enter) await kb.pressKeys("enter");
			return `Typed ${s.length} characters${press_enter ? " and pressed Enter" : ""}.`;
		},

		async press_keys({ keys }) {
			const ok = await approve("Press these keys?", String(keys), "input");
			if (!ok) return "The user declined the key press.";
			const kb = needInput();
			await releaseFocus();
			const pressed = await kb.pressKeys(keys);
			return `Pressed ${pressed}.`;
		},

		async read_screen({ question }) {
			const prompt = question
				? `This is a screenshot of the user's computer screen. ${question}\nAnswer from what is visible. Quote any text exactly as it appears.`
				: "This is a screenshot of the user's computer screen. Say which app and window are in front, then write out all the important readable text exactly as it appears, top to bottom.";
			const { answer } = await lookAtScreen(prompt);
			return truncate(answer || "I couldn't make out anything on the screen.", 6000);
		},

		async read_selected_text() {
			if (!clipboard) throw new Error("Clipboard is not available");
			const kb = needInput();
			const saved = clipboard.readText();
			clipboard.writeText("");
			await releaseFocus();
			await kb.pressKeys("mod+c");
			let text = "";
			for (let i = 0; i < 8 && !text; i++) {
				await sleep(100);
				text = clipboard.readText();
			}
			clipboard.writeText(saved);
			if (!text.trim()) return "Nothing is selected. Ask the user to highlight the text first, or use read_screen.";
			return truncate(text, 8000);
		},

		async click({ target, x, y, button, double }) {
			const desc = target ? String(target) : `point (${x}, ${y})`;
			const ok = await approve("Click on the screen?", `${double ? "Double-click" : button === "right" ? "Right-click" : "Click"}: ${desc}`, "input");
			if (!ok) return "The user declined the click.";
			const kb = needInput();
			let point;
			if (target) {
				if (!screen || !vision) throw new Error("Screen reading is not available");
				await releaseFocus();
				const shot = await screen.capture();
				const answer = await vision(
					`This screenshot is ${shot.width}x${shot.height} pixels. Find this on screen: "${desc}". Reply with only JSON like {"x": 120, "y": 340} giving the centre of it in pixels from the top-left of this image. If it is not visible, reply {"x": null, "y": null}.`,
					shot.base64,
				);
				const p = parsePoint(answer, shot.width, shot.height);
				if (!p) return `I couldn't find "${desc}" on the screen. Use read_screen to check what is visible.`;
				point = screen.toScreenPoint(p.x, p.y, shot);
			} else {
				if (!Number.isFinite(Number(x)) || !Number.isFinite(Number(y))) throw new Error("Give a target to find, or x and y");
				await releaseFocus();
				point = { x: Number(x), y: Number(y) };
			}
			await kb.click(point.x, point.y, { button: button === "right" ? "right" : "left", double: Boolean(double) });
			return `${double ? "Double-clicked" : "Clicked"} ${desc} at (${Math.round(point.x)}, ${Math.round(point.y)}).`;
		},

		async open_tradingview({ symbol, interval }) {
			const tf = { M1: "1", M5: "5", M15: "15", M30: "30", H1: "60", H4: "240", D1: "D", W1: "W" }[String(interval || "H1").toUpperCase()] || String(interval || "60");
			const sym = String(symbol || "XAUUSD").trim().toUpperCase();
			const url = `https://www.tradingview.com/chart/?symbol=${encodeURIComponent(sym)}&interval=${encodeURIComponent(tf)}`;
			const ok = await approve("Open TradingView?", `${sym} chart, ${interval || "H1"}\n${url}`, "input");
			if (!ok) return "The user declined opening TradingView.";
			await opener.openExternal(url);
			await sleep(4000);
			return `Opened the ${sym} chart on TradingView. Use read_screen to read it once it has loaded.`;
		},

		async get_pine_source({ url }) {
			const u = /^https?:\/\//i.test(url || "") ? url : `https://${url}`;
			const { text } = await getText(u);
			const code = extractPine(text);
			if (!code) {
				return "I couldn't find the source on that page. It may be a protected or invite-only script, which TradingView doesn't show. If you can see the code in the Pine Editor, select it all and I'll read the selection.";
			}
			return truncate(code, 12000);
		},

		async save_pine_script({ name, code }) {
			const src = String(code || "");
			if (!/\/\/@version=\d/.test(src)) throw new Error("Pine Script should start with a //@version= line");
			const safe = (String(name || "klaus-indicator").trim() || "klaus-indicator").replace(/[\\/:*?"<>|]/g, "_");
			const dir = path.join(os.homedir(), "Documents", "Klaus", "Pine");
			fs.mkdirSync(dir, { recursive: true });
			const file = path.join(dir, `${safe}.pine`);
			fs.writeFileSync(file, src);
			if (clipboard) clipboard.writeText(src);
			return `Saved to ${file}${clipboard ? " and copied to the clipboard. In TradingView: open the Pine Editor, select all, paste (mod+v), then click Add to chart (or press mod+enter)" : ""}.`;
		},

		async install_app({ name }) {
			const n = String(name || "").trim();
			if (!n) throw new Error("Which app?");
			if (platform === "win32") {
				const search = await runProcess(`winget search --name ${psQuote(n)} --accept-source-agreements --disable-interactivity`, { platform, timeoutMs: 60000 });
				const found = parseWingetSearch(search.stdout);
				if (!found.length) return `winget found no app called "${n}". Try another name, or search the web for its official download page.`;
				const pick = found.find((f) => !f.truncated) || found[0];
				const others = found.filter((f) => f !== pick).slice(0, 3).map((f) => `${f.name} (${f.id})`).join(", ");
				const target = pick.truncated ? `--name ${psQuote(pick.name.replace(/\u2026$/, ""))}` : `--id ${psQuote(pick.id)}`;
				const ok = await approve("Install this app?", `${pick.name}\nwinget id: ${pick.id}${pick.version ? `, version ${pick.version}` : ""}${others ? `\n\nOther matches: ${others}` : ""}`);
				if (!ok) return `The user declined installing ${pick.name}.${others ? ` Other matches were: ${others}.` : ""}`;
				const r = await runProcess(
					`winget install -e ${target} --accept-package-agreements --accept-source-agreements --disable-interactivity`,
					{ platform, timeoutMs: 20 * 60000 },
				);
				const tail = truncate((r.stdout + r.stderr).trim().split("\n").slice(-6).join("\n"), 800);
				return r.code === 0 ? `Installed ${pick.name}.\n${tail}` : `Installing ${pick.name} failed (code ${r.code}).\n${tail}`;
			}
			const q = `'${n.replace(/'/g, "'\\''")}'`;
			const official = {
				ollama: "pkexec sh -c 'curl -fsSL https://ollama.com/install.sh | sh'",
			};
			let cmd = platform === "darwin" ? `brew install --cask ${q} || brew install ${q}` : `pkexec apt-get install -y ${q} || snap install ${q}`;
			if (platform !== "darwin" && official[n.toLowerCase()]) cmd = official[n.toLowerCase()];
			const ok = await approve("Install this app?", `${n}\n\n${cmd}`);
			if (!ok) return `The user declined installing ${n}.`;
			const r = await runProcess(cmd, { platform, timeoutMs: 20 * 60000 });
			if (r.code !== 0 && platform === "darwin" && /command not found: brew|brew: command not found/.test(r.stderr)) {
				return "Homebrew isn't installed. Get it from brew.sh, or download the app from its official website.";
			}
			const tail = truncate((r.stdout + r.stderr).trim().split("\n").slice(-6).join("\n"), 800);
			return r.code === 0 ? `Installed ${n}.\n${tail}` : `Installing ${n} failed (code ${r.code}).\n${tail}`;
		},

		async scroll({ direction, amount }) {
			const kb = needInput();
			if (!kb.scroll) throw new Error("Scrolling is not available");
			await releaseFocus();
			await kb.scroll(direction || "down", amount || 5);
			return `Scrolled ${direction || "down"}.`;
		},

		async download_file({ url, folder, filename }) {
			const u = /^https?:\/\//i.test(url || "") ? url : `https://${url}`;
			const dir = expandPath(folder || "~/Downloads");
			let name = String(filename || "").trim();
			if (!name) {
				try {
					name = decodeURIComponent(new URL(u).pathname.split("/").filter(Boolean).pop() || "");
				} catch {}
			}
			name = (name || `download-${Date.now()}`).replace(/[\\/:*?"<>|]/g, "_");
			const target = path.join(dir, name);
			const ok = await approve("Download this file?", `${u}\n\nto ${target}`);
			if (!ok) return "The user declined the download.";
			const res = await fetchImpl(u, { headers: { "User-Agent": UA }, signal: AbortSignal.timeout(30 * 60000) });
			if (!res.ok || !res.body) throw new Error(`Download failed: HTTP ${res.status}`);
			const max = 4 * 1024 ** 3;
			const declared = Number(res.headers.get("content-length") || 0);
			if (declared > max) throw new Error(`That file is ${formatBytes(declared)}, too large to download this way`);
			fs.mkdirSync(dir, { recursive: true });
			const out = fs.createWriteStream(`${target}.part`);
			let size = 0;
			try {
				for await (const chunk of res.body) {
					size += chunk.length;
					if (size > max) throw new Error("The file is too large");
					if (!out.write(chunk)) await new Promise((r) => out.once("drain", r));
				}
				await new Promise((resolve, reject) => out.end((err) => (err ? reject(err) : resolve())));
				fs.renameSync(`${target}.part`, target);
			} catch (err) {
				out.destroy();
				fs.rmSync(`${target}.part`, { force: true });
				throw err;
			}
			return `Downloaded ${formatBytes(size)} to ${target}`;
		},

		async schedule_task({ instruction, when }) {
			if (!scheduler) throw new Error("Scheduling is not available");
			const task = scheduler.add(instruction, when);
			return `Scheduled: ${scheduler.describe(task)}`;
		},

		async list_scheduled_tasks() {
			if (!scheduler) throw new Error("Scheduling is not available");
			const list = scheduler.list();
			return list.length ? list.map(scheduler.describe).join("\n") : "No scheduled tasks.";
		},

		async cancel_scheduled_task({ which }) {
			if (!scheduler) throw new Error("Scheduling is not available");
			const gone = scheduler.remove(which);
			return gone ? `Cancelled #${gone.id} "${gone.instruction}".` : "I couldn't find that scheduled task.";
		},

		async focus_app({ name }) {
			const title = await needInput().focusApp(name);
			await sleep(300);
			return `Switched to ${title || name}.`;
		},

		async wait({ seconds }) {
			const s = Math.max(0.2, Math.min(15, Number(seconds) || 1));
			await sleep(s * 1000);
			return `Waited ${s} seconds.`;
		},

		async remember({ fact }) {
			if (!memory) throw new Error("Memory is not available");
			return memory.remember(fact);
		},

		async forget({ which }) {
			if (!memory) throw new Error("Memory is not available");
			return memory.forget(which);
		},
	};

	const allDefinitions = [...DEFINITIONS, ...extensions.flatMap((e) => e.definitions)];

	return {
		definitions: allDefinitions.map((d) => ({ type: "function", function: d })),
		names: allDefinitions.map((d) => d.name),
		beginTask() {
			taskApproved = false;
			onBeginTask();
		},
		approve,
		async run(name, args) {
			const handler = handlers[name] || extensions.find((e) => e.handlers[name])?.handlers[name];
			if (!handler) return { ok: false, output: `Unknown tool: ${name}` };
			try {
				return { ok: true, output: String(await handler(args || {})) };
			} catch (err) {
				return { ok: false, output: `Error: ${err?.message || err}` };
			}
		},
		dispose() {
			for (const t of timers) clearTimeout(t);
			timers.clear();
		},
	};
}

module.exports = { extractPine, parseWingetSearch, createTools, calculate, expandPath, htmlToText, parseDuckDuckGo, looksLikeUrl, runProcess };
