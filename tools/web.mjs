#!/usr/bin/env node
// The reading helper's own tools: it reads the web for an AI agent that has no internet. Plain Node 20 or newer, no packages:
// a Chromium is driven through its own remote control. Nothing here holds a key: the drop box is opened
// with the word on the helper's ticket, which is good for one brief only.
//
//   node tools/web.mjs setup                          finds a Chromium, or installs Playwright's headless one (pinned). Once a run
//   node tools/web.mjs text <url>                     the page as a browser shows it: title, address, visible text, its pictures and videos
//   node tools/web.mjs shot <url> <file.jpg> [width] [--full]   a screenshot as JPEG, 1200 wide unless told; --full takes the whole page
//   node tools/web.mjs get <url> <file>               downloads one file, such as a picture or a short video (25 MB at most)
//   node tools/web.mjs ticket <word> <address>        keeps the ticket's word and the drop box's address for this run
//   node tools/web.mjs drop file <file> <caption> <page>   hands one picture or MP4 video to the drop box, with the page it came from
//   node tools/web.mjs drop notes <file.md>           hands the notes to the drop box. Send them last: they close the brief
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'

const PLAYWRIGHT = 'playwright@1.66.1' // pinned: released 17 Dec 2026 by Microsoft
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36'
const KEPT = join(homedir(), '.buzzy-drop.json')
const MOST_GET = 25 * 1024 * 1024
const MOST_TEXT = 60_000
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
class Stopped extends Error {}
/** Says why it stops, and stops this command: the exit code says it did not work. */
const stop = (why) => {
  console.error(why)
  process.exitCode = 1
  throw new Stopped(why)
}

/* ---------- a browser ---------- */

function chromes() {
  const out = [process.env.CHROME, '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome', '/usr/bin/google-chrome-stable']
  const caches = [join(homedir(), '.cache', 'ms-playwright'), process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA, 'ms-playwright') : '']
  for (const cache of caches.filter((c) => c && existsSync(c))) {
    for (const d of readdirSync(cache).sort().reverse()) {
      for (const tail of ['chrome-headless-shell-linux64/chrome-headless-shell', 'chrome-linux64/chrome', 'chrome-linux/chrome', 'chrome-headless-shell-win64/chrome-headless-shell.exe', 'chrome-win64/chrome.exe', 'chrome-win/chrome.exe']) out.push(join(cache, d, tail))
    }
  }
  return out.filter((p) => p && existsSync(p))
}

function setup() {
  const found = chromes()[0]
  if (found) return console.log(`A browser is here: ${found}`)
  console.log(`No browser yet. Installing Playwright's headless Chromium (${PLAYWRIGHT}), about a minute...`)
  const tries = [['-y', PLAYWRIGHT, 'install', '--with-deps', '--only-shell', 'chromium'], ['-y', PLAYWRIGHT, 'install', '--only-shell', 'chromium']]
  for (const args of tries) {
    const r = spawnSync('npx', args, { stdio: 'inherit', shell: process.platform === 'win32' })
    if (r.status === 0 && chromes()[0]) return console.log(`A browser is here now: ${chromes()[0]}`)
  }
  stop('The browser could not be installed. Read pages with WebFetch, and say in your notes that screenshots were not possible.')
}

async function openPage(width = 1200, height = 900) {
  const exe = chromes()[0]
  if (!exe) stop('No browser: run `node tools/web.mjs setup` first.')
  const dir = mkdtempSync(join(tmpdir(), 'helper-'))
  const chrome = spawn(exe, ['--headless', '--no-sandbox', '--disable-gpu', '--hide-scrollbars', '--mute-audio', '--no-first-run', '--remote-debugging-port=0', `--user-data-dir=${dir}`, `--window-size=${width},${height}`, 'about:blank'], { stdio: 'ignore' })
  let port = ''
  for (let i = 0; i < 200 && !port; i++) {
    await sleep(100)
    try {
      port = readFileSync(join(dir, 'DevToolsActivePort'), 'utf8').split('\n')[0].trim()
    } catch {}
  }
  if (!port) {
    chrome.kill()
    stop('The browser did not start in 20 seconds.')
  }
  const made = await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, { method: 'PUT' }).then((r) => r.json())
  const ws = new WebSocket(made.webSocketDebuggerUrl)
  await new Promise((r, no) => {
    ws.addEventListener('open', r, { once: true })
    ws.addEventListener('error', () => no(new Error('the browser closed its door')), { once: true })
  })
  let id = 0
  const waiting = new Map()
  // What the page is still fetching, and whether it has loaded: a page counts as ready once nothing has been fetched for a moment.
  const inflight = new Set()
  let loaded = false
  let quietSince = Date.now()
  ws.addEventListener('message', (e) => {
    const m = JSON.parse(String(e.data))
    if (m.id) return waiting.get(m.id)?.(m)
    if (m.method === 'Page.loadEventFired') loaded = true
    else if (m.method === 'Network.requestWillBeSent' && m.params.type !== 'WebSocket' && m.params.type !== 'EventSource') inflight.add(m.params.requestId)
    else if (m.method === 'Network.loadingFinished' || m.method === 'Network.loadingFailed') {
      inflight.delete(m.params.requestId)
      if (inflight.size === 0) quietSince = Date.now()
    }
  })
  const send = (method, params = {}) =>
    new Promise((ok, no) => {
      const n = ++id
      const late = setTimeout(() => no(new Error(`${method}: no answer in 45 seconds`)), 45_000)
      waiting.set(n, (m) => {
        clearTimeout(late)
        if (m.error) no(new Error(`${method}: ${m.error.message}`))
        else ok(m.result)
      })
      ws.send(JSON.stringify({ id: n, method, params }))
    })
  await send('Page.enable')
  await send('Network.enable')
  await send('Network.setUserAgentOverride', { userAgent: UA, acceptLanguage: 'en-US,en;q=0.9' })
  await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false })
  const js = async (code) => {
    const r = await send('Runtime.evaluate', { expression: `(async()=>{${code}})()`, awaitPromise: true, returnByValue: true })
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? 'the page gave an error')
    return r.result.value
  }
  const go = async (url) => {
    if (!/^https?:\/\//i.test(url)) stop('Give a whole address, starting with https://')
    loaded = false
    inflight.clear()
    const nav = await send('Page.navigate', { url })
    if (nav.errorText) throw new Error(`the page did not open: ${nav.errorText}`)
    const start = Date.now()
    while (!loaded && Date.now() - start < 30_000) await sleep(100)
    // A page built by JavaScript keeps fetching and filling in after it loads. Ready: nothing fetched for 1.5 seconds, its text
    // the same twice, and the pictures in view drawn. 25 seconds at most, since some pages never go quiet.
    let last = -1
    while (Date.now() - start < 25_000) {
      await sleep(500)
      const quiet = inflight.size === 0 && Date.now() - quietSince > 1500
      const size = await js('return document.body ? document.body.innerText.length : 0').catch(() => 0)
      const drawn = await js('return [...document.images].filter((i) => i.getBoundingClientRect().top < innerHeight).every((i) => i.complete)').catch(() => true)
      if (quiet && drawn && size === last && size > 0) break
      last = size
    }
  }
  const close = () => {
    try {
      ws.close()
    } catch {}
    chrome.kill()
    setTimeout(() => {
      try {
        rmSync(dir, { recursive: true, force: true })
      } catch {}
    }, 500)
  }
  return { send, js, go, close }
}

async function text(url) {
  const page = await openPage()
  try {
    await page.go(url)
    const seen = await page.js(`
      const abs = (u) => { try { return new URL(u, location.href).href } catch { return '' } }
      const og = document.querySelector('meta[property="og:image"]')?.content
      const pics = [...document.images].filter((i) => i.naturalWidth >= 200 && i.naturalHeight >= 150).slice(0, 40)
        .map((i) => ({ src: abs(i.currentSrc || i.src), alt: (i.alt || '').slice(0, 120), size: i.naturalWidth + 'x' + i.naturalHeight }))
      const videos = [...document.querySelectorAll('video')].slice(0, 20)
        .map((v) => ({ src: abs(v.currentSrc || v.src || v.querySelector('source')?.src || ''), poster: abs(v.poster || '') }))
      return { title: document.title, at: location.href, text: document.body ? document.body.innerText : '', og: og ? abs(og) : '', pics, videos }`)
    const body = seen.text.length > MOST_TEXT ? `${seen.text.slice(0, MOST_TEXT)}\n[... cut at ${MOST_TEXT} characters of ${seen.text.length}]` : seen.text
    console.log(`Title: ${seen.title}\nAddress: ${seen.at}\n\n${body}\n`)
    if (seen.og) console.log(`The page's own picture: ${seen.og}`)
    for (const p of seen.pics) console.log(`Picture ${p.size}: ${p.src}${p.alt ? `  (${p.alt})` : ''}`)
    for (const v of seen.videos) console.log(`Video: ${v.src || '(no address on the page)'}${v.poster ? `  poster ${v.poster}` : ''}`)
  } finally {
    page.close()
  }
}

async function shot(url, file, width, full) {
  if (!file || !/\.jpe?g$/i.test(file)) stop('Give a file name ending in .jpg')
  const page = await openPage(width, 900)
  try {
    await page.go(url)
    let clip
    if (full) {
      const h = Math.min(8000, await page.js('return Math.max(document.documentElement.scrollHeight, document.body ? document.body.scrollHeight : 0)'))
      await page.send('Emulation.setDeviceMetricsOverride', { width, height: Math.max(900, h), deviceScaleFactor: 1, mobile: false })
      await sleep(800)
      clip = { x: 0, y: 0, width, height: Math.max(900, h), scale: 1 }
    }
    const r = await page.send('Page.captureScreenshot', { format: 'jpeg', quality: 80, ...(clip ? { clip, captureBeyondViewport: true } : {}) })
    writeFileSync(file, Buffer.from(r.data, 'base64'))
    console.log(`Saved ${file}: ${Math.round(statSync(file).size / 1024)} KB, ${width} wide${full ? ', the whole page' : ''}.`)
  } finally {
    page.close()
  }
}

async function get(url, file) {
  if (!/^https?:\/\//i.test(url || '') || !file) stop('Give an address and a file name.')
  const res = await fetch(url, { headers: { 'user-agent': UA, accept: '*/*' }, redirect: 'follow' })
  if (!res.ok) stop(`The site answered ${res.status}.`)
  const said = Number(res.headers.get('content-length') || 0)
  if (said > MOST_GET) stop(`It is ${Math.round(said / 1048576)} MB, more than 25 MB.`)
  const bytes = Buffer.from(await res.arrayBuffer())
  if (bytes.length > MOST_GET) stop('It is more than 25 MB.')
  writeFileSync(file, bytes)
  console.log(`Saved ${file}: ${Math.round(bytes.length / 1024)} KB, ${res.headers.get('content-type') || 'no type given'}.`)
}

/* ---------- the drop box ---------- */

function kind(bytes) {
  const head = bytes.subarray(0, 12)
  if (head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) return 'image/jpeg'
  if (head.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png'
  if (head.subarray(0, 4).toString('latin1') === 'GIF8') return 'image/gif'
  if (head.subarray(0, 4).toString('latin1') === 'RIFF' && head.subarray(8, 12).toString('latin1') === 'WEBP') return 'image/webp'
  if (head.subarray(4, 8).toString('latin1') === 'ftyp') return 'video/mp4'
  return ''
}

const ONE_REQUEST = 4 * 1024 * 1024

async function ask(kept, params, body, type) {
  const to = new URL(kept.address)
  for (const [k, v] of Object.entries(params)) to.searchParams.set(k, v)
  const res = await fetch(to, { method: 'POST', headers: { 'x-ticket': kept.word, ...(type ? { 'content-type': type } : {}) }, ...(body ? { body } : {}) })
  const text = await res.text()
  let said
  try {
    said = JSON.parse(text)
  } catch {
    said = { ok: false, said: text.slice(0, 500) }
  }
  return { ok: res.ok && said.ok !== false, status: res.status, ...said }
}

async function drop(what, file, caption, page) {
  let kept
  try {
    kept = JSON.parse(readFileSync(KEPT, 'utf8'))
  } catch {
    stop('No ticket yet: run `node tools/web.mjs ticket <word> <address>` with the word and address you were started with.')
  }
  if (!file || !existsSync(file)) stop('Give a file that is there.')
  const bytes = readFileSync(file)
  let r
  if (what === 'notes') r = await ask(kept, { part: 'notes' }, bytes, 'text/markdown; charset=utf-8')
  else if (what === 'file') {
    const type = kind(bytes)
    if (!type) stop('The drop box takes pictures (JPEG, PNG, WebP, GIF) and MP4 videos only.')
    if (!caption || !/^https?:\/\//i.test(page || '')) stop('Give a caption, and the address of the page it is from.')
    const about = { caption: caption.slice(0, 300), page: page.slice(0, 2000) }
    if (bytes.length <= ONE_REQUEST) r = await ask(kept, { part: 'file', ...about }, bytes, type)
    else if (type !== 'video/mp4') stop('A picture is 4 MB at most: take it smaller (a narrower screenshot, or JPEG).')
    else if (bytes.length > 50 * 1024 * 1024) stop('A video is 50 MB at most.')
    else {
      // A bigger video goes in two steps: a link for that one name, then the site reads it back and checks it.
      const link = await ask(kept, { part: 'video-link', ...about })
      if (!link.ok) r = link
      else {
        const put = await fetch(link.url, { method: 'PUT', headers: { 'content-type': 'video/mp4' }, body: bytes })
        r = put.ok ? await ask(kept, { part: 'video-done', name: link.name }) : { ok: false, status: put.status, said: `The video store did not take it (${put.status}).` }
      }
    }
  } else stop('drop file ... or drop notes ...')
  console.log(`${r.ok ? 'Taken' : `Refused (${r.status})`}: ${r.said ?? ''}`)
  if (!r.ok) process.exitCode = 1
}

/* ---------- the words on the command line ---------- */

const [cmd, ...rest] = process.argv.slice(2)
const full = rest.includes('--full')
const args = rest.filter((a) => a !== '--full')
try {
  if (cmd === 'setup') setup()
  else if (cmd === 'text') await text(args[0])
  else if (cmd === 'shot') await shot(args[0], args[1], Math.max(320, Math.min(2400, Number(args[2]) || 1200)), full)
  else if (cmd === 'get') await get(args[0], args[1])
  else if (cmd === 'ticket') {
    if (!/^[A-Za-z0-9_-]{20,80}$/.test(args[0] || '') || !/^(https:\/\/|http:\/\/(localhost|127\.0\.0\.1):\d+\/)/.test(args[1] || '')) stop('Give the word and the address exactly as you were given them.')
    writeFileSync(KEPT, JSON.stringify({ word: args[0], address: args[1] }))
    console.log('Kept for this run.')
  } else if (cmd === 'drop') await drop(args[0], args[1], args[2], args[3])
  else stop('setup | text <url> | shot <url> <file.jpg> [width] [--full] | get <url> <file> | ticket <word> <address> | drop file <file> <caption> <page> | drop notes <file.md>')
} catch (e) {
  if (!(e instanceof Stopped)) {
    console.error(`It did not work: ${e instanceof Error ? e.message : e}`)
    process.exitCode = 1
  }
}
