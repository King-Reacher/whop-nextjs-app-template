const test = require("node:test");
const assert = require("node:assert/strict");
const { cleanTranscript, matchWakeWord } = require("../src/main/speech");

test("both names wake it and keep the command", () => {
	assert.deepEqual(matchWakeWord("Klaus, open Spotify."), { woke: true, command: "open Spotify." });
	assert.deepEqual(matchWakeWord("Hey Klaus what's the time"), { woke: true, command: "what's the time" });
	assert.deepEqual(matchWakeWord("Niklaus, check my system"), { woke: true, command: "check my system" });
	assert.deepEqual(matchWakeWord("Klaus."), { woke: true, command: "" });
});

test("the ways Whisper misspells the names still wake it", () => {
	for (const heard of [
		"Claus, open Chrome",
		"Clause open Chrome",
		"Claws, open Chrome",
		"Nicklaus open Chrome",
		"Nick Laus, open Chrome",
		"Nikolaus open Chrome",
		"Nicholas, open Chrome",
	]) {
		assert.deepEqual(matchWakeWord(heard), { woke: true, command: "open Chrome" }, heard);
	}
});

test("ordinary speech does not wake it", () => {
	for (const said of [
		"I was talking to my friend",
		"Close the window please",
		"Read the next clause of the contract",
		"I have class at nine",
		"The cat scratched me with its claws",
		"Pass me the glass",
		"My cousin Nicholas came over",
	]) {
		assert.equal(matchWakeWord(said).woke, false, said);
	}
});

test("custom wake words work, with their own mishearings", () => {
	assert.deepEqual(matchWakeWord("Friday, play music", "friday"), { woke: true, command: "play music" });
	assert.deepEqual(matchWakeWord("Jervis open chrome", "jarvis"), { woke: true, command: "open chrome" });
	assert.equal(matchWakeWord("jarvisness is not a word", "jarvis").woke, false);
});

test("cleanTranscript drops silence markers and Whisper hallucinations", () => {
	assert.equal(cleanTranscript(" [BLANK_AUDIO] "), "");
	assert.equal(cleanTranscript("Thank you."), "");
	assert.equal(cleanTranscript("..."), "");
	assert.equal(cleanTranscript("  open   the   browser "), "open the browser");
	assert.equal(cleanTranscript("(music) play some jazz"), "play some jazz");
});
