# Background Pills for Claude Code

[![Buy me a coffee](https://img.shields.io/badge/%E2%98%95-Buy%20me%20a%20coffee-orange)](https://github.com/sponsors/MarcoDeliaBot?frequency=one-time)

See what Claude Code is doing in the background at a glance. **Background Pills** adds one quiet
row of pills above (or, if you prefer, below) the Claude Code message box, one pill for each piece
of background work. It
works only in Claude Code (the Code tab of the desktop app, and the terminal), not in regular
Claude app chats. Each pill fills up as
the work moves toward its end, with the percent and the time left. Beside them, two more pills
show **how much of your 5-hour and weekly limits is used** and when they start over. The row is
there only while something runs, or when a limit is at 80% or more.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/pills-dark.png">
  <img alt="A row of pills above the Claude Code message box: a workflow at 47% with about 6:12 left, a code review agent running for 1:05, npm test at 72% with about 0:16 left, sleep 90 at 33% with 1:00 left, and +2 more" src="docs/pills-light.png" width="900">
</picture>

Live, the pills move: the fill grows, the countdown ticks every second, and work with no known
end shows a breathing dot and a passing light.

![Animated preview of the pills](docs/pills-animated.svg)

## What each pill shows

| Background work | The pill shows |
|---|---|
| **Workflow** (the Workflow tool) | Fill and percent from the phases passed and the agents done in the current phase, plus an estimated time left |
| **Background shell command** | The **real percent** when the program prints one; an exact countdown when the command states its wait (`sleep 90`, `Start-Sleep -Seconds 90`, `timeout /t 90`); otherwise an estimate (`~`) from earlier runs of the same command; the first time, the time running |
| **Command Claude waits for** | The same, once it lasts 4 seconds, Code Mode's commands too |
| **Background agent** | The share of its own task list when it keeps one, otherwise a breathing dot and a passing light; the time running |
| **Claude's task list** | The share done, `3/7` and the task at hand, while Claude works |
| **Context window** | How full it is, from 80% |
| **Plan limits** (5 hours, week) | How much is used, and the time to the reset |

Background tasks that only wait, such as monitors and live updates, get no pill.

**Point at a pill to see its detail** on the same row: a workflow's phase and agents, what an
agent is doing and its tokens, where a command's length comes from.

![Pointing at a workflow pill shows: phase 2 of 4: Review · 5 of 9 agents done · running for 5:31](docs/hover-detail.png)

**When work ends well**, its pill turns green with a ✓ for two seconds, then goes.

![A finished pill: a green ✓ npm run build, done](docs/finished.png)

**When it fails**, its pill stays red with a ✗ for thirty seconds; point at it for the exit code.

Pills keep the order the work started in, so they never jump. Pills that do not fit the row are
counted in a last `+N`; point at it for their names.

## The real percent, read from the program

When a background command prints how far it is, its pill shows that figure, not a guess. It reads
the output of:

| Kind | Programs |
|---|---|
| Tests | pytest (with `-v` and with workers too), cargo test, Playwright |
| Builds | ninja, make with CMake, Bazel, Docker, webpack `--progress`, Next.js, Gradle, cargo with its bar |
| Downloads and copies | curl, wget, yt-dlp, rclone, rsync, git `--progress`, 7-Zip |
| Training and video | tqdm, Keras, ffmpeg |
| Your scripts | a line such as `45%`, `Progress: 45%`, `Step 3/7`, `Processed 12 of 340`, or the terminal's own signal (`OSC 9;4`) |

A figure such as `Coverage: 85%` is not taken for progress. When a command has several parts, the
percent is that of the part running now.

## When work stands still

A pill turns amber with a `⚠` when a command that was counting prints nothing for two minutes, when
one is well over its usual time and silent, or when an agent has no news for five. A server that is
just quiet is left alone.

## Commands Claude waits for, and Code Mode

A command Claude waits for gets a pill once it lasts 4 seconds: most end sooner, and would only
flicker. Those that Code Mode's scripts run count too. There is no Stop on them, since Claude is
waiting: press Esc. `/pills commands off` keeps only the work in the background, and
`/pills commands on` brings them back. A subagent's own commands are left to its pill.

When two commands start at the same moment and nothing tells whose output is whose, their pills
show the time and no percent.

## Notifications

A native notification comes when work in the background fails, through the channel you chose in
Claude Code. `/pills notify all` also tells of work that ends well after a minute or more,
`/pills notify off` of none.

## Stop it, and what it cost

Point at a pill and press **Stop**, twice: the first press only asks. `/pills stop` lists what runs
with its details, and `/pills stop 2` stops the second one, also where the pills have no button.

An agent's detail says its model and its cost so far, a workflow's the cost of its agents, and
`/pills` that of the session. They are Claude Code's own estimates at API prices: inside a
subscription they are not a charge.

## Your plan limits, next to the work

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/limits-dark.png">
  <img alt="Four rows of pills: work with quiet limits beside it, the 5-hour limit in orange at 84% with nothing running, the same limit in red at 96%, and a failed command in red" src="docs/limits-light.png" width="900">
</picture>

- The two pills show while work runs. From **80%** used a pill turns orange and stays, even with
  nothing running; from **95%** it turns red.
- When a limit, at the pace so far, would run out before a piece of work ends, that work's
  detail says so, and names the limit. It is an estimate.
- Some plans have no 5-hour limit: there only the weekly pill shows, with the same warning.
- When the row is full, work comes first: a limit under 80% gives up its place.
- `/pills limits on` shows them always, `/pills limits off` never, `/pills limits auto` goes back
  to the start. The choice is kept for new sessions.
- A new session has no figures of its own until Claude's first response: until then the pills
  show those last read, with a `~` in front (`~49%`), and the detail says how long ago.
- They need a Claude subscription: without one Claude Code has no limits to report, and no pill
  shows.

## Above, below or to the right of the message box

The pills sit **above** the message box by default. Type `/pills below` to move them to the line
**under** the message box, and `/pills above` to bring them back. The choice is kept for new
sessions.

In the desktop app, what a mod draws above the message box sits on a grey panel. The app draws that
panel, and a mod cannot turn it off; under the message box there is none.

`/pills right` puts them in the free space **to the right** of the message box, with no panel: small
outlined pills, one on top of the other, three at most. They show no detail there. A limit under
80% is grey there, so that it does not draw the eye; from 80% it is amber, from 95% red. With a narrow
window or a side panel open there may be no room: then they are written under the message box. It
needs Claude Code 2.1.331 or later.

Under the message box the pills are text with a small bar, in the app and in the terminal (a real
screenshot of the Code tab):

![Below the message box: Start-Sleep -Seconds 30… with a text bar, 49% and 2:33 left](docs/pills-below.png)

The same text line also appears when you collapse the band above the message box.

## In your language

The pills speak **24 languages**: Arabic, Chinese (simplified and traditional), Czech, Dutch,
English, French, German, Greek, Hindi, Indonesian, Italian, Japanese, Korean, Polish, Portuguese,
Romanian, Russian, Spanish, Swedish, Thai, Turkish, Ukrainian and Vietnamese.

They follow the `language` Claude Code is set to, then the language of your computer, and fall back
to English. `/pills lang it` picks one yourself, `/pills lang auto` goes back. The choice is kept
for new sessions. The sentences are machine translations: if one sounds wrong in your language,
[tell us](https://github.com/MarcoDeliaBot/claude-code-background-pills/issues) or fix it in
[`lang.ts`](background-pills/hooks/lang.ts).

## Install

> **Background Pills is a Claude Code mod. It works only in Claude Code: in the Code tab of the
> Claude desktop app (graphic pills) and in the terminal (text pills). It does not appear in
> regular Claude app chats. After installing, start a new session in the Code tab.**

In Claude Code, run:

```
/plugin marketplace add MarcoDeliaBot/claude-code-background-pills
/plugin install background-pills@background-pills
```

The pictures above show the Code tab of the desktop app. In the terminal the pills are text, with
bars like `▰▰▰▱▱▱`. Every change is tested on Claude Code
2.1.331 and on the newest version.

## Turn it off

- **Code tab of the desktop app:** click **+** next to the message box, choose **Plugins**, and
  turn off `background-pills`.
- **Terminal:** `claude plugin disable background-pills@background-pills`
  (use `enable` to turn it back on, `uninstall` to remove it).

The change applies to sessions started after it.

## Where the numbers come from

- **Workflow percent:** the phases already passed plus the share of agents done in the current
  phase. It never goes back, and it stops at 99% until the run ends.
- **Workflow time left (`~`):** from earlier runs of the same workflow when there are any;
  otherwise from the pace so far, once 10% is done and 15 seconds have passed.
- **Command percent:** the program's own, looked at once a second when its output has grown. The
  time left is the one it prints, or comes from its pace after 5 seconds and 3%.
- **Command countdown:** exact when the command only waits (`sleep 90 && echo done`); an estimate
  (`~`) from the same command's earlier runs when it does anything else (`sleep 5; npm test`).
- **Limits:** the figures Claude Code itself reads from its last response. The pace is that of the
  last half hour, or of the whole 5-hour window while there are fewer than 5 minutes of readings.
  For the weekly limit it is that of the week so far, once a day of it has passed; for work that is
  running now, the last half hour when that is faster.
- **Over time:** when work runs past its expected length, the countdown becomes `+0:40`.
- **`≥` in front of a time:** the work was already running when the mod first saw it.

## Privacy

Background Pills only watches the work of your own session. It stops a task when you press Stop, and
never otherwise changes what Claude does. It sends nothing anywhere: the limits come from Claude Code, with no network call and no reading of
your credentials. To give repeated commands and workflows a countdown, it keeps the last 5
run times of at most 80 commands or workflows in its own store inside your Claude Code
configuration folder. Each one is kept under a fingerprint (SHA-256), never its text, since a
command can hold a password or a key. Versions up to 0.6.0 kept the text: 0.7.0 deletes those
entries the first time it starts. It also keeps
the last limits it read (the percent, the reset time and when it read them) and what you picked
with `/pills`. To find a command's percent it reads the output file
Claude Code writes for it, on your computer, in this session's folder under the temporary one (found
with `TMPDIR`, `TEMP` and `TMP`), and keeps none of its text. To know your language it reads the `language` setting of Claude Code and the
variables `LC_ALL`, `LC_MESSAGES` and `LANG`, and nothing else of your settings.

## Develop

```
claude plugin validate background-pills
claude plugin test background-pills
```

The mod is [`background-pills/hooks/register.tsx`](background-pills/hooks/register.tsx) and six
small files beside it (text, waits, fingerprint, limits, languages, progress), with their tests. What changed in each
version is in the [changelog](CHANGELOG.md). The pictures in this README are drawn by the mod's own pill code; the
message box around them is a mock-up.

## Support

If this saved you time, you can [buy me a coffee ☕](https://github.com/sponsors/MarcoDeliaBot?frequency=one-time).

## License

[MIT](LICENSE)
