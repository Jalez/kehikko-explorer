import { journeys } from '../behaviour/steps.ts'
import { afterAll, afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'

import { PACKAGE_VERSION, toolEffect } from 'kehikot-module-protocol'
import { doorsHandler, resolveDoorProject } from 'kehikot-module-protocol/serve'

import { BUILD, MANIFEST, TICKET, answer, setHostAsk, setHostResolve } from '../doors.ts'
import { forgetKnown } from '../tree/confine.ts'
import { MAX_DEPTH } from '../tree/shape.ts'

const { journey, runJourneys } = journeys('doors.test.ts.feature')

/**
 * Every door, exercised the way a stranger would.
 *
 * `answer()` is the whole server minus the socket, which is what makes this a
 * test of behaviour rather than of a mock: the same function Vite's middleware
 * calls, with the same arguments, from a test that needs no listener.
 */

const root = realpathSync(mkdtempSync(join(tmpdir(), 'explorer-doors-')))
afterAll(() => rmSync(root, { recursive: true, force: true }))

mkdirSync(join(root, 'src'), { recursive: true })
mkdirSync(join(root, 'node_modules'), { recursive: true })
mkdirSync(join(root, '.git'), { recursive: true })
writeFileSync(join(root, '.gitignore'), 'node_modules')
writeFileSync(join(root, 'readme.md'), '#')
writeFileSync(join(root, 'src', 'app.tsx'), 'x')

/* As this app's own page asks: with the ticket this process printed into it. */
/* A host that holds every folder; the tests of the host's answer set their own below. */
setHostAsk(async () => true)

const get = (path: string, query: Record<string, string> = {}, ticket: string | null = TICKET) =>
  answer('GET', path, new URLSearchParams(query), null, ticket)

const rpc = (method: string, params?: Record<string, unknown>) =>
  answer('POST', '/mcp', new URLSearchParams(), { jsonrpc: '2.0', id: 1, method, ...(params ? { params } : {}) })

/** The text of a tool result, or the error that came back instead. */
function toolText(reply: Awaited<ReturnType<typeof rpc>>): { text: string; isError: boolean } {
  const body = reply?.body as { result?: { content?: { text?: string }[]; isError?: boolean } }
  return { text: body?.result?.content?.[0]?.text ?? '', isError: body?.result?.isError === true }
}

describe('routing', () => {
  test('a path this app does not own is handed back to Vite as null', async () => {
    expect((await get('/src/main.tsx'))).toBeNull()
    expect((await get('/'))).toBeNull()
    expect((await get('/anything'))).toBeNull()
  })

  test('an unknown path under /api is refused here rather than handed on', async () => {
    /* Handed on, Vite would try to serve it as a source file — which is how a
       module accidentally publishes its own code. */
    expect((await get('/api/nope'))?.status).toBe(404)
  })
})

describe('/healthz', () => {
  test('says it is up, and says what it is', async () => {
    const reply = (await get('/healthz'))
    const body = reply?.body as Record<string, unknown>
    expect(reply?.status).toBe(200)
    expect(body.ok).toBe(true)
    expect(body.id).toBe('kehikot.explorer')
    expect(body.writes).toContain('none')
  })

  /*
   * The health check is the least authenticated door on this port. It says how
   * many roots are configured and never which, because a list of somebody's
   * project directories handed to anything that asks is a reconnaissance
   * endpoint wearing a monitoring hat.
   */
  test('never prints the configured root paths', async () => {
    const before = process.env.EXPLORER_ROOTS
    process.env.EXPLORER_ROOTS = `${root}:/somewhere/else`
    const body = (await get('/healthz'))?.body as Record<string, unknown>
    expect(JSON.stringify(body)).not.toContain(root)
    expect(JSON.stringify(body)).not.toContain('/somewhere/else')
    expect(body.roots).toBe('2 configured')
    if (before === undefined) delete process.env.EXPLORER_ROOTS
    else process.env.EXPLORER_ROOTS = before
  })
})

describe('/api/tree', () => {
  test('answers only this app’s own page: a read without its ticket is refused, and marked so', async () => {
    for (const carried of [null, '', 'not-the-ticket']) {
      const reply = (await get('/api/tree', { projectPath: root }, carried))
      expect(reply?.status).toBe(403)
      expect((reply?.body as { refused?: string }).refused).toBe('ticket')
    }
  })

  test('the disk’s root and a home folder are not shown as a project', async () => {
    for (const projectPath of ['/', homedir(), join(homedir(), '..')]) {
      const reply = (await get('/api/tree', { projectPath }))
      expect([projectPath, reply?.status]).toEqual([projectPath, 400])
      expect((reply?.body as { error: string }).error).toContain('not shown as a project')
    }
  })

  test('answers the root of a project', async () => {
    const reply = (await get('/api/tree', { projectPath: root }))
    const body = reply?.body as { ok: boolean; entries: { name: string }[] }
    expect(reply?.status).toBe(200)
    expect(body.ok).toBe(true)
    expect(body.entries.map((one) => one.name)).toContain('readme.md')
  })

  test('answers a directory inside it', async () => {
    const body = (await get('/api/tree', { projectPath: root, path: 'src' }))?.body as { entries: { name: string }[] }
    expect(body.entries.map((one) => one.name)).toEqual(['app.tsx'])
  })

  test('a request with no project is refused in words a person can read', async () => {
    const reply = (await get('/api/tree'))
    expect(reply?.status).toBe(400)
    expect((reply?.body as { error: string }).error).toContain('which project')
  })

  test('a relative project path is refused, so this module never serves its own source', async () => {
    expect((await get('/api/tree', { projectPath: '.' }))?.status).toBe(400)
    expect((await get('/api/tree', { projectPath: 'tree' }))?.status).toBe(400)
  })

  test('a path outside the project is refused', async () => {
    expect((await get('/api/tree', { projectPath: root, path: '../' }))?.status).toBe(404)
    expect((await get('/api/tree', { projectPath: root, path: '/etc' }))?.status).toBe(404)
  })

  test('.git is refused even though it is inside the project', async () => {
    expect((await get('/api/tree', { projectPath: root, path: '.git' }))?.status).toBe(404)
  })
})

/**
 * The bound from `manifest.ts`, asserted rather than promised.
 *
 * There is no write path and no way to read a file's contents. These two tests
 * are here so that adding either is a test failure with a sentence attached
 * rather than a feature that quietly starts working.
 */
describe('the two things this module will not do', () => {
  test('there is no route that writes', async () => {
    for (const path of ['/api/tree', '/api/file', '/api/rename', '/api/delete', '/api/mkdir']) {
      for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
        const reply = (await answer(method, path, new URLSearchParams({ projectPath: root }), { name: 'x' }))
        expect(reply === null || reply.status >= 400).toBe(true)
      }
    }
  })

  test('no door anywhere returns the contents of a file', async () => {
    writeFileSync(join(root, 'secret.md'), 'THE-CONTENTS-OF-A-FILE')
    const everywhere = [
      JSON.stringify((await get('/api/tree', { projectPath: root }))?.body),
      JSON.stringify((await get('/api/tree', { projectPath: root, path: 'secret.md' }))?.body),
      toolText(await rpc('tools/call', { name: 'tree', arguments: { projectPath: root, depth: 3 } })).text,
    ].join('\n')
    expect(everywhere).not.toContain('THE-CONTENTS-OF-A-FILE')
    /* The NAME is present, which is the whole job. */
    expect(everywhere).toContain('secret.md')
  })
})

describe('/mcp', () => {
  test('takes POST and refuses anything else', async () => {
    expect((await get('/mcp'))?.status).toBe(405)
  })

  test('a body that is not a request is refused as one', async () => {
    const reply = (await answer('POST', '/mcp', new URLSearchParams(), null))
    expect(reply?.status).toBe(400)
  })

  test('initialize names this server and says what it will not do', async () => {
    const body = (await rpc('initialize'))?.body as { result: { serverInfo: { name: string }; instructions: string } }
    expect(body.result.serverInfo.name).toBe('kehikot.explorer')
    expect(body.result.instructions).toContain('no file contents')
  })

  test('a notification is answered with nothing at all', async () => {
    const reply = (await rpc('notifications/initialized'))
    expect(reply?.status).toBe(202)
    expect(reply?.body).toBeNull()
  })

  test('an unknown method is a JSON-RPC error rather than a tool error', async () => {
    expect((await rpc('resources/list'))?.status).toBe(404)
  })

  /* One tool, deliberately. The count is asserted so that adding a second is a
     decision somebody makes rather than one that happens. */
  test('there is exactly one tool', async () => {
    const body = (await rpc('tools/list'))?.body as { result: { tools: { name: string }[] } }
    expect(body.result.tools.map((one) => one.name)).toEqual(['tree'])
  })

  test('the tree tool says it only reads, and takes the project as `project`', async () => {
    const body = (await rpc('tools/list'))?.body as { result: { tools: { name: string; annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean }; inputSchema: { properties: Record<string, unknown>; required: string[] } }[] } }
    const [tool] = body.result.tools
    expect(toolEffect(tool!)).toBe('reads')
    expect(Object.keys(tool!.inputSchema.properties)).toContain('project')
    expect(Object.keys(tool!.inputSchema.properties)).not.toContain('projectPath')
    expect(tool!.inputSchema.required).toEqual(['project'])
  })

  describe('the tree tool', () => {
    const tree = async (args: Record<string, unknown>) => toolText(await rpc('tools/call', { name: 'tree', arguments: args }))

    /* An agent is listed a project this app's own page has been opened on, so the page opens it first. */
    beforeEach(async () => {
      forgetKnown()
      await get('/api/tree', { projectPath: root })
    })

    test('a project the page has not been opened on is not listed, and the refusal says what to do', async () => {
      forgetKnown()
      const refused = await tree({ projectPath: root })
      expect(refused.isError).toBe(true)
      expect(refused.text).toContain('open in the host with the Explorer on its canvas')
      expect(refused.text).not.toContain('readme.md')
      /* A read that did not carry the page's ticket does not make it known. */
      await get('/api/tree', { projectPath: root }, 'not-the-ticket')
      expect((await tree({ projectPath: root })).isError).toBe(true)
      await get('/api/tree', { projectPath: root })
      expect((await tree({ projectPath: root })).isError).toBe(false)
    })

    test('the disk’s root, a home folder and a folder nobody opened are refused alike', async () => {
      const elsewhere = realpathSync(mkdtempSync(join(tmpdir(), 'explorer-elsewhere-')))
      try {
        for (const projectPath of ['/', '/etc', homedir(), elsewhere]) {
          const { text, isError } = await tree({ projectPath })
          expect([projectPath, isError]).toEqual([projectPath, true])
          expect(text).toMatch(/absolute folder|is not a project open/)
        }
      } finally {
        rmSync(elsewhere, { recursive: true, force: true })
      }
    })

    test('reads one level by default', async () => {
      const { text, isError } = await tree({ projectPath: root })
      expect(isError).toBe(false)
      expect(text).toContain('readme.md')
      expect(text).toContain('src/')
      expect(text).toContain('app.tsx')
    })

    test('depth 0 is just that directory', async () => {
      const { text } = await tree({ projectPath: root, depth: 0 })
      expect(text).toContain('src/')
      expect(text).not.toContain('app.tsx')
    })

    journey('an agent requests ignored paths', 'ignored names appear with a mark', async function* () {
      const observed = (await tree({ projectPath: root })).text
      yield
      expect(observed).not.toContain('node_modules')
      expect((await tree({ projectPath: root, ignored: true })).text).toContain('node_modules/ (ignored)')
    })

    test('.git never appears at any depth', async () => {
      expect((await tree({ projectPath: root, depth: MAX_DEPTH, ignored: true })).text).not.toContain('.git/')
    })

    /*
     * The bug this caught on a real repository: `walk` is breadth-first, so
     * printing its output in order put every directory at one level, then every
     * file at that level, then the first directory's contents indented forty
     * lines below the row they belong under. Individually correct lines,
     * collectively a tree of the wrong shape.
     */
    test('children are printed under their own parent, not in walk order', async () => {
      const { text } = await tree({ projectPath: root, depth: 2 })
      const lines = text.split('\n')
      const src = lines.indexOf('src/')
      const app = lines.indexOf('  app.tsx')
      const readme = lines.indexOf('readme.md')
      expect(src).toBeGreaterThan(-1)
      expect(app).toBe(src + 1)
      /* And a top-level file is not swallowed into the directory above it. */
      expect(readme).toBeGreaterThan(app)
    })

    test('`project` is read, and so is `projectPath`, the name this door had before', async () => {
      const now = await tree({ project: root })
      const before = await tree({ projectPath: root })
      expect([now.isError, before.isError]).toEqual([false, false])
      expect(now.text).toContain('readme.md')
      expect(before.text).toBe(now.text)
    })

    test('a missing project is a tool error naming the argument to send', async () => {
      const { text, isError } = await tree({})
      expect(isError).toBe(true)
      expect(text).toMatch(/absolute folder|is not a project open/)
    })

    /*
     * Refused rather than defaulted. `depth: "lots"` quietly becoming 1 is this
     * app deciding what somebody meant; the refusal costs one turn and names
     * the range.
     */
    test('a malformed depth is refused rather than read as the default', async () => {
      expect((await tree({ projectPath: root, depth: 'lots' })).isError).toBe(true)
      expect((await tree({ projectPath: root, depth: -1 })).isError).toBe(true)
      expect((await tree({ projectPath: root, depth: MAX_DEPTH + 1 })).isError).toBe(true)
    })

    journey('an agent requests a path outside the project', 'the tree tool refuses it', async function* () {
      const observed = (await tree({ projectPath: root, path: '../' })).isError
      yield
      expect(observed).toBe(true)
    })

    test('an unknown tool name says so without echoing an unbounded string', async () => {
      const { text, isError } = toolText(await rpc('tools/call', { name: 'x'.repeat(500), arguments: {} }))
      expect(isError).toBe(true)
      expect(text.length).toBeLessThan(120)
    })
  })
})

describe('the manifest this app serves', () => {
  test('declares passage:set, and state:keep for the kept view, and nothing else', async () => {
    expect(MANIFEST.declares.uses).toEqual(['passage:set', 'state:keep'])
  })

  /* The whole argument is in `manifest.ts`; this is the line that fails if
     somebody flips it while tidying. Opaque, this origin would need permissive
     CORS, and permissive CORS here is a filesystem enumeration oracle. */
  test('declares storage, which is what keeps the /api same-origin', async () => {
    expect(MANIFEST.declares.storage).toBe(true)
  })

  test('asks for no prompt and emits nothing', async () => {
    expect(MANIFEST.declares.prompt).toBe(false)
    expect(MANIFEST.extensions.emits).toEqual([])
  })

  test('its one mode is at project (protocol 2.29.0): the files, whatever epic is open', async () => {
    expect(MANIFEST.modes).toHaveLength(1)
    expect(MANIFEST.modes[0]!.scope).toBe('project')
  })

  test('the guidance tells an agent what this module cannot do', async () => {
    expect(MANIFEST.guidance).toContain('cannot create, rename, move or delete')
  })
})

/*
 * The doors as they are actually served: the protocol's `doorsHandler` over this module's
 * `answer`, with the same options `vite.config.ts` hands to `doors()`. What is asserted is this
 * module's half — no ticket in a page that never writes, the build said in every place a host or
 * the page reads it — rather than the protocol's own behaviour, which its own tests cover.
 */
describe('served through the protocol’s doors', () => {
  const handler = doorsHandler({ manifest: MANIFEST, answer, build: BUILD, page: { title: 'Explorer', head: '<style>html, body, #root { height: 100%; }</style>' } })
  const get = (url: string) =>
    new Promise<{ status: number; headers: Record<string, string>; text: string }>((resolve, reject) => {
      const headers: Record<string, string> = {}
      const response = {
        statusCode: 0,
        setHeader: (name: string, value: string) => void (headers[name] = value),
        write: () => {},
        end: (chunk?: string | Uint8Array) => resolve({ status: response.statusCode, headers, text: typeof chunk === 'string' ? chunk : '' }),
      }
      const request = { url, method: 'GET', headers: {}, on: () => request, [Symbol.asyncIterator]: async function* () {} }
      handler(request as never, response, (error) => reject(error ?? new Error(`${url} was handed on`)))
    })

  test('the page carries the build, the height rules and no ticket, and is never cached', async () => {
    const page = await (await get('/app'))
    expect(page.status).toBe(200)
    expect(page.headers['cache-control']).toBe('no-store')
    expect(page.headers['content-security-policy']).toContain('frame-ancestors')
    expect(page.text).toContain('<title>Explorer</title>')
    expect(page.text).toContain('#root { height: 100%; }')
    expect(page.text).toContain('<script id="build" type="application/json">')
    /* No writes, so no ticket: there is nothing for one to gate. */
    expect(page.text).not.toContain('id="ticket"')
  })

  test('the health check and every answer say which build is answering', async () => {
    const health = await (await get('/healthz'))
    const body = JSON.parse(health.text) as { ok: boolean; build: { version: string; protocol: string; started: string } }
    expect(body.ok).toBe(true)
    expect(body.build).toEqual(BUILD)
    expect(body.build.protocol).toBe(PACKAGE_VERSION)
    expect(health.headers['x-module-build']).toBeTruthy()
  })

  test('the manifest is served at the well-known path, with the build', async () => {
    const now = JSON.parse((await (await get('/.well-known/kehikot-module.json'))).text) as { id: string; build: unknown }
    expect(now.id).toBe('kehikot.explorer')
    expect(now.build).toEqual(BUILD)
  })
})

describe('the host holds the folder (protocol 1.4.0)', () => {
  const asked: string[] = []
  const says = (word: boolean | 'never') => {
    asked.length = 0
    setHostAsk(async (folder) => {
      asked.push(folder)
      return word === true
    })
  }
  const tree = async (project: string) =>
    toolText(await rpc('tools/call', { name: 'tree', arguments: { project } }))

  afterEach(() => setHostAsk(async () => true))

  test('the page route reads a folder the host holds, and asks about the folder it was told', async () => {
    says(true)
    const reply = await get('/api/tree', { projectPath: root })
    expect(reply?.status).toBe(200)
    expect(asked).toEqual([root])
  })

  test('the page route refuses a folder the host does not hold, in the sentence it already uses', async () => {
    says(false)
    const reply = await get('/api/tree', { projectPath: root })
    expect(reply?.status).toBe(400)
    expect((reply?.body as { error: string }).error).toContain('not shown as a project')
    expect(JSON.stringify(reply?.body)).not.toContain('readme.md')
  })

  test('no host answering is a refusal too: it fails closed', async () => {
    setHostResolve((folder) => resolveDoorProject(folder, { env: { KEHIKOT_ORIGINS: 'http://127.0.0.1:9' }, fetch: (async () => { throw new Error('nobody is listening') }) as unknown as typeof fetch }))
    expect((await get('/api/tree', { projectPath: root }))?.status).toBe(400)
    const refused = await tree(root)
    expect(refused.isError).toBe(true)
    /* Protocol 2.176's words for a host that does not answer: still a refusal, saying why. */
    expect(refused.text).toContain(`Kehikot did not answer whether ${root} is a project`)
    expect(refused.text).not.toContain('readme.md')
  })

  /* A host stub: `held` are the folders it holds (path to id), `former` the paths a project had (path to where it is now). */
  const hostThat = (held: Record<string, string>, former: Record<string, string> = {}) =>
    setHostResolve((folder) =>
      resolveDoorProject(folder, {
        env: { KEHIKOT_ORIGINS: 'http://127.0.0.1:9' },
        fetch: (async (url: string) => {
          const path = new URL(url).searchParams.get('path')!
          const body = held[path] ? { ok: true, project: true, path, id: held[path] }
            : former[path] ? { ok: true, project: false, movedTo: former[path], id: held[former[path]] }
            : { ok: true, project: false }
          return new Response(JSON.stringify(body), { status: 200 })
        }) as unknown as typeof fetch,
      }),
    )
  const ID = 'a1b2c3d4-0000-4000-8000-000000000001'

  test('a former path is followed to where the project is now, and the answer says so', async () => {
    hostThat({ [root]: ID }, { '/was/here': root })
    const read = await tree('/was/here')
    expect(read.isError).toBe(false)
    expect(read.text).toContain('readme.md')
    expect(read.text).toContain(`The project at /was/here has moved to ${root}`)
    const page = await get('/api/tree', { projectPath: '/was/here' })
    expect(page?.status).toBe(200)
    expect((page?.body as { root: string }).root).toBe(root)
  })

  test('an unrelated folder at the old path is refused and nothing of it is read', async () => {
    const other = realpathSync(mkdtempSync(join(tmpdir(), 'explorer-other-')))
    writeFileSync(join(other, 'secret.md'), '#')
    try {
      /* The host says the old path moved to a folder it does not hold as the same project. */
      hostThat({}, { [other]: root })
      const read = await tree(other)
      expect(read.isError).toBe(true)
      expect(read.text).not.toContain('secret.md')
      expect(read.text).toContain(`was moved to ${root}`)
    } finally {
      rmSync(other, { recursive: true, force: true })
    }
  })

  test('the tool reads what the host holds and refuses what it does not', async () => {
    says(true)
    await get('/api/tree', { projectPath: root })
    expect((await tree(root)).isError).toBe(false)
    says(false)
    const refused = await tree(root)
    expect(refused.isError).toBe(true)
    expect(refused.text).not.toContain('readme.md')
  })

  test('the module’s own roots check still applies when the host says yes', async () => {
    says(true)
    expect((await get('/api/tree', { projectPath: homedir() }))?.status).toBe(400)
    expect((await get('/api/tree', { projectPath: '/' }))?.status).toBe(400)
  })
})

runJourneys()
