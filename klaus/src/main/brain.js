const os = require("node:os");
const { spawn } = require("node:child_process");

const GB = 1024 ** 3;

// Open models Klaus can run through Ollama, from smallest to strongest. size is the download in GB;
// need is the memory (VRAM, or RAM when running on the CPU) it wants to run comfortably.
const CATALOG = [
	{ name: "qwen3:4b", size: 2.6, need: 5, role: "brain", note: "small and quick, for older laptops" },
	{ name: "qwen3:8b", size: 5.2, need: 8, role: "brain", note: "good all-rounder" },
	{ name: "qwen3:14b", size: 9.3, need: 13, role: "brain", note: "noticeably smarter" },
	{ name: "gpt-oss:20b", size: 14, need: 17, moe: true, role: "brain", note: "OpenAI's open model, strong reasoning and tool use" },
	{ name: "qwen3-coder:30b", size: 19, need: 22, moe: true, role: "brain", note: "Codex-style coding agent, fast because only part of it runs at a time" },
	{ name: "qwen3:32b", size: 20, need: 26, role: "brain", note: "strong general reasoning" },
	{ name: "llama3.3:70b", size: 43, need: 50, role: "brain", note: "large and capable" },
	{ name: "gpt-oss:120b", size: 65, need: 72, moe: true, role: "brain", note: "OpenAI's largest open model" },
	{ name: "qwen2.5vl:3b", size: 3.2, need: 5, role: "eyes", note: "reads the screen" },
	{ name: "qwen2.5vl:7b", size: 6, need: 9, role: "eyes", note: "reads the screen more accurately" },
];

function parseNvidiaSmi(out) {
	return String(out || "")
		.trim()
		.split(/\r?\n/)
		.map((l) => l.split(",").map((x) => x.trim()))
		.filter((p) => p.length >= 2 && /\d/.test(p[1]))
		.map(([name, mem]) => ({ name, vramGb: Math.round((Number(mem.replace(/[^\d.]/g, "")) / 1024) * 10) / 10 }));
}

async function detectHardware({ run, platform = process.platform, totalmem = os.totalmem(), cpus = os.cpus(), arch = os.arch() } = {}) {
	const ramGb = Math.round((totalmem / GB) * 10) / 10;
	const hw = { platform, arch, ramGb, cpu: cpus[0]?.model?.trim() || "unknown", cores: cpus.length, gpus: [], appleSilicon: platform === "darwin" && arch === "arm64" };
	try {
		const r = await run("nvidia-smi --query-gpu=name,memory.total --format=csv,noheader,nounits", { platform, timeoutMs: 8000 });
		if (r.code === 0) hw.gpus = parseNvidiaSmi(r.stdout);
	} catch {}
	return hw;
}

// Memory the brain can really use: the GPU's VRAM if it is big enough, Apple's shared memory on M-series
// Macs, or part of the RAM when it has to run on the processor (leaving room for the system and apps).
function usableMemory(hw) {
	const vram = Math.max(0, ...hw.gpus.map((g) => g.vramGb));
	if (vram >= 6) return { gb: vram + Math.max(0, hw.ramGb * 0.25), where: `${hw.gpus[0].name} graphics card`, cpuOnly: false };
	if (hw.appleSilicon) return { gb: hw.ramGb * 0.7, where: "Apple Silicon shared memory", cpuOnly: false };
	return { gb: hw.ramGb * 0.6, where: "processor and RAM (no strong graphics card found)", cpuOnly: true };
}

function recommend(hw) {
	const mem = usableMemory(hw);
	const fits = (role) => CATALOG.filter((m) => m.role === role && m.need <= mem.gb);
	const brains = fits("brain");
	// On the processor alone a big standard model crawls; mixture-of-experts models only run a slice of
	// themselves per word, so they stay quick. Prefer them there, else the largest standard model up to 14b.
	let brain = brains.at(-1) || CATALOG[0];
	if (mem.cpuOnly) brain = brains.filter((m) => m.moe).at(-1) || brains.filter((m) => m.need <= 13).at(-1) || CATALOG[0];
	const coder = brains.find((m) => m.name.startsWith("qwen3-coder")) || null;
	const eyes = fits("eyes").at(-1) || CATALOG.find((m) => m.name === "qwen2.5vl:3b");
	return { memory: mem, brain, coder, eyes, alternatives: brains.slice(-4, -1).reverse() };
}

function describeHardware(hw) {
	const gpu = hw.gpus.length ? hw.gpus.map((g) => `${g.name} (${g.vramGb} GB)`).join(", ") : hw.appleSilicon ? "Apple Silicon" : "none detected";
	return `${hw.ramGb} GB RAM, ${hw.cores} threads (${hw.cpu}), graphics: ${gpu}`;
}

function createBrainManager({ getConfig, run, fetchImpl = globalThis.fetch, spawnImpl = spawn, platform = process.platform, onProgress = () => {} }) {
	const base = () => getConfig().ollamaUrl.replace(/\/$/, "");

	async function installed() {
		const res = await fetchImpl(`${base()}/api/tags`, { signal: AbortSignal.timeout(3000) });
		if (!res.ok) throw new Error(`Ollama returned HTTP ${res.status}`);
		const data = await res.json();
		return (data.models || []).map((m) => ({ name: m.name, sizeGb: Math.round((m.size / GB) * 10) / 10 }));
	}

	async function isRunning() {
		try {
			await installed();
			return true;
		} catch {
			return false;
		}
	}

	async function ensureRunning() {
		if (await isRunning()) return "running";
		const child = spawnImpl("ollama", ["serve"], { detached: true, stdio: "ignore", windowsHide: true });
		const started = await new Promise((resolve) => {
			child.once("error", () => resolve(false));
			child.once("spawn", () => resolve(true));
		});
		if (!started) return "not-installed";
		child.unref();
		for (let i = 0; i < 20; i++) {
			await new Promise((r) => setTimeout(r, 500));
			if (await isRunning()) return "started";
		}
		return "not-responding";
	}

	async function pull(name, signal) {
		const res = await fetchImpl(`${base()}/api/pull`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ model: name, stream: true }),
			signal,
		});
		if (!res.ok) {
			let detail = "";
			try {
				detail = (await res.json()).error || "";
			} catch {}
			throw new Error(detail || `Download failed with HTTP ${res.status}`);
		}
		const decoder = new TextDecoder();
		let buffer = "";
		let lastPct = -1;
		for await (const chunk of res.body) {
			buffer += decoder.decode(chunk, { stream: true });
			let nl = buffer.indexOf("\n");
			while (nl >= 0) {
				const line = buffer.slice(0, nl).trim();
				buffer = buffer.slice(nl + 1);
				nl = buffer.indexOf("\n");
				if (!line) continue;
				const p = JSON.parse(line);
				if (p.error) throw new Error(p.error);
				if (p.total && p.completed !== undefined) {
					const pct = Math.floor((p.completed / p.total) * 100);
					if (pct !== lastPct) {
						lastPct = pct;
						onProgress({ model: name, pct, status: p.status, totalGb: Math.round((p.total / GB) * 10) / 10 });
					}
				} else if (p.status) onProgress({ model: name, status: p.status });
			}
		}
		onProgress({ model: name, status: "done", pct: 100 });
	}

	return {
		installed,
		isRunning,
		ensureRunning,
		pull,
		async status() {
			const hw = await detectHardware({ run, platform });
			const rec = recommend(hw);
			let models = [];
			let running = true;
			try {
				models = await installed();
			} catch {
				running = false;
			}
			return { hw, rec, models, running };
		},
	};
}

function createBrainTools({ manager, getConfig, setConfig, approve, installApp }) {
	const has = (models, name) => models.some((m) => m.name === name || m.name === `${name}:latest`);

	const definitions = [
		{
			name: "brain_status",
			description:
				"Check your own brain: this laptop's memory and graphics card, which open AI models are installed, which one you use, and the strongest ones this laptop can run.",
			parameters: { type: "object", properties: {} },
		},
		{
			name: "get_model",
			description:
				"Download an open-source AI model through Ollama, e.g. 'qwen3-coder:30b', 'gpt-oss:20b', or one from Hugging Face as 'hf.co/<user>/<repo>:<quant>'. The user approves the download first. Set use_as to make it your brain or your eyes once downloaded.",
			parameters: {
				type: "object",
				properties: {
					name: { type: "string" },
					use_as: { type: "string", enum: ["brain", "eyes", "none"] },
				},
				required: ["name"],
			},
		},
		{
			name: "use_model",
			description: "Switch your brain (or your eyes, for reading the screen) to another installed model.",
			parameters: {
				type: "object",
				properties: { name: { type: "string" }, as: { type: "string", enum: ["brain", "eyes"] } },
				required: ["name"],
			},
		},
		{
			name: "upgrade_brain",
			description: "Set yourself up with the strongest open models this laptop can run: installs and starts Ollama if needed, downloads the best brain and eyes, and switches to them. The user approves each download.",
			parameters: { type: "object", properties: {} },
		},
	];

	async function download(name, useAs) {
		const state = await manager.ensureRunning();
		if (state === "not-installed") throw new Error("Ollama isn't installed. Use upgrade_brain, or install_app Ollama, first.");
		if (state === "not-responding") throw new Error("Ollama is installed but not responding. Open the Ollama app, then try again.");
		const known = CATALOG.find((m) => m.name === name);
		const ok = await approve("Download this AI model?", `${name}${known ? `\n${known.note}\nAbout ${known.size} GB download, needs about ${known.need} GB of memory to run.` : ""}\n\nOpen source, from ${name.startsWith("hf.co/") ? "Hugging Face" : "the Ollama library"}. Free.`);
		if (!ok) return `The user declined downloading ${name}.`;
		await manager.pull(name);
		if (useAs === "brain") setConfig({ model: name, provider: "ollama" });
		if (useAs === "eyes") setConfig({ visionModel: name });
		return `Downloaded ${name}${useAs === "brain" ? " and made it my brain" : useAs === "eyes" ? " and made it my eyes" : ""}.`;
	}

	const handlers = {
		async brain_status() {
			const { hw, rec, models, running } = await manager.status();
			const cfg = getConfig();
			const lines = [
				`Laptop: ${describeHardware(hw)}.`,
				`Usable for AI: about ${Math.round(rec.memory.gb)} GB on the ${rec.memory.where}.`,
				`Ollama: ${running ? "running" : "not running or not installed"}.`,
				`Current brain: ${cfg.provider === "openai" ? `${cfg.apiModel} (online)` : cfg.model}${running && cfg.provider !== "openai" && !has(models, cfg.model) ? " (NOT downloaded yet)" : ""}. Eyes: ${cfg.visionModel}.`,
				`Installed models: ${models.length ? models.map((m) => `${m.name} (${m.sizeGb} GB)`).join(", ") : "none"}.`,
				`Best brain for this laptop: ${rec.brain.name}, ${rec.brain.note} (${rec.brain.size} GB download).`,
			];
			if (rec.coder && rec.coder !== rec.brain) lines.push(`Best for coding: ${rec.coder.name}, ${rec.coder.note}.`);
			if (rec.alternatives.length) lines.push(`Also fits: ${rec.alternatives.map((m) => m.name).join(", ")}.`);
			lines.push(`Best eyes: ${rec.eyes.name}.`);
			return lines.join("\n");
		},

		async get_model({ name, use_as = "none" }) {
			if (!String(name || "").trim()) throw new Error("Which model?");
			return download(String(name).trim(), use_as);
		},

		async use_model({ name, as = "brain" }) {
			const models = await manager.installed();
			if (!has(models, name)) throw new Error(`${name} isn't downloaded yet. Use get_model first.`);
			setConfig(as === "eyes" ? { visionModel: name } : { model: name, provider: "ollama" });
			return `Switched my ${as} to ${name}.`;
		},

		async upgrade_brain() {
			const steps = [];
			let state = await manager.ensureRunning();
			if (state === "not-installed") {
				const result = await installApp("Ollama");
				steps.push(result.output);
				if (!result.installed) return `${steps.join("\n")}\nI need Ollama to run my own brain. You can also get it from ollama.com, then ask me again.`;
				state = await manager.ensureRunning();
				if (state !== "running" && state !== "started") {
					return `${steps.join("\n")}\nOllama was installed but hasn't started yet. Open the Ollama app once, then ask me again.`;
				}
			}
			const { hw, rec, models } = await manager.status();
			steps.push(`This laptop: ${describeHardware(hw)}. The best brain it can run is ${rec.brain.name}.`);
			for (const [model, role] of [
				[rec.brain.name, "brain"],
				[rec.eyes.name, "eyes"],
			]) {
				if (has(models, model)) {
					setConfig(role === "brain" ? { model, provider: "ollama" } : { visionModel: model });
					steps.push(`${model} is already downloaded; it is now my ${role}.`);
				} else {
					steps.push(await download(model, role));
				}
			}
			return steps.join("\n");
		},
	};

	return { definitions, handlers };
}

module.exports = { CATALOG, parseNvidiaSmi, detectHardware, usableMemory, recommend, describeHardware, createBrainManager, createBrainTools };
