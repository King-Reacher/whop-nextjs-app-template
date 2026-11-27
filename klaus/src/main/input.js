const { execFile } = require("node:child_process");

function run(file, args, { timeoutMs = 20000, input } = {}) {
	return new Promise((resolve, reject) => {
		const child = execFile(file, args, { timeout: timeoutMs, windowsHide: true, maxBuffer: 1024 * 1024 }, (err, stdout, stderr) => {
			if (err) {
				const missing = err.code === "ENOENT";
				const e = new Error(missing ? `${file} is not installed` : String(stderr || err.message).trim());
				e.missing = missing;
				reject(e);
			} else resolve(String(stdout));
		});
		if (input !== undefined) child.stdin.end(input);
	});
}

/* Key names */

const ALIASES = {
	control: "ctrl", ctl: "ctrl", command: "cmd", meta: "cmd", super: "win", windows: "win", option: "alt", opt: "alt",
	return: "enter", esc: "escape", del: "delete", bksp: "backspace", back: "backspace", pgup: "pageup", "page up": "pageup",
	pgdn: "pagedown", "page down": "pagedown", "arrow up": "up", "arrow down": "down", "arrow left": "left", "arrow right": "right",
	uparrow: "up", downarrow: "down", leftarrow: "left", rightarrow: "right", spacebar: "space", ins: "insert", prtsc: "printscreen",
	volup: "volumeup", voldown: "volumedown", "volume up": "volumeup", "volume down": "volumedown", play: "playpause", pause: "playpause",
	next: "nexttrack", previous: "prevtrack", prev: "prevtrack",
};
const MODIFIERS = new Set(["ctrl", "shift", "alt", "cmd", "win"]);

function parseCombo(combo, platform) {
	const parts = String(combo || "")
		.toLowerCase()
		.split(/\s*\+\s*/)
		.map((p) => p.trim())
		.filter(Boolean)
		.map((p) => ALIASES[p] || p)
		.map((p) => (p === "mod" ? (platform === "darwin" ? "cmd" : "ctrl") : p));
	if (!parts.length) throw new Error("No keys given");
	const mods = parts.filter((p) => MODIFIERS.has(p));
	const keys = parts.filter((p) => !MODIFIERS.has(p));
	if (keys.length > 1) throw new Error(`Press one main key at a time, got "${combo}"`);
	if (platform !== "darwin") {
		const i = mods.indexOf("cmd");
		if (i >= 0) mods[i] = "ctrl";
	}
	return { mods: [...new Set(mods)], key: keys[0] || null };
}

/* Windows: Win32 calls through PowerShell, so nothing native has to be installed */

const WIN_VK = {
	enter: 0x0d, tab: 0x09, escape: 0x1b, space: 0x20, backspace: 0x08, delete: 0x2e, insert: 0x2d,
	up: 0x26, down: 0x28, left: 0x25, right: 0x27, home: 0x24, end: 0x23, pageup: 0x21, pagedown: 0x22,
	capslock: 0x14, printscreen: 0x2c, volumeup: 0xaf, volumedown: 0xae, mute: 0xad, playpause: 0xb3,
	nexttrack: 0xb0, prevtrack: 0xb1, ctrl: 0x11, shift: 0x10, alt: 0x12, win: 0x5b,
	";": 0xba, "=": 0xbb, ",": 0xbc, "-": 0xbd, ".": 0xbe, "/": 0xbf, "`": 0xc0, "[": 0xdb, "\\": 0xdc, "]": 0xdd, "'": 0xde,
};
function winVk(key) {
	if (key in WIN_VK) return WIN_VK[key];
	if (/^[a-z]$/.test(key)) return key.toUpperCase().charCodeAt(0);
	if (/^[0-9]$/.test(key)) return key.charCodeAt(0);
	const f = key.match(/^f([1-9]|1[0-2])$/);
	if (f) return 0x6f + Number(f[1]);
	throw new Error(`Unknown key: ${key}`);
}

const WIN_TYPES = `
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public static class KlausInput {
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern void keybd_event(byte vk, byte scan, uint flags, UIntPtr extra);
  [DllImport("user32.dll")] public static extern void mouse_event(uint flags, int dx, int dy, int data, UIntPtr extra);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern uint SendInput(uint n, INPUT[] inputs, int size);
  [StructLayout(LayoutKind.Sequential)] public struct INPUT { public uint type; public KEYBDINPUT ki; public long pad; }
  [StructLayout(LayoutKind.Sequential)] public struct KEYBDINPUT { public ushort vk; public ushort scan; public uint flags; public uint time; public UIntPtr extra; }
  public static void Key(byte vk, bool up) { keybd_event(vk, 0, up ? 2u : 0u, UIntPtr.Zero); }
  public static void Text(string s) {
    foreach (char c in s) {
      INPUT[] a = new INPUT[2];
      a[0].type = 1; a[0].ki.scan = c; a[0].ki.flags = 4;
      a[1].type = 1; a[1].ki.scan = c; a[1].ki.flags = 4 | 2;
      SendInput(2, a, Marshal.SizeOf(typeof(INPUT)));
      System.Threading.Thread.Sleep(4);
    }
  }
}
"@
[KlausInput]::SetProcessDPIAware() | Out-Null
`;

function psString(s) {
	return `'${String(s).replace(/'/g, "''")}'`;
}

function windowsKeysScript(mods, key) {
	const down = mods.map((m) => `[KlausInput]::Key(${winVk(m)}, $false)`);
	const up = [...mods].reverse().map((m) => `[KlausInput]::Key(${winVk(m)}, $true)`);
	const main = key ? [`[KlausInput]::Key(${winVk(key)}, $false)`, `[KlausInput]::Key(${winVk(key)}, $true)`] : [];
	return [...down, ...main, ...up].join("; ");
}

/* macOS: System Events for keys, CoreGraphics through JXA for the mouse */

const MAC_KEYCODE = {
	enter: 36, tab: 48, space: 49, backspace: 51, escape: 53, delete: 117, left: 123, right: 124, down: 125, up: 126,
	home: 115, end: 119, pageup: 116, pagedown: 121, f1: 122, f2: 120, f3: 99, f4: 118, f5: 96, f6: 97, f7: 98, f8: 100,
	f9: 101, f10: 109, f11: 103, f12: 111,
};
const MAC_MOD = { cmd: "command down", ctrl: "control down", alt: "option down", shift: "shift down", win: "command down" };

function appleString(s) {
	return `"${String(s).replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

function macKeysScript(mods, key) {
	const using = mods.length ? ` using {${mods.map((m) => MAC_MOD[m]).join(", ")}}` : "";
	if (!key) throw new Error("Press a main key with the modifiers");
	if (key in MAC_KEYCODE) return `tell application "System Events" to key code ${MAC_KEYCODE[key]}${using}`;
	if (key.length === 1) return `tell application "System Events" to keystroke ${appleString(key)}${using}`;
	throw new Error(`Unknown key on macOS: ${key}`);
}

/* Linux: xdotool on X11, wtype or ydotool on Wayland */

const X_KEY = {
	enter: "Return", tab: "Tab", escape: "Escape", space: "space", backspace: "BackSpace", delete: "Delete", insert: "Insert",
	up: "Up", down: "Down", left: "Left", right: "Right", home: "Home", end: "End", pageup: "Page_Up", pagedown: "Page_Down",
	capslock: "Caps_Lock", printscreen: "Print", volumeup: "XF86AudioRaiseVolume", volumedown: "XF86AudioLowerVolume",
	mute: "XF86AudioMute", playpause: "XF86AudioPlay", nexttrack: "XF86AudioNext", prevtrack: "XF86AudioPrev",
	ctrl: "ctrl", shift: "shift", alt: "alt", win: "super", cmd: "super",
};
function xKey(key) {
	if (key in X_KEY) return X_KEY[key];
	if (/^f([1-9]|1[0-2])$/.test(key)) return key.toUpperCase();
	if (key.length === 1) return key;
	throw new Error(`Unknown key: ${key}`);
}

const LINUX_HELP =
	"Keyboard and mouse control on Linux needs xdotool. Install it with: sudo apt install xdotool (on Wayland, install wtype for typing).";

function createInput({ platform = process.platform, exec = run } = {}) {
	const ps = (script) => exec("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", script]);
	const osa = (script, lang) => exec("osascript", lang ? ["-l", lang, "-e", script] : ["-e", script]);

	async function linux(args) {
		try {
			return await exec("xdotool", args);
		} catch (err) {
			if (err.missing) throw new Error(LINUX_HELP);
			throw err;
		}
	}

	async function typeText(text) {
		const s = String(text ?? "");
		if (!s) return;
		if (platform === "win32") {
			const lines = s.split(/\r?\n/);
			const parts = lines.map((l, i) => {
				const chunk = l ? `[KlausInput]::Text(${psString(l)})` : "";
				const enter = i < lines.length - 1 ? `[KlausInput]::Key(13, $false); [KlausInput]::Key(13, $true)` : "";
				return [chunk, enter].filter(Boolean).join("; ");
			});
			await ps(`${WIN_TYPES}\n${parts.filter(Boolean).join("; ")}`);
			return;
		}
		if (platform === "darwin") {
			const lines = s.split(/\r?\n/);
			const script = lines
				.map((l, i) => [l ? `keystroke ${appleString(l)}` : "", i < lines.length - 1 ? "key code 36" : ""].filter(Boolean).join("\n"))
				.filter(Boolean)
				.join("\n");
			await osa(`tell application "System Events"\n${script}\nend tell`);
			return;
		}
		try {
			await exec("xdotool", ["type", "--delay", "6", "--", s]);
		} catch (err) {
			if (!err.missing) throw err;
			try {
				await exec("wtype", ["--", s]);
			} catch (e2) {
				if (e2.missing) throw new Error(LINUX_HELP);
				throw e2;
			}
		}
	}

	async function pressKeys(combo) {
		const { mods, key } = parseCombo(combo, platform);
		if (platform === "win32") {
			await ps(`${WIN_TYPES}\n${windowsKeysScript(mods, key)}`);
		} else if (platform === "darwin") {
			await osa(macKeysScript(mods, key));
		} else {
			await linux(["key", "--clearmodifiers", [...mods, key].filter(Boolean).map(xKey).join("+")]);
		}
		return [...mods, key].filter(Boolean).join("+");
	}

	async function click(x, y, { button = "left", double = false } = {}) {
		const X = Math.round(x);
		const Y = Math.round(y);
		const right = button === "right";
		if (platform === "win32") {
			const down = right ? 0x0008 : 0x0002;
			const up = right ? 0x0010 : 0x0004;
			const one = `[KlausInput]::mouse_event(${down}, 0, 0, 0, [UIntPtr]::Zero); [KlausInput]::mouse_event(${up}, 0, 0, 0, [UIntPtr]::Zero)`;
			await ps(`${WIN_TYPES}\n[KlausInput]::SetCursorPos(${X}, ${Y}) | Out-Null; Start-Sleep -Milliseconds 60; ${one}${double ? `; Start-Sleep -Milliseconds 80; ${one}` : ""}`);
			return;
		}
		if (platform === "darwin") {
			const [downT, upT, btn] = right ? [3, 4, 1] : [1, 2, 0];
			const script = `ObjC.import("CoreGraphics");
const p = $.CGPointMake(${X}, ${Y});
const move = $.CGEventCreateMouseEvent(null, 5, p, 0); $.CGEventPost(0, move); delay(0.06);
for (let i = 0; i < ${double ? 2 : 1}; i++) {
  const d = $.CGEventCreateMouseEvent(null, ${downT}, p, ${btn}); $.CGEventSetIntegerValueField(d, 1, i + 1); $.CGEventPost(0, d);
  const u = $.CGEventCreateMouseEvent(null, ${upT}, p, ${btn}); $.CGEventSetIntegerValueField(u, 1, i + 1); $.CGEventPost(0, u);
  delay(0.08);
}`;
			await osa(script, "JavaScript");
			return;
		}
		await linux(["mousemove", String(X), String(Y), "click", ...(double ? ["--repeat", "2"] : []), right ? "3" : "1"]);
	}

	async function scroll(direction = "down", amount = 5) {
		const dir = String(direction).toLowerCase();
		if (!["up", "down", "left", "right"].includes(dir)) throw new Error("Direction must be up, down, left or right");
		const n = Math.max(1, Math.min(50, Math.round(Number(amount) || 5)));
		if (platform === "win32") {
			const horizontal = dir === "left" || dir === "right";
			const sign = dir === "up" || dir === "right" ? 1 : -1;
			await ps(`${WIN_TYPES}\n[KlausInput]::mouse_event(${horizontal ? 0x1000 : 0x0800}, 0, 0, ${sign * 120 * n}, [UIntPtr]::Zero)`);
		} else if (platform === "darwin") {
			const code = { up: 126, down: 125, left: 123, right: 124 }[dir];
			await osa(`tell application "System Events"\nrepeat ${n * 3} times\nkey code ${code}\nend repeat\nend tell`);
		} else {
			const button = { up: "4", down: "5", left: "6", right: "7" }[dir];
			await linux(["click", "--repeat", String(n), "--delay", "30", button]);
		}
		return `${dir} ${n}`;
	}

	async function focusApp(name) {
		const n = String(name || "").trim();
		if (!n) throw new Error("No app name given");
		if (platform === "win32") {
			const out = await ps(`$n = ${psString(n)}
$p = Get-Process | Where-Object { $_.MainWindowTitle -and ($_.ProcessName -like "*$n*" -or $_.MainWindowTitle -like "*$n*") } | Select-Object -First 1
if (-not $p) { throw "No open window matches $n" }
$sh = New-Object -ComObject WScript.Shell
$null = $sh.AppActivate($p.Id)
$p.MainWindowTitle`);
			return out.trim();
		}
		if (platform === "darwin") {
			await osa(`tell application ${appleString(n)} to activate`);
			return n;
		}
		try {
			await exec("xdotool", ["search", "--onlyvisible", "--name", n, "windowactivate", "--sync"]);
		} catch (err) {
			if (!err.missing) throw new Error(`No open window matches ${n}`);
			try {
				await exec("wmctrl", ["-a", n]);
			} catch {
				throw new Error(LINUX_HELP);
			}
		}
		return n;
	}

	return { typeText, pressKeys, click, scroll, focusApp };
}

module.exports = { createInput, parseCombo, windowsKeysScript, macKeysScript, xKey, winVk };
