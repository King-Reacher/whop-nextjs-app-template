# Klaus

A personal AI assistant for your laptop. It runs on a free AI model on your own machine, listens and talks back, and does things on your computer when you ask.

Works on Windows, macOS and Linux.

![Klaus](docs/hud.png)

## What it can do

| Ask it to... | Example |
| --- | --- |
| Answer questions | "Explain how compound interest works" |
| Search the web and read pages | "What's the latest news on the naira?" |
| Open apps, websites, files and folders | "Open Spotify", "Open youtube.com", "Open my Downloads folder" |
| Run commands | "How much disk space do I have left?", "Kill Chrome", "Pull my latest code" |
| Manage files | "Find my CV", "Read notes.txt", "Create a to-do list on my Desktop" |
| Do exact maths | "What's 7.5% of 250,000?" |
| Check the laptop | "How's my system doing?" |
| Use the clipboard | "Copy that to my clipboard" |
| Set reminders | "Remind me in 20 minutes to check the gold chart" |
| Remember you | "Remember that I trade gold in the London session" |
| Type into any app | "Open Notepad and write a letter to my landlord", "Type good morning in WhatsApp and send it" |
| Press keys and shortcuts | "Save this", "Close this tab", "Turn the volume up", "Pause the music" |
| Read your screen | "What's on my screen?", "Read me this page", "What does this error mean?" |
| Work with highlighted text | Highlight something, then: "Answer this", "Reply to this", "Summarise this", "Read this out" |
| Click things | "Click the Send button", "Click the search box" (experimental) |
| Switch apps | "Go to Chrome", "Switch to Word" |
| Scroll | "Scroll down", "Scroll to the top" |
| Download files | "Download this PDF to my Desktop" |
| Do things later or on a schedule | "Every weekday at 7am, read me the naira and gold news", "In an hour, open my trading chart", "Every 2 hours, check my disk space" |
| Install software | "Install VLC" |

Klaus always asks before it runs a command, changes a file, types, presses keys or clicks. Approve one step, or press **Allow for this task** to approve every step of that request at once. You can turn off the question for typing and clicking in settings.

![Approval prompt](docs/approval.png)

## Setup

You need two things installed first:

1. **Node.js 20 or newer**: download it from nodejs.org.
2. **Ollama**: download it from ollama.com. It runs the AI model on your laptop for free.

Then download the two AI models (one time):

```bash
ollama pull qwen3:8b       # the brain, about 5 GB
ollama pull qwen2.5vl:3b   # the eyes, for reading your screen, about 3 GB
```

You can skip the second one if you don't need screen reading or clicking.

Low on memory (8 GB of RAM or less)? Use the smaller model instead: `ollama pull qwen3:4b`, then choose it in Klaus's settings.

Then start Klaus:

```bash
cd klaus
npm install
npm start
```

The first time you talk to it, Klaus downloads its speech recognition model (about 80 MB). After that, everything works offline except web search.

## Permissions for typing, clicking and screen reading

- **Windows:** nothing to set up.
- **macOS:** the first time, allow Klaus in System Settings, Privacy and Security, under **Accessibility** (for typing and clicking) and **Screen Recording** (for reading the screen). Then restart Klaus.
- **Linux:** install xdotool with `sudo apt install xdotool`. On Wayland, also install `wtype`.

When Klaus types, presses keys or clicks, it first moves its own window out of the way, so the action lands in the app you were using. When it's done, it shows the answer as a notification and says it out loud.

## How to talk to it

| Action | How |
| --- | --- |
| Type | Use the box at the bottom and press Enter |
| Talk once | Click the mic, or press **Ctrl+Shift+Space** (Cmd+Shift+Space on Mac) |
| Hands-free | Turn on **Wake word**, then say "Klaus, open Chrome" or "Niklaus, open Chrome" |
| Compact chat window | Press **Ctrl+Shift+J** from anywhere |
| Stop it | Click the red stop button, or press Esc |

## Settings

Click the gear icon to change:

- your name and a short description of you (Klaus reads this before every reply)
- the AI model
- speech recognition quality (tiny is fastest, small is most accurate)
- the wake word
- the voice and speaking speed (it picks a British voice when your system has one)
- whether it asks before running commands (leave this on)

Settings, memories and chat history are saved here:

- Windows: `%APPDATA%\Klaus`
- macOS: `~/Library/Application Support/Klaus`
- Linux: `~/.config/Klaus`

## Make an installer

```bash
npm run dist:win     # Windows .exe installer
npm run dist:mac     # macOS .dmg (run this on a Mac)
npm run dist:linux   # Linux AppImage
```

The installer appears in `klaus/dist/`.

## Good to know

- **Models:** Klaus needs a model that can use tools. `qwen3:8b` works best. `llama3.1:8b` and `qwen3:4b` also work. Small models sometimes pick the wrong tool or give up on long tasks. Give them one clear step at a time.
- **Speed:** replies take a few seconds on a laptop without a strong graphics card.
- **Voice:** replies use your system's built-in voices. On Linux, install `speech-dispatcher` and `espeak-ng` if Klaus stays silent.
- **Microphone:** if the mic does nothing, allow microphone access for Klaus (or Electron) in your system privacy settings.

## Development

```bash
npm test   # unit and integration tests, no Ollama needed
```

| File | Purpose |
| --- | --- |
| `src/main/main.js` | Windows, hotkeys, approvals, wiring |
| `src/main/agent.js` | Talks to Ollama, runs tools in a loop |
| `src/main/tools.js` | Everything Klaus can do on the computer |
| `src/main/input.js` | Keyboard and mouse control for Windows, macOS and Linux |
| `src/main/vision.js` | Screen reading and finding things to click, with the vision model |
| `src/main/speech.js` | Offline speech recognition (Whisper) and wake word |
| `src/main/memory.js` | Saved facts and chat history |
| `src/renderer/` | The interface: orb, chat, settings, voice capture |
