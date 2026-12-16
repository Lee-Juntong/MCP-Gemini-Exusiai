# Gemini Web concurrency on Windows, December 16, 2026

## Current cleanup policy

After the rerun below, the user requested removal of post-delete verification. Current regular-chat mode confirms the guarded Delete dialog and assumes deletion will complete. It does not revisit the URL by default. Trace reports `delete-requested`. Set `GEMINI_VERIFY_DELETION=1` to enable the previous strict check. The benchmark distinguishes requested deletion from verified inaccessibility.

Substantive answers count as completed tool responses regardless of whether they match the numeric reference. Arithmetic and exact-format checks remain diagnostics and do not reject replies or trigger retries. Explicit service errors remain failures.

The newest measurements below disable verification. Earlier tables retain the stricter policy for comparison. Successful Delete confirmations are reported as requests only, without claiming that the chats are inaccessible or erased.

### Deletion-verification-off rerun, December 16, 2026

Prompts were Neon Low multiplication checks, launched together in a fresh bridge per cell. Ordinary substantive answers count as completed even when they miss the numeric reference. No retry was made within a cell. Token counts are `o200k_base` over MCP JSON requests and replies, including errors and trace. They exclude host reasoning and Gemini's internal usage. Edge memory is peak sampled process-tree RSS and may double-count shared pages. Navigation counters are from bridge audit events. `document` means top-level browser-document navigation, while `same-document` means application route changes. Delete requests are not deletion verification.

| Jobs | Layout | Replies | Median / batch seconds | Peak Edge / Node MiB | MCP wire tokens | Explicit navigations | Document / same-document | Delete requested |
|---:|---|---:|---:|---:|---:|---:|---:|---:|
| 1 | Shared | 0/1 substantive, service error | 15.39 / 15.39 | 1029.5 / 65.6 | 115 | 1 | 1 / 3 | 1 |
| 1 | Multi | 1/1 exact | 35.50 / 35.50 | 1051.5 / 65.9 | 113 | 1 | 1 / 3 | 1 |
| 5 | Shared | 4/5 substantive, one deadline | 79.66* / 920.20 | 1767.3 / 67.0 | 577 | 10 | 10 / 16 | 4/5 |
| 5 | Multi | 5/5 exact | 90.47 / 125.53 | 1512.9 / 66.0 | 565 | 5 | 5 / 15 | 5/5 |

`*` The shared median covers all five responses including the 920-second timeout. Among four replies only, the median was 71.31 seconds. A second shared one-job attempt failed at CDP connection startup before any navigation (1.67 seconds, 109 tokens, 257.6 MiB Edge). The table's shared one-job row is the first completed bridge attempt, which returned an explicit Gemini service error after a Delete request. This illustrates substantial startup and service variation.

At five jobs, multi-tab used five explicit navigations versus ten for the shared layout, and its sampled peak Edge RSS was 254.4 MiB lower. Shared-tab finished four answers sooner in aggregate but the fifth timed out. The median was 10.81 seconds lower for the four shared responses. Wire tokens differed by 12 total, or 2.4 per requested job. These are single runs. They do not establish a stable latency or memory advantage. The multi five-job response was five of five exact for a synthetic arithmetic check. Correctness is diagnostic only, and no user's coding or research task was used.

Deletion verification was disabled. The successful delete-dialog confirmations were 1/1, 1/1, 4/5 and 5/5. The remaining shared chat URL is retained in the private local benchmark log for cleanup. No separate revisit was done to verify server-side deletion. No Google verification page appeared during these measured cells.

The rerun used a development build changed during diagnosis, rather than a frozen release. The shared five-job attempt lasted about 15 minutes and had one timed-out collection. Token and navigation measurements include that failure. Treat all values as exploratory, not a throughput guarantee.

## Scheduler optimization rerun

The updated bridge admits one submission at a time per profile, including waiting for the chat URL. Generation can overlap after a URL is captured. Finished multi-layout tabs close immediately. A shared tab polls a conversation in place instead of repeatedly reloading unfinished conversations. It reuses the empty composer after verified deletion.

Deletion still requires the captured URL and unique prompt marker. After deleting, verification requires a new document and an empty signed-in composer when revisiting that URL. One delayed recheck is allowed when the conversation route remains visible. An untrackable submission blocks further submissions for that profile. A Google verification redirect aborts all calls on the connection. Reconnect only after completing verification manually.

**Five outstanding jobs is a provisional starting point. This experiment does not establish a safe request threshold.** The 15-job multi run had only two tracked chats open at peak because URL creation and generation were slow. Verification appeared at the start of the next shared batch, before submission. Cumulative traffic, session state and browser behavior remain possible contributors. This does not identify Google's detection criteria.

### Rerun measurements

All rows use the same Neon Low multiplication prompts as the earlier experiment. Time is the median time to each tool result and includes errors. It is not successful-job latency when any requests fail. Navigation counts here are explicit Page.navigate commands, including deletion checks. Automatic redirects and application route changes are separate counters in the final runner and were added after the first seven cells. They must not be inferred from the command counts.

| Jobs | Layout | Peak Edge / Node MiB | Median / batch seconds | MCP tokens | Navigations | First-line arithmetic / exact output | Captured URLs verified inaccessible |
|---:|---|---:|---:|---:|---:|---:|---|
| 1 | Shared | 1119.3 / 66.3 | 429.14 / 429.14 | 111 | 2 | 1 / 1 | 1 of 1 |
| 1 | Multi | 1097.4 / 80.4 | 16.86 / 16.86 | 126 | 2 | 0 / 0 | 1 of 1 |
| 5 | Shared | 1867.7 / 69.7 | 67.91 / 108.33 | 618 | 12 | 0 / 0 | 5 of 5 |
| 5 | Multi | 2026.3 / 73.1 | 42.75 / 83.69 | 626 | 10 plus 1 recovery | 0 / 0 | 4 of 5 inline, fifth verified in recovery |
| 10 | Shared | 1979.1 / 74.0 | 166.12 / 268.94 | 1216 | 20 | 1 / 1 | 9 of 9 |
| 10 | Multi | 1569.2 / 71.4 | 844.76 / 923.33 | 1209 | 14 | 5 / 1 | 6 of 6 |
| 15 | Shared, verification blocked | 564.8 / 65.9 | 2.34 / 2.58 | 1695 | 1 | 0 / 0 | No submissions or URLs |
| 15 | Multi | 2093.3 / 72.1 | 806.09 / 861.34 | 1747 | 31 | 4 / 2 | 15 of 15 |

| Jobs | Layout | Observed peak tabs / tracked chats | Outcome notes |
|---:|---|---:|---|
| 1 | Shared | 1 / 1 | Correct answer and verified deletion |
| 1 | Multi | 1 / 1 | Returned text failed the arithmetic check |
| 5 | Shared | 1 / 2 | All five returned text, none passed arithmetic |
| 5 | Multi | 3 / 2 | Four returned text, one deletion check needed external recovery |
| 10 | Shared | 1 / 2 | Nine returned text, one Neon selection failure before send |
| 10 | Multi | 2 / 1 | Five returned answers, one cleanup completed after the host deadline, one submission never yielded a URL, three held before opening tabs |
| 15 | Shared | 1 / 0 | One document navigation hit verification, all fifteen calls stopped |
| 15 | Multi | 3 / 2 | Four arithmetic answers and eleven explicit Gemini service errors, all captured chats verified inaccessible |

The shared one-job run took about 292 seconds to acquire its URL. Two preliminary one-job diagnostics had timed out at an internal 90-second URL ceiling, even though the benchmark permitted 15 minutes. The optimized bridge now uses the request's original deadline, including time queued. The 15-minute deadline is unchanged.

There were **42 captured URLs across the eight measured cells, all verified inaccessible**, including one separate recovery navigation. Three other submissions across diagnostics and the ten-job multi attempt never produced a captured URL. Their creation or retention cannot be ruled out. No unrelated history was inspected and no server-side erasure audit was performed.

The early cells did not preserve raw responses or classify Gemini service-error text. Their failed arithmetic checks cannot retrospectively distinguish service errors from wrong answers. Later cells detect explicit service errors, and the final runner saves replies locally for review. It does not publish them. A service error is returned only after deletion verification. An error after deletion does not itself mean cleanup failed.

### Before and after

At five jobs, shared Edge peak fell from 2119.7 to 1867.7 MiB, about 12%, and median result time fell from 147.77 to 67.91 seconds. However, arithmetic correctness fell from 5/5 to 0/5. The earlier multi run was interrupted. These results do not establish an end-to-end performance improvement.

At 10 and 15 jobs the original benchmark failed before reaching the composer. This rerun created and removed chats in three of those four cells, but it includes service errors and timeouts. The remaining shared-15 cell verified that the circuit breaker stops a whole queue after one navigation. It is a failure measurement, not throughput.

| Accepted jobs | Shared wire tokens per job | Multi wire tokens per job | Shared explicit navigations per accepted job | Multi explicit navigations per accepted job |
|---:|---:|---:|---:|---:|
| 1 | 111.0 | 126.0 | 2.00 | 2.00 |
| 5 | 123.6 | 125.2 | 2.40 | 2.00 plus recovery |
| 10 | 121.6 | 120.9 | 2.00 | 1.40 |
| 15 | 113.0, all blocked | 116.5 | 0.07, all blocked | 2.07 |

Incremental wire tokens per extra accepted job from 1 to 5, 5 to 10 and 10 to 15 are 126.8, 119.6 and 95.8 for shared, and 125.0, 116.6 and 107.6 for multi. These mix successes and failures. A lower value caused by blocked submissions is not a token-efficiency improvement.

### Reproduction and remaining work

The live grid order was shared-1, multi-1, multi-5, shared-5, shared-10, multi-10, multi-15, shared-15. Each cell ran once. Code changed between cells while diagnosing the URL ceiling, delayed deletion and service-error reporting. The measurements describe that development session, with substantial order effects. They are not a controlled comparison of a frozen release.

All 74 local bridge and Windows WebCodex tests passed, including simulated shared and multi jobs at 1, 5, 10 and 15. Simulated tests do not measure service capacity.

Manual verification is required before further live testing. The dedicated primary window has been opened for the user. Next establish that one request works, then rerun five jobs on a frozen version before attempting higher counts. The current runner defaults to deletion requests without revisiting URLs. Set `GEMINI_VERIFY_DELETION=1` to reproduce the stricter policy in the table. Do not automatically retry a submitted prompt or switch accounts.

The runner counts explicit navigations by composer, collection, verification and delayed recheck. It separately records main-document navigation events and same-document route changes when running the current version. It reports peak open tabs and peak tracked, undeleted URLs. Neither is proof that remote generations overlap. Wire tokens use o200k_base over serialized requests and replies and exclude host reasoning, initialization and Gemini internal usage. Memory sampling and other measurement limits below still apply.

To recover a captured URL after checking the private audit log, use the original account and profile. The utility navigates only pending captured URLs. It can delete only when URL and marker match.

~~~powershell
node scripts/check-layout-cleanup.mjs <private-audit.log>
node scripts/check-layout-cleanup.mjs <private-audit.log> --delete-owned
~~~

## Earlier benchmark before scheduler optimizations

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
