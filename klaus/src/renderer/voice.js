const TARGET_RATE = 16000;
const PRE_ROLL_MS = 300;

function resample(input, from, to) {
	if (from === to) return input;
	const ratio = from / to;
	const out = new Float32Array(Math.floor(input.length / ratio));
	for (let i = 0; i < out.length; i++) {
		const pos = i * ratio;
		const i0 = Math.floor(pos);
		const i1 = Math.min(i0 + 1, input.length - 1);
		const t = pos - i0;
		out[i] = input[i0] * (1 - t) + input[i1] * t;
	}
	return out;
}

function concat(chunks) {
	const total = chunks.reduce((n, c) => n + c.length, 0);
	const out = new Float32Array(total);
	let off = 0;
	for (const c of chunks) {
		out.set(c, off);
		off += c.length;
	}
	return out;
}

// Energy-based voice activity detection with an adaptive noise floor, so it works in quiet and noisy rooms.
export function createListener({ onLevel = () => {}, onUtterance = () => {}, onStart = () => {}, onNoSpeech = () => {} } = {}) {
	let ctx = null;
	let stream = null;
	let node = null;
	let rate = TARGET_RATE;
	let mode = "off";
	let paused = false;
	let noiseFloor = 0.01;
	let speaking = false;
	let chunks = [];
	let preRoll = [];
	let silenceMs = 0;
	let speechMs = 0;
	let elapsedMs = 0;
	let waitMs = 0;

	async function ensure() {
		if (ctx) return;
		stream = await navigator.mediaDevices.getUserMedia({
			audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
		});
		try {
			ctx = new AudioContext({ sampleRate: TARGET_RATE });
		} catch {
			ctx = new AudioContext();
		}
		rate = ctx.sampleRate;
		const source = ctx.createMediaStreamSource(stream);
		node = ctx.createScriptProcessor(2048, 1, 1);
		const mute = ctx.createGain();
		mute.gain.value = 0;
		source.connect(node);
		node.connect(mute);
		mute.connect(ctx.destination);
		node.onaudioprocess = (e) => process(e.inputBuffer.getChannelData(0));
	}

	function reset() {
		speaking = false;
		chunks = [];
		silenceMs = 0;
		speechMs = 0;
		elapsedMs = 0;
		waitMs = 0;
	}

	function finish() {
		const audio = resample(concat(chunks), rate, TARGET_RATE);
		const was = mode;
		reset();
		if (was === "ptt") setMode("off");
		onUtterance(audio, was);
	}

	function process(input) {
		const frame = new Float32Array(input);
		const ms = (frame.length / rate) * 1000;
		let sum = 0;
		for (let i = 0; i < frame.length; i++) sum += frame[i] * frame[i];
		const rms = Math.sqrt(sum / frame.length);
		onLevel(mode === "off" || paused ? 0 : Math.min(1, rms * 12));
		if (mode === "off" || paused) return;

		const threshold = Math.max(0.012, noiseFloor * 3);
		const loud = rms > threshold;
		if (!speaking) {
			noiseFloor = noiseFloor * 0.97 + Math.min(rms, 0.05) * 0.03;
			preRoll.push(frame);
			let preMs = preRoll.reduce((n, c) => n + (c.length / rate) * 1000, 0);
			while (preMs > PRE_ROLL_MS && preRoll.length > 1) {
				preMs -= (preRoll[0].length / rate) * 1000;
				preRoll.shift();
			}
			if (loud) {
				speaking = true;
				chunks = [...preRoll];
				preRoll = [];
				speechMs = ms;
				elapsedMs = ms;
				silenceMs = 0;
				onStart(mode);
			} else if (mode === "ptt") {
				waitMs += ms;
				if (waitMs > 7000) {
					reset();
					setMode("off");
					onNoSpeech();
				}
			}
			return;
		}

		chunks.push(frame);
		elapsedMs += ms;
		if (loud) {
			speechMs += ms;
			silenceMs = 0;
		} else {
			silenceMs += ms;
		}
		const endSilence = mode === "ptt" ? 1300 : 900;
		if (silenceMs > endSilence || elapsedMs > 20000) {
			if (speechMs < 250) {
				reset();
				return;
			}
			finish();
		}
	}

	function setMode(next) {
		mode = next;
		reset();
		preRoll = [];
	}

	return {
		async pushToTalk() {
			await ensure();
			if (ctx.state === "suspended") await ctx.resume();
			setMode("ptt");
		},
		async startWake() {
			await ensure();
			if (ctx.state === "suspended") await ctx.resume();
			setMode("wake");
		},
		stopNow() {
			if (mode === "ptt" && speaking && speechMs > 250) finish();
			else setMode("off");
		},
		off() {
			setMode("off");
		},
		pause(v) {
			paused = v;
			if (v) reset();
		},
		get mode() {
			return mode;
		},
		get capturing() {
			return speaking;
		},
	};
}

export function createSpeaker() {
	const synth = window.speechSynthesis;
	let voices = [];
	const load = () => {
		voices = synth ? synth.getVoices() : [];
	};
	load();
	if (synth) synth.onvoiceschanged = load;

	function pickVoice(name) {
		if (!voices.length) load();
		if (name) {
			const exact = voices.find((v) => v.name === name);
			if (exact) return exact;
		}
		const prefs = ["Daniel", "George", "Ryan", "Arthur", "Oliver", "Google UK English Male", "Microsoft Ryan", "Microsoft George"];
		for (const p of prefs) {
			const v = voices.find((x) => x.name.includes(p) && /en[-_]GB/i.test(x.lang));
			if (v) return v;
		}
		return voices.find((v) => /en[-_]GB/i.test(v.lang)) || voices.find((v) => /^en/i.test(v.lang)) || null;
	}

	function speakable(text) {
		return String(text)
			.replace(/```[\s\S]*?```/g, " I've put the code on screen. ")
			.replace(/`([^`]+)`/g, "$1")
			.replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
			.replace(/https?:\/\/\S+/g, "the link on screen")
			.replace(/[*_#>|~]/g, "")
			.replace(/^\s*[-•]\s+/gm, "")
			.replace(/\s+/g, " ")
			.trim()
			.slice(0, 2000);
	}

	return {
		available: Boolean(synth),
		voices: () => {
			load();
			return voices;
		},
		speak(text, { voiceName, rate = 1, onStart, onEnd } = {}) {
			if (!synth) {
				onEnd?.();
				return;
			}
			synth.cancel();
			const said = speakable(text);
			if (!said) {
				onEnd?.();
				return;
			}
			const u = new SpeechSynthesisUtterance(said);
			const v = pickVoice(voiceName);
			if (v) u.voice = v;
			u.rate = rate;
			u.pitch = 0.95;
			let ended = false;
			const done = () => {
				if (ended) return;
				ended = true;
				onEnd?.();
			};
			u.onstart = () => onStart?.();
			u.onend = done;
			u.onerror = done;
			synth.speak(u);
			setTimeout(done, 1500 + said.length * 120);
		},
		stop() {
			synth?.cancel();
		},
	};
}
