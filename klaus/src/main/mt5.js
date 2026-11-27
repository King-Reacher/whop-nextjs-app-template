const path = require("node:path");
const { spawn } = require("node:child_process");

const PYTHON_HELP =
	"I need Python to talk to MetaTrader 5. Install Python 3 from python.org (tick 'Add python.exe to PATH'), then run: pip install MetaTrader5";

function bridgeScript() {
	return path.join(__dirname, "mt5_bridge.py").replace(`app.asar${path.sep}`, `app.asar.unpacked${path.sep}`);
}

function createMt5({ getConfig = () => ({}), spawnImpl = spawn, script = bridgeScript(), timeoutMs = 20000 } = {}) {
	let proc = null;
	let buffer = "";
	let stderr = "";
	let seq = 0;
	const pending = new Map();

	function failAll(message) {
		for (const [, p] of pending) {
			clearTimeout(p.timer);
			p.reject(new Error(message));
		}
		pending.clear();
	}

	function start() {
		const configured = String(getConfig().pythonPath || "").trim();
		const python = configured || (process.platform === "win32" ? "python" : "python3");
		const child = spawnImpl(python, ["-u", script], { stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
		proc = child;
		buffer = "";
		stderr = "";
		child.stdout.setEncoding("utf8");
		child.stdout.on("data", (chunk) => {
			buffer += chunk;
			let nl = buffer.indexOf("\n");
			while (nl >= 0) {
				const line = buffer.slice(0, nl).trim();
				buffer = buffer.slice(nl + 1);
				nl = buffer.indexOf("\n");
				if (!line) continue;
				let msg;
				try {
					msg = JSON.parse(line);
				} catch {
					continue;
				}
				const p = pending.get(msg.id);
				if (!p) continue;
				pending.delete(msg.id);
				clearTimeout(p.timer);
				if (msg.ok) p.resolve(msg.data);
				else p.reject(new Error(msg.error));
			}
		});
		child.stderr.on("data", (d) => {
			stderr = (stderr + d).slice(-2000);
		});
		child.on("error", (err) => {
			if (proc === child) proc = null;
			failAll(err.code === "ENOENT" ? PYTHON_HELP : `Couldn't start Python: ${err.message}`);
		});
		child.on("exit", (code) => {
			if (proc === child) proc = null;
			const hint = /Microsoft Store|not found|is not recognized/i.test(stderr) ? PYTHON_HELP : stderr.trim().split("\n").pop();
			failAll(`The MetaTrader bridge stopped (code ${code}). ${hint || ""}`.trim());
		});
	}

	function call(cmd, args = {}) {
		if (!proc) start();
		const id = ++seq;
		return new Promise((resolve, reject) => {
			const timer = setTimeout(() => {
				pending.delete(id);
				reject(new Error(`MetaTrader 5 didn't answer within ${timeoutMs / 1000} seconds. Is the terminal open?`));
			}, timeoutMs);
			pending.set(id, { resolve, reject, timer });
			try {
				proc.stdin.write(`${JSON.stringify({ id, cmd, args })}\n`);
			} catch (err) {
				pending.delete(id);
				clearTimeout(timer);
				reject(err);
			}
		});
	}

	return {
		call,
		stop() {
			proc?.kill();
			proc = null;
		},
	};
}

module.exports = { createMt5, bridgeScript, PYTHON_HELP };
