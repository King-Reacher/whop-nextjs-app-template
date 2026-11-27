const path = require("node:path");
const { readJson, writeJson } = require("./config");

const MAX_FACTS = 200;
const MAX_HISTORY = 30;

function createMemory(dir) {
	const factsFile = path.join(dir, "memory.json");
	const historyFile = path.join(dir, "history.json");
	let facts = readJson(factsFile, []);
	let history = readJson(historyFile, []);

	return {
		facts: () => facts.slice(),
		remember(text) {
			const fact = String(text || "").trim();
			if (!fact) return "Nothing to remember.";
			if (facts.some((f) => f.toLowerCase() === fact.toLowerCase())) {
				return "I already know that.";
			}
			facts = [...facts, fact].slice(-MAX_FACTS);
			writeJson(factsFile, facts);
			return `Remembered: ${fact}`;
		},
		forget(numberOrText) {
			const n = Number(numberOrText);
			let index = -1;
			if (Number.isInteger(n) && n >= 1 && n <= facts.length) index = n - 1;
			else {
				const needle = String(numberOrText || "").toLowerCase();
				index = facts.findIndex((f) => needle && f.toLowerCase().includes(needle));
			}
			if (index < 0) return "I couldn't find that memory.";
			const [removed] = facts.splice(index, 1);
			writeJson(factsFile, facts);
			return `Forgot: ${removed}`;
		},
		history: () => history.slice(),
		addTurn(user, assistant) {
			history = [
				...history,
				{ role: "user", content: user },
				{ role: "assistant", content: assistant },
			].slice(-MAX_HISTORY * 2);
			writeJson(historyFile, history);
		},
		clearHistory() {
			history = [];
			writeJson(historyFile, history);
		},
	};
}

module.exports = { createMemory };
