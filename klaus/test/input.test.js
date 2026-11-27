const test = require("node:test");
const assert = require("node:assert/strict");
const { createInput, parseCombo, windowsKeysScript, macKeysScript } = require("../src/main/input");
const { parsePoint } = require("../src/main/vision");

function recorder() {
	const calls = [];
	const exec = async (file, args) => {
		calls.push({ file, args });
		return "Notepad";
	};
	return { calls, exec };
}

test("parseCombo understands names, aliases and the mod key", () => {
	assert.deepEqual(parseCombo("Ctrl+S", "win32"), { mods: ["ctrl"], key: "s" });
	assert.deepEqual(parseCombo("mod+shift+t", "darwin"), { mods: ["cmd", "shift"], key: "t" });
	assert.deepEqual(parseCombo("mod+c", "linux"), { mods: ["ctrl"], key: "c" });
	assert.deepEqual(parseCombo("cmd+c", "win32"), { mods: ["ctrl"], key: "c" });
	assert.deepEqual(parseCombo("Return", "linux"), { mods: [], key: "enter" });
	assert.deepEqual(parseCombo("alt + tab", "win32"), { mods: ["alt"], key: "tab" });
	assert.throws(() => parseCombo("a+b", "linux"));
	assert.throws(() => parseCombo("", "linux"));
});

test("Windows key presses hold modifiers around the main key", () => {
	assert.equal(
		windowsKeysScript(["ctrl", "shift"], "t"),
		"[KlausInput]::Key(17, $false); [KlausInput]::Key(16, $false); [KlausInput]::Key(84, $false); [KlausInput]::Key(84, $true); [KlausInput]::Key(16, $true); [KlausInput]::Key(17, $true)",
	);
	assert.match(windowsKeysScript([], "f5"), /Key\(116, \$false\)/);
	assert.match(windowsKeysScript([], "volumeup"), /Key\(175, \$false\)/);
});

test("macOS key presses use System Events", () => {
	assert.equal(macKeysScript(["cmd"], "s"), 'tell application "System Events" to keystroke "s" using {command down}');
	assert.equal(macKeysScript([], "enter"), 'tell application "System Events" to key code 36');
	assert.equal(macKeysScript(["cmd", "shift"], "left"), 'tell application "System Events" to key code 123 using {command down, shift down}');
});

test("Linux uses xdotool for keys, typing and clicks", async () => {
	const { calls, exec } = recorder();
	const kb = createInput({ platform: "linux", exec });
	await kb.pressKeys("mod+shift+t");
	await kb.typeText("Hello Klaus");
	await kb.click(100.4, 200.6, { double: true });
	await kb.click(5, 6, { button: "right" });
	assert.deepEqual(calls[0], { file: "xdotool", args: ["key", "--clearmodifiers", "ctrl+shift+t"] });
	assert.deepEqual(calls[1], { file: "xdotool", args: ["type", "--delay", "6", "--", "Hello Klaus"] });
	assert.deepEqual(calls[2], { file: "xdotool", args: ["mousemove", "100", "201", "click", "--repeat", "2", "1"] });
	assert.deepEqual(calls[3].args.slice(-1), ["3"]);
});

test("Linux falls back to wtype and explains what to install", async () => {
	const tried = [];
	const missing = async (file) => {
		tried.push(file);
		const e = new Error(`${file} is not installed`);
		e.missing = true;
		throw e;
	};
	await assert.rejects(createInput({ platform: "linux", exec: missing }).typeText("hi"), /sudo apt install xdotool/);
	assert.deepEqual(tried, ["xdotool", "wtype"]);
});

test("Windows typing sends unicode text and Enter for new lines, quoting safely", async () => {
	const { calls, exec } = recorder();
	await createInput({ platform: "win32", exec }).typeText("It's done\nNext line");
	const script = calls[0].args.at(-1);
	assert.equal(calls[0].file, "powershell.exe");
	assert.match(script, /\[KlausInput\]::Text\('It''s done'\); \[KlausInput\]::Key\(13, \$false\); \[KlausInput\]::Key\(13, \$true\); \[KlausInput\]::Text\('Next line'\)/);
	assert.match(script, /SendInput/);
});

test("macOS typing escapes quotes and presses Return between lines", async () => {
	const { calls, exec } = recorder();
	await createInput({ platform: "darwin", exec }).typeText('Say "hi"\nbye');
	assert.equal(calls[0].file, "osascript");
	assert.equal(calls[0].args[1], 'tell application "System Events"\nkeystroke "Say \\"hi\\""\nkey code 36\nkeystroke "bye"\nend tell');
});

test("focus_app on each system", async () => {
	for (const platform of ["win32", "darwin", "linux"]) {
		const { calls, exec } = recorder();
		await createInput({ platform, exec }).focusApp("Notepad");
		const joined = `${calls[0].file} ${calls[0].args.join(" ")}`;
		if (platform === "win32") assert.match(joined, /AppActivate/);
		if (platform === "darwin") assert.match(joined, /tell application "Notepad" to activate/);
		if (platform === "linux") assert.match(joined, /xdotool search --onlyvisible --name Notepad windowactivate/);
	}
});

test("parsePoint reads the shapes vision models answer in", () => {
	assert.deepEqual(parsePoint('{"x": 640, "y": 360}', 1280, 720), { x: 640, y: 360 });
	assert.deepEqual(parsePoint('Sure! ```json\n{"bbox_2d": [100, 200, 140, 220], "label": "Send"}\n```', 1280, 720), { x: 120, y: 210 });
	assert.deepEqual(parsePoint("The button is at (300, 400).", 1280, 720), { x: 300, y: 400 });
	assert.deepEqual(parsePoint('{"x": 0.5, "y": 0.25}', 1280, 720), { x: 640, y: 180 });
	assert.deepEqual(parsePoint('{"x": 500, "y": 900}', 1280, 720), { x: 640, y: 648 });
	assert.equal(parsePoint('{"x": null, "y": null}', 1280, 720), null);
	assert.equal(parsePoint("I can't see it", 1280, 720), null);
	assert.equal(parsePoint('{"x": 5000, "y": 5000}', 1280, 720), null);
});

test("scroll uses the mouse wheel on Windows and Linux and arrow keys on macOS", async () => {
	const win = recorder();
	await createInput({ platform: "win32", exec: win.exec }).scroll("down", 3);
	assert.match(win.calls[0].args.at(-1), /mouse_event\(2048, 0, 0, -360/);
	const lin = recorder();
	await createInput({ platform: "linux", exec: lin.exec }).scroll("up", 4);
	assert.deepEqual(lin.calls[0].args, ["click", "--repeat", "4", "--delay", "30", "4"]);
	const mac = recorder();
	await createInput({ platform: "darwin", exec: mac.exec }).scroll("down", 2);
	assert.match(mac.calls[0].args[1], /repeat 6 times\nkey code 125/);
	await assert.rejects(createInput({ platform: "linux", exec: lin.exec }).scroll("sideways"));
});
