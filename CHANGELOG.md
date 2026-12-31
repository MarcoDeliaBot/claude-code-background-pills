# Changelog

## 0.12.0

- Claude's own task list is a pill while it works: the share done, `3/7`, and the task at hand.
- An agent that keeps a task list fills its pill with it, and its detail names the step. Nothing is
  added to what Claude or its agents are told.
- A native notification when work in the background fails. `/pills notify all` also tells of work
  that ends well after a minute or more, `/pills notify off` of none.
- A background command's pill ends within a second of the command, even while Claude is busy. It
  used to count on until Claude was free to hear of it.
- The context window has a pill once it is 80% full, and `/pills` says how full it is at any time.

## 0.11.0

- Commands Claude waits for have a pill too, once they last 4 seconds, with the real percent and
  the time left like those in the background. So do the ones Code Mode's scripts run, where few
  commands go to the background. `/pills commands off` keeps only those in the background.
- A pill is named by what the command does: `cd "C:\work" && npm test` is `npm test`.

## 0.10.0

- The real percent of a background command, read from what it prints: pytest, tqdm, Keras, cargo
  test, Playwright, ninja, make with CMake, Bazel, Docker, git, curl, wget, yt-dlp, rclone, rsync,
  ffmpeg, webpack, Next.js, Gradle, 7-Zip, and scripts that print `45%` or `Step 3/7`. The time
  left is the program's own, or comes from its pace.
- `⚠` and amber when work stands still: a command that was counting and has printed nothing for two
  minutes, one well over its usual time and silent, an agent with no news for five. A server that
  is just quiet is left alone.
- **Stop** in a pill's detail, asked twice so a slip stops nothing. `/pills stop` lists what runs
  and `/pills stop 2` stops one, wherever the pills sit.
- An agent's detail says its model and what it cost so far, a workflow's what its agents cost, and
  `/pills` what the session did: the figures Claude Code itself counts, at API prices.

## 0.9.0

- The pills speak 24 languages: Arabic, Chinese (simplified and traditional), Czech, Dutch,
  English, French, German, Greek, Hindi, Indonesian, Italian, Japanese, Korean, Polish,
  Portuguese, Romanian, Russian, Spanish, Swedish, Thai, Turkish, Ukrainian and Vietnamese. They
  follow the language Claude Code is set to, then that of the computer. `/pills lang it` picks one,
  `/pills lang auto` goes back.
- `/pills` alone lists everything it can change.
- Cyrillic, Greek, Arabic, Hindi and Thai names are no longer drawn too tight in their pill.

## 0.8.1

- To the right of the message box, in the desktop app, a limit under 80% is quieter: its bar and
  time are grey and its outline is dimmed. From 80% it is amber and from 95% red, as before.

## 0.8.0

- `/pills right` puts the pills in the free space to the right of the message box, with no grey
  panel behind them. Where there is no room they are written under the message box. Needs Claude
  Code 2.1.331 or later.

## 0.7.3

- `/pills below` showed nothing in the desktop app: the pills were sent there as pictures, which
  the app does not show under the message box. They are text with a small bar again, as in the
  terminal.

## 0.7.2

- The limits show as soon as a session starts. They used to wait for Claude's first response, even
  after `/pills limits on`. Until that response they are the last ones read, marked with a `~`.

## 0.7.1

- The weekly limit warns too: a pill's detail says when it may run out before that work ends, and
  its own detail says when it would run out before its reset. Until now only the 5-hour limit did,
  so plans without one had no warning.

## 0.7.0

New

- Plan limits: a pill each for the 5-hour and the weekly limit, with the percent used and the time
  to the reset. Shown while work runs, and at any time from 80%; orange from 80%, red from 95%.
  `/pills limits on | off | auto`.
- Work that fails stays red with a ✗ for 30 seconds, with its exit code in the detail.
- The detail of a pill says when the 5-hour limit may run out before that work ends (an estimate).

Fixed

- Privacy: the store kept commands as written, passwords and keys included. It now keeps a SHA-256
  fingerprint of the whole text, and deletes the old entries at the first start.
- A name cut in the middle of an emoji broke its pill.
- Terminal colour codes in a command broke its pill.
- `sleep 5; npm run build` and loops with a `sleep` got an exact countdown that was wrong. Only a
  command made of waits gets one now; `sleep 1m 30s` is 90 seconds, and waits side by side do not
  add up.
- A workflow whose agents name no phase stayed at 0%.
- The same workflow could show as two pills.
- Chinese, Japanese, Korean and emoji were measured too narrow, and cut.
- An agent with no start time showed hundreds of thousands of hours.

Tests now run on GitHub at every push, on Claude Code 2.1.330 and on the newest version.

## 0.6.0

- `/pills above` and `/pills below` pick where the row sits.

## 0.5.0

- English edition, product pictures, icon.
