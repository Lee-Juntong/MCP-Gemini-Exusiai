# Gemini Web for local harnesses on Windows

Use the shared stdio server directly from your existing harness. No additional Codex process is required. It sends the supplied prompt to Google. Keep secrets out of prompts and review the returned text. Each call uses a fresh temporary chat. Run one task at a time across clients sharing a profile.

## Who reads and edits the files?

For a bounded change, have the harness read the relevant lines, send a self-contained prompt, inspect the proposed diff, apply it locally and run the tests. The bridge accepts text and returns text. It has no project directory argument. A folder in the prompt grants no access and enforces no restriction.

In a disposable test, Antigravity called the registered tool and fixed a one-line subtraction bug. A live Codex session used the same server over stdio and applied the exact expected line after checking the original file was unchanged. Each file passed three arithmetic checks. Gemini needed one turn per fix. Antigravity CLI in noninteractive mode required a session-only permission for `mcp(gemini_edge/gemini_run)`.

The [original WebCodex workflow](WEBCODEX_WINDOWS.en.md) supports interactive tool use. It can be useful when the relevant files are unknown and Gemini needs to choose what to inspect next. Each read whose result must inform a later edit adds a round trip. The ability to keep large tool results out of the host context may offset that cost on larger tasks. No direct WebCodex performance comparison was run.

The headless bridge disables extensions. Enabling an existing WebCodex connection would expose its configured tools and project roots. If you need per-task access, use a separate worker with only the approved subtree copied into a disposable workspace. Expose only scoped file operations, exclude secrets, links and browser profiles, limit requests and bytes, and return a diff for local review. Discard the worker after the task. This isolation mode is a design proposal.

## First sign-in

Use a current Node.js release on Windows with Microsoft Edge installed. This workflow was tested on Node 25.8.1. Run `node scripts/start-gemini-edge.mjs --headful` from the repository, sign in to Gemini, then close that dedicated window. Repeat if sign-in expires. Leave the profile closed when invoking the bridge.

## Register once per client

From the repository in PowerShell, run the appropriate command for your installed client. Skip already registered clients. Refresh the MCP tool list or open a new session after registration.

```powershell
$server = (Resolve-Path scripts/gemini-edge-mcp.mjs).Path
$node = (Get-Command node.exe).Source
agy mcp add --type stdio gemini_edge $node $server
claude mcp add --scope user --transport stdio gemini_edge -- $node $server
codex mcp add gemini_edge -- $node $server
```

For other local MCP clients, run `node scripts/gemini-edge-mcp.mjs --config` and merge only the generated entry into the client's server list. Allow 160 seconds per call if the client supports a timeout setting. The JSON is also suitable for clients using the Claude Desktop mcpServers format. This project uses installed Windows Edge. Harness portability assumes the same machine and signed-in dedicated profile.

Ask the host to call `gemini_run` once with a self-contained prompt. If the host only runs commands, pipe UTF-8 plain text to one Node process. Only the answer goes to stdout. Errors go to stderr with a nonzero exit.

```powershell
'Write a JS function that returns the median of three numbers.' | node scripts/gemini-edge-mcp.mjs --once
```

## Current-session benchmark

Two calls from one live Codex conversation used Node stdio directly because the native MCP tool list in that session predated registration. Both returned the Unicode coding function. The harness returned only the answer text. No additional Codex process ran. A control used an MCP ping and returned OK.

| Trial | Seconds | Input before call | Input after result | Growth | Tool call output tokens | Cached input on next step | Uncached input on next step |
|---|---:|---:|---:|---:|---:|---:|---:|
| 1 | 27.79 | 261431 | 261663 | 232 | 92 | 257920 | 3743 |
| 2 | 53.79 | 261795 | 262027 | 232 | 92 | 208000 | 54027 |

The last-token-usage counters measure input length at each model step. Growth includes the generated call and returned result, so do not add the 92 again. Repeated ping controls grew by 44 tokens, leaving 188 additional tokens per real call relative to ping. Local o200k_base counts were 59 prompt and 117 answer tokens in both trials. These numbers describe context growth. The cost of consuming the result depends on the entire prior context and cache reuse. The benchmark excludes setup, control prompts and the final report from its growth calculation.

## Optional standalone Codex benchmark

The registered `gemini_edge` server launches Edge on demand. Leave the dedicated Edge profile closed between uses. A regular Codex session can call `gemini_run` directly. The reduced Codex context settings below apply only to the standalone runner.

From the repository, use Python with psutil, Node 25 and the signed-in Codex desktop CLI on PATH. The runner sends the supplied task to Codex and authorizes Gemini calls for that invocation. Use self-contained tasks you are comfortable sharing with Google. The returned text is untrusted. Review it before use.

```powershell
python scripts/codex-gemini.py --task 'Write three edge cases for a UTF-16 truncation function.'
python scripts/codex-gemini.py --benchmark 1
python scripts/codex-gemini.py --benchmark 2
node --test scripts/gemini-output.test.mjs scripts/gemini-turn.test.mjs
```

Repeat `--task` up to five times for sequential tasks. The runner uses an ephemeral, read-only CLI process in a temporary directory with plugins, apps, shell and web search disabled and an explicit Gemini MCP configuration. It verifies the reported prompts after the calls. Model-directed calls may vary, so avoid confidential data. Regular Codex approval settings stay unchanged.

For initial sign-in or an expired login only, run `node scripts/start-gemini-edge.mjs --headful`, sign in to Google and close that dedicated browser. The launcher uses a Git-ignored profile under the repository. Never upload, back up with your source, or share that directory. To isolate it from the project set GEMINI_EDGE_PROFILE to a separate private directory in both environments before signing in. Keep the local debugging interface private.

To register on another computer run `codex mcp add gemini_edge -- node <absolute-path-to-gemini-edge-mcp.mjs>` and set `tool_timeout_sec = 160` under `[mcp_servers.gemini_edge]`. The default deadline is 120 seconds per task, maximum 150. The prompt limit is 20,000 UTF-16 units. The default answer cap is 2,000 and maximum is 20,000. A timeout after submission can consume Gemini usage.

## Privacy boundary

The bridge starts its own browser with no startup window and a child-specific debugging port. It creates one blank target and installs a rule to hide side navigation before loading Gemini. It checks that the page is empty, the sidebar is hidden and Temporary Chat is active before sending. It reads only the resulting turn and closes the browser on success, error or timeout. It does not list existing tabs, read chat titles, open historical chats, or archive or delete existing conversations. The English UI selectors may change.

This is UI isolation. Gemini itself can still load account metadata. For strict separation use a Google account without other chats and with appropriate access. No server-side deletion or history audit is performed.

## Optimized reruns on December 14, 2026

The same UTF-16 coding prompt was sent once or twice per child CLI run. Values below are measured. The two-task prompt asks for a second independent solution. The first pair passed the instruction on the command line, the second pair used the saved runner with stdin. User config is skipped for the lean CLI, so model defaults and context can differ from the historical run.

| Run | Input | Cached | Output | Uncached + output | Edge peak MiB | Codex peak | Bridge peak | Combined peak | Seconds |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| Original | 72139 | 43008 | 177 | 29308 | 1467.75 | 211.43 | 59.96 | 1735.71 | 77.86 |
| A one | 46451 | 34048 | 241 | 12644 | 1000.66 | 198.94 | 60.44 | 1245.65 | 57.28 |
| A two | 46699 | 34048 | 276 | 12927 | 1008.89 | 199.42 | 61.36 | 1254.83 | 76.62 |
| B one | 34581 | 22528 | 230 | 12283 | 1003.52 | 199.44 | 67.85 | 1232.19 | 88.17 |
| B two | 58228 | 34048 | 349 | 24529 | 1006.66 | 199.86 | 61.61 | 1258.51 | 75.20 |

The second task added 283 and 12,246 uncached-plus-output tokens respectively. Peak Edge rose by 8.23 and 3.14 MiB. Differences are between runs, not per-call metering. Variable generation times and cache reuse make the sample too small for a reliable latency or marginal token prediction. There was no original two-task baseline. The original browser stayed open between tasks. The managed browser shuts down between calls.

Two short preflight attempts hit the old 50-second deadline. A separate experimental fixed queue timed out twice (12,637 and 24,181 uncached-plus-output tokens). That experiment was removed. Failed runs are excluded from the comparison. Successful run totals include the complete child Codex turns and omit the parent chat and Gemini internal tokens. Working set sums can count shared pages more than once.

## Historical baseline

## December 14, 2026 benchmark

Codex CLI 0.177.4 ran read-only in an empty temporary directory with `exec --ephemeral --json`, low reasoning effort requested, and node_repl, playwright, playwright_chrome and browsermcp disabled for the run. Noninteractive testing used a process-only override for `mcp_servers.gemini_edge.tools.gemini_run.approval_mode` set to `approve`. No persistent auto-approval was configured.

One call generated a JS truncation function. The parent reviewed the response, removed a follow-up question and integrated the function. Run `node --test scripts/gemini-output.test.mjs` from the repository to check it.

| Attempt | Input including cached | Cached | Output | Elapsed seconds |
| --- | ---: | ---: | ---: | ---: |
| Interactive approval unavailable | 72,090 | 43,008 | 189 | 22.16 |
| Browser deadline exceeded | 72,076 | 43,008 | 179 | 70.38 |
| Success | 72,139 | 43,008 | 177 | 77.86 |

Counts come from turn.completed.usage for each child Codex CLI run. They include context, tool discovery, prompt and result. They exclude this parent chat and Gemini internal usage. GEMINI_EDGE_METRICS=1 separately estimates serialized MCP traffic at four bytes per token.

Windows working sets were sampled with psutil about every 0.2 seconds. The successful run had 348 samples. Edge started at 922.86 MiB with a restored Gemini tab alongside the blank tab. Peak Edge tree was 1,467.75 MiB, Node bridge 59.96 MiB and Codex tree excluding bridge 211.43 MiB. Simultaneous peak was 1,735.71 MiB. Shared pages can count multiple times. The sampling process, launcher and main desktop application were excluded.
