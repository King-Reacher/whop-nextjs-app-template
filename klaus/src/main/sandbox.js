const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const TA_SOURCE = fs.readFileSync(path.join(__dirname, "ta.js"), "utf8");

// The indicator code, the ta library and the candle data are all created inside the new context, so the
// code never touches an object from Klaus itself (no require, process or file access to reach through).
function runIndicatorCode(code, candles, { timeoutMs = 3000 } = {}) {
	const context = vm.createContext(Object.create(null), { codeGeneration: { strings: false, wasm: false } });
	const program = `
"use strict";
const module = { exports: {} };
${TA_SOURCE}
const ta = module.exports;
const raw = JSON.parse(DATA);
const c = {
	time: raw.map((b) => b.time), open: raw.map((b) => b.open), high: raw.map((b) => b.high),
	low: raw.map((b) => b.low), close: raw.map((b) => b.close), volume: raw.map((b) => b.volume || 0),
};
c.hl2 = c.high.map((h, i) => (h + c.low[i]) / 2);
c.hlc3 = c.high.map((h, i) => (h + c.low[i] + c.close[i]) / 3);
c.ohlc4 = c.open.map((o, i) => (o + c.high[i] + c.low[i] + c.close[i]) / 4);
const result = (function (c, ta) {
${code}
})(c, ta);
JSON.stringify(result === undefined ? null : result);
`;
	context.DATA = JSON.stringify(candles);
	const script = new vm.Script(program, { filename: "indicator.js" });
	const json = script.runInContext(context, { timeout: timeoutMs, breakOnSigint: true });
	return json === undefined ? null : JSON.parse(json);
}

function round(v, digits) {
	return typeof v === "number" && Number.isFinite(v) ? Number(v.toFixed(digits)) : v;
}

// Turn an indicator's output into text the AI can reason about: last values of each series, and when any
// true/false signal series last fired.
function describeResult(result, candles, { digits = 5, last = 5 } = {}) {
	if (result === null || typeof result !== "object") return `Result: ${JSON.stringify(result)}`;
	const times = candles.map((c) => new Date(c.time * 1000).toISOString().slice(0, 16).replace("T", " "));
	const lines = [];
	for (const [name, value] of Object.entries(result)) {
		if (Array.isArray(value)) {
			if (value.some((v) => typeof v === "boolean")) {
				const hits = value.map((v, i) => (v ? i : -1)).filter((i) => i >= 0);
				const recent = hits.slice(-3).map((i) => `${times[i]} (${value.length - 1 - i} bars ago)`);
				lines.push(`${name}: ${hits.length ? `fired ${hits.length} times, last at ${recent.join(", ")}` : "never fired"}${value.at(-1) ? ", TRUE on the latest bar" : ""}`);
			} else {
				const tail = value.slice(-last).map((v) => (v === null ? "na" : round(v, digits)));
				lines.push(`${name}: latest ${round(value.at(-1), digits) ?? "na"} (last ${tail.length} bars: ${tail.join(", ")})`);
			}
		} else {
			lines.push(`${name}: ${typeof value === "number" ? round(value, digits) : JSON.stringify(value)}`);
		}
	}
	return lines.join("\n");
}

module.exports = { runIndicatorCode, describeResult };
