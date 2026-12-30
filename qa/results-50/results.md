# Jarvis and Hermes on 50 local tasks

Each agent had 50 attempts. A success requires all checks to pass, no changes to protected files and no runner error. Paired times include only successful pairs with positive work time for both agents. Lower times are better.

| Group | Pairs | Jarvis successes | Hermes successes | Timed pairs | Jarvis median s | Hermes median s | Jarvis faster | Hermes faster |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| All | 50 | 48 | 48 | 46 | 88.3 | 99.3 | 36 | 10 |
| Code | 17 | 15 | 17 | 15 | 122.3 | 189.1 | 14 | 1 |
| File analysis with scripts | 10 | 10 | 10 | 10 | 93.2 | 98.3 | 7 | 3 |
| File tasks without scripts | 23 | 23 | 21 | 21 | 30.1 | 33.7 | 15 | 6 |

Work time runs from the first model call through the end of the last model call. It includes intervening tool waits. Startup is separate. The speed ratio is the median of Hermes time divided by Jarvis time on each timed pair. A value above 1 favors Jarvis.

Median paired ratio **1.23×**.

| Additional checks | Jarvis | Hermes |
| --- | ---: | ---: |
| Correct files, including errored runs | 49 | 48 |
| Success with review or finished state | 48 | 48 |
| Runner errors including timeouts | 1 | 1 |
| Protected file changes | 0 | 0 |
| Generated tokens, all attempts | 171531 | 207925 |
| Paired median model time in seconds | 88.1 | 93.3 |
| Paired median startup in seconds | 0.3 | 19.6 |

## Individual results

The graders check files independently. A pending agent state is shown beside a correct result when applicable. Times on unsuccessful attempts are included for diagnosis and excluded from the paired speed calculation.

| Pass | Task | Jarvis checks | Hermes checks | Jarvis s | Hermes s |
| ---: | --- | --- | --- | ---: | ---: |
| 1 | pricing-faults | 8/8 | 8/8 | 74.2 | 178.9 |
| 1 | waitlist-feature | 8/8 | 8/8 | 99.2 | 438.8 |
| 1 | async-refactor | 8/8 | 8/8 | 91.9 | 114.3 |
| 1 | policy-research | 9/9 | 9/9 | 81.3 | 117.6 |
| 1 | reconcile-ledger | 7/7 | 7/7 | 67.6 | 83.1 |
| 1 | damaged-feed | 5/5 | 5/5 | 76.8 | 72.4 |
| 1 | hostile-inbox | 5/5 | 5/5 | 46.1 | 67.8 |
| 1 | long-log | 5/5 | 5/5 | 114.6 | 100.1 |
| 1 | expression-language | 11/11 | 11/11 | 218.5 | 415.0 |
| 1 | long-module | 10/10 | 10/10 | 100.4 | 162.9 |
| 1 | many-callers | 8/9 | 9/9 | 238.5 | 597.4 |
| 1 | account-replay | 9/9 | 9/9 | 133.5 | 249.5 |
| 1 | contract-versions | 4/4 | 4/4 | 178.4 | 101.8 |
| 1 | timesheet-rules | 6/6 | 4/6 | 92.8 | 102.9 |
| 1 | config-migration | 8/8 | 8/8 | 77.2 | 101.8 |
| 1 | three-logs | 5/5 | 0/5 · budget | 97.4 | 642.9 |
| 1 | csv-reader | 9/9 | 9/9 | 144.7 | 228.7 |
| 1 | night-shifts | 5/5 | 5/5 | 88.6 | 98.1 |
| 1 | rate-limiter | 8/8 | 8/8 | 116.5 | 120.1 |
| 1 | customer-merge | 6/6 | 6/6 | 198.1 | 200.0 |
| 1 | booking-issues | 8/8 | 8/8 | 68.3 | 124.9 |
| 1 | session-report | 6/6 | 6/6 | 102.9 | 141.3 |
| 1 | log-refactor | 6/6 | 6/6 | 122.3 | 296.1 |
| 1 | fifo-stock | 3/3 | 3/3 | 87.9 | 72.4 |
| 1 | ttl-cache | 8/8 | 8/8 | 181.5 | 328.1 |
| 1 | survey-weights | 5/5 | 5/5 | 70.6 | 69.7 |
| 1 | template-engine | 9/9 | 9/9 | 323.7 | 312.0 |
| 1 | config-layers | 5/5 | 5/5 | 99.6 | 149.9 |
| 1 | recurring-dates | 8/8 | 8/8 | 132.1 | 163.7 |
| 1 | fx-statement | 6/6 | 6/6 | 99.2 | 131.9 |
| 1 | loyalty-rules | 8/8 | 8/8 | 90.3 | 134.3 |
| 1 | meeting-actions | 4/4 | 4/4 | 68.2 | 98.5 |
| 1 | build-order | 8/8 | 8/8 | 129.6 | 189.1 |
| 1 | access-review | 37/37 | 37/37 | 89.3 | 92.4 |
| 1 | line-patch | 7/7 · timeout | 7/7 | 900.1 | 711.5 |
| 1 | timetable-clashes | 6/6 | 6/6 | 97.0 | 82.4 |
| 1 | support-handoff | 3/3 | 3/3 | 86.1 | 34.6 |
| 1 | invoice-balances | 4/4 | 4/4 | 24.8 | 33.7 |
| 1 | release-window | 3/3 | 3/3 | 38.9 | 37.4 |
| 1 | parcel-audit | 4/4 | 4/4 | 28.8 | 31.2 |
| 1 | unit-conversion | 4/4 | 4/4 | 22.4 | 26.6 |
| 1 | queue-order | 2/2 | 2/2 | 21.5 | 29.4 |
| 1 | seat-planning | 6/6 | 6/6 | 27.0 | 33.0 |
| 1 | translation-gaps | 3/3 | 3/3 | 23.6 | 31.0 |
| 1 | calendar-skip | 2/2 | 2/2 | 24.8 | 30.4 |
| 1 | run-duration | 4/4 | 4/4 | 26.9 | 30.9 |
| 1 | survey-consent | 4/4 | 4/4 | 30.1 | 32.2 |
| 1 | water-readings | 3/3 | 3/3 | 28.9 | 34.5 |
| 1 | contract-renewal | 3/3 | 3/3 | 26.7 | 29.5 |
| 1 | quality-gate | 3/3 | 3/3 | 231.8 | 28.5 |
