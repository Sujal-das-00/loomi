<p align="center">
  <img alt="" width="120" src="https://raw.githubusercontent.com/Sujal-das-00/loomi/main/packages/ui/src/logo.svg">
</p>

<h1 align="center">Loomi</h1>

<p align="center">
  <b>Review AI-written code visually, and understand any codebase faster.</b><br>
  Loomi draws your JavaScript, TypeScript or Python project as a map, with the code beside it.<br>
  See what the AI changed, where it fits and how it works, without untangling a wall of text.
</p>

<p align="center">
  <a href="https://github.com/Sujal-das-00/loomi/blob/main/LICENSE"><img alt="Licence: MIT" src="https://img.shields.io/badge/licence-MIT-2dd4bf"></a>
  <img alt="Node 22.12 or newer" src="https://img.shields.io/badge/node-%E2%89%A5%2022.12-2dd4bf">
  <img alt="Runs on your machine" src="https://img.shields.io/badge/runs-on%20your%20machine-2dd4bf">
</p>

<p align="center">
  <a href="#the-problem">The problem</a> ·
  <a href="#use-cases">Use cases</a> ·
  <a href="#quick-start">Quick start</a> ·
  <a href="#guide">Guide</a> ·
  <a href="#what-it-supports">What it supports</a> ·
  <a href="#faq">FAQ</a> ·
  <a href="#contributing">Contributing</a>
</p>

```bash
npx heyloomi "/path/to/your/project"
```

<p align="center">
  <img alt="Loomi launch film: is engineering over? No. A wall of changed code turns into a map, the step the AI added lights up beside its code, and Loomi points to a database call hiding in a loop. Review the new way: npx heyloomi" src="https://raw.githubusercontent.com/Sujal-das-00/loomi/main/docs/images/demo.webp">
</p>

**Made for two moments:**

- **Your AI assistant just changed a lot of code.** Loomi shows each changed function as steps, with the new ones marked and the code beside them. You also see what it connects to and any likely problems, so you can review by understanding instead of scrolling.
- **You just joined a big codebase.** Pick one page or endpoint and follow it step by step, reading the code for each step as you go.

## The problem

AI coding assistants such as Cursor, Claude Code, Copilot and Windsurf have made writing code much faster. Reading, reviewing and understanding that code is now the bottleneck.

When an AI agent changes 8 files and writes 400 lines in seconds, developers face four problems:

1. **You lose the mental model.** Reading a raw diff line by line makes it hard to see where a request enters, how data moves between files, what changes state and what gets returned.
2. **Bugs hide in plain sight.** AI-written code can look right and still have structural problems: database or API calls inside loops (N+1), async calls whose errors nobody catches, and dead functions left behind after a refactor.
3. **Learners and new developers get stuck.** Students and junior developers can end up with working code they cannot trace, debug or confidently explain.
4. **Diagrams go stale or turn into clutter.** Hand-drawn architecture diagrams soon fall out of date, and automatic "whole repo" graphs become unreadable hairballs.

**Loomi solves this with progressive zoom.** It reads your code locally and lets you move from a page or API endpoint, down to its function calls, down to a single loop, with the exact code highlighted beside the map. No uploads, no accounts, no API keys.

## Use cases

### Review AI-generated code and pull requests

Instead of squinting at a large diff, run `npx heyloomi` and open **Review changes**:

1. **See what changed:** new warnings such as N+1 loops or dead code, the pages and endpoints affected, and every new or changed function.
2. **See how it works:** open a function. Its steps are on the left with the **new** and **changed** ones marked, and its code is on the right.
3. **See where it fits:** open an endpoint, and its map tags the functions that are new or changed.

For a pull request, check out its branch first.

### Learn a big codebase without being overwhelmed

New to a repo, or want to know how your own project works under the hood? You don't have to read all of it. Click one endpoint, such as `POST /api/v1/checkout`, to see only that path: route → controller → service → database. Click any card to read its code, and go deeper when you are ready.

### Trace complex functions, loops and async logic

When a function is dense with nested `if`/`else` branches, loops and `await` calls, open **Loops & flow**. Click any block to jump to its exact lines in the code panel.

### Debug and check the blast radius

Before you refactor a shared helper or a database query, open **Impact**. See which functions, endpoints and pages depend on it before you touch a line.

### Explore private code safely

All parsing and drawing happens on your machine, so you can inspect proprietary or client code without uploading any of it to a third-party server.

## Quick start

You need [Node.js](https://nodejs.org) 22.12 or newer.

**1. Run it in your project**

```bash
cd your-project
npx heyloomi
```

**2. Look at the map.** Your browser opens at http://localhost:26862.

**3. Review or explore.** To check what your AI assistant did, press **Review changes**. To learn the code, click a page or endpoint in the sidebar and double-click any card to go inside it.

Press `Ctrl+C` in the terminal to stop.

To keep it installed, so you can type just `loomi`:

```bash
npm install -g heyloomi
loomi "/path/to/your/project"
```

| Option | What it does |
| --- | --- |
| `-p, --port <number>` | Port for the page. Default 26862. If it is busy, Loomi tries the next ones. |
| `--no-open` | Do not open the browser. |
| `--json <outFile>` | Write the map to a JSON file and exit. |

## Guide

The pictures below come from a small shop with a React frontend and an Express backend.

### Review what the AI changed

**Review changes** compares your code with an earlier version from git: your last commit, an earlier one, or the point where you left a branch.

![A review listing two new warnings, the affected page and endpoints, and four new or changed functions](https://raw.githubusercontent.com/Sujal-das-00/loomi/main/docs/images/review.webp)

It lists:

- pages and endpoints that were added, removed, or now run through different middleware or layouts
- existing ones that run changed code
- warnings that are new or gone
- every function that is new, changed or removed

Click a function to review it. Its steps are on the left and its code is on the right:

![A new function during a review: its steps on the left with a warning on the database call in a loop, and its code on the right with the same lines marked](https://raw.githubusercontent.com/Sujal-das-00/loomi/main/docs/images/steps.webp)

- Steps are marked **new**, **changed** or **moved**. Moved also means a step that went in or out of a loop or branch, such as into an `else`. Steps that were removed are counted above the drawing, and their lines stay visible in the code.
- Click a step to see its lines, or a line to see its step. The arrows above the drawing take you through the steps to check.
- Steps are compared by what the code says, so new formatting or comments do not mark a step. Code that was only wrapped in a `try` is not marked either, just the `try`.
- **Whole file** shows every change in the file as text. Files without mapped functions, such as styles and settings, open that way.

Click a page or endpoint in the list to open its map. The functions that changed are tagged there, so you can see how the new code fits in with the old.

Tick **Viewed** when you are done with a file. The tick clears if the file changes again.

Loomi only reads your repository. It never checks out, stashes or commits. To review someone else's branch, check it out first. Changes to constants, types and settings are listed, but their effect is not traced.

### Follow a request

Pick an endpoint in the sidebar. You see its middleware, its handler, the functions they call, and the tables and outside services they reach.

![The path of POST /api/orders during a review, with new and changed functions tagged](https://raw.githubusercontent.com/Sujal-das-00/loomi/main/docs/images/request.webp)

A solid line is a call the code states directly. A dashed call line was inferred from a name, for example with injected dependencies. Treat it as likely, not certain.

### Follow a page

Pick a page to see its layouts, components, hooks, shared state and API requests. When the folder holds both the frontend and the backend, each request connects to the endpoint that answers it.

![The cart page, its components, and the endpoint it calls](https://raw.githubusercontent.com/Sujal-das-00/loomi/main/docs/images/page.webp)

### Look inside a function

Double-click a card, or press **Inspect internals**. You see the steps, branches and loops, with warnings on the lines that cause them. Steps marked with a small arrow open the function they call.

![A loop that queries the database on every pass](https://raw.githubusercontent.com/Sujal-das-00/loomi/main/docs/images/flow.webp)

The trail above the map shows how you got there. Click a step on it, or use the browser's Back button, to go back.

### Check the impact before a change

Select a function, component or table and open **Impact**. It lists everything that depends on it, up to the endpoints and pages.

![Everything that depends on the priceOf function: an endpoint, a form and the cart page](https://raw.githubusercontent.com/Sujal-das-00/loomi/main/docs/images/impact.webp)

### Open the code in VS Code

Press **Open in VS Code**, or click a line number, to open the file at that line.

- If VS Code already has the mapped folder open, the file opens in that window.
- If it only has other folders open, the mapped folder opens in a new window and the others stay as they are.
- On Linux, a window that has a parent of the mapped folder open is used too. On macOS and Windows, only the exact folder is recognised.

This needs VS Code's `code` command. If it is missing, run "Shell Command: Install 'code' command in PATH" from the command palette in VS Code.

### Handy controls

| To do this | Use |
| --- | --- |
| Search pages, components, endpoints and functions | `Ctrl+K` or `Cmd+K` |
| Hide or show the sidebar | `Ctrl+B` or `Cmd+B` |
| Read code in a large window | **Full code** |
| Resize the code panel | Drag its edge; double-click the edge to reset |
| See what a large graph left out | **show all** |
| Map another folder | Click the folder name in the top bar |
| Read the code again after editing | **Re-scan** |
| Save the current map | **Export**, as SVG or Mermaid |

## Warnings

| Rule | Meaning |
| --- | --- |
| `N_PLUS_ONE_LOOP` | A loop runs a query or network call on every pass, directly or through a function it calls. |
| `DEAD_FUNCTION` | Nothing in the scanned files uses this function. |
| `UNHANDLED_ASYNC` | A promise can fail with nothing there to catch it. |

These come from reading the code, not running it. Check before you delete or rewrite anything.

## What it supports

| Area | Supported |
| --- | --- |
| Languages | JavaScript and TypeScript (including JSX and TSX), Python |
| Backend routes | Express, Fastify, Hono, Next.js, FastAPI, Flask |
| Frontend | React, with React Router or Next.js (`app` and `pages` folders) |
| Shared state | React context |

### When Loomi will not help

- **Other languages and frameworks.** Go, Rust, Vue, Svelte and Astro are not mapped. A note says so when a folder has Vue, Svelte or Astro files. Python analysis checks `python3`, then `python`, on `PATH` and requires Python 3.9 or later (otherwise Loomi adds a notice and skips `.py` files).
- **State libraries.** Redux and Zustand stores are not shown as shared state.
- **Routes built at runtime.** If a path is only known when the app runs, it cannot be listed. A note says where that happens.
- **Measuring speed.** Loomi reads code and does not run it, so it cannot tell you how long anything takes.

## FAQ

**Does my code leave my machine?**
No. The page is served from your own computer and only accepts connections from it. Loomi has no telemetry. `npx` itself downloads the package from npm.

**Does it use AI?**
No. It reads the code with the TypeScript compiler, so the same code gives the same map.

**Do I have to install my project's dependencies first?**
No. Loomi does not need `node_modules` and does not run your project.

**Which files are skipped?**
Anything in `.gitignore`, plus `node_modules`, `dist` and hidden folders. `build`, `out` and `coverage` are skipped when they sit beside a `package.json`.

**Why port 26862?**
Development servers and coding assistants crowd ports such as 3000, 5173 and 8080. This one has no registered use, so it is unlikely to be taken. Use `--port` to choose your own.

**Something is missing or wrong on my map.**
Please [open an issue](https://github.com/Sujal-das-00/loomi/issues) with a small piece of code that shows it.

## Contributing

Issues and pull requests are welcome.

```bash
git clone https://github.com/Sujal-das-00/loomi.git
cd loomi
npm install
npm run build
npm start -- "/path/to/your/project"
```

Before you send a change, run:

```bash
npm test
npm run typecheck
```

| Folder | What is in it |
| --- | --- |
| `packages/analyzer` | Reads a folder and returns the map. The format is in `src/schema.ts`. Language front ends live in `src/js` and `src/python`. |
| `packages/cli` | The `loomi` command and the local server. |
| `packages/ui` | The page. |

To work on the page, keep `npm start` running and run `npm run dev:ui` beside it.

## Licence

[MIT](https://github.com/Sujal-das-00/loomi/blob/main/LICENSE) © Sujal Das
