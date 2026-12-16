# Gemini Web concurrency on Windows, December 16, 2026

**The shared tab completed five jobs. We could not measure successful throughput at 10 or 15.** Both layouts failed to reach the composer at those sizes. A subsequent single-page check found a Google manual verification redirect. That observation does not establish a service limit or what caused the redirect.

## Measurements

All requests in a batch entered a fresh stdio bridge together. One shared tab serializes navigation, submission, collection and deletion. The multi layout gives each job a tab in the same Edge process. Overlapping requests do not guarantee simultaneous server-side execution.

| Jobs | Layout | Peak Edge / Node MiB | Median / last response seconds | MCP tokens | Right number / exact format | URLs verified gone |
|---:|---|---:|---:|---:|---:|---:|
| 1 | Shared | 1245.7 / 61.1 | 34.56 / 34.56 | 112 | 1 / 1 | 1 of 1 |
| 1 | Multi | 1368.3 / 61.1 | 55.47 / 55.47 | 130 | 1 / 0 | 1 of 1 |
| 5 | Shared | 2119.7 / 65.0 | 147.77 / 206.22 | 599 | 5 / 3 | 5 of 5 |
| 5 | Multi, interrupted | 3207.4 / 66.5 | incomplete | 574 partial | 2 / 0 | 4 of 4 after recovery |
| 10 | Shared | 760.6 / 64.9 | 343.18 / 622.56 | 1100 | no answers | no URLs |
| 10 | Multi | 2063.0 / 75.5 | 66.75 / 69.62 | 1100 | no answers | no URLs |
| 15 | Shared | 792.4 / 71.4 | 498.83 / 900.27 | 1648 | no answers | no URLs |
| 15 | Multi | 2914.7 / 76.6 | 67.02 / 71.56 | 1650 | no answers | no URLs |

At five jobs, the shared run peaked about 1.06 GiB below the interrupted multi run. Two multi replies returned correct first lines with extra prose. One request failed before send, one failed deletion verification and the last hung. Four responses arrived in 13.19, 42.31, 57.73 and 120.41 seconds. No complete five-tab latency comparison is possible. At higher loads the table measures time to failure and memory during startup. The two one-job configurations each use one tab, illustrating run-to-run variation.

## Scope and limitations

- Neon Low Chat received distinct integer multiplication problems on the primary profile. Matching the first line checks arithmetic. Exact format requires only the number. This does not measure coding or proof quality.
- Each row represents one live attempt. The bridge changed during diagnosis. The one-job runs used a 30-minute ceiling. The interrupted five-tab retry added foreground scheduling settings. Later runs used a 15-minute deadline. The current code detects a Google verification redirect earlier.
- Times include browser startup, queueing and inline deletion checks. External recovery is excluded. The batch timer starts at request submission. Peak working sets were sampled about every 200 ms and can count shared pages more than once.
- Tokens count compact JSON-RPC calls and replies using o200k_base, including trace and errors. This excludes initialization, host reasoning and internal Gemini usage. The shared five-job run averaged 119.8 wire tokens per request.
- Two single-chat pilots needed recovery. An earlier five-tab attempt returned one numerically correct but verbose reply, four deadline errors and three captured URLs (2498.2 MiB Edge, 63.3 MiB Node, 1971.17 seconds, 606 wire tokens). The benchmark browser had to be stopped. All 16 captured URLs across the pilots, attempts and rows above were checked as inaccessible, including delayed deletions. Two requests in the earlier stall had no captured URL, so chat creation cannot be ruled out. No browsing of unrelated history or server-side erasure audit was performed.

## Reproduction

Use a dedicated signed-in profile and Python with psutil and tiktoken. Run a single cell first. The full grid requests 62 live replies and can trigger verification.

```powershell
python scripts/benchmark-layout.py single-1
python scripts/benchmark-layout.py multi-5 single-5
```

Omit cell names for the entire grid. The script prints its temporary audit directory. Keep those files private because they contain chat paths and job markers. Stop if manual verification is requested. Configuration and privacy details are in [the bridge guide](GEMINI_EDGE_SUBAGENT.md).
