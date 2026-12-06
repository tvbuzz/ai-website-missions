# Two tests that failed by chance now give the same result every run

Both tests now pass every run, on a quiet machine and on a busy one, and both still fail when the fault they guard against is put back. One cause was in a test, and the fix is in the test. The other cause was in the page scorer's own code, and the fix is there. Nothing waits on a decision. Merging the branch is left for the join.

| Test | Why it failed now and then | What changed | Quiet machine | Busy machine |
|---|---|---|---|---|
| A lead is never dropped quietly | It checked that a log line held none of the person's details by looking for "ada". The line also holds a random id, and about one id in 200 spells "ada". | The test checks that the whole id is there, then looks past it for the person's details. | 400 of 400 | 400 of 400 |
| Every page of a clean site passes the head rules | The scorer waited a fixed 50 ms after a page loaded, then read the page's largest paint. On a busy machine the browser sometimes reported that paint a moment later, so a page that had painted was marked "no largest paint": 11 misses where 10 were expected. | The scorer now waits for the paint report itself, for up to 5 seconds. A page that never paints is still marked, after about 5 seconds. | 300 of 300 | 300 of 300 |

On the busy machine, eight endless loops shared four processor cores with the test runs.

The same flaw in the lead test sat in two other tests in the same file, and I fixed those too. One of them looked for "ada" in the visitor cookie, which fails by chance about once in 6,000 runs.

Each fault, put back on purpose, still fails its test: the lead's name, email or message written into the log line; a cookie number that is the same every time; a missing head rule; a missing viewport tag.

Limit: when the processor is slowed twenty times, a real paint can arrive late enough to break the time limit. That happened twice in 30 runs, and the scorer reported it as a slow paint, which is true.

Not run: the two end-to-end tests that need the host's local runtime. Installing that runtime was ruled out. They failed the same way before this change.
