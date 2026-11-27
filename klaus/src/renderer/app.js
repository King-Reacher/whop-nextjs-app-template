import { createOrb } from "./orb.js";
import { createListener, createSpeaker } from "./voice.js";

const api = window.klaus;
const $ = (id) => document.getElementById(id);
const mode = new URLSearchParams(location.search).get("mode") === "compact" ? "compact" : "hud";
$("app").className = `mode-${mode}`;

const els = {
	messages: $("messages"),
	input: $("ask-input"),
	form: $("ask-form"),
	send: $("send"),
	stop: $("stop"),
	mic: $("mic"),
	state: $("state-label"),
	caption: $("caption"),
	wake: $("wake-toggle"),
	toast: $("toast"),
};

const orb = createOrb($("orb"));
const speaker = createSpeaker();
let config = await api.getConfig();
let busy = false;
let current = null;
let armedUntil = 0;
let speechReady = false;
let toastTimer = null;

const STATE_TEXT = {
	idle: "Standing by",
	listening: "Listening",
	transcribing: "Processing speech",
	thinking: "Thinking",
	speaking: "Speaking",
	error: "Attention",
};

function setState(s, caption) {
	orb.setState(s);
	els.state.textContent = STATE_TEXT[s] || s;
	if (caption !== undefined) els.caption.textContent = caption;
	els.mic.classList.toggle("on", s === "listening");
}

function toast(text, ms = 3500) {
	els.toast.textContent = text;
	els.toast.hidden = false;
	clearTimeout(toastTimer);
	toastTimer = setTimeout(() => {
		els.toast.hidden = true;
	}, ms);
}

function setChip(id, cls, value) {
	const chip = $(id);
	chip.className = `chip ${cls}`;
	chip.querySelector("b").textContent = value;
}

function escapeHtml(s) {
	return String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
}

function renderMarkdown(text) {
	const parts = String(text).split(/```(\w*)\n?([\s\S]*?)(?:```|$)/g);
	let html = "";
	for (let i = 0; i < parts.length; i += 3) {
		html += escapeHtml(parts[i])
			.replace(/`([^`\n]+)`/g, "<code>$1</code>")
			.replace(/\*\*([^*\n]+)\*\*/g, "<b>$1</b>")
			.replace(/\[([^\]]+)\]\((https?:[^)\s]+)\)/g, '<a href="$2" target="_blank">$1</a>')
			.replace(/(^|[\s(])(https?:\/\/[^\s<)]+)/g, '$1<a href="$2" target="_blank">$2</a>');
		if (parts[i + 2] !== undefined) html += `<pre>${escapeHtml(parts[i + 2].replace(/\n$/, ""))}</pre>`;
	}
	return html;
}

function scrollDown() {
	els.messages.scrollTop = els.messages.scrollHeight;
}

function addMessage(role, text, extraClass = "") {
	const wrap = document.createElement("div");
	wrap.className = `msg ${role === "user" ? "user" : "bot"} ${extraClass}`;
	const who = extraClass === "scheduled" ? "Scheduled task" : role === "user" ? escapeHtml(config.userName || "You") : "Klaus";
	wrap.innerHTML = `<div class="who">${who}</div><div class="tools"></div><div class="body"></div>`;
	const body = wrap.querySelector(".body");
	if (text) body.innerHTML = renderMarkdown(text);
	els.messages.appendChild(wrap);
	scrollDown();
	return { wrap, body, tools: wrap.querySelector(".tools"), text: "" };
}

function typingDots() {
	return '<span class="typing"><span></span><span></span><span></span></span>';
}

function describeArgs(name, args = {}) {
	const v = args.command || args.target || args.query || args.url || args.path || args.name || args.expression || args.fact || args.message || args.action || "";
	return String(v).slice(0, 70);
}

function addActivity(name, ok, detail) {
	const list = $("activity");
	if (!list) return;
	const li = document.createElement("li");
	li.className = ok === undefined ? "" : ok ? "ok" : "err";
	const t = new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
	li.innerHTML = `<time>${t}</time><span><b>${escapeHtml(name)}</b> ${escapeHtml(detail)}</span>`;
	list.prepend(li);
	while (list.children.length > 30) list.lastChild.remove();
}

function setBusy(v) {
	busy = v;
	els.send.hidden = v;
	els.stop.hidden = !v;
}

function speak(text) {
	if (!config.speakReplies || !speaker.available) {
		finishTurn();
		return;
	}
	listener.pause(true);
	setState("speaking");
	speaker.speak(text, {
		voiceName: config.voiceName,
		rate: Number(config.speechRate) || 1,
		onEnd: finishTurn,
	});
}

function finishTurn() {
	setTimeout(() => listener.pause(false), 350);
	if (listener.mode === "wake") setState("listening", `Say "${capitalise(String(config.wakeWord).split(",")[0].trim())}" to wake me`);
	else setState("idle");
}

function capitalise(s) {
	return String(s || "").replace(/^\w/, (c) => c.toUpperCase());
}

api.onEvent((ev) => {
	if (ev.type === "user") {
		if (ev.scheduled) {
			addMessage("user", ev.text, "scheduled");
			if (mode === "hud") askedHere = true;
		} else addMessage("user", ev.text);
		current = addMessage("bot", "");
		current.body.innerHTML = typingDots();
		setBusy(true);
		setState("thinking", ev.text);
		return;
	}
	if (!current) return;
	if (ev.type === "thinking") {
		setState("thinking");
		if (!current.text) current.body.innerHTML = typingDots();
	} else if (ev.type === "token") {
		current.text += ev.text;
		current.body.innerHTML = renderMarkdown(current.text);
		els.caption.textContent = current.text.slice(-220);
		scrollDown();
	} else if (ev.type === "reset") {
		current.text = "";
		current.body.innerHTML = typingDots();
	} else if (ev.type === "tool") {
		const chip = document.createElement("span");
		chip.className = "tool-chip";
		chip.dataset.name = ev.name;
		chip.innerHTML = `<i></i>${escapeHtml(ev.name)} ${escapeHtml(describeArgs(ev.name, ev.args))}`;
		current.tools.appendChild(chip);
		els.caption.textContent = `Using ${ev.name.replace(/_/g, " ")}...`;
		addActivity(ev.name, undefined, describeArgs(ev.name, ev.args));
		scrollDown();
	} else if (ev.type === "tool_result") {
		const chips = [...current.tools.querySelectorAll(`.tool-chip[data-name="${ev.name}"]:not(.ok):not(.err)`)];
		chips[0]?.classList.add(ev.ok ? "ok" : "err");
		if (ev.name === "remember" || ev.name === "forget") loadMemory();
		if (!ev.ok) addActivity(ev.name, false, ev.output.slice(0, 80));
	} else if (ev.type === "done" || ev.type === "error") {
		current.text = ev.text;
		current.body.innerHTML = renderMarkdown(ev.text);
		if (ev.type === "error") current.wrap.classList.add("error");
		els.caption.textContent = ev.text;
		scrollDown();
		current = null;
		setBusy(false);
		if (ev.type === "error") {
			setState("error");
			if (/Ollama/.test(ev.text)) refreshBrain();
			setTimeout(finishTurn, 2500);
		} else if (askedHere) speak(ev.text);
		else finishTurn();
		askedHere = false;
	}
});

// Both windows receive every event; only the window that sent the request speaks the reply.
let askedHere = false;

async function ask(text) {
	const t = String(text || "").trim();
	if (!t || busy) return;
	askedHere = true;
	speaker.stop();
	await api.ask(t);
}

els.form.addEventListener("submit", (e) => {
	e.preventDefault();
	const text = els.input.value;
	els.input.value = "";
	ask(text);
});
els.stop.addEventListener("click", () => {
	api.stop();
	speaker.stop();
});

const listener = createListener({
	onLevel: (v) => {
		if (!busy) orb.setLevel(v);
	},
	onStart: (m) => {
		if (m === "ptt" || Date.now() < armedUntil) setState("listening", "Listening...");
	},
	onNoSpeech: () => {
		setState("idle", "I didn't hear anything.");
		setChip("chip-ears", config.alwaysListening ? "live" : "", config.alwaysListening ? "wake word" : "off");
	},
	onUtterance: handleUtterance,
});

async function handleUtterance(audio, fromMode) {
	if (busy) return;
	const wakeMode = fromMode === "wake";
	const armed = Date.now() < armedUntil;
	if (!wakeMode || armed) setState("transcribing", "Processing speech...");
	if (!speechReady) setChip("chip-ears", "warn", "loading model");
	let result;
	try {
		listener.pause(true);
		result = await api.transcribe(audio, { wake: wakeMode && !armed });
	} catch (err) {
		setState("error", "Speech recognition failed. Check your internet for the first download, then try again.");
		console.error(err);
		listener.pause(false);
		return;
	} finally {
		listener.pause(false);
		updateEarsChip();
	}
	const text = result?.text || "";
	if (!wakeMode || armed) {
		armedUntil = 0;
		if (!text) {
			setState("idle", "I didn't catch that.");
			if (listener.mode === "wake") finishTurn();
			return;
		}
		ask(text);
		return;
	}
	if (!result.woke) return;
	if (result.command) {
		ask(result.command);
	} else {
		armedUntil = Date.now() + 8000;
		listener.pause(true);
		setState("listening", "Yes?");
		speaker.speak(config.userName ? `Yes, ${config.userName}?` : "Yes?", {
			voiceName: config.voiceName,
			rate: Number(config.speechRate) || 1,
			onEnd: () => {
				armedUntil = Date.now() + 8000;
				listener.pause(false);
			},
		});
	}
}

function updateEarsChip() {
	if (listener.mode === "wake") setChip("chip-ears", "live", "wake word");
	else if (listener.mode === "ptt") setChip("chip-ears", "live", "listening");
	else setChip("chip-ears", speechReady ? "ok" : "", speechReady ? "ready" : "off");
}

async function pushToTalk() {
	if (busy) return;
	speaker.stop();
	if (listener.mode === "ptt") {
		listener.stopNow();
		updateEarsChip();
		return;
	}
	try {
		const wasWake = listener.mode === "wake";
		await listener.pushToTalk();
		if (wasWake) armedUntil = 0;
		setState("listening", "Listening...");
		updateEarsChip();
		if (wasWake) {
			const restore = setInterval(() => {
				if (listener.mode === "off" && !busy) {
					clearInterval(restore);
					if (config.alwaysListening) listener.startWake().then(updateEarsChip);
				}
			}, 500);
		}
	} catch (err) {
		toast("I can't use the microphone. Allow microphone access for Klaus in your system settings.");
		setState("error", "Microphone unavailable");
		console.error(err);
	}
}

els.mic.addEventListener("click", pushToTalk);
api.onPushToTalk(pushToTalk);

async function applyWake(on) {
	try {
		if (on) {
			await listener.startWake();
			setState("listening", `Say "${capitalise(String(config.wakeWord).split(",")[0].trim())}" to wake me`);
			api.preloadSpeech();
		} else {
			listener.off();
			setState("idle");
		}
	} catch {
		toast("I can't use the microphone. Allow microphone access for Klaus in your system settings.");
		on = false;
	}
	els.wake.checked = on;
	updateEarsChip();
}

els.wake.addEventListener("change", async () => {
	config = await api.setConfig({ alwaysListening: els.wake.checked });
	applyWake(els.wake.checked);
});

api.onSpeechStatus((s) => {
	if (s.state === "downloading") setChip("chip-ears", "warn", `downloading ${s.progress}%`);
	else if (s.state === "loading") setChip("chip-ears", "warn", "loading");
	else if (s.state === "ready") {
		speechReady = true;
		updateEarsChip();
	} else if (s.state === "error") {
		setChip("chip-ears", "bad", "error");
		toast(`Speech model failed to load: ${s.message}`, 6000);
	}
});

api.onConfirm(({ id, title, detail, allowTask, kind }) => {
	const modal = $("confirm-modal");
	$("confirm-task").hidden = !allowTask;
	$("confirm-card").classList.toggle("trade", kind === "trade");
	$("confirm-card").classList.toggle("warn", kind !== "trade");
	$("confirm-kicker").textContent = kind === "trade" ? "Trade approval" : "Permission needed";
	$("confirm-title").textContent = title;
	$("confirm-detail").textContent = detail;
	modal.hidden = false;
	modal.dataset.id = id;
	speaker.stop();
	setState("thinking", "Waiting for your approval");
	$("confirm-approve").focus();
});
api.onConfirmClosed(({ id }) => {
	const modal = $("confirm-modal");
	if (modal.dataset.id === String(id)) modal.hidden = true;
});
function answerConfirm(approved) {
	const modal = $("confirm-modal");
	if (modal.hidden) return;
	api.replyConfirm(Number(modal.dataset.id), approved);
	modal.hidden = true;
}
$("confirm-approve").addEventListener("click", () => answerConfirm(true));
$("confirm-deny").addEventListener("click", () => answerConfirm(false));
$("confirm-task").addEventListener("click", () => answerConfirm("task"));
document.addEventListener("keydown", (e) => {
	if (!$("confirm-modal").hidden) {
		if (e.key === "Escape") answerConfirm(false);
		if (e.key === "Enter") {
			e.preventDefault();
			answerConfirm(true);
		}
		return;
	}
	if (e.key === "Escape" && !$("settings-modal").hidden) $("settings-modal").hidden = true;
	if (e.key === "Escape" && busy) api.stop();
});

api.onReminder(({ message }) => {
	toast(`Reminder: ${message}`, 10000);
	addMessage("bot", `Reminder: ${message}`);
	if (speaker.available && mode === "hud") {
		listener.pause(true);
		setState("speaking");
		speaker.speak(`Excuse me, ${config.userName || "sir"}. A reminder: ${message}`, {
			voiceName: config.voiceName,
			rate: Number(config.speechRate) || 1,
			onEnd: finishTurn,
		});
	}
});

async function loadMemory() {
	const list = $("memory-list");
	if (!list) return;
	const facts = await api.listMemory();
	$("memory-count").textContent = String(facts.length);
	list.innerHTML = "";
	if (!facts.length) {
		list.innerHTML = '<li class="empty">Tell me things to remember, like "remember I prefer short answers".</li>';
		return;
	}
	facts.forEach((f, i) => {
		const li = document.createElement("li");
		li.innerHTML = `<b>${String(i + 1).padStart(2, "0")}</b><span>${escapeHtml(f)}</span><button title="Forget">&times;</button>`;
		li.querySelector("button").addEventListener("click", async () => {
			await api.forgetMemory(i + 1);
			loadMemory();
		});
		list.appendChild(li);
	});
}
api.onMemoryChanged(loadMemory);

async function loadHistory() {
	const history = await api.getHistory();
	els.messages.innerHTML = "";
	if (!history.length) {
		addMessage(
			"bot",
			`Good ${greetingTime()}, ${config.userName || "sir"}. I'm online. Ask me anything, or tell me what to do on this laptop: open apps, search the web, manage files, run commands, set reminders.`,
		);
		return;
	}
	for (const m of history.slice(-20)) addMessage(m.role, m.content);
}
api.onHistoryCleared(loadHistory);
$("clear-chat")?.addEventListener("click", () => api.clearHistory());

function greetingTime() {
	const h = new Date().getHours();
	return h < 12 ? "morning" : h < 17 ? "afternoon" : "evening";
}

let brainBusy = false;
let setupOffered = false;

async function upgradeBrain() {
	if (brainBusy) return;
	brainBusy = true;
	$("settings-modal").hidden = true;
	const msg = addMessage("bot", "Setting up my brain. I'll check this laptop, then ask before downloading anything.");
	try {
		const out = await api.upgradeBrain();
		msg.body.innerHTML = renderMarkdown(out);
	} catch (err) {
		msg.body.innerHTML = renderMarkdown(`The setup stopped: ${err.message}`);
		msg.wrap.classList.add("error");
	} finally {
		brainBusy = false;
		refreshBrain();
	}
}

function offerSetup(reason) {
	if (setupOffered || mode !== "hud") return;
	setupOffered = true;
	const msg = addMessage("bot", `${reason} I can set up my own brain: I'll find the strongest free open-source model this laptop can run and download it, with your approval.`);
	const btn = document.createElement("button");
	btn.className = "btn primary";
	btn.textContent = "Set up Klaus's brain";
	btn.addEventListener("click", () => {
		btn.disabled = true;
		upgradeBrain();
	});
	msg.body.appendChild(btn);
}

api.onBrainProgress((p) => {
	if (p.pct !== undefined && p.status !== "done") setChip("chip-brain", "warn", `${p.model} ${p.pct}%`);
	else if (p.status === "done") setChip("chip-brain", "ok", p.model);
	else if (p.status) setChip("chip-brain", "warn", `${p.status}`.slice(0, 24));
});

async function refreshBrain() {
	if (brainBusy) return { ok: false, models: [] };
	if (config.provider === "openai") {
		const ready = config.apiModel && config.apiBaseUrl && config.hasApiKey;
		setChip("chip-brain", ready ? "ok" : "warn", ready ? config.apiModel : "API not set up");
		return { ok: true, models: [] };
	}
	const r = await api.listModels();
	if (!r.ok) {
		setChip("chip-brain", "bad", "Ollama offline");
		offerSetup("My brain isn't running yet.");
		return r;
	}
	const has = r.models.some((m) => m === config.model || m.split(":")[0] === config.model);
	setChip("chip-brain", has ? "ok" : "warn", has ? config.model : `${config.model} not installed`);
	if (!has) offerSetup(`My brain model (${config.model}) isn't downloaded yet.`);
	return r;
}

async function fillSettings() {
	const form = $("settings-form");
	const models = await api.listModels();
	const select = $("model-select");
	const names = new Set(models.models);
	names.add(config.model);
	for (const m of ["qwen3:8b", "llama3.1:8b", "qwen3:4b", "mistral-nemo"]) names.add(m);
	select.innerHTML = [...names]
		.map((m) => `<option value="${escapeHtml(m)}">${escapeHtml(m)}${models.models.includes(m) ? "" : " (not installed)"}</option>`)
		.join("");
	$("model-hint").textContent = models.ok
		? `${models.models.length} installed. Install more with: ollama pull <name>`
		: "Ollama isn't running. Start it to see installed models.";
	const voices = speaker.voices().filter((v) => /^en/i.test(v.lang));
	$("voice-select").innerHTML =
		'<option value="">Automatic (British if available)</option>' +
		voices.map((v) => `<option value="${escapeHtml(v.name)}">${escapeHtml(v.name)} (${v.lang})</option>`).join("");
	for (const el of form.elements) {
		if (!el.name || !(el.name in config)) continue;
		if (el.type === "checkbox") el.checked = Boolean(config[el.name]);
		else el.value = config[el.name];
	}
	$("api-key").value = "";
	$("api-key").placeholder = config.hasApiKey ? "Saved. Paste a new key to replace it" : "Paste your key";
	$("api-preset").value = "";
	showBrainFields();
}

const PRESETS = {
	gemini: ["https://generativelanguage.googleapis.com/v1beta/openai", "gemini-2.5-flash"],
	groq: ["https://api.groq.com/openai/v1", "llama-3.3-70b-versatile"],
	openrouter: ["https://openrouter.ai/api/v1", "qwen/qwen3-coder:free"],
	anthropic: ["https://api.anthropic.com/v1", "claude-sonnet-5-5"],
	openai: ["https://api.openai.com/v1", "gpt-5-mini"],
};

function showBrainFields() {
	const online = $("provider-select").value === "openai";
	$("api-fields").hidden = !online;
	for (const el of document.querySelectorAll(".ollama-only")) el.hidden = online;
}
$("provider-select").addEventListener("change", showBrainFields);
$("brain-upgrade").addEventListener("click", upgradeBrain);
$("api-preset").addEventListener("change", (e) => {
	const p = PRESETS[e.target.value];
	if (!p) return;
	const form = $("settings-form");
	form.elements.apiBaseUrl.value = p[0];
	form.elements.apiModel.value = p[1];
});

$("open-settings").addEventListener("click", async () => {
	await fillSettings();
	$("settings-modal").hidden = false;
});
$("settings-cancel").addEventListener("click", () => {
	$("settings-modal").hidden = true;
});
$("settings-form").addEventListener("submit", async (e) => {
	e.preventDefault();
	const patch = {};
	for (const el of e.target.elements) {
		if (!el.name) continue;
		patch[el.name] = el.type === "checkbox" ? el.checked : el.type === "range" || el.type === "number" ? Number(el.value) : el.value.trim();
	}
	if (!patch.wakeWord) patch.wakeWord = "klaus, niklaus";
	if (!patch.apiKey) delete patch.apiKey;
	const wasListening = config.alwaysListening;
	config = await api.setConfig(patch);
	$("settings-modal").hidden = true;
	toast("Settings saved");
	refreshBrain();
	if (config.alwaysListening !== wasListening) applyWake(config.alwaysListening);
});
api.onConfigChanged((c) => {
	config = c;
	els.wake.checked = Boolean(c.alwaysListening);
});

for (const btn of document.querySelectorAll("[data-action]")) {
	btn.addEventListener("click", () => api.windowAction(btn.dataset.action));
}

let lastCpu = null;
async function refreshStats() {
	const s = await api.systemStats();
	const totals = s.cpus.reduce(
		(acc, t) => {
			acc.idle += t.idle;
			acc.total += t.user + t.nice + t.sys + t.idle + t.irq;
			return acc;
		},
		{ idle: 0, total: 0 },
	);
	let cpu = 0;
	if (lastCpu && totals.total > lastCpu.total) {
		cpu = Math.round((1 - (totals.idle - lastCpu.idle) / (totals.total - lastCpu.total)) * 100);
	}
	lastCpu = totals;
	const ram = Math.round((s.memUsed / s.memTotal) * 100);
	setGauge("gauge-cpu", cpu);
	setGauge("gauge-ram", ram);
	const gb = (n) => (n / 1024 ** 3).toFixed(1);
	$("stat-mem").textContent = `${gb(s.memUsed)} / ${gb(s.memTotal)} GB`;
	$("stat-uptime").textContent = `${Math.floor(s.uptime / 3600)}h ${Math.floor((s.uptime % 3600) / 60)}m`;
	$("stat-platform").textContent = { win32: "Windows", darwin: "macOS", linux: "Linux" }[s.platform] || s.platform;
	$("host").textContent = s.hostname;
}

function setGauge(id, pct) {
	const g = $(id);
	if (!g) return;
	g.querySelector(".value").style.strokeDashoffset = String(264 - (264 * Math.max(0, Math.min(100, pct))) / 100);
	g.querySelector("b").textContent = `${pct}%`;
	g.classList.toggle("hot", pct >= 85);
}

async function watchBattery() {
	if (!navigator.getBattery) return;
	try {
		const b = await navigator.getBattery();
		const show = () => {
			$("stat-battery").textContent =
				b.level === 1 && b.charging ? "Full, plugged in" : `${Math.round(b.level * 100)}%${b.charging ? " charging" : ""}`;
		};
		show();
		b.addEventListener("levelchange", show);
		b.addEventListener("chargingchange", show);
	} catch {}
}

function tickClock() {
	$("clock").textContent = new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

setState("idle");
tickClock();
setInterval(tickClock, 10000);
loadHistory();
if (mode === "hud") {
	loadMemory();
	refreshStats();
	setInterval(refreshStats, 2000);
	watchBattery();
}
refreshBrain();
setInterval(refreshBrain, 30000);
updateEarsChip();
if (config.alwaysListening && mode === "hud") applyWake(true);
els.input.focus();
