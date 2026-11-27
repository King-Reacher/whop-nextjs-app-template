const path = require("node:path");
const os = require("node:os");
const {
	app,
	BrowserWindow,
	ipcMain,
	globalShortcut,
	shell,
	clipboard,
	Notification,
	session,
	screen,
	desktopCapturer,
} = require("electron");
const { createConfig } = require("./config");
const { createMemory } = require("./memory");
const { createTools } = require("./tools");
const { createAgent, listModels } = require("./agent");
const { createSpeech, matchWakeWord } = require("./speech");
const { createInput } = require("./input");
const { askVision } = require("./vision");
const { createScheduler } = require("./scheduler");
const { createMt5 } = require("./mt5");
const { createTrading } = require("./trading");

const RENDERER = path.join(__dirname, "..", "renderer", "index.html");
const PRELOAD = path.join(__dirname, "preload.js");

let hudWindow = null;
let compactWindow = null;
let currentAbort = null;
let confirmSeq = 0;
let releasedDuringTask = false;
const pendingConfirms = new Map();

app.setName("Klaus");
if (!app.requestSingleInstanceLock()) app.quit();

const dataDir = () => app.getPath("userData");
let config;
let memory;
let tools;
let agent;
let speech;
let scheduler;
let mt5;

function windows() {
	return [hudWindow, compactWindow].filter((w) => w && !w.isDestroyed());
}

function broadcast(channel, payload) {
	for (const w of windows()) w.webContents.send(channel, payload);
}

function activeWindow() {
	if (compactWindow && !compactWindow.isDestroyed() && compactWindow.isVisible()) return compactWindow;
	return hudWindow && !hudWindow.isDestroyed() ? hudWindow : compactWindow;
}

function createWindow(mode) {
	const compact = mode === "compact";
	const win = new BrowserWindow({
		width: compact ? 400 : 1360,
		height: compact ? 620 : 860,
		minWidth: compact ? 340 : 980,
		minHeight: compact ? 460 : 640,
		frame: false,
		alwaysOnTop: compact,
		show: false,
		backgroundColor: "#03070d",
		title: "Klaus",
		webPreferences: {
			preload: PRELOAD,
			contextIsolation: true,
			nodeIntegration: false,
			sandbox: true,
			backgroundThrottling: false,
		},
	});
	win.loadFile(RENDERER, { query: { mode } });
	win.once("ready-to-show", () => win.show());
	win.webContents.setWindowOpenHandler(({ url }) => {
		if (/^https?:/i.test(url)) shell.openExternal(url);
		return { action: "deny" };
	});
	win.webContents.on("will-navigate", (e) => e.preventDefault());
	return win;
}

function openHud() {
	if (hudWindow && !hudWindow.isDestroyed()) {
		if (hudWindow.isMinimized()) hudWindow.restore();
		hudWindow.show();
		hudWindow.focus();
		return;
	}
	hudWindow = createWindow("hud");
	hudWindow.on("closed", () => {
		hudWindow = null;
	});
}

function toggleCompact() {
	if (compactWindow && !compactWindow.isDestroyed()) {
		if (compactWindow.isVisible() && compactWindow.isFocused()) compactWindow.hide();
		else {
			compactWindow.show();
			compactWindow.focus();
		}
		return;
	}
	compactWindow = createWindow("compact");
	compactWindow.on("closed", () => {
		compactWindow = null;
	});
}

function askConfirm({ title, detail, allowTask, kind }) {
	const target = activeWindow();
	if (!target) return Promise.resolve(false);
	if (process.platform === "darwin") app.show();
	if (target.isMinimized()) target.restore();
	target.show();
	target.focus();
	const id = ++confirmSeq;
	return new Promise((resolve) => {
		pendingConfirms.set(id, resolve);
		target.webContents.send("confirm:request", { id, title, detail, allowTask: Boolean(allowTask), kind: kind || "system" });
	});
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Klaus's own window must get out of the way so keystrokes, clicks and screenshots reach the app behind it.
async function releaseFocus() {
	let changed = false;
	for (const w of windows()) {
		if (!w.isVisible() || w.isMinimized()) continue;
		if (w === compactWindow) w.hide();
		else w.minimize();
		changed = true;
	}
	if (process.platform === "darwin") app.hide();
	if (changed) {
		releasedDuringTask = true;
		await sleep(500);
	}
}

async function captureScreen() {
	const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
	const sf = display.scaleFactor || 1;
	const sources = await desktopCapturer.getSources({
		types: ["screen"],
		thumbnailSize: { width: Math.round(display.size.width * sf), height: Math.round(display.size.height * sf) },
	});
	const source = sources.find((s) => s.display_id === String(display.id)) || sources[0];
	let image = source?.thumbnail;
	if (!image || image.isEmpty()) {
		throw new Error(
			process.platform === "darwin"
				? "I can't see the screen. Allow Screen Recording for Klaus in System Settings, Privacy and Security, then restart Klaus."
				: "Screen capture failed.",
		);
	}
	if (image.getSize().width > 1280) image = image.resize({ width: 1280, quality: "good" });
	const size = image.getSize();
	return { base64: image.toPNG().toString("base64"), width: size.width, height: size.height, display };
}

// Screenshot pixels to the coordinates each OS expects: physical pixels on Windows and Linux, points on macOS.
function toScreenPoint(x, y, shot) {
	const b = shot.display.bounds;
	const dip = { x: b.x + (x * b.width) / shot.width, y: b.y + (y * b.height) / shot.height };
	if (process.platform === "win32") return screen.dipToScreenPoint(dip);
	if (process.platform === "darwin") return dip;
	const sf = shot.display.scaleFactor || 1;
	return { x: dip.x * sf, y: dip.y * sf };
}

function remind(message) {
	if (Notification.isSupported()) new Notification({ title: "Klaus reminder", body: message }).show();
	broadcast("reminder", { message });
}

function setup() {
	config = createConfig(dataDir());
	memory = createMemory(dataDir());
	mt5 = createMt5({ getConfig: () => config.get() });
	tools = createTools({
		getConfig: () => config.get(),
		confirm: askConfirm,
		opener: { openExternal: (u) => shell.openExternal(u), openPath: (p) => shell.openPath(p) },
		clipboard,
		memory,
		notify: remind,
		input: createInput(),
		releaseFocus,
		screen: { capture: captureScreen, toScreenPoint },
		vision: (prompt, imageBase64) => askVision({ config: config.get(), prompt, imageBase64 }),
		trading: createTrading({
			mt5,
			getConfig: () => config.get(),
			confirmTrade: async (req) => (await askConfirm(req)) === true,
			confirmCode: (req) => tools.approve(req.title, req.detail),
		}),
		scheduler: {
			add: (...a) => scheduler.add(...a),
			remove: (...a) => scheduler.remove(...a),
			list: () => scheduler.list(),
			describe: (t) => scheduler.describe(t),
		},
	});
	agent = createAgent({ getConfig: () => config.get(), tools, memory });
	speech = createSpeech({
		cacheDir: dataDir(),
		getConfig: () => config.get(),
		onStatus: (s) => broadcast("speech:status", s),
	});

	session.defaultSession.setPermissionRequestHandler((_wc, permission, cb) => {
		cb(permission === "media" || permission === "notifications");
	});
	session.defaultSession.setPermissionCheckHandler((_wc, permission) => permission === "media");

	async function runRequest(prompt, { scheduled = false } = {}) {
		broadcast("agent:event", { type: "user", text: prompt, scheduled });
		currentAbort = new AbortController();
		releasedDuringTask = false;
		try {
			const answer = await agent.ask(scheduled ? `(Scheduled task you set up earlier, do it now) ${prompt}` : prompt, {
				signal: currentAbort.signal,
				onEvent: (ev) => broadcast("agent:event", ev),
				historyText: prompt,
			});
			const anyVisible = windows().some((w) => w.isVisible() && !w.isMinimized());
			if ((scheduled || (releasedDuringTask && !anyVisible)) && Notification.isSupported()) {
				new Notification({ title: scheduled ? `Klaus: ${prompt.slice(0, 60)}` : "Klaus", body: answer.slice(0, 240) }).show();
			}
			return answer;
		} finally {
			currentAbort = null;
		}
	}

	scheduler = createScheduler({
		dir: dataDir(),
		isBusy: () => agent.isBusy(),
		run: (task) => runRequest(task.instruction, { scheduled: true }),
	});
	scheduler.start();

	ipcMain.handle("agent:ask", async (_e, text) => {
		const prompt = String(text || "").trim();
		if (!prompt) return "";
		if (agent.isBusy()) return "I'm still working on the last request.";
		return runRequest(prompt);
	});
	ipcMain.handle("agent:stop", () => {
		currentAbort?.abort();
		for (const [id, resolve] of pendingConfirms) {
			resolve(false);
			pendingConfirms.delete(id);
		}
	});
	ipcMain.on("confirm:reply", (_e, { id, approved }) => {
		const resolve = pendingConfirms.get(id);
		if (resolve) {
			pendingConfirms.delete(id);
			resolve(approved === "task" ? "task" : Boolean(approved));
			broadcast("confirm:closed", { id });
		}
	});

	ipcMain.handle("speech:transcribe", async (_e, buffer, opts) => {
		const text = await speech.transcribe(new Float32Array(buffer));
		if (opts?.wake) return { text, ...matchWakeWord(text, config.get().wakeWord) };
		return { text, woke: false, command: text };
	});
	ipcMain.handle("speech:preload", async () => {
		try {
			await speech.load();
			return true;
		} catch {
			return false;
		}
	});

	ipcMain.handle("config:get", () => config.get());
	ipcMain.handle("config:set", (_e, patch) => {
		const next = config.set(patch || {});
		broadcast("config:changed", next);
		return next;
	});
	ipcMain.handle("models:list", async () => {
		try {
			return { ok: true, models: await listModels(config.get().ollamaUrl) };
		} catch (err) {
			return { ok: false, models: [], error: String(err?.message || err) };
		}
	});
	ipcMain.handle("memory:list", () => memory.facts());
	ipcMain.handle("memory:forget", (_e, n) => {
		const r = memory.forget(n);
		broadcast("memory:changed", memory.facts());
		return r;
	});
	ipcMain.handle("history:get", () => memory.history());
	ipcMain.handle("history:clear", () => {
		memory.clearHistory();
		broadcast("history:cleared", null);
		return true;
	});
	ipcMain.handle("system:stats", () => {
		const total = os.totalmem();
		return {
			platform: process.platform,
			hostname: os.hostname(),
			memUsed: total - os.freemem(),
			memTotal: total,
			uptime: os.uptime(),
			cpus: os.cpus().map((c) => c.times),
		};
	});

	ipcMain.on("window:action", (e, action) => {
		const win = BrowserWindow.fromWebContents(e.sender);
		if (!win) return;
		if (action === "minimize") win.minimize();
		if (action === "maximize") win.isMaximized() ? win.unmaximize() : win.maximize();
		if (action === "close") win === compactWindow ? win.hide() : win.close();
		if (action === "compact") toggleCompact();
		if (action === "hud") openHud();
	});
}

app.on("second-instance", () => openHud());

app.whenReady().then(() => {
	setup();
	openHud();
	globalShortcut.register("CommandOrControl+Shift+J", toggleCompact);
	globalShortcut.register("CommandOrControl+Shift+Space", () => {
		const target = activeWindow();
		if (!target) return;
		target.webContents.send("voice:push-to-talk");
	});
	app.on("activate", () => {
		if (!windows().length) openHud();
	});
});

app.on("window-all-closed", () => {
	if (process.platform !== "darwin") app.quit();
});

app.on("will-quit", () => {
	globalShortcut.unregisterAll();
	tools?.dispose();
	scheduler?.stop();
	mt5?.stop();
});
