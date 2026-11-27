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

## Coding, building apps and improving itself

| Ask it to... | Example |
| --- | --- |
| Build an app | "Build me a React app that tracks my trades, then run it" |
| Work on a project | "In my mcashpoint folder, find where login is handled and add a lockout after 5 tries" |
| Fix things | "The build fails, fix it" |
| Run things | "Start the dev server and tell me if it errors" |
| Learn a routine | "Remember how to do my morning gold brief" (saved as a skill) |
| Improve itself | "Add a tool that tells me the weather" |

Klaus works like a careful engineer: it reads the project (`project_tree`, `search_code`, `view_code`), makes exact edits (`edit_file`, shown to you as a diff to approve), runs the tests or build and fixes what fails, and keeps dev servers running in the background.

**Skills:** when Klaus works out a new multi-step task, it saves the steps as a skill and reuses them next time. Skills live in its data folder as plain text you can read.

**Improving its own code:** when you run Klaus from source (`npm start`), it can change its own code. It must back itself up first (enforced in code), you approve every edit, it runs its own test suite, and it only restarts if the tests pass. If anything breaks, `rollback_self` restores the backup. An installed copy of Klaus is sealed and can only learn skills.

**Its own brain:** Klaus picks and downloads its own brain. On first start it offers **Set up Klaus's brain** (also in Settings): it checks your RAM and graphics card, installs Ollama if needed, and downloads the strongest free open-source model your laptop can run well, after asking you. Ask "upgrade your brain" any time.

| Your laptop | Brain it picks |
| --- | --- |
| 8 GB RAM | qwen3:4b |
| 16 GB RAM | qwen3:8b |
| 32 GB RAM, no graphics card | gpt-oss:20b (OpenAI's open model; fast on a normal processor) |
| 8 GB graphics card | qwen3:8b |
| 12 GB graphics card | gpt-oss:20b |
| 24 GB graphics card | qwen3:32b |
| Mac with 32 GB or more | qwen3-coder:30b (Codex-style coding agent) |
| 64 GB RAM | qwen3-coder:30b |
| 128 GB Mac or big workstation | gpt-oss:120b |

It can also download any other open model from the Ollama library or Hugging Face ("get hf.co/<user>/<model>"). The best open models are strong, but still behind the top closed models like Opus. The bigger your laptop, the closer Klaus gets.

**Open-source code on GitHub:** Klaus can search GitHub ("find a good open-source MT5 trading bot"), read a repo's README and any file without downloading it, and clone a repo to run or build on (it asks first). It checks the licence before copying code into your work.

**Optional online brain:** by default Klaus thinks with an open AI model that runs entirely on your laptop through Ollama: free, offline and private, with no company involved. If you ever want more power for big coding jobs, Settings, Brain, "Borrow an online AI" connects to Gemini, Groq or OpenRouter (all have free tiers), or a paid one. Your key is stored encrypted, and with an online brain your messages go to that company. This is optional and off by default.

## Trading with MetaTrader 5

Klaus can read your MT5 account, analyse the market, brainstorm ideas with you, and place and manage trades. **You approve every trade, change and close on screen.** Nothing reaches your broker until you click Approve, and no setting can turn that off.

![Trade approval](docs/trade.png)

| Ask it to... | Example |
| --- | --- |
| Check your account | "How's my account?", "What trades do I have open?" |
| Get prices | "What's gold at?" |
| Analyse | "Analyse gold", "Is EURUSD overbought on H4?" |
| Brainstorm | "I think gold sweeps the Asian low then rallies. Talk me through it." |
| Size a position | "How many lots for a $5 stop at 1% risk?" |
| Trade | "Buy gold with a stop under 2640 and a 1:3 target" |
| Manage trades | "Move my stop to break even", "Close half of my gold trade", "Cancel my pending order" |
| Review | "How did I do this week?" |
| Watch the market | "Every weekday at 8am, analyse gold and tell me if there's a setup" |

TradingView indicators:

| Ask it to... | Example |
| --- | --- |
| Explain an indicator | "Explain this indicator" (with its Pine code highlighted), or give it the tradingview.com/script link |
| Apply it to real prices | "Run this indicator on gold H1 and tell me the last signal" |
| Use standard indicators | "What's the MACD on EURUSD H4?", "Is SuperTrend bullish on gold?" |
| Look at a chart | "Open gold on TradingView, 15 minutes, and tell me what you see" |
| Write a new indicator | "Write me a Pine Script that marks the London session high and low" |

Klaus has a built-in indicator library that works like Pine Script's (EMA, SMA, RMA, RSI, MACD, Bollinger Bands, Stochastic, ATR, VWAP, SuperTrend, crossovers and more). It translates custom Pine indicators to JavaScript and runs them on real MT5 candles. You see and approve the code first. It runs in a sealed sandbox that can only calculate on prices, with no access to your files or system, and is stopped after 3 seconds. Pine Scripts it writes are saved in `Documents/Klaus/Pine` and copied, ready to paste into TradingView's Pine Editor.

If Klaus needs an app it doesn't have, it finds it and asks you before installing it (winget on Windows, Homebrew on Mac). Opening apps and websites also asks you first. "Allow for this task" covers all the steps of one request.

Setup (Windows):

1. Install MetaTrader 5 from your broker, log in, and click the **Algo Trading** button so it turns green.
2. Install Python 3 from python.org. On the first installer screen, tick **Add python.exe to PATH**.
3. Open a terminal and run: `pip install MetaTrader5`
4. Ask Klaus: "How's my trading account?"

Klaus connects to the MT5 terminal that is already open and logged in, so it never asks for or stores your password.

Built-in safety, enforced in code:

- Every new trade needs a stop loss, on the correct side of the entry.
- The lot size comes from your risk percent and the broker's own tick value, rounded down, never up.
- Trades above your maximum risk percent or maximum lot size are refused. Set both in Settings, under Trading.
- The approval shows the exact lots, risk in money and percent, reward, risk to reward ratio, and whether the account is demo or real.
- Prices, levels and indicators are calculated from MT5 data in code, not guessed by the AI.

Start on a demo account until you trust how it works. The AI can still misjudge a setup: treat its ideas as a second opinion, not advice. MetaTrader 5's Python connection only works on Windows.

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
| `src/main/trading.js` | Trading tools, limits and approvals |
| `src/main/analysis.js` | Market summary, levels, sessions and position sizing |
| `src/main/ta.js` | Pine Script style indicator library |
| `src/main/sandbox.js` | Sealed sandbox for running custom indicator code |
| `src/main/mt5_bridge.py` | Python bridge to MetaTrader 5 |
| `src/main/scheduler.js` | Scheduled and repeating tasks |
| `src/main/coding.js` | Code reading, searching, editing and background processes |
| `src/main/self.js` | Skills and safe self-improvement |
| `src/main/providers.js` | Talking to the brain: Ollama or an OpenAI-compatible API |
| `src/main/brain.js` | Hardware check, model choice, downloads and Ollama setup |
| `src/main/github.js` | Searching, reading and cloning GitHub repos |
| `src/main/speech.js` | Offline speech recognition (Whisper) and wake word |
| `src/main/memory.js` | Saved facts and chat history |
| `src/renderer/` | The interface: orb, chat, settings, voice capture |
