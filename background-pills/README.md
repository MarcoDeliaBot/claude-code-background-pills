# background-pills

A Claude Code mod: one row of pills above the message box, one pill for each piece of background
work in the session (workflows, background agents, background shell commands), shown only while
it runs.

> **Background Pills is a Claude Code mod. It works only in Claude Code: in the Code tab of the
> Claude desktop app (graphic pills) and in the terminal (text pills). It does not appear in
> regular Claude app chats. After installing, start a new session in the Code tab.**

- The pill fills as the work moves toward its end, with the percent and the time left: exact when
  a command states its wait, estimated (`~`) from earlier runs or from a workflow's pace otherwise.
- When the program prints its own percent (pytest, tqdm, ninja, curl, ffmpeg, Docker and many
  more), the pill shows that one.
- Commands Claude waits for have a pill too once they last 4 seconds, Code Mode's included
  (`/pills commands off` hides them).
- Claude's own task list is a pill while it works (`3/7`), and an agent's fills the agent's pill.
- A notification when background work fails (`/pills notify on | all | off`), and a pill for the
  context window from 80% full.
- `⚠` when work stands still. **Stop** in the detail, or `/pills stop`. Model and cost of each agent.
- Work with no known end shows a breathing dot, a passing light and the time running.
- Pointing at a pill shows its detail on the same row.
- Work that ends well turns green with a ✓ for two seconds, then goes.
- Work that fails stays red with a ✗ for thirty seconds.
- Two pills show how much of the 5-hour and weekly plan limits is used, and the time to the reset:
  while work runs, and at any time from 80% used. `/pills limits on`, `off` or `auto` changes it.
- Pills that do not fit the row are counted in `+N`.
- The row sits above the message box by default. `/pills below` moves it under the message box,
  where it is text with a small bar; `/pills right` puts small pills beside it, where there is room; `/pills above` brings it back. The choice is
  kept for new sessions.
- It speaks 24 languages: that of Claude Code or of the computer, or the one picked with
  `/pills lang it`.
- Background tasks that only wait, such as monitors and live updates, get no pill.

Install: `/plugin install background-pills --marketplace MarcoDeliaBot/claude-code-background-pills`

Pictures and details: see the [repository README](../README.md).

Turn it off: in the Code tab, **+** next to the message box → **Plugins** → turn off
`background-pills`, or
`claude plugin disable background-pills@background-pills`.
