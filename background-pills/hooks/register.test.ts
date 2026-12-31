import { expect, mock, test } from 'claude-code/testing'
import type { On } from 'claude-code'

import { sha256 } from './hash'
import { NO_LIMITS, firstToRunOut, rememberedLimits, runsOutAt, takeLimits, until, weekRunsOutAt } from './limits'
import { besideRows, buildPills, clock, commandName, planStep, takePlan, endedTasks, historyKey, matchOutputs, modelName, outputFileOf, reconcile, sleepMs, textBar, textWidth, workflowProgress } from './register'
import { LANGUAGES, languageOf } from './lang'
import { duration, endOf, readProgress } from './progress'
import { cells, clip } from './text'

type Reading = { kind: string; percentUsed: number; resetsAt?: string }
type FakeAgent = { taskStatus: string } & Record<string, unknown>

/** The world beneath the mod: the status line, the running agents, a store, a clock. */
function harness(
  on: On,
  agents: FakeAgent[] = [],
  rateLimits: Reading[] = [],
  { locale = 'en_US.UTF-8', settings = {} }: { locale?: string; settings?: Record<string, unknown> } = {},
) {
  const lines: Array<string | undefined> = []
  const store = new Map<string, unknown>()
  /** What the commands printed, by the name of their file. */
  const files = new Map<string, string>()
  const stopped: string[] = []
  const notes: string[] = []
  const ends = new Map<string, (answer: unknown) => void>()
  const fileName = (path: string) => path.replace(/^.*[\\/]/, '')
  let n = 0

  on('ui.status', (_$, e) => {
    lines.push(e.text)

    return { value: undefined }
  })
  on('agent.list', () => ({ value: agents as never }))
  on('store.get', (_$, e) => ({ value: store.get(e.key) }))
  on('store.set', (_$, e) => {
    store.set(e.key, e.value)

    return { value: undefined }
  })
  on('session.start', (_$, e) => ({ cwd: e.cwd }))
  on('session.usage', () => ({ value: { startedAt: 0, context: { window: 200_000 }, rateLimits } as never }))
  on('session.measure', (_$, e) => ({ changed: e.changed }))
  on('command.register', () => ({ value: { command: 'pills' } }))
  // The computer's language, whatever it is where the tests run.
  on('env.get', (_$, e) => ({ value: e.name === 'LC_ALL' ? locale : undefined }))
  on('settings.read', () => ({ value: settings }))
  on('prompt.submit', (_$, e) => ({ text: e.text }))
  on('ui.notify', (_$, e) => {
    notes.push(e.text)

    return { value: { isSent: true, channel: 'client' } as never }
  })
  on('session.id', () => ({ value: 's1' }))
  // The commands' outputs are in /tmp/claude/p/s1/tasks.
  on('fs.list', (_$, e) => {
    const entry = (name: string, kind: 'file' | 'dir') => ({ name, kind, size: 0, mtimeMs: 0, isLink: false })
    const inside: Record<string, unknown[]> = {
      '/tmp': [entry('other', 'dir'), entry('claude', 'dir')],
      '/tmp/claude': [entry('p', 'dir')],
      '/tmp/claude/p/s1/tasks': [...files.keys()].map(name => entry(name, 'file')),
    }

    return { value: (inside[e.path] ?? []) as never }
  })
  // A command Claude waits for ends when the test says so.
  on('tool.run', { tool: ['Bash', 'PowerShell'] }, (_$, e) => {
    if (e.run_in_background !== true) return new Promise(done => ends.set(String(e.tool_use_id), done as never))

    n += 1

    return {
      result: { stdout: '', stderr: '', interrupted: false, backgroundTaskId: `b${n}`, backgroundOutputPath: `/tmp/tasks/b${n}.output` } as never,
    }
  })
  on('fs.stat', (_$, e) => {
    if (e.path === '/tmp/claude/p/s1/tasks') return { value: { kind: 'dir', size: 0, mtimeMs: 0, isLink: false } as never }

    const text = files.get(fileName(e.path))

    if (text === undefined) throw new Error('ENOENT')

    return { value: { kind: 'file', size: text.length, mtimeMs: 0, isLink: false } as never }
  })
  on('fs.read', (_$, e) => {
    const text = files.get(fileName(e.path))

    if (text === undefined) throw new Error('ENOENT')

    const from = e.offset ?? 0

    return { value: text.slice(from, from + (e.length ?? text.length)) as never }
  })
  on('tool.call', { tool: 'TaskStop' }, (_$, e) => {
    stopped.push(String(e.task_id))

    return { result: { message: 'stopped', task_id: String(e.task_id), task_type: 'local_bash' } as never }
  })

  const clk = mock.clock(on, { now: 1_000_000 })

  return { clock: clk, ends, files, last: () => lines[lines.length - 1], lines, notes, stopped, store }
}

/** What the desktop band drew: each picture's words and its SVG. */
async function pictures(ui: { findAll: (q: { type: string }) => Promise<Array<{ props: unknown }>> }) {
  const svgs = await ui.findAll({ type: 'Svg' })

  return svgs.map(x => {
    const props = x.props as { alt?: unknown; source?: unknown }

    return { alt: String(props.alt), source: String(props.source) }
  })
}

const BAND = {
  plugin: 'background-pills',
  component: 'AbovePrompt',
  requestId: 'background-pills',
  props: {
    hasSurvey: false,
    isCollapsed: false,
    isWorking: false,
    maxRows: 30,
    bodyColumns: 80,
    scroll: { offset: 0, bodyRows: 30 },
    view: {},
  },
} as const

/** Where a typed command comes from and shows. */
const RUN = {
  origin: { kind: 'composer' },
  presentation: { isFullscreen: false, columns: 100 },
} as const

function ended(id: string, status = 'completed', summary = '') {
  return {
    text: `<task-notification>\n<task-id>${id}</task-id>\n<status>${status}</status>\n<summary>${summary}</summary>\n</task-notification>`,
    origin: { kind: 'task-notification' },
    wait: false,
  } as const
}

test('a command that sleeps is a pill that fills, with the percent and an exact countdown', async ($, on) => {
  const h = harness(on)

  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await $.tool.call({ tool: 'Bash', command: 'sleep 60 && echo done', run_in_background: true })

  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })

  await h.clock.advance(1000)
  expect((await pictures(ui)).map(x => x.alt)).toEqual(['sleep 60 && echo done · 1% · 0:59'])

  await h.clock.advance(29_000)

  const [pill] = await pictures(ui)

  expect(pill?.alt).toBe('sleep 60 && echo done · 50% · 0:30')
  // The fill covers half the pill, the words on top.
  expect(pill?.source).toMatch(/<rect clip-path="url\(#k-c-b1\)" x="0" y="0" width="[\d.]+" height="26" fill="#d97757" fill-opacity="0.3"\/>/)
  expect(pill?.source).toContain('>50%</text>')
  // The band is on screen: the status line stays quiet.
  expect(h.lines.every(x => x === undefined)).toBe(true)

  // It ends well: green with a ✓ for a moment, then gone.
  await $.prompt.submit(ended('b1'))
  await h.clock.advance(500)
  expect((await pictures(ui)).map(x => x.alt)).toEqual(['sleep 60 && echo done · done'])
  expect((await pictures(ui))[0]?.source).toContain('>✓</text>')

  await h.clock.advance(3000)
  expect(await pictures(ui)).toEqual([])
  await ui.unmount()
})

test('a command that ran before counts down from its earlier time', async ($, on) => {
  const h = harness(on)

  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await $.tool.call({ tool: 'Bash', command: 'npm test', run_in_background: true })
  await h.clock.advance(30_000)
  await $.prompt.submit(ended('b1'))
  await h.clock.advance(1000)

  await $.tool.call({ tool: 'Bash', command: 'npm test', run_in_background: true })

  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })

  await h.clock.advance(10_000)
  expect((await pictures(ui)).map(x => x.alt)).toEqual(['npm test · 33% · ~0:20'])
  expect(await ui.find({ type: 'Text', text: /usually 0:30/ })).toBeDefined()
  await ui.unmount()
})

test('a workflow pill: percent, estimated end, phase and agents in its detail', async ($, on) => {
  const h = harness(on)

  on('tool.call', { tool: 'Workflow' }, () => ({
    result: {
      status: 'async_launched',
      taskId: 'w1',
      runId: 'wf_1',
      workflowName: 'deliveries',
      transcriptDir: '/t/wf_1',
    },
  }))
  on('agent.spawn', (_$, e) => ({ model: 'm', agentId: e.description === 'uno' ? 'a1' : 'a2' }))
  h.files.set('agent-a1.meta.json', JSON.stringify({ workflowPhase: 'Update', description: 'x' }))
  h.files.set('agent-a2.meta.json', JSON.stringify({ workflowPhase: 'Review', description: 'x' }))
  on('turn.complete', () => ({ text: '' }))
  on('classic.Stop', () => ({}))

  const SPAWN = {
    tool_use_id: 'toolu_wf',
    prompt: 'p',
    subagentType: 'workflow-subagent',
    provider: { plugin: 'engine', tier: 'core' },
    parentModel: 'claude-opus-5-5',
    background: true,
    fork: false,
  } as const

  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await $.tool.call({
    tool: 'Workflow',
    script:
      "export const meta = {\n  name: 'deliveries',\n  description: 'd',\n  phases: [{ title: 'Update', detail: 'a [b]' }, { title: 'Review' }, { title: 'Cross-check' }],\n}\nawait agent('x')",
  })
  await $.agent.spawn({ ...SPAWN, description: 'uno', workflow: { runId: 'wf_1', agentIndex: 1 } })
  await $.agent.spawn({ ...SPAWN, description: 'due', workflow: { runId: 'wf_1', agentIndex: 2 } })
  await h.clock.advance(20_000)
  await $.turn.complete({
    answer: 'done',
    durationMs: 10,
    isAborted: false,
    turnId: 't1',
    agentId: 'a1',
    reason: 'answer',
  })

  const desk = await $.ui.mount({ ...BAND, surface: 'desktop' })

  await h.clock.advance(2000)
  // A third done after 20 s: about 40 s more, counted from the last end.
  expect((await pictures(desk)).map(x => x.alt)).toEqual(['deliveries · 33% · ~0:38'])
  expect(
    await desk.find({ type: 'Text', text: 'phase 2 of 3: Review · 1 of 2 agents done · running for 0:22' }),
  ).toBeDefined()
  await desk.unmount()

  // The terminal has no fill: a text bar instead.
  const term = await $.ui.mount({ ...BAND, surface: 'terminal' })

  expect(await term.find({ type: 'Svg' })).toBeUndefined()
  expect(await term.find({ type: 'Text', text: '▰▰▱▱▱▱' })).toBeDefined()
  await term.unmount()

  await $.classic.Stop({ stop_hook_active: false, background_tasks: [] })
  await h.clock.advance(1000)

  const after = await $.ui.mount({ ...BAND, surface: 'desktop' })

  expect(await pictures(after)).toEqual([])
  await after.unmount()
})

test('an agent pill: a pulsing dot, its time, what it does; green when it completes', async ($, on) => {
  const agent: FakeAgent = {
    id: 'ag1',
    description: 'Find files',
    type: 'Explore',
    status: 'running',
    kind: 'local_agent',
    taskStatus: 'running',
    label: 'Find files\nReading src/app.ts',
    startTime: 1_000_000 - 65_000,
    cwd: '/',
    tokenCount: 12_400,
    tokenSamples: [1000, 4000, 9000, 12_400],
  }
  const h = harness(on, [agent])

  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })

  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })

  await h.clock.advance(1000)
  const [pill] = await pictures(ui)

  expect(pill?.alt).toBe('Find files · 1:06')
  // No known end: a dot that breathes and a light that passes.
  expect(pill?.source).toContain('<animate attributeName="opacity"')
  expect(pill?.source).toContain('<animate attributeName="x"')
  expect(await ui.find({ type: 'Text', text: 'Reading src/app.ts · 12.4k tokens' })).toBeDefined()

  agent.taskStatus = 'completed'
  await h.clock.advance(1000)
  expect((await pictures(ui)).map(x => x.alt)).toEqual(['Find files · done'])

  await h.clock.advance(3000)
  expect(await pictures(ui)).toEqual([])
  await ui.unmount()
})

test('background tasks that only wait, such as monitors, get no pill', async ($, on) => {
  const h = harness(on)

  on('classic.Stop', () => ({}))

  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await $.classic.Stop({
    stop_hook_active: false,
    background_tasks: [
      { id: 'm1', type: 'monitor', status: 'running', description: 'live updates for artifact' },
      { id: 'm2', type: 'monitor', status: 'running', description: 'live updates for artifact' },
    ],
  })

  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })

  await h.clock.advance(4000)
  expect(await pictures(ui)).toEqual([])
  expect(h.last()).toBe(undefined)
  await ui.unmount()
})

test('pills that do not fit the row are counted in +N', async ($, on) => {
  const h = harness(on)

  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })

  for (let i = 1; i <= 6; i++) {
    await $.tool.call({ tool: 'Bash', command: `sleep ${100 + i}`, run_in_background: true })
  }

  const ui = await $.ui.mount({ ...BAND, surface: 'desktop', props: { ...BAND.props, bodyColumns: 60 } })

  await h.clock.advance(1000)

  const alts = (await pictures(ui)).map(x => x.alt)
  const names = alts.filter(a => a.startsWith('sleep 10'))
  const more = alts.find(a => /^\d more$/.test(a))

  expect(more).toBeDefined()
  expect(names.length + Number(String(more).split(' ')[0])).toBe(6)
  expect(names.length).toBeLessThan(6)
  await ui.unmount()
})

test('with the band collapsed, the status line says it in a few words', async ($, on) => {
  const h = harness(on)

  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await $.tool.call({ tool: 'Bash', command: 'sleep 120', run_in_background: true })

  const ui = await $.ui.mount({ ...BAND, surface: 'desktop', props: { ...BAND.props, isCollapsed: true } })

  await h.clock.advance(6000)
  expect(h.last()).toBe('sleep 120 ▱▱▱▱▱▱ 5% 1:54')

  await $.prompt.submit(ended('b1'))
  await h.clock.advance(1000)
  expect(h.last()).toBe('✓ sleep 120 done')

  await h.clock.advance(2500)
  expect(h.last()).toBe(undefined)
  await ui.unmount()
})

test('/pills below moves the row under the message box, /pills above brings it back', async ($, on) => {
  const h = harness(on)

  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await $.tool.call({ tool: 'Bash', command: 'sleep 60 && echo done', run_in_background: true })

  const band = await $.ui.mount({ ...BAND, surface: 'desktop' })

  await h.clock.advance(1000)
  // Above by default.
  expect((await pictures(band)).map(x => x.alt)).toEqual(['sleep 60 && echo done · 1% · 0:59'])

  const moved = await $.command.run({ command: 'pills', args: 'below', ...RUN })

  expect(moved.text).toBe('The background pills show below the message box. The choice is kept for new sessions.')
  expect(h.store.get('position')).toBe('below')

  await h.clock.advance(1000)
  expect(await pictures(band)).toEqual([])
  // Text, in the status line: the app shows no picture there.
  expect(h.last()).toBe('sleep 60 && echo done ▱▱▱▱▱▱ 3% 0:58')

  await $.command.run({ command: 'pills', args: 'above', ...RUN })
  await h.clock.advance(1000)
  expect((await pictures(band)).map(x => x.alt)).toEqual(['sleep 60 && echo done · 5% · 0:57'])

  const told = await $.command.run({ command: 'pills', args: '', ...RUN })

  expect(told.text).toBe(
    'The background pills show above the message box.\nWhere they show: /pills above | below | right\nPlan limits: /pills limits on | off | auto\nCommands Claude waits for: /pills commands on | off\nNotifications: /pills notify on | all | off\nStop: /pills stop\nLanguage: /pills lang auto | it | es | fr | de | …',
  )
  await h.clock.advance(1000)
  expect(h.last()).toBe(undefined)
  await band.unmount()
})

test('the place picked in an earlier session is kept', async ($, on) => {
  const h = harness(on)

  h.store.set('position', 'below')
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await $.tool.call({ tool: 'Bash', command: 'sleep 60', run_in_background: true })

  await h.clock.advance(5000)
  expect(h.last()).toBe('sleep 60 ▰▱▱▱▱▱ 8% 0:55')
})

test('lengths read from commands, ends from notifications, clocks, text bars', () => {
  expect(sleepMs('Start-Sleep -Seconds 600; "prova"')).toBe(600_000)
  expect(sleepMs('Start-Sleep 5')).toBe(5000)
  expect(sleepMs('Start-Sleep -s 3')).toBe(3000)
  expect(sleepMs('Start-Sleep -Milliseconds 1500')).toBe(1500)
  expect(sleepMs('sleep 2m && ls')).toBe(120_000)
  expect(sleepMs('timeout /t 30')).toBe(30_000)
  expect(sleepMs('npm test')).toBe(undefined)

  expect(
    endedTasks(
      '<task-notification><task-id>a</task-id><status>completed</status></task-notification>' +
        '<task-notification><task-id>b</task-id><status>failed</status></task-notification>',
    ),
  ).toEqual([
    { id: 'a', status: 'completed' },
    { id: 'b', status: 'failed' },
  ])

  expect(clock(3_725_000)).toBe('1:02:05')
  expect(clock(59_001, Math.ceil)).toBe('1:00')
  expect(clock(4_999)).toBe('0:04')
  expect(textBar(0.5)).toBe('▰▰▰▱▱▱')
  expect(textBar(0)).toBe('▱▱▱▱▱▱')
})

// ---------------------------------------------------------------- 0.7.0

const MIN = 60_000
const HOUR = 60 * MIN
/** A time that far from the harness's clock at its start, as Claude Code writes it. */
const at = (ms: number) => new Date(1_000_000 + ms).toISOString()
const START = { cwd: '/', surface: 'desktop', isInteractive: true } as const
const background = (command: string) => ({ tool: 'Bash', command, run_in_background: true }) as const
const measured = (rateLimits: Reading[]) =>
  ({ context: { window: 200_000 }, rateLimits, changed: ['rateLimits'] }) as never

test('1. the store keeps a fingerprint of a command, never its words, and drops the old entries', async ($, on) => {
  const h = harness(on)
  const secret = 'API_KEY=sk-secret-123 npm run deploy'

  h.store.set('durations', { [`cmd:${secret}`]: [5000], 'wf:deliveries': [9000] })
  await $.session.start(START)
  expect(h.store.get('durations')).toEqual({})

  await $.tool.call(background(secret))
  await h.clock.advance(30_000)
  await $.prompt.submit(ended('b1'))

  const kept = h.store.get('durations') as Record<string, number[]>

  expect(JSON.stringify(kept)).not.toContain('secret')
  expect(Object.keys(kept).length).toBe(1)
  expect(Object.keys(kept)[0]).toMatch(/^cmd#[0-9a-f]{64}$/)
  expect(Object.values(kept)[0]).toEqual([30_000])
  // The whole text counts, not its first 200 characters.
  expect(historyKey('cmd', `${'x'.repeat(300)} one`)).not.toBe(historyKey('cmd', `${'x'.repeat(300)} two`))
})

test('2 and 3. a name with emoji or terminal codes still makes a picture', async ($, on) => {
  const h = harness(on)

  await $.session.start(START)
  await $.tool.call(background(`${'a'.repeat(22)}\u{1f600}bbbbb`))
  await $.tool.call(background('echo \u001b[31mred\u001b[0m\u0007 && make'))

  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })

  await h.clock.advance(1000)

  const drawn = await pictures(ui)

  expect(drawn.map(x => x.alt)).toEqual([`${'a'.repeat(22)}… · 0:01`, 'echo red && make · 0:01'])
  for (const x of drawn) {
    expect(() => encodeURIComponent(x.source)).not.toThrow()
    expect(x.source).not.toMatch(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/)
  }
  await ui.unmount()
})

test('4. a command that waits and then works has no stated length: its earlier runs count', async ($, on) => {
  const h = harness(on)

  await $.session.start(START)
  await $.tool.call(background('sleep 5; npm run build'))

  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })

  await h.clock.advance(40_000)
  expect((await pictures(ui)).map(x => x.alt)).toEqual(['sleep 5; npm run build · 0:40'])

  await $.prompt.submit(ended('b1'))
  await h.clock.advance(3000)
  await $.tool.call(background('sleep 5; npm run build'))
  await h.clock.advance(10_000)
  expect((await pictures(ui)).map(x => x.alt)).toEqual(['sleep 5; npm run build · 25% · ~0:30'])
  await ui.unmount()
})

test('5. agents that name no phase still move the workflow', () => {
  const run = (phase?: string) => ({
    runId: 'r',
    name: 'n',
    phases: ['A', 'B'],
    startedAt: 0,
    isExactStart: true,
    agents: {
      a: { isDone: true, ...(phase === undefined ? {} : { phase }) },
      b: { isDone: true, ...(phase === undefined ? {} : { phase }) },
    },
  })

  expect(workflowProgress(run('')).fraction).toBe(0.5)
  expect(workflowProgress(run()).fraction).toBe(0.5)
  expect(workflowProgress(run('Not listed')).fraction).toBe(0.5)
  expect(workflowProgress(run('B')).fraction).toBe(0.99)
})

test('6. a workflow known from its agents and from the session list is one', () => {
  const spawned = {
    runId: 'wf_1',
    name: 'workflow',
    phases: [],
    startedAt: 1000,
    isExactStart: true,
    agents: { a1: { isDone: false } },
  }
  const listed = [{ id: 't1', type: 'workflow', description: 'd', name: 'deploy' }]
  const once = reconcile({ workflows: [spawned], shells: [], others: [] }, listed, 2000)

  expect(once.workflows.length).toBe(1)
  expect(once.workflows[0]).toMatchObject({ runId: 'wf_1', taskId: 't1', name: 'deploy', startedAt: 1000 })
  expect(reconcile(once, listed, 3000).workflows.length).toBe(1)

  // The list came first, the agents after.
  const first = reconcile({ workflows: [], shells: [], others: [] }, listed, 500)
  const both = reconcile({ ...first, workflows: [...first.workflows, spawned] }, listed, 2000)

  expect(both.workflows.length).toBe(1)
  expect(both.workflows[0]).toMatchObject({ runId: 'wf_1', taskId: 't1', startedAt: 500, isExactStart: false })
})

test('7. Chinese, Japanese and emoji count double', () => {
  expect(cells('abc')).toBe(3)
  expect(cells('背景作業')).toBe(8)
  expect(cells('한국어')).toBe(6)
  expect(cells('\u{1f600}')).toBe(2)
  expect(cells('\u{1f468}\u200d\u{1f469}\u200d\u{1f467}')).toBe(2)
  expect(textWidth('背景作業を実行中')).toBeGreaterThan(8 * 12.5)
  expect(cells(clip('背景作業を実行中です全部で十五', 24))).toBeLessThan(25)
})

test('8. an agent with no start time counts from when it was first seen', async ($, on) => {
  const h = harness(on, [
    { id: 'ag1', description: 'Find files', type: 'Explore', kind: 'local_agent', taskStatus: 'running', startTime: 0 },
  ])

  await $.session.start(START)

  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })

  await h.clock.advance(5000)
  expect((await pictures(ui)).map(x => x.alt)).toEqual(['Find files · ≥ 0:05'])
  await ui.unmount()
})

test('A. the limits show while work runs, and at any time from 80%', async ($, on) => {
  const h = harness(on, [], [
    { kind: 'five_hour', percentUsed: 42.5, resetsAt: at(2 * HOUR + 10 * MIN) },
    { kind: 'seven_day', percentUsed: 18, resetsAt: at(76 * HOUR) },
  ])

  await $.session.start(START)

  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })
  const alts = async () => (await pictures(ui)).map(x => x.alt)

  await h.clock.advance(1000)
  expect(await alts()).toEqual([])

  await $.tool.call(background('make'))
  await h.clock.advance(1000)
  expect(await alts()).toEqual(['make · 0:01', '5h limit · 42% · 2h 10m', 'week limit · 18% · 3d 4h'])

  await $.prompt.submit(ended('b1'))
  await h.clock.advance(3000)
  expect(await alts()).toEqual([])

  // From 80% the pill stays, orange, with nothing running; from 95% it is red.
  await $.session.measure(
    measured([
      { kind: 'five_hour', percentUsed: 81, resetsAt: at(2 * HOUR) },
      { kind: 'seven_day', percentUsed: 20, resetsAt: at(76 * HOUR) },
    ]),
  )
  await h.clock.advance(1000)
  expect(await alts()).toEqual(['5h limit · 81% · 2h 0m'])
  expect((await pictures(ui))[0]?.source).toContain('fill="#e08a00"')
  // It is on screen: the status line does not say it again, however long it stays.
  await h.clock.advance(5 * MIN)
  expect(await alts()).toEqual(['5h limit · 81% · 1h 55m'])
  expect(h.last()).toBe(undefined)

  await $.session.measure(measured([{ kind: 'five_hour', percentUsed: 96, resetsAt: at(6 * MIN) }]))
  await h.clock.advance(1000)
  expect((await pictures(ui))[0]?.source).toContain('fill="#d13c32"')

  // Past its reset the figure is old: it goes.
  await h.clock.advance(MIN)
  expect(await alts()).toEqual([])
  await ui.unmount()
})

test('A. no reading, no limit pill; /pills limits on, off, auto is kept', async ($, on) => {
  const readings: Reading[] = []
  const h = harness(on, [], readings)

  await $.session.start(START)

  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })
  const alts = async () => (await pictures(ui)).map(x => x.alt)

  await $.command.run({ command: 'pills', args: 'limits on', ...RUN })
  await h.clock.advance(1000)
  expect(h.store.get('limits')).toBe('on')
  expect(await alts()).toEqual([])

  await $.session.measure(measured([{ kind: 'five_hour', percentUsed: 7 }]))
  await h.clock.advance(1000)
  expect(await alts()).toEqual(['5h limit · 7%'])

  await $.command.run({ command: 'pills', args: 'limits off', ...RUN })
  await $.session.measure(measured([{ kind: 'five_hour', percentUsed: 99 }]))
  await h.clock.advance(1000)
  expect(await alts()).toEqual([])

  await $.command.run({ command: 'pills', args: 'limits auto', ...RUN })
  await h.clock.advance(1000)
  expect(await alts()).toEqual(['5h limit · 99%'])

  const told = await $.command.run({ command: 'pills', args: 'limits', ...RUN })

  expect(told.text).toBe(
    'The 5-hour and weekly limits show while work runs, and at any time from 80% used.\n/pills limits on | off | auto',
  )
  await ui.unmount()
})

test('A. on the terminal a limit is a text bar, and work comes before a quiet limit', async ($, on) => {
  const h = harness(on, [], [{ kind: 'five_hour', percentUsed: 50, resetsAt: at(HOUR) }])

  await $.session.start({ ...START, surface: 'terminal' })
  await $.tool.call(background('make'))

  const wide = await $.ui.mount({ ...BAND, surface: 'terminal' })

  await h.clock.advance(1000)
  expect(await wide.find({ type: 'Text', text: '5h limit' })).toBeDefined()
  expect(await wide.find({ type: 'Text', text: '▰▰▰▱▱▱' })).toBeDefined()
  await wide.unmount()

  const narrow = await $.ui.mount({ ...BAND, surface: 'terminal', props: { ...BAND.props, bodyColumns: 30 } })

  await h.clock.advance(1000)
  expect(await narrow.find({ type: 'Text', text: 'make' })).toBeDefined()
  expect(await narrow.find({ type: 'Text', text: '5h limit' })).toBeUndefined()
  await narrow.unmount()
})

test('B. work that fails stays red with a ✗ for 30 seconds, and stopped work just goes', async ($, on) => {
  const h = harness(on)

  on('classic.Stop', () => ({}))
  await $.session.start(START)
  await $.tool.call(background('npm test'))
  await $.tool.call(background('npm run dev'))

  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })

  await h.clock.advance(1000)
  // The turn ends first: the session's list has dropped the failed one already.
  await $.classic.Stop({
    stop_hook_active: false,
    background_tasks: [{ id: 'b2', type: 'shell', status: 'running', description: 'dev', command: 'npm run dev' }],
  })
  await $.prompt.submit(ended('b1', 'failed', 'Background command "npm test" failed with exit code 3'))
  await $.prompt.submit(ended('b2', 'killed'))
  await h.clock.advance(25_000)

  const [pill, ...others] = await pictures(ui)

  expect(others).toEqual([])
  expect(pill?.alt).toBe('npm test · failed')
  expect(pill?.source).toContain('>✗</text>')
  expect(await ui.find({ type: 'Text', text: 'failed · exit code 3' })).toBeDefined()
  // A failed run says nothing about how long the command takes.
  expect(h.store.get('durations')).toBe(undefined)

  await h.clock.advance(6000)
  expect(await pictures(ui)).toEqual([])
  await ui.unmount()
})

test('C. work that would end after the 5-hour limit says so, as an estimate', async ($, on) => {
  const h = harness(on, [], [{ kind: 'five_hour', percentUsed: 80, resetsAt: at(3 * HOUR) }])

  await $.session.start(START)
  await $.tool.call(background('sleep 2h'))
  await $.tool.call(background('sleep 5m'))

  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })

  await h.clock.advance(1000)
  // 80% in 2 hours: the last 20% goes in half an hour.
  expect(await ui.find({ type: 'Text', text: /^sleep 2h .* the 5-hour limit may run out first, in ~30m \(estimate\)$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^sleep 5m .* may run out first/ })).toBeUndefined()
  await ui.unmount()
})

test('C. the pace is the last half hour, once there is enough of it', () => {
  const reset = at(4 * HOUR)
  const now = 1_000_000
  const one = takeLimits(NO_LIMITS, [{ kind: 'five_hour', percentUsed: 40, resetsAt: reset }], now)

  // One reading: the pace of the whole window, 40% in an hour.
  expect(runsOutAt(one, now)).toBe(now + 1.5 * HOUR)

  const two = takeLimits(one, [{ kind: 'five_hour', percentUsed: 60, resetsAt: reset }], now + 10 * MIN)

  expect(runsOutAt(two, now + 10 * MIN)).toBe(now + 30 * MIN)

  // A new window starts the count again.
  const fresh = takeLimits(two, [{ kind: 'five_hour', percentUsed: 1, resetsAt: at(9 * HOUR) }], now + 11 * MIN)

  expect(fresh.samples.length).toBe(1)
  expect(runsOutAt(fresh, now + 11 * MIN)).toBe(undefined)
  expect(until(59 * MIN)).toBe('59m')
  expect(until(3 * 24 * HOUR + 4 * HOUR)).toBe('3d 4h')
})

test('waits: only a command made of waits states its length', () => {
  expect(sleepMs('sleep 1m 30s')).toBe(90_000)
  expect(sleepMs('sleep 10 & sleep 10 & wait')).toBe(10_000)
  expect(sleepMs('sleep 10 & sleep 20 & wait; sleep 5')).toBe(25_000)
  expect(sleepMs('timeout /t 90 /nobreak > nul')).toBe(90_000)
  expect(sleepMs('sleep 60 > /dev/null 2>&1; echo "ok (1)"')).toBe(60_000)
  expect(sleepMs('sleep 5; npm run build')).toBe(undefined)
  expect(sleepMs('for i in $(seq 10); do sleep 30; done')).toBe(undefined)
  expect(sleepMs('while true; do sleep 5; done')).toBe(undefined)
  expect(sleepMs('sleep $N')).toBe(undefined)
  expect(sleepMs('echo $(npm i); sleep 5')).toBe(undefined)
})

test('the fingerprint is SHA-256', () => {
  expect(sha256('')).toBe('e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855')
  expect(sha256('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad')
})

// ---------------------------------------------------------------- 0.7.1

const DAY = 24 * HOUR

test('the weekly limit alone, as on plans with no 5-hour one: work that would end after it says so', async ($, on) => {
  // Six days in, 99% used: 1% left lasts about an hour and a half.
  const h = harness(on, [], [{ kind: 'seven_day', percentUsed: 99, resetsAt: at(DAY) }])

  await $.session.start(START)
  await $.tool.call(background('sleep 3h'))
  await $.tool.call(background('sleep 5m'))

  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })

  await h.clock.advance(1000)
  expect(await ui.find({ type: 'Text', text: /^sleep 3h .* the weekly limit may run out first, in ~1h 28m \(estimate\)$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^sleep 5m .* may run out first/ })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: /weekly limit: 99% used .* at this pace it runs out in ~1h 28m \(estimate\)$/ })).toBeDefined()
  await ui.unmount()
})

test('the weekly pace is the week so far; the last half hour counts only for work running now', () => {
  const now = 1_000_000
  const week = (percentUsed: number, left: number) => [{ kind: 'seven_day', percentUsed, resetsAt: at(left) }]

  // 49% with 2 days and 21 hours to go lasts: nothing to say.
  expect(weekRunsOutAt(takeLimits(NO_LIMITS, week(49, 69 * HOUR), now), now)).toBe(undefined)
  // Less than a day in: too little to tell.
  expect(weekRunsOutAt(takeLimits(NO_LIMITS, week(30, 6.5 * DAY), now), now)).toBe(undefined)
  // 60% in two days: the other 40% goes in a day and a third.
  expect(Math.round(weekRunsOutAt(takeLimits(NO_LIMITS, week(60, 5 * DAY), now), now) ?? 0)).toBe(Math.round(now + (4 / 3) * DAY))

  // Two points in ten minutes near the end: twenty minutes for work, more for the week.
  const one = takeLimits(NO_LIMITS, week(94, 69 * HOUR), now)
  const later = now + 10 * MIN
  const two = takeLimits(one, week(96, 69 * HOUR), later)

  expect(Math.round(weekRunsOutAt(two, later, true) ?? 0)).toBe(Math.round(later + 20 * MIN))
  expect(weekRunsOutAt(two, later) ?? 0).toBeGreaterThan(later + 3 * HOUR)

  // One step alone is no pace.
  const step = takeLimits(one, week(95, 69 * HOUR), later)

  expect(weekRunsOutAt(step, later, true)).toBe(weekRunsOutAt(step, later))

  expect(weekRunsOutAt(takeLimits(NO_LIMITS, week(100, DAY), now), now)).toBe(now)
})

test('with both limits, the warning names the one that ends first', () => {
  const now = 1_000_000
  const both = (five: number, week: number) =>
    takeLimits(
      NO_LIMITS,
      [
        { kind: 'five_hour', percentUsed: five, resetsAt: at(3 * HOUR) },
        { kind: 'seven_day', percentUsed: week, resetsAt: at(DAY) },
      ],
      now,
    )

  expect(firstToRunOut(both(80, 50), now)?.name).toBe('5-hour limit')
  expect(firstToRunOut(both(10, 99.9), now)?.name).toBe('weekly limit')
  expect(firstToRunOut(both(10, 50), now)).toBe(undefined)
})

// ---------------------------------------------------------------- 0.7.2

test('a new session shows the last limits read at once, then its own', async ($, on) => {
  const h = harness(on)
  const kept = (kind: string, percentUsed: number, resetIn: number) => ({ kind, percentUsed, resetsAt: 1_000_000 + resetIn })

  h.store.set('limits', 'on')
  // The 5-hour window has started over since: its old figure stays out.
  h.store.set('reading', { at: 1_000_000 - 10 * MIN, windows: [kept('five_hour', 70, -MIN), kept('seven_day', 49, 69 * HOUR)] })
  await $.session.start(START)

  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })
  const alts = async () => (await pictures(ui)).map(x => x.alt)

  await h.clock.advance(1000)
  expect(await alts()).toEqual(['week limit · ~49% · 2d 21h'])
  expect(await ui.find({ type: 'Text', text: /weekly limit: ~49% used .* last read 11m ago$/ })).toBeDefined()

  await $.session.measure(measured([{ kind: 'seven_day', percentUsed: 51, resetsAt: at(69 * HOUR) }]))
  await h.clock.advance(1000)
  expect(await alts()).toEqual(['week limit · 51% · 2d 21h'])
  expect(h.store.get('reading')).toMatchObject({ windows: [{ kind: 'seven_day', percentUsed: 51 }] })
  await ui.unmount()
})

test('a session with no limits of its own drops the remembered ones at its first response', async ($, on) => {
  const h = harness(on)

  h.store.set('limits', 'on')
  h.store.set('reading', { at: 0, windows: [{ kind: 'seven_day', percentUsed: 49, resetsAt: 1_000_000 + DAY }] })
  await $.session.start(START)

  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })

  await h.clock.advance(1000)
  expect((await pictures(ui)).length).toBe(1)
  await $.session.measure(measured([]))
  await h.clock.advance(1000)
  expect(await pictures(ui)).toEqual([])
  await ui.unmount()
})

test('a remembered reading that makes no sense is left alone', () => {
  for (const kept of [undefined, null, 'x', {}, { at: 1, windows: 'x' }, { at: 1, windows: [null, { kind: 'spend' }] }, { at: 99, windows: [] }]) {
    expect(rememberedLimits(kept, 50)).toBe(undefined)
  }
})

// ---------------------------------------------------------------- 0.7.3

test('below, a limit shows as text with nothing running, and stays', async ($, on) => {
  const h = harness(on, [], [{ kind: 'seven_day', percentUsed: 50, resetsAt: at(68 * HOUR) }])

  h.store.set('position', 'below')
  h.store.set('limits', 'on')
  await $.session.start(START)

  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })

  await h.clock.advance(1000)
  expect(await pictures(ui)).toEqual([])
  expect(h.last()).toBe('week limit ▰▰▰▱▱▱ 50% 2d 20h')
  await h.clock.advance(5 * MIN)
  expect(h.last()).toBe('week limit ▰▰▰▱▱▱ 50% 2d 19h')

  await $.command.run({ command: 'pills', args: 'above', ...RUN })
  await h.clock.advance(3000)
  expect(h.last()).toBe(undefined)
  expect((await pictures(ui)).length).toBe(1)
  await ui.unmount()
})

// ---------------------------------------------------------------- 0.8.0

const BESIDE = {
  plugin: 'background-pills',
  component: 'BesidePrompt',
  requestId: 'background-pills',
  props: { maxColumns: 40, floatRows: 10, floatColumns: 100, isWorking: false, view: {} },
} as const

const pill = (name: string, more: Record<string, unknown> = {}) =>
  ({ key: name, kind: 'command', start: 0, name, time: '1:00', isCountdown: true, detail: '', fraction: 0.5, percent: '50%', ...more }) as never
const quiet = (name: string) => pill(name, { kind: 'limit', tone: 'calm', time: '2d 20h' })

test('/pills right draws the pills beside the message box, and nothing above or below', async ($, on) => {
  const h = harness(on, [], [{ kind: 'seven_day', percentUsed: 50, resetsAt: at(68 * HOUR) }])

  h.store.set('limits', 'on')
  await $.session.start(START)

  const band = await $.ui.mount({ ...BAND, surface: 'desktop' })
  const beside = await $.ui.mount({ ...BESIDE, surface: 'desktop' })

  await h.clock.advance(1000)
  expect(await beside.find({ type: 'Text', text: 'week limit' })).toBeUndefined()

  const told = await $.command.run({ command: 'pills', args: 'right', ...RUN })

  expect(told.text).toBe('The background pills show to the right of the message box. The choice is kept for new sessions.')
  expect(h.store.get('position')).toBe('right')
  await h.clock.advance(5000)
  expect(await pictures(band)).toEqual([])
  expect(await beside.find({ type: 'Text', text: 'week limit' })).toBeDefined()
  expect(await beside.find({ type: 'Text', text: '▰▰▰▱▱▱' })).toBeDefined()
  expect(await beside.find({ type: 'Text', text: '50%' })).toBeDefined()
  expect(h.last()).toBe(undefined)
  await band.unmount()
  await beside.unmount()
})

test('with no room at the right, the status line says it', async ($, on) => {
  const h = harness(on, [], [{ kind: 'seven_day', percentUsed: 50, resetsAt: at(68 * HOUR) }])

  h.store.set('limits', 'on')
  h.store.set('position', 'right')
  await $.session.start(START)

  const beside = await $.ui.mount({ ...BESIDE, surface: 'desktop', props: { ...BESIDE.props, maxColumns: 8 } })

  await h.clock.advance(5000)
  expect(await beside.find({ type: 'Text', text: 'week limit' })).toBeUndefined()
  expect(h.last()).toBe('week limit ▰▰▰▱▱▱ 50% 2d 20h')
  await beside.unmount()
})

test('beside the box: three rows at most, work first; bars go, then the end of names', () => {
  expect(besideRows([], [quiet('week limit')], 40, '◐')?.rows.map(r => [r.mark, r.name])).toEqual([['▰▰▰▱▱▱', 'week limit']])
  expect(besideRows([], [quiet('week limit')], 28, '◐')?.rows.map(r => [r.mark, r.name])).toEqual([['', 'week limit']])
  expect(besideRows([pill('npm run build')], [], 20, '◐')?.rows.map(r => r.name)).toEqual(['npm ru…'])
  expect(besideRows([pill('a')], [], 19, '◐')).toBe(undefined)
  expect(besideRows([], [], 40, '◐')).toBe(undefined)

  const many = besideRows([pill('a'), pill('b'), pill('c'), pill('d')], [quiet('week limit')], 40, '◐')

  expect(many?.rows.map(r => r.name)).toEqual(['a', 'b'])
  expect(many?.hidden).toBe(2)
})

// ---------------------------------------------------------------- 0.8.1

test('beside the box a limit under 80% is grey', async ($, on) => {
  const h = harness(on, [], [{ kind: 'seven_day', percentUsed: 50, resetsAt: at(68 * HOUR) }])

  h.store.set('limits', 'on')
  h.store.set('position', 'right')
  await $.session.start(START)

  const beside = await $.ui.mount({ ...BESIDE, surface: 'desktop' })

  await h.clock.advance(5000)
  expect((await beside.find({ type: 'Text', text: '▰▰▰▱▱▱' }))?.props.color).toBe('subtle')
  expect((await beside.find({ type: 'Text', text: '2d 20h' }))?.props.color).toBe('subtle')
  expect((await beside.find({ type: 'Text', text: '50%' }))?.props.color).toBe(undefined)
  expect((await beside.find({ type: 'Box', key: 'l-seven_day' }))?.props.borderColor).toBe('subtle')
  expect((await beside.find({ type: 'Box', key: 'l-seven_day' }))?.props.borderDimColor).toBe(true)
  await beside.unmount()
})

test('beside the box a limit from 80% has an undimmed amber outline', async ($, on) => {
  const h = harness(on, [], [{ kind: 'seven_day', percentUsed: 84, resetsAt: at(68 * HOUR) }])

  h.store.set('limits', 'on')
  h.store.set('position', 'right')
  await $.session.start(START)

  const beside = await $.ui.mount({ ...BESIDE, surface: 'desktop' })

  await h.clock.advance(5000)
  expect((await beside.find({ type: 'Text', text: '84%' }))).toBeDefined()
  expect((await beside.find({ type: 'Box', key: 'l-seven_day' }))?.props.borderColor).toBe('warning')
  expect((await beside.find({ type: 'Box', key: 'l-seven_day' }))?.props.borderDimColor).toBe(false)
  await beside.unmount()
})

// ---------------------------------------------------------------- 0.9.0

const WEEK = [{ kind: 'seven_day', percentUsed: 50, resetsAt: at(68 * HOUR) }]

test('every language has every sentence, with the same places to fill in', () => {
  const places = (text: string) => [...text.matchAll(/\{\w+\}/g)].map(x => x[0]).sort()

  expect(Object.keys(LANGUAGES).length).toBe(24)

  for (const [code, words] of Object.entries(LANGUAGES)) {
    for (const [key, english] of Object.entries(LANGUAGES.en)) {
      const text = words[key as keyof typeof words]

      expect([code, key, typeof text === 'string' && text.trim() !== '']).toEqual([code, key, true])
      expect([code, key, ...places(text)]).toEqual([code, key, ...places(english)])
    }
  }
})

test('a language is known by its code, its locale or its name', () => {
  const said: Array<[unknown, string | undefined]> = [
    ['it', 'it'], ['it_IT.UTF-8', 'it'], ['pt-BR', 'pt'], ['de_DE@euro', 'de'], ['Italian', 'it'], ['italiano', 'it'],
    ['日本語', 'ja'], ['zh_CN.UTF-8', 'zh'], ['zh-Hant-HK', 'zh-tw'], ['zh-TW', 'zh-tw'], ['Traditional Chinese', 'zh-tw'],
    ['C.UTF-8', undefined], ['POSIX', undefined], ['auto', undefined], ['', undefined], [undefined, undefined], ['tlh', undefined],
    ['constructor', undefined],
  ]

  for (const [text, language] of said) expect([text, languageOf(text)]).toEqual([text, language])
})

test('the pills speak the language of the computer', async ($, on) => {
  const h = harness(on, [], WEEK, { locale: 'it_IT.UTF-8' })

  h.store.set('limits', 'on')
  await $.session.start(START)

  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })

  await h.clock.advance(1000)
  expect((await pictures(ui)).map(x => x.alt)).toEqual(['limite sett. · 50% · 2g 20h'])
  expect(await ui.find({ type: 'Text', text: /^limite settimanale: usato 50% · si azzera tra 2g 20h/ })).toBeDefined()
  await ui.unmount()
})

test('the language Claude Code is set to comes before that of the computer', async ($, on) => {
  const h = harness(on, [], WEEK, { locale: 'it_IT.UTF-8', settings: { language: 'French' } })

  h.store.set('limits', 'on')
  h.store.set('position', 'below')
  await $.session.start(START)
  await h.clock.advance(1000)
  expect(h.last()).toBe('limite hebdo ▰▰▰▱▱▱ 50% 2j 20h')
})

test('/pills lang picks a language at once, and keeps it', async ($, on) => {
  const h = harness(on, [], WEEK)

  h.store.set('limits', 'on')
  h.store.set('position', 'below')
  await $.session.start(START)
  await h.clock.advance(1000)
  expect(h.last()).toBe('week limit ▰▰▰▱▱▱ 50% 2d 20h')

  const told = await $.command.run({ command: 'pills', args: 'lang it', ...RUN })

  expect(told.text).toBe('Ora le pillole parlano italiano. La scelta resta per le nuove sessioni.')
  expect(h.store.get('language')).toBe('it')
  await h.clock.advance(1000)
  expect(h.last()).toBe('limite sett. ▰▰▰▱▱▱ 50% 2g 20h')

  const no = await $.command.run({ command: 'pills', args: 'lang klingon', ...RUN })

  expect(no.text).toContain('Questa lingua non c’è ancora. Ci sono: en, it, es')
  expect(h.store.get('language')).toBe('it')

  const auto = await $.command.run({ command: 'pills', args: 'lang auto', ...RUN })

  expect(auto.text).toContain('The pills now speak English.')
  expect(h.store.get('language')).toBe('auto')
})

// ---------------------------------------------------------------- 0.10.0

test('the percent each program prints, as it prints it', () => {
  const ESC = String.fromCharCode(27)
  const said: Array<[string, number, number?]> = [
    ['\rTrain:  39%|███▉      | 470/1200 [00:01<00:12, 463.60it/s]', 39, 12_000],
    ['collected 270 items\n\npt/test_a.py ........ [ 21%]\n....... [ 33%]\npt/test_b.py ....', 33],
    ['pt/test_c.py::test_x[86] PASSED                                [ 98%]', 98],
    ['[gw0] [ 45%] PASSED t.py::x', 45],
    ['[ 12%] Building C object CMakeFiles/x.dir/f2.c.o', 12],
    ['[8/32] Building C object CMakeFiles/x.dir/f6.c.o', 25],
    ['[2/4] Fetching packages...', 25],
    ['Running 30 tests using 1 worker\n\n  ✓   1 a.spec.js:1:63 › t0 (1ms)\n  ✓   2 a.spec.js:1:63 › t1 (0ms)\n  ✓   3 a.spec.js:1:63 › t2 (0ms)', 10],
    ['running 4 tests\ntest t::t1 ... ok\ntest t::t0 ... FAILED\ntest t::t2 ... ', 50],
    [' 40 4274k   40 1740k    0     0  1065k      0  0:00:04  0:00:01  0:00:03 1065k', 40, 3000],
    ['   250K .......... .......... .......... .......... ..........  7% 27.3M 9s', 7, 9000],
    ["Input #0\n  Duration: 00:01:00.00, start: 0\nframe=  9 fps=9 q=1 size= 0kB time=00:00:15.00 bitrate= 0 speed=9x", 25],
    ['remote: Counting objects: 100% (354/354), done.\nReceiving objects:  50% (500/1000), 5 MiB', 50],
    ['[download]  45.3% of   10.00MiB at    1.00MiB/s ETA 00:10', 45, 10_000],
    ['Transferred:   \t  1.2 GiB / 3 GiB, 40%, 10 MiB/s, ETA 1m2s', 40, 62_000],
    ['Epoch 2/5\n 45/120 ━━━━━━━━━━ 3s 20ms/step', 27],
    ['#5 [build 1/3] FROM node\n#8 [build 3/3] RUN npm ci\n#9 [web 1/2] FROM nginx', 60],
    ['<s> [webpack.Progress] 75% sealing chunk modules', 75],
    [`${ESC}]9;4;1;45${String.fromCharCode(7)}`, 45],
    ['Progress: 45%', 45],
    ['Processed 12 of 48', 25],
  ]

  for (const [text, percent, leftMs] of said) {
    const r = readProgress(text)

    expect([text, Math.floor((r?.fraction ?? -1) * 100 + 1e-6), r?.leftMs]).toEqual([text, percent, leftMs])
  }
})

test('what is no progress is not taken for it', () => {
  const said = [
    'All files |   85% |', 'Coverage: 85%', 'Statements   : 85.71% ( 6/7 )', 'Saved 45% bandwidth', '2026/12/31 10:00 started',
    'CPU 45%', 'http://x/3/4', 'Tests: 3 passed, 3 total', '✓ 126 modules transformed.', '',
    // Its count ended, and the command went on with something else.
    '[31/32] Building x\n[32/32] Linking x\nDeploying to production',
    'running 1 test\ntest a ... ok\n\ntest result: ok. 1 passed',
  ]

  for (const text of said) expect([text, readProgress(text)]).toEqual([text, undefined])
})

test('durations as programs write them', () => {
  expect([duration('01:02'), duration('1:02:03'), duration('1m2s'), duration('12s'), duration('?'), duration('--:--:--')]).toEqual([
    62_000, 3_723_000, 62_000, 12_000, undefined, undefined,
  ])
})

test('the file a background command writes to', () => {
  const text = 'Command running in background with ID: b1. Output is being written to: C:\\Temp\\claude\\tasks\\b1.output. You will be notified'

  expect(outputFileOf({}, text)).toBe('C:\\Temp\\claude\\tasks\\b1.output')
  expect(outputFileOf({ backgroundOutputPath: '/tmp/b1.output' }, text)).toBe('/tmp/b1.output')
  expect(outputFileOf({}, 'done')).toBe(undefined)
})

test('a command that prints its progress shows its own percent, and its pace', async ($, on) => {
  const h = harness(on)

  await $.session.start(START)
  await $.tool.call({ tool: 'Bash', command: 'ninja -C build', run_in_background: true })

  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })
  const alts = async () => (await pictures(ui)).map(x => x.alt)

  await h.clock.advance(1000)
  expect(await alts()).toEqual(['ninja -C build · 0:01'])

  h.files.set('b1.output', '[0/100] Building a.o\n')
  await h.clock.advance(1000)
  h.files.set('b1.output', '[0/100] Building a.o\n[10/100] Building b.o\n')
  await h.clock.advance(10_000)
  h.files.set('b1.output', '[0/100] Building a.o\n[10/100] Building b.o\n[20/100] Building c.o\n')
  await h.clock.advance(1000)

  const [alt] = await alts()

  expect(alt).toContain('ninja -C build · 20% · ~0:')
  expect(await ui.find({ type: 'Text', text: /^ninja -C build · 20\/100 · percent read from its output · running for/ })).toBeDefined()

  // It stops moving: said after two minutes, in amber.
  await h.clock.advance(125_000)
  expect((await alts())[0]).toMatch(/^ninja -C build · 20% · ⚠ 2:/)
  expect((await pictures(ui))[0]?.source).toContain('class="wrbd"')
  expect(await ui.find({ type: 'Text', text: /nothing new for 2:/ })).toBeDefined()
  await ui.unmount()
})

test('a quiet server that never counted anything is not called still', async ($, on) => {
  const h = harness(on)

  await $.session.start(START)
  await $.tool.call({ tool: 'Bash', command: 'npm run dev', run_in_background: true })
  h.files.set('b1.output', 'Local: http://localhost:5173/\n')

  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })

  await h.clock.advance(400_000)
  expect((await pictures(ui)).map(x => x.alt)).toEqual(['npm run dev · 6:40'])
  await ui.unmount()
})

test('Stop asks once, then stops', async ($, on) => {
  const h = harness(on)

  await $.session.start(START)
  await $.tool.call({ tool: 'Bash', command: 'npm run dev', run_in_background: true })

  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })

  await h.clock.advance(1000)
  await ui.press({ key: 'stop-c-b1' })
  await h.clock.advance(1000)
  expect(h.stopped).toEqual([])
  expect(await ui.find({ type: 'Button', text: 'Sure? Stop' })).toBeDefined()

  // Left alone, it forgets.
  await h.clock.advance(6000)
  expect(await ui.find({ type: 'Button', text: 'Sure? Stop' })).toBeUndefined()

  await ui.press({ key: 'stop-c-b1' })
  await ui.press({ key: 'stop-c-b1' })
  await h.clock.advance(1000)
  expect(h.stopped).toEqual(['b1'])
  expect(await pictures(ui)).toEqual([])
  await ui.unmount()
})

test('/pills stop lists what runs, and stops the one picked', async ($, on) => {
  const h = harness(on)

  await $.session.start(START)

  const none = await $.command.run({ command: 'pills', args: 'stop', ...RUN })

  expect(none.text).toBe('Nothing is running in the background.')

  await $.tool.call({ tool: 'Bash', command: 'npm run dev', run_in_background: true })
  await h.clock.advance(1000)
  await $.tool.call({ tool: 'Bash', command: 'npm run watch', run_in_background: true })
  await h.clock.advance(1000)

  const list = await $.command.run({ command: 'pills', args: 'stop', ...RUN })

  expect(list.text).toMatch(/^1\. npm run dev · [\s\S]*\n2\. npm run watch · [\s\S]*\nStop: \/pills stop <1-2>$/)
  expect(h.stopped).toEqual([])

  const told = await $.command.run({ command: 'pills', args: 'stop 2', ...RUN })

  expect(told.text).toBe('npm run watch: stopped.')
  expect(h.stopped).toEqual(['b2'])
})

test('an agent says its model, its cost, and when it has no news', async ($, on) => {
  const agent = {
    id: 'a1', kind: 'local_agent', taskStatus: 'running', type: 'Explore', description: 'Code review', label: 'Reading',
    startTime: 1_000_000, tokenCount: 1200, tokenSamples: [], model: 'claude-haiku-5-5', cost: { usd: 0.434 },
  }
  const h = harness(on, [agent])

  await $.session.start(START)

  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })

  await h.clock.advance(3000)
  expect(await ui.find({ type: 'Text', text: 'Reading · haiku 5.5 · 1.2k tokens · ≈$0.43 at API prices (estimate)' })).toBeDefined()
  await h.clock.advance(303_000)
  expect((await pictures(ui))[0]?.alt).toMatch(/^Code review · ⚠ 5:/)
  agent.tokenCount = 1300
  await h.clock.advance(2000)
  expect((await pictures(ui))[0]?.alt).toMatch(/^Code review · 5:/)
  await ui.unmount()
})

test('models by the name people use', () => {
  expect([modelName('claude-haiku-5-5-20261001'), modelName('claude-opus-5-6'), modelName('claude-fable-5'), modelName('gpt-x')]).toEqual([
    'haiku 5.5', 'opus 5.6', 'fable 5', 'gpt-x',
  ])
})

// ---------------------------------------------------------------- 0.11.0

const OK = { result: { stdout: '', stderr: '', interrupted: false } }

/** A command Claude waits for: started, and left running until `h.ends` is told. */
function waitedFor($: { tool: { run: (e: never) => Promise<unknown> } }, id: string, command: string, more: Record<string, unknown> = {}) {
  return $.tool.run({ tool: 'Bash', command, tool_use_id: id, ...more } as never)
}

test('a command Claude waits for has a pill after four seconds, with its own percent', async ($, on) => {
  const h = harness(on)

  await $.session.start(START)

  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })
  const alts = async () => (await pictures(ui)).map(x => x.alt)
  const run = waitedFor($, 't1', "cd 'C:\\w' && ninja")

  await h.clock.advance(1000)
  h.files.set('babc.output', '[10/100] Building a.o\n')
  await h.clock.advance(2000)
  expect(await alts()).toEqual([])

  await h.clock.advance(2000)
  expect((await alts())[0]).toMatch(/^ninja · 10% · /)
  // Claude waits for it: no task to stop.
  expect(await ui.find({ type: 'Button', text: 'Stop' })).toBeUndefined()

  h.files.set('babc.output', '[10/100] Building a.o\n[40/100] Building b.o\n')
  await h.clock.advance(10_000)
  h.files.set('babc.output', '[10/100] Building a.o\n[40/100] Building b.o\n[50/100] Building c.o\n')
  await h.clock.advance(1000)
  expect((await alts())[0]).toMatch(/^ninja · 50% · ~0:/)

  h.ends.get('t1')?.(OK)
  await run
  await h.clock.advance(1000)
  expect(await alts()).toEqual(['ninja · done'])
  await h.clock.advance(3000)
  expect(await alts()).toEqual([])
  // Its time is kept for the next run.
  expect(Object.keys(h.store.get('durations') as object)).toEqual([historyKey('cmd', "cd 'C:\\w' && ninja")])
  await ui.unmount()
})

test('a short command leaves no pill, no mark and no time', async ($, on) => {
  const h = harness(on)

  await $.session.start(START)

  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })
  const run = waitedFor($, 't1', 'ls')

  await h.clock.advance(2000)
  h.ends.get('t1')?.(OK)
  await run
  await h.clock.advance(1000)
  expect(await pictures(ui)).toEqual([])
  expect(h.store.get('durations')).toBe(undefined)
  await ui.unmount()
})

test('a waited command that fails is red; one the person stops just goes', async ($, on) => {
  const h = harness(on)

  await $.session.start(START)

  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })
  const alts = async () => (await pictures(ui)).map(x => x.alt)
  const fails = waitedFor($, 't1', 'npm test')

  await h.clock.advance(5000)
  h.ends.get('t1')?.({ isError: true, result: 'Exit code 2', text: 'Exit code 2\nboom' })
  await fails
  await h.clock.advance(1000)
  expect(await alts()).toEqual(['npm test · failed'])
  await h.clock.advance(31_000)

  const stopped = waitedFor($, 't2', 'npm test')

  await h.clock.advance(5000)
  h.ends.get('t2')?.({ result: { stdout: '', stderr: '', interrupted: true } })
  await stopped
  await h.clock.advance(1000)
  expect(await alts()).toEqual([])
  await ui.unmount()
})

test('a subagent’s own commands are left to its pill, and /pills commands off hides them all', async ($, on) => {
  const h = harness(on)

  await $.session.start(START)

  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })
  const own = waitedFor($, 't1', 'npm test')

  await h.clock.advance(5000)
  expect((await pictures(ui)).length).toBe(1)

  const told = await $.command.run({ command: 'pills', args: 'commands off', ...RUN })

  expect(told.text).toBe('Only commands in the background show.\n/pills commands on | off')
  expect(h.store.get('commands')).toBe('off')
  await h.clock.advance(1000)
  expect(await pictures(ui)).toEqual([])

  const next = waitedFor($, 't2', 'npm test')

  await h.clock.advance(5000)
  expect(await pictures(ui)).toEqual([])
  h.ends.get('t1')?.(OK)
  h.ends.get('t2')?.(OK)
  await own
  await next
  await ui.unmount()
})

test('each waited command gets its own output, or none when two could be it', () => {
  const a = { id: 'a', startedAt: 1 }
  const b = { id: 'b', startedAt: 2 }
  const before = new Map([
    ['a', new Set<string>()],
    ['b', new Set(['ba.output'])],
  ])
  const both = new Set(['ba.output', 'bb.output'])

  expect([...matchOutputs([a, b], before, both, new Set())]).toEqual([['b', 'bb.output'], ['a', 'ba.output']])
  // Another's file is there too: nobody can tell.
  expect([...matchOutputs([a], before, both, new Set())]).toEqual([])
  expect([...matchOutputs([a], before, both, new Set(['bb.output']))]).toEqual([['a', 'ba.output']])
})

test('a command is named by what it does, not by where', () => {
  expect([
    commandName('cd "C:\\My work" && npm test'), commandName("cd '/w' ; npm test"), commandName('cd /w && cd x'), commandName('cd /w'), commandName('cdk deploy && x'),
  ]).toEqual(['npm test', 'npm test', 'cd x', 'cd /w', 'cdk deploy && x'])
})

// ---------------------------------------------------------------- 0.12.0

test('a task list as its tools leave it', () => {
  let all = takePlan([], '', 'TaskCreate', { subject: 'Read' }, { task: { id: '1' } }, 5)

  expect(planStep(all[0])).toBe(undefined)
  all = takePlan(all, '', 'TaskCreate', { subject: 'Write' }, { task: { id: '2' } }, 6)
  all = takePlan(all, 'a1', 'TaskCreate', { subject: 'Look' }, { task: { id: '3' } }, 7)
  all = takePlan(all, '', 'TaskUpdate', { taskId: '1', status: 'completed' }, {}, 8)
  all = takePlan(all, '', 'TaskUpdate', { taskId: '2', status: 'in_progress' }, {}, 8)
  expect(planStep(all.find(p => p.owner === ''))).toEqual({ fraction: 0.5, done: 1, total: 2, name: 'Write' })
  expect(all.find(p => p.owner === 'a1')?.items.length).toBe(1)

  // Once all is done, a new task starts another list.
  all = takePlan(all, '', 'TaskUpdate', { taskId: '2', status: 'completed' }, {}, 9)
  all = takePlan(all, '', 'TaskCreate', { subject: 'Next' }, { task: { id: '4' } }, 10)
  expect(all.find(p => p.owner === '')?.items.map(x => x.name)).toEqual(['Next'])
  all = takePlan(all, '', 'TaskUpdate', { taskId: '4', status: 'deleted' }, {}, 11)
  expect(all.find(p => p.owner === '')).toBe(undefined)

  const todo = takePlan([], '', 'TodoWrite', { todos: [{ content: 'A', status: 'completed' }, { content: 'B', status: 'pending' }, null, { content: 1 }] }, {}, 1)

  expect(planStep(todo[0])).toEqual({ fraction: 0.5, done: 1, total: 2, name: 'B' })
})

test('Claude’s own list is a pill while it works', async ($, on) => {
  const agent = {
    id: 'a1', kind: 'local_agent', taskStatus: 'running', type: 'Explore', description: 'Code review', label: 'Code review',
    startTime: 1_000_000, tokenCount: 1200, tokenSamples: [],
  }
  const agents: Array<typeof agent> = []
  const h = harness(on, agents)

  on('tool.call', { tool: 'TodoWrite' }, () => ({ result: { oldTodos: [], newTodos: [] } as never }))
  on('classic.Stop', () => ({}))
  await $.session.start(START)

  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })
  const alts = async () => (await pictures(ui)).map(x => x.alt)
  const todos = (done: number) => ['Read', 'Write the tests', 'Ship'].map((content, i) => ({
    content, activeForm: content, status: i < done ? ('completed' as const) : i === done ? ('in_progress' as const) : ('pending' as const),
  }))

  await $.tool.call({ tool: 'TodoWrite', todos: todos(1) })
  await h.clock.advance(1000)
  expect(await alts()).toEqual(['Write the tests · 33% · 1/3'])
  expect(await ui.find({ type: 'Text', text: 'phase 2 of 3: Write the tests' })).toBeDefined()

  // Claude stops with items open: the list waits with it.
  await $.classic.Stop({ stop_hook_active: false } as never)
  await h.clock.advance(1000)
  expect(await alts()).toEqual([])

  agents.push(agent)
  await h.clock.advance(1000)
  expect((await alts())[0]).toMatch(/^Code review · 0:/)
  await ui.unmount()
})

test('an agent that keeps a list has its share and its step', () => {
  const agent = { id: 'a1', description: 'Code review', label: 'Code review', startTime: 0, tokenCount: 1200, tokenSamples: [] }
  const plan = { owner: 'a1', startedAt: 0, items: [{ id: '1', name: 'Read', status: 'completed' as const }, { id: '2', name: 'Judge', status: 'in_progress' as const }] }
  const work = { workflows: [], shells: [], others: [], finished: [] }
  const [pill] = buildPills(work, { now: 5000, agents: [agent] }, 5000, [plan], false)

  expect([pill?.percent, pill?.detail]).toEqual(['50%', 'phase 2 of 2: Judge · 1.2k tokens'])
  // Another's list says nothing of this one.
  expect(buildPills(work, { now: 5000, agents: [agent] }, 5000, [{ ...plan, owner: 'a2' }], false)[0]?.percent).toBe(undefined)
})

test('a notification comes for work that fails; for long work that ends well, when asked', async ($, on) => {
  const h = harness(on)
  const run = async (id: string, ms: number, status: string, summary = '') => {
    await $.tool.call({ tool: 'Bash', command: 'npm test', run_in_background: true })
    await h.clock.advance(ms)
    await $.prompt.submit(ended(id, status, summary))
    await h.clock.advance(1000)
  }

  await $.session.start(START)
  await run('b1', 5000, 'failed', 'failed with exit code 2')
  expect(h.notes).toEqual(['✗ npm test · failed · exit code 2 · 0:05'])
  await run('b2', 90_000, 'completed')
  expect(h.notes.length).toBe(1)

  const told = await $.command.run({ command: 'pills', args: 'notify all', ...RUN })

  expect(told.text).toContain('and when it ends well after a minute or more.\n/pills notify on | all | off')
  await run('b3', 90_000, 'completed')
  await run('b4', 5000, 'completed')
  expect(h.notes.slice(1)).toEqual(['✓ npm test · done · 1:30'])

  await $.command.run({ command: 'pills', args: 'notify off', ...RUN })
  await run('b5', 5000, 'failed')
  expect(h.notes.length).toBe(2)
  expect(h.store.get('notify')).toBe('off')
})

test('the context window has a pill once it is 80% full', async ($, on) => {
  const h = harness(on)
  const measure = (percent: number) =>
    $.session.measure({ context: { window: 200_000, tokens: percent * 2000, percent }, rateLimits: [], changed: ['context'] } as never)

  await $.session.start(START)

  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })
  const alts = async () => (await pictures(ui)).map(x => x.alt)

  await measure(79)
  await h.clock.advance(1000)
  expect(await alts()).toEqual([])
  await measure(84)
  await h.clock.advance(1000)
  expect(await alts()).toEqual(['context · 84%'])
  // Summed up: there is room again.
  await measure(12)
  await h.clock.advance(1000)
  expect(await alts()).toEqual([])
  await ui.unmount()
})

test('a background command is over as soon as its output says so, once', async ($, on) => {
  expect([endOf('x\n\n[exited with code 3]\n'), endOf('[exited with code 0]'), endOf('a\n\n[killed]\n'), endOf('[exited with code 3]\nmore'), endOf('it [killed]')]).toEqual([
    3, 0, 'killed', undefined, undefined,
  ])

  const h = harness(on)

  await $.session.start(START)
  await $.tool.call({ tool: 'Bash', command: 'npm test', run_in_background: true })

  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })
  const alts = async () => (await pictures(ui)).map(x => x.alt)

  await h.clock.advance(5000)
  h.files.set('b1.output', 'boom\n\n[exited with code 3]\n')
  await h.clock.advance(2000)
  expect(await alts()).toEqual(['npm test · failed'])
  expect(h.notes.length).toBe(1)
  expect(h.notes[0]).toContain('✗ npm test · failed · exit code 3 · 0:0')

  // Claude Code's word of it comes later: not a second mark, nor a second notification.
  await h.clock.advance(35_000)
  await $.prompt.submit(ended('b1', 'failed', 'failed with exit code 3'))
  await h.clock.advance(1000)
  expect(await alts()).toEqual([])
  expect(h.notes.length).toBe(1)

  // Stopped: it just goes. Ended well: its time is kept.
  await $.tool.call({ tool: 'Bash', command: 'npm run a', run_in_background: true })
  h.files.set('b2.output', '\n[killed]\n')
  await h.clock.advance(2000)
  expect(await alts()).toEqual([])
  await $.tool.call({ tool: 'Bash', command: 'npm run b', run_in_background: true })
  await h.clock.advance(9000)
  h.files.set('b3.output', 'ok\n\n[exited with code 0]\n')
  await h.clock.advance(1000)
  expect(await alts()).toEqual(['npm run b · done'])
  expect(Object.keys(h.store.get('durations') as object)).toEqual([historyKey('cmd', 'npm run b')])
  await ui.unmount()
})
