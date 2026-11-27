const fs = require("node:fs");
const path = require("node:path");

const DEFAULTS = {
	ollamaUrl: "http://127.0.0.1:11434",
	model: "qwen3:8b",
	whisperModel: "Xenova/whisper-base.en",
	userName: "Divine",
	profile:
		"Software engineer at Microsystems Investment and Development Limited, building the mCASHPOINT fintech app. Also builds Telegram mini apps and forex trading tools. Based in Nigeria.",
	wakeWord: "klaus, niklaus",
	alwaysListening: false,
	speakReplies: true,
	voiceName: "",
	speechRate: 1,
	autoApprove: false,
	confirmInput: true,
	maxSteps: 30,
	visionModel: "qwen2.5vl:3b",
	contextSize: 16384,
	pythonPath: "",
	tradeRiskPct: 1,
	tradeMaxRiskPct: 2,
	tradeMaxLot: 1,
	tradingStrategy: "Trades gold (XAUUSD), mainly in the London session.",
	provider: "ollama",
	apiBaseUrl: "",
	apiModel: "",
	apiKeyEnc: "",
};

function readJson(file, fallback) {
	try {
		return JSON.parse(fs.readFileSync(file, "utf8"));
	} catch {
		return fallback;
	}
}

function writeJson(file, value) {
	fs.mkdirSync(path.dirname(file), { recursive: true });
	const tmp = `${file}.tmp`;
	fs.writeFileSync(tmp, JSON.stringify(value, null, 2));
	fs.renameSync(tmp, file);
}

function createConfig(dir) {
	const file = path.join(dir, "config.json");
	let data = { ...DEFAULTS, ...readJson(file, {}) };
	return {
		get: () => ({ ...data }),
		set(patch) {
			const clean = {};
			for (const key of Object.keys(DEFAULTS)) {
				if (key in patch) clean[key] = patch[key];
			}
			data = { ...data, ...clean };
			writeJson(file, data);
			return { ...data };
		},
	};
}

module.exports = { createConfig, readJson, writeJson, DEFAULTS };
