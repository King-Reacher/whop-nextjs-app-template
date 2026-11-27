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

function matchWakeWord(text, wakeWord = "jarvis") {
	const words = String(wakeWord || "jarvis").toLowerCase().trim();
	const variants = new Set([words]);
	if (words === "jarvis") for (const v of ["jervis", "jarvi", "travis", "javis", "jarves"]) variants.add(v);
	const lower = text.toLowerCase();
	for (const v of variants) {
		const re = new RegExp(`(^|[^a-z])(hey |ok |okay )?${v.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}([^a-z]|$)`, "i");
		const m = lower.match(re);
		if (m) {
			const end = m.index + m[0].length;
			const command = text.slice(end).replace(/^[\s,.!?:;-]+/, "").trim();
			return { woke: true, command };
		}
	}
	return { woke: false, command: "" };
}

module.exports = { createSpeech, cleanTranscript, matchWakeWord };
