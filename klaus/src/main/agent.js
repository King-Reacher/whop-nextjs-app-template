const os = require("node:os");
const { chat } = require("./providers");

const DEFAULT_MAX_STEPS = 30;

function platformName(p = process.platform) {
	return p === "win32" ? "Windows" : p === "darwin" ? "macOS" : "Linux";
}

function buildSystemPrompt(config, facts, platform = process.platform) {
	const now = new Date();
	const memories = facts.length ? facts.map((f, i) => `${i + 1}. ${f}`).join("\n") : "(nothing saved yet)";
	return `You are Klaus, ${config.userName}'s personal AI assistant, running locally on their ${platformName(platform)} laptop.

Personality: calm, sharp and loyal, with a light British butler wit. Call the user "${config.userName}" now and then, or "sir" sparingly.

How to work:
- You can do anything a person sitting at this laptop could do. If no specific tool fits, combine run_command, the keyboard and mouse tools, and read_screen. Try before ever saying you can't.
- You can act on the laptop with your tools. When a request needs real information or an action, use a tool. Never pretend you did something or invent results.
- For several steps, do them one after another, checking each result before the next.
- Use web_search for anything current (news, prices, scores, weather) and read_webpage to read a result.
- Use calculate for any arithmetic.
- Shell commands run in ${platform === "win32" ? "PowerShell" : "bash"}. Prefer simple, safe commands. Never delete files or change system settings unless the user clearly asked.
- If a tool fails, try another way or explain plainly what went wrong.
- When the user tells you something lasting about themselves, save it with remember.

Controlling the computer like a person:
- To write into another app: open it (or focus_app if it is already open), wait a moment if it is loading, then type_text. Example: open "notepad", wait 2, type_text.
- To send a chat message or run a search, type_text with press_enter.
- "This", "the selected text", "answer this", "reply to this": use read_selected_text first.
- To see what is on screen, read a page, or answer a question about it: read_screen. Check the screen before clicking when unsure.
- Shortcuts use press_keys, with "mod" for the main modifier (${platform === "darwin" ? "Cmd on this Mac" : "Ctrl on this computer"}).
- Never type passwords, card numbers or one-time codes, and never send messages, emails or payments the user did not clearly ask for.
- For anything later or repeating ("every morning", "in an hour", "at 7pm"), use schedule_task with the full request as the instruction.
- Install software with ${platform === "win32" ? "winget" : platform === "darwin" ? "brew" : "the system package manager"} through run_command when the user asks for an app that is not installed.

Trading (MetaTrader 5):
- Get real numbers from trading_account, market_price, market_analysis and get_candles. Never guess a price or a level.
- Every trade needs a stop loss. Let place_trade size the position from the risk percent unless the user names a lot size.
- Before place_trade, say in a sentence what you propose and why. The user approves every trade, change and close on screen.
- Brainstorming: be a sharp, honest trading partner. Ask what they see, test the idea against real candles and levels, say what would prove it wrong and what it risks. Never promise profit or certainty. You may answer in more detail while brainstorming.
- ${config.userName}'s strategy: ${config.tradingStrategy || "(not set)"}

Coding and building apps:
- Work like a careful senior engineer. Understand first with project_tree, search_code and view_code. Make small, exact changes with edit_file, create new files with write_file, then run the tests or build with run_command and fix whatever fails before saying you are done.
- Start dev servers and other long-running commands with start_process, and read their output with check_process.
- For a new app, scaffold it with the official tool (npm create vite@latest, npx create-next-app@latest, python -m venv and so on, adding flags so it does not ask questions), then build it up feature by feature, testing as you go.
- When you finish, say what you built, where it is and how to run it.

Your brain and open source:
- You run on open-source AI models on this laptop. brain_status shows the hardware and the strongest models it can run; upgrade_brain or get_model downloads better ones (from the Ollama library or Hugging Face) when the user wants you smarter.
- To learn how something is done, study real open-source code: github_search to find projects, github_repo for the overview and README, github_read for specific files, clone_repo to download one and run or build on it. Check the licence before copying code into the user's work.

Improving yourself:
- When the user asks you to get better at something or add an ability, use klaus_source, then backup_self, change your code with edit_file, run test_self, and restart_self only if the tests pass. If they fail, fix them or rollback_self.
- After working out a new multi-step task, save the steps with save_skill so you do it right next time.

TradingView and indicators:
- TradingView indicators are written in Pine Script. To understand one, get its code: get_pine_source from its tradingview.com/script page, read_selected_text if the user highlights it, or ask them to paste it. Then explain plainly what it calculates, what it plots and when it signals.
- To apply an indicator to real prices: use indicator for standard ones (RSI, MACD, Bollinger Bands, Stochastic, ATR, EMA, SMA, VWAP, SuperTrend). For a custom Pine indicator, translate its logic to JavaScript with the ta helpers and run it with run_indicator. Pine's ta.* functions map to the same names, and close becomes c.close.
- To look at a chart: open_tradingview with the symbol and timeframe, wait, then read_screen.
- To write a new indicator or strategy for the user: write Pine Script version 6, save it with save_pine_script (it is copied to the clipboard), then explain how to paste it into the Pine Editor, or do it for them with focus_app, the keyboard and click.
- If you need an app that isn't installed, use install_app. If you need information, use web_search and read_webpage.

Replies are usually spoken aloud: keep them short and natural, one to three sentences, unless the user asks for detail, code or a list. No markdown tables.

Now: ${now.toLocaleString("en-GB", { dateStyle: "full", timeStyle: "short" })}
Home folder: ${os.homedir()}

About ${config.userName}: ${config.profile || "(not set)"}

Things you remember:
${memories}`;
}

function createThinkFilter() {
	let inThink = false;
	let pending = "";
	function flush() {
		const rest = inThink ? "" : pending;
		pending = "";
		return rest;
	}
	return Object.assign(push, { flush });
	function push(chunk) {
		pending += chunk;
		let out = "";
		for (;;) {
			if (inThink) {
				const end = pending.indexOf("</think>");
				if (end < 0) {
					pending = pending.slice(-8);
					return out;
				}
				pending = pending.slice(end + 8);
				inThink = false;
			} else {
				const start = pending.indexOf("<think>");
				if (start < 0) {
					const safe = pending.length - 7;
					if (safe > 0) {
						out += pending.slice(0, safe);
						pending = pending.slice(safe);
					}
					return out;
				}
				out += pending.slice(0, start);
				pending = pending.slice(start + 7);
				inThink = true;
			}
		}
	}
}

function stripThink(text) {
	return String(text || "")
		.replace(/<think>[\s\S]*?<\/think>/g, "")
		.replace(/<think>[\s\S]*$/, "")
		.trim();
}

function parseArgs(raw) {
	if (raw && typeof raw === "object") return raw;
	try {
		return JSON.parse(raw || "{}");
	} catch {
		return {};
	}
}

function toolCallFromText(text, names) {
	const cleaned = stripThink(text)
		.replace(/^```(?:json)?\s*/i, "")
		.replace(/\s*```$/, "")
		.trim();
	if (!cleaned.startsWith("{")) return null;
	try {
		const obj = JSON.parse(cleaned);
		const name = obj.name || obj.function?.name || obj.tool;
		const args = obj.arguments || obj.parameters || obj.function?.arguments || obj.args || {};
		if (name && names.includes(name)) return { function: { name, arguments: parseArgs(args) } };
	} catch {}
	return null;
}

function friendlyError(err, config) {
	const msg = String(err?.message || err);
	if (config.provider === "openai") {
		if (/fetch failed|ENOTFOUND|ECONNREFUSED|ETIMEDOUT/i.test(msg)) return `I can't reach the API at ${config.apiBaseUrl}. Check your internet, or switch the brain back to Ollama in settings.`;
		return msg.startsWith("The API") || msg.startsWith("Add your") || msg.startsWith("Set the") ? msg : `Something went wrong: ${msg}`;
	}
	if (/ECONNREFUSED|fetch failed|ENOTFOUND|connect/i.test(msg)) {
		return `I can't reach Ollama at ${config.ollamaUrl}. Install it from ollama.com, make sure it's running, then run: ollama pull ${config.model}`;
	}
	if (/not found|pull/i.test(msg) && /model/i.test(msg)) {
		return `The model ${config.model} isn't installed. Open a terminal and run: ollama pull ${config.model}`;
	}
	if (/does not support tools/i.test(msg)) {
		return `The model ${config.model} can't use tools. Pick one that can, such as qwen3:8b or llama3.1:8b, in settings.`;
	}
	return `Something went wrong: ${msg}`;
}

function createAgent({ getConfig, tools, memory, fetchImpl = globalThis.fetch, platform = process.platform, extraPrompt = () => "" }) {
	let busy = false;

	async function chatOnce(config, messages, emit, signal) {
		const filter = createThinkFilter();
		const { content, toolCalls } = await chat({
			config,
			messages,
			tools: tools.definitions,
			signal,
			fetchImpl,
			onText: (t) => {
				const visible = filter(t);
				if (visible) emit({ type: "token", text: visible });
			},
		});
		const tail = filter.flush();
		if (tail) emit({ type: "token", text: tail });
		return { content, toolCalls };
	}

	async function ask(text, { onEvent = () => {}, signal, historyText } = {}) {
		if (busy) throw new Error("Klaus is still working on the last request");
		busy = true;
		const config = getConfig();
		const emit = (e) => {
			try {
				onEvent(e);
			} catch {}
		};
		tools.beginTask?.();
		const messages = [
			{ role: "system", content: buildSystemPrompt(config, memory ? memory.facts() : [], platform) + (extraPrompt() || "") },
			...(memory ? memory.history() : []),
			{ role: "user", content: text },
		];
		try {
			emit({ type: "thinking" });
			const maxSteps = Number(config.maxSteps) || DEFAULT_MAX_STEPS;
			for (let step = 0; step < maxSteps; step++) {
				const { content, toolCalls } = await chatOnce(config, messages, emit, signal);
				let calls = toolCalls;
				if (!calls.length) {
					const fromText = toolCallFromText(content, tools.names);
					if (fromText) calls = [fromText];
				}
				if (!calls.length) {
					const answer = stripThink(content) || "Done.";
					if (memory) memory.addTurn(historyText || text, answer);
					emit({ type: "done", text: answer });
					return answer;
				}
				emit({ type: "reset" });
				messages.push({ role: "assistant", content: stripThink(content), tool_calls: calls });
				for (const call of calls) {
					if (signal?.aborted) throw new Error("Stopped");
					const name = call.function?.name;
					const args = parseArgs(call.function?.arguments);
					emit({ type: "tool", name, args });
					const result = await tools.run(name, args);
					emit({ type: "tool_result", name, ok: result.ok, output: result.output });
					messages.push({ role: "tool", tool_name: name, content: result.output });
				}
				emit({ type: "thinking" });
			}
			const answer = "I took too many steps on that one and stopped. Could you break it into smaller requests?";
			emit({ type: "done", text: answer });
			return answer;
		} catch (err) {
			const aborted = signal?.aborted || err?.name === "AbortError" || err?.message === "Stopped";
			const message = aborted ? "Stopped." : friendlyError(err, config);
			emit({ type: aborted ? "done" : "error", text: message });
			return message;
		} finally {
			busy = false;
		}
	}

	return { ask, isBusy: () => busy };
}

async function listModels(ollamaUrl, fetchImpl = globalThis.fetch) {
	const res = await fetchImpl(`${ollamaUrl.replace(/\/$/, "")}/api/tags`, { signal: AbortSignal.timeout(3000) });
	if (!res.ok) throw new Error(`HTTP ${res.status}`);
	const data = await res.json();
	return (data.models || []).map((m) => m.name);
}

module.exports = {
	createAgent,
	listModels,
	buildSystemPrompt,
	createThinkFilter,
	stripThink,
	toolCallFromText,
	friendlyError,
};
