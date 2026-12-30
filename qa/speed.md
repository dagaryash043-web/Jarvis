# Making the local model faster

Muse Glimmer 1.5 30B (28B dense, Q4_K_M) on an RX 7900 XTX through llama.cpp's Vulkan engine, measured on 25 December 2026. The model reads about 750 tokens and writes about 37 tokens per second. In 28 recorded task runs, writing took 85% of the time, reading 15% and Jarvis itself almost nothing, so the gains are in writing less and reading less.

## Used

**Limit the thinking.** Twelve small questions with answers that can be checked:

| Thinking | Right | Total |
|---|---|---|
| No limit (before) | 12 of 12 | 118 s |
| Up to 400 tokens ("Medium") | 12 of 12 | 90 s |
| Up to 150 tokens | 11 of 12 | 58 s |
| None ("Short") | 10 of 12 | 6 s |

These questions were asked without tools. With Jarvis's tools on, a model that may not think at all asked for a random tool even when the message was "Hi" (it wanted to list the open windows). With normal thinking, simple messages such as a greeting or a translation already take only 3 to 7 seconds, because the model then thinks little by itself. So Jarvis never switches thinking off while tools are on.

For ordinary chat, the thinking budget is 60% of the reply limit, up to 1,500 tokens on Automatic (about 40 seconds) or 6,000 on Long. Without a limit, the model sometimes thought until it used the entire reply. In one test it left one of five questions about a long text unanswered. It answered all five with a limit.

For local `/work` tasks with a project and tools, Automatic now reserves room for edits and checks by limiting thinking to half the reply budget or 3,072 tokens per pass, whichever is lower. The task can continue across passes. This change leaves the model context window, other task modes and tool approvals alone. See the [follow-up tests](followup.md) for measured end-to-end times.

**Keep the last chat in memory.** A follow-up question used to read the whole chat again, because the time stood in the instructions at the top and the memory was wiped after each reply. The time now stands at the end of the newest message. In a chat with about 2,600 tokens, follow-up questions read 13 to 51 tokens instead of 2,600, with the same answers as with fresh memory. The memory is dropped for any other chat, model access, review, error, deletion and after the idle time.

Five questions about a long text: 127 s before (one without an answer), 47 s with the kept chat and up to 300 tokens of thinking.

## Tried and left out

| Idea | Result |
|---|---|
| Guess copied text from the prompt (input lookup), three settings | Same text, 2.5 times slower |
| Larger portions while reading (2,048 instead of 512) | 4 to 5% faster reading, under 1% in total, needs more memory |
| Flash attention forced on | 2 to 3% slower reading |
| No thinking for simple messages | Needless tool requests, see above |
| A second look at calculated values when no command may be used | No value changed in five tasks, and the time doubled |
| The model's own "low" and "medium" reasoning strength | 12 of 12 right, only 7% faster, and on long texts it rambled more often |
