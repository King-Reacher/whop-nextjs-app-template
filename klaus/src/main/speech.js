const path = require("node:path");

function createSpeech({ cacheDir, getConfig, onStatus = () => {} }) {
	let loading = null;
	let loadedModel = null;
	let transcriber = null;

	async function load() {
		const model = getConfig().whisperModel;
		if (transcriber && loadedModel === model) return transcriber;
		if (loading) return loading;
		loading = (async () => {
			onStatus({ state: "loading", model });
			const { pipeline, env } = await import("@huggingface/transformers");
			env.cacheDir = path.join(cacheDir, "models");
			env.allowLocalModels = true;
			let lastPct = -1;
			transcriber = await pipeline("automatic-speech-recognition", model, {
				dtype: "q8",
				progress_callback: (p) => {
					if (p.status === "progress" && typeof p.progress === "number") {
						const pct = Math.floor(p.progress);
						if (pct !== lastPct && pct % 5 === 0) {
							lastPct = pct;
							onStatus({ state: "downloading", file: p.file, progress: pct });
						}
					}
				},
			});
			loadedModel = model;
			onStatus({ state: "ready", model });
			return transcriber;
		})();
		try {
			return await loading;
		} catch (err) {
			transcriber = null;
			onStatus({ state: "error", message: String(err?.message || err) });
			throw err;
		} finally {
			loading = null;
		}
	}

	async function transcribe(samples) {
		const audio = samples instanceof Float32Array ? samples : new Float32Array(samples);
		if (audio.length < 16000 * 0.3) return "";
		const asr = await load();
		const out = await asr(audio, { chunk_length_s: 30, stride_length_s: 5 });
		return cleanTranscript(out?.text || "");
	}

	return { load, transcribe };
}

const NOISE = /^\s*[[(](blank_audio|music|silence|inaudible|noise|applause|laughter)[\])]\s*$/i;

function cleanTranscript(text) {
	const t = String(text)
		.replace(/\[[^\]]*\]|\([^)]*\)/g, (m) => (NOISE.test(m) ? "" : m))
		.replace(/\s+/g, " ")
		.trim();
	if (!t || /^[.\s,!?]*$/.test(t)) return "";
	if (/^(thank you\.?|thanks for watching!?|you)$/i.test(t)) return "";
	return t;
}

function levenshtein(a, b) {
	let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
	for (let i = 1; i <= a.length; i++) {
		const cur = [i];
		for (let j = 1; j <= b.length; j++) {
			cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
		}
		prev = cur;
	}
	return prev[b.length];
}

const letters = (s) => s.toLowerCase().replace(/[^a-z]/g, "");

// Whisper spells names differently each time ("Claus", "Nicklaus"), so match by edit distance
// over one to three spoken words. Real words that sound close are only accepted as the first word.
const OPENING_ALIASES = {
	klaus: ["clause", "claws", "klaws", "clauss"],
	niklaus: ["nicholas", "nicolas", "nikolaus", "nicklas", "niklas"],
	jarvis: ["travis", "jervis", "service"],
};

function matchWakeWord(text, wakeWords = "klaus, niklaus") {
	const names = String(wakeWords || "klaus").split(/[,/|]/).map(letters).filter(Boolean);
	// Longer names first, so "Niklaus" is not cut short by a "Klaus" match inside it.
	names.sort((a, b) => b.length - a.length);
	for (const name of names) {
		const hit = matchOne(text, name);
		if (hit.woke) return hit;
	}
	return { woke: false, command: "" };
}

function matchOne(text, target) {
	const tolerance = target.length >= 6 ? 2 : target.length >= 4 ? 1 : 0;
	const tokens = [...String(text).matchAll(/[A-Za-z']+/g)].map((m) => ({
		word: letters(m[0]),
		end: m.index + m[0].length,
	}));
	const commandAfter = (end) => String(text).slice(end).replace(/^[\s,.!?:;-]+/, "").trim();
	const aliases = OPENING_ALIASES[target] || [];

	for (let i = 0; i < tokens.length; i++) {
		const first = ["hey", "ok", "okay", "yo"].includes(tokens[0]?.word) ? 1 : 0;
		if (i === first && aliases.includes(tokens[i].word)) return { woke: true, command: commandAfter(tokens[i].end) };
		let joined = "";
		for (let n = 0; n < 3 && i + n < tokens.length; n++) {
			joined += tokens[i + n].word;
			if (joined.length - target.length > tolerance) break;
			if (Math.abs(joined.length - target.length) > tolerance) continue;
			if (n > 0 && tokens[i].word.length < 2) continue;
			if (levenshtein(joined, target) <= tolerance) {
				return { woke: true, command: commandAfter(tokens[i + n].end) };
			}
		}
	}
	return { woke: false, command: "" };
}

module.exports = { createSpeech, cleanTranscript, matchWakeWord };
