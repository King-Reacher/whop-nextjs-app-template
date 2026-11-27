// Two ways to reach a brain: Ollama on this laptop (free, private) or any OpenAI-compatible API
// (Gemini, Groq, OpenRouter, OpenAI, Anthropic and others). Messages stay in Ollama's shape inside
// Klaus and are converted here when an API needs another shape.

async function* readLines(body) {
	const decoder = new TextDecoder();
	let buffer = "";
	for await (const chunk of body) {
		buffer += decoder.decode(chunk, { stream: true });
		let nl = buffer.indexOf("\n");
		while (nl >= 0) {
			const line = buffer.slice(0, nl).trim();
			buffer = buffer.slice(nl + 1);
			if (line) yield line;
			nl = buffer.indexOf("\n");
		}
	}
	if (buffer.trim()) yield buffer.trim();
}

async function errorText(res, fallback) {
	try {
		const body = await res.json();
		return body.error?.message || body.error || body.message || fallback;
	} catch {
		return fallback;
	}
}

async function ollamaChat({ config, messages, tools, signal, onText, fetchImpl }) {
	const res = await fetchImpl(`${config.ollamaUrl.replace(/\/$/, "")}/api/chat`, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({
			model: config.model,
			messages,
			tools,
			stream: true,
			keep_alive: "30m",
			options: { temperature: 0.4, num_ctx: Number(config.contextSize) || 16384 },
		}),
		signal,
	});
	if (!res.ok) throw new Error(await errorText(res, `Ollama returned HTTP ${res.status}`));
	let content = "";
	const toolCalls = [];
	for await (const line of readLines(res.body)) {
		const part = JSON.parse(line);
		if (part.error) throw new Error(part.error);
		const m = part.message || {};
		if (m.content) {
			content += m.content;
			onText(m.content);
		}
		if (Array.isArray(m.tool_calls)) toolCalls.push(...m.tool_calls);
	}
	return { content, toolCalls };
}

function toOpenAiMessages(messages) {
	const out = [];
	const pendingIds = [];
	let n = 0;
	for (const m of messages) {
		if (m.role === "assistant" && m.tool_calls?.length) {
			const calls = m.tool_calls.map((c) => {
				const id = c.id || `call_${++n}`;
				pendingIds.push(id);
				const args = c.function?.arguments;
				return { id, type: "function", function: { name: c.function?.name, arguments: typeof args === "string" ? args : JSON.stringify(args || {}) } };
			});
			out.push({ role: "assistant", content: m.content || null, tool_calls: calls });
		} else if (m.role === "tool") {
			out.push({ role: "tool", tool_call_id: pendingIds.shift() || `call_${++n}`, content: String(m.content ?? "") });
		} else {
			out.push({ role: m.role, content: m.content });
		}
	}
	return out;
}

async function openAiChat({ config, messages, tools, signal, onText, fetchImpl }) {
	const base = String(config.apiBaseUrl || "").replace(/\/$/, "");
	if (!base) throw new Error("Set the API address in settings, or switch the brain back to Ollama");
	if (!config.apiKey) throw new Error("Add your API key in settings, or switch the brain back to Ollama");
	const res = await fetchImpl(`${base}/chat/completions`, {
		method: "POST",
		headers: { "Content-Type": "application/json", Authorization: `Bearer ${config.apiKey}` },
		body: JSON.stringify({
			model: config.apiModel,
			messages: toOpenAiMessages(messages),
			tools,
			stream: true,
			temperature: 0.3,
		}),
		signal,
	});
	if (!res.ok) {
		const detail = await errorText(res, `HTTP ${res.status}`);
		if (res.status === 401 || res.status === 403) throw new Error(`The API key was refused (${detail}). Check it in settings.`);
		if (res.status === 429) throw new Error(`The API's rate limit was hit (${detail}). Wait a minute, or switch the brain back to Ollama.`);
		throw new Error(`The API returned an error: ${detail}`);
	}
	let content = "";
	const byIndex = new Map();
	for await (const line of readLines(res.body)) {
		if (!line.startsWith("data:")) continue;
		const data = line.slice(5).trim();
		if (data === "[DONE]") break;
		let part;
		try {
			part = JSON.parse(data);
		} catch {
			continue;
		}
		if (part.error) throw new Error(part.error.message || String(part.error));
		const delta = part.choices?.[0]?.delta || {};
		if (delta.content) {
			content += delta.content;
			onText(delta.content);
		}
		for (const tc of delta.tool_calls || []) {
			const key = tc.index ?? byIndex.size;
			const cur = byIndex.get(key) || { id: tc.id, name: "", args: "" };
			if (tc.id) cur.id = tc.id;
			if (tc.function?.name) cur.name += tc.function.name;
			if (tc.function?.arguments) cur.args += typeof tc.function.arguments === "string" ? tc.function.arguments : JSON.stringify(tc.function.arguments);
			byIndex.set(key, cur);
		}
	}
	const toolCalls = [...byIndex.values()].map((c) => ({ id: c.id, function: { name: c.name, arguments: c.args || "{}" } }));
	return { content, toolCalls };
}

function chat(opts) {
	return opts.config.provider === "openai" ? openAiChat(opts) : ollamaChat(opts);
}

const PRESETS = {
	gemini: { label: "Google Gemini (free tier)", apiBaseUrl: "https://generativelanguage.googleapis.com/v1beta/openai", apiModel: "gemini-2.5-flash" },
	groq: { label: "Groq (free tier)", apiBaseUrl: "https://api.groq.com/openai/v1", apiModel: "llama-3.3-70b-versatile" },
	openrouter: { label: "OpenRouter (has free models)", apiBaseUrl: "https://openrouter.ai/api/v1", apiModel: "qwen/qwen3-coder:free" },
	anthropic: { label: "Anthropic Claude (paid)", apiBaseUrl: "https://api.anthropic.com/v1", apiModel: "claude-sonnet-5-5" },
	openai: { label: "OpenAI (paid)", apiBaseUrl: "https://api.openai.com/v1", apiModel: "gpt-5-mini" },
};

module.exports = { chat, ollamaChat, openAiChat, toOpenAiMessages, PRESETS };
