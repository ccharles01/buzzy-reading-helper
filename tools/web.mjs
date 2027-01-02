#!/usr/bin/env node
// The reading helper's own tools: it reads the web for an AI agent that has no internet. Plain Node 20 or newer, no packages:
// a Chromium is driven through its own remote control. Nothing here holds a key: the drop box is opened
// with the word on the helper's ticket, which is good for one brief only.
//
//   node tools/web.mjs setup                          finds a Chromium, or installs Playwright's headless one (pinned). Once a run
//   node tools/web.mjs text <url>                     the page as a browser shows it: title, address, visible text, its pictures and videos
//   node tools/web.mjs shot <url> <file.jpg> [width] [--full]   a screenshot as JPEG, 1200 wide unless told; --full takes the whole page
//   node tools/web.mjs get <url> <file>               downloads one file, such as a picture or a short video (25 MB at most)
//   node tools/web.mjs walk <url> <file-prefix> <step>...   goes through a page to see it, as a visitor who is not signed in:
//                                                     click:<words>  choose:<words>  type:<field>=<made-up text>  wait:<seconds>  shot
//                                                     A screenshot after every click and choice (<prefix>-1.jpg, -2 ...), the page's text at the end.
//                                                     It never pays, signs in or up, or sends anything: the site's words for those are refused
//   node tools/web.mjs ticket <word> <address>        keeps the ticket's word and the drop box's address for this run
//   node tools/web.mjs drop file <file> <caption> <page>   hands one picture or MP4 video to the drop box, with the page it came from
//   node tools/web.mjs drop notes <file.md>           hands the notes to the drop box. Send them last: they close the brief
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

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
const BRIEF = resolve('/tmp/brief')
/** Where a file may be written: in the helper's own folder, /tmp/brief, and nowhere else, so nothing it fetches can write over its tools. */
export function briefFile(file) {
  const at = resolve(String(file || ''))
  if (!at.startsWith(BRIEF + sep)) stop(`Files go in /tmp/brief and nowhere else, such as /tmp/brief/page.jpg (not ${String(file || 'nothing')}).`)
  mkdirSync(BRIEF, { recursive: true })
  return at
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
    // A pop-up that asks "are you sure?" is answered no, so nothing is sent by it. Leaving the page is let through.
    else if (m.method === 'Page.javascriptDialogOpening') send('Page.handleJavaScriptDialog', { accept: m.params.type === 'beforeunload' }).catch(() => {})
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
  // A page built by JavaScript keeps fetching and filling in after it loads. Ready: nothing fetched for 1.5 seconds, its text
  // the same twice, and the pictures in view drawn. It gives up at `until`, since some pages never go quiet.
  const settle = async (until) => {
    let last = -1
    while (Date.now() < until) {
      await sleep(500)
      const quiet = inflight.size === 0 && Date.now() - quietSince > 1500
      const size = await js('return document.body ? document.body.innerText.length : 0').catch(() => 0)
      const drawn = await js('return [...document.images].filter((i) => i.getBoundingClientRect().top < innerHeight).every((i) => i.complete)').catch(() => true)
      if (quiet && drawn && size === last && size > 0) break
      last = size
    }
  }
  const go = async (url) => {
    if (!/^https?:\/\//i.test(url)) stop('Give a whole address, starting with https://')
    loaded = false
    inflight.clear()
    const nav = await send('Page.navigate', { url })
    if (nav.errorText) throw new Error(`the page did not open: ${nav.errorText}`)
    const start = Date.now()
    while (!loaded && Date.now() - start < 30_000) await sleep(100)
    await settle(start + 25_000)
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
  return { send, js, go, settle, close }
}

async function text(url) {
  const page = await openPage()
  try {
    await page.go(url)
    await show(page)
  } finally {
    page.close()
  }
}

/** Prints the page as it is now: title, address, visible text, its pictures and videos. */
async function show(page) {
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
}

async function shot(url, file, width, full) {
  if (!file || !/\.jpe?g$/i.test(file)) stop('Give a file name ending in .jpg')
  file = briefFile(file)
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
  file = briefFile(file)
  const res = await fetch(url, { headers: { 'user-agent': UA, accept: '*/*' }, redirect: 'follow' })
  if (!res.ok) stop(`The site answered ${res.status}.`)
  const said = Number(res.headers.get('content-length') || 0)
  if (said > MOST_GET) stop(`It is ${Math.round(said / 1048576)} MB, more than 25 MB.`)
  const bytes = Buffer.from(await res.arrayBuffer())
  if (bytes.length > MOST_GET) stop('It is more than 25 MB.')
  writeFileSync(file, bytes)
  console.log(`Saved ${file}: ${Math.round(bytes.length / 1024)} KB, ${res.headers.get('content-type') || 'no type given'}.`)
}

/* ---------- walking through a page: to see it, never to send anything ---------- */

const MOST_STEPS = 40
const MOST_WAIT = 30 // seconds, one wait
const MOST_WALK = 540_000 // 9 minutes for a whole walk, inside the command line's 10
const AFTER_CLICK = 15_000 // the longest it waits for a page to settle after a click
/** Words on a button or link that mean paying, buying, subscribing, signing in or up, or sending something out. Never clicked. */
export const NEVER_CLICK =
  /\b(pay|payment|paypal|buy|purchase|place order|order now|check ?out|subscribe|subscription|upgrade|donate|add to (cart|bag|basket)|cart|basket|sign ?in|sign-in|log ?in|log-in|sign ?up|sign-up|register|join|create (an |your )?account|(start|free) (a |your )?trial|try (it )?(for )?free|continue with|post|comment|reply|send|publish|share|tweet)\b/i
/** The same in a link's address: a page for signing in or up, or a till. */
export const NEVER_CLICK_LINK = /(log-?in|sign-?in|sign-?up|register|checkout|subscribe|billing|payment|\/cart\b|purchase|\/join\b)/i
/** A field for any of these is never typed in. */
export const NEVER_TYPE_IN = /e-?mail|password|passcode|card|\bcc-|cvc|cvv|phone|\btel\b|mobile|address/i
const EMAIL = /[^\s@]+@[^\s@]+\.[^\s@]+/
const CARD = /(?:\d[ -]?){12,18}\d/
const PHONE = /\+?\(?\d(?:[\s().-]*\d){6,}/
const short = (s) => (s.length > 80 ? `${s.slice(0, 77)}...` : s)

/** Why the helper may not type this, or null. Made-up words only: never the ticket's word, an email address, a card or a phone number. */
export function typedRefusal(text, kept = {}) {
  if (kept.word && text.includes(kept.word)) return 'Refused: that is the ticket’s word. It goes to the drop box and nowhere else. Nothing was typed.'
  if (kept.address && text.includes(kept.address)) return 'Refused: that is the drop box’s address. Nothing was typed.'
  if (EMAIL.test(text)) return 'Refused: that looks like an email address. The helper types made-up words only. Nothing was typed.'
  if (CARD.test(text)) return 'Refused: that looks like a card number. The helper types made-up words only. Nothing was typed.'
  if (PHONE.test(text)) return 'Refused: that looks like a phone number. The helper types made-up words only. Nothing was typed.'
  return null
}

/** Why the helper may not type in this field, or null. `f` is what the page says of the field. */
export function fieldRefusal(f) {
  const what = { password: 'a password', email: 'an email address', tel: 'a phone number' }[String(f.type || '').toLowerCase()]
  if (what) return `Refused: that is a field for ${what}. Nothing was typed.`
  const said = [f.label, f.aria, f.placeholder, f.name, f.id, f.autocomplete].filter(Boolean).join(' ')
  const m = said.match(NEVER_TYPE_IN)
  if (m) return `Refused: that field is for ${m[0].toLowerCase()}. The helper never types in a field for an email, a password, a card, a phone or an address. Nothing was typed.`
  return null
}

/** Why the helper may not click this, or null. `e`: its words, the link it is in, whether it sends a form, and what that form holds. */
export function clickRefusal(e) {
  const words = String(e.words || '')
  const m = words.match(NEVER_CLICK)
  if (m) return `Refused: "${short(words)}" (${m[0].toLowerCase()}) means paying, subscribing, signing in or up, or sending something, and the helper only looks. Nothing was clicked.`
  const link = String(e.href || '').replace(/^[a-z]+:\/\//i, '')
  if (link && NEVER_CLICK_LINK.test(link)) return `Refused: it leads to ${short(link)}, a page for signing in or up or for paying. Nothing was clicked.`
  const holds = String(e.holds || '').match(NEVER_TYPE_IN)
  if (e.submits && holds) return `Refused: it sends a form that has a field for ${holds[0].toLowerCase()}. Nothing was clicked.`
  return null
}

/** The steps of a walk, or why not. Whatever can be refused is refused here, before the page is opened. */
export function parseSteps(list, kept = {}) {
  if (list.length === 0) return { why: 'Give at least one step: click:<words>, choose:<words>, type:<field>=<made-up text>, wait:<seconds> or shot.' }
  if (list.length > MOST_STEPS) return { why: `A walk has ${MOST_STEPS} steps at most, and this one has ${list.length}.` }
  const steps = []
  for (const [i, raw] of list.entries()) {
    const at = `Step ${i + 1} (${short(raw)})`
    const [, kind, rest] = /^(click|choose|type|wait|shot)(?::([\s\S]*))?$/.exec(raw) ?? []
    if (!kind) return { why: `${at}: say click:<words>, choose:<words>, type:<field>=<made-up text>, wait:<seconds> or shot.` }
    if (kind === 'shot') {
      if (rest) return { why: `${at}: shot takes nothing after it.` }
      steps.push({ kind, raw })
    } else if (kind === 'wait') {
      const seconds = Number(rest)
      if (!(seconds > 0 && seconds <= MOST_WAIT)) return { why: `${at}: wait takes a number of seconds, ${MOST_WAIT} at most.` }
      steps.push({ kind, raw, seconds })
    } else if (kind === 'type') {
      const cut = (rest ?? '').indexOf('=')
      const field = cut > 0 ? rest.slice(0, cut).trim() : ''
      const text = cut > 0 ? rest.slice(cut + 1) : ''
      if (!field || !text || text.length > 500) return { why: `${at}: type:<the field's label>=<made-up text>, 500 characters at most.` }
      const no = typedRefusal(text, kept)
      if (no) return { why: `${at}: ${no}` }
      steps.push({ kind, raw, field, text })
    } else {
      const words = (rest ?? '').trim()
      if (!words || words.length > 200) return { why: `${at}: ${kind}:<the words on it>, 200 characters at most.` }
      const no = clickRefusal({ words })
      if (no) return { why: `${at}: ${no}` }
      steps.push({ kind, raw, words })
    }
  }
  return { steps }
}

// What the helper touches is found in a world of its own, apart from the page's scripts, so a page cannot change what it is told.
async function world(page) {
  const { frameTree } = await page.send('Page.getFrameTree')
  const { executionContextId } = await page.send('Page.createIsolatedWorld', { frameId: frameTree.frame.id, worldName: 'helper' })
  return async (code) => {
    const r = await page.send('Runtime.evaluate', { expression: `(()=>{${IN_WORLD}${code}})()`, returnByValue: true, contextId: executionContextId })
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? 'the page gave an error')
    return r.result.value
  }
}
const IN_WORLD = `
  const norm = (s) => String(s || '').replace(/\\s+/g, ' ').trim().toLowerCase()
  const seen = (el) => { const r = el.getBoundingClientRect(); const st = getComputedStyle(el); return r.width > 1 && r.height > 1 && st.visibility !== 'hidden' && st.display !== 'none' && Number(st.opacity) > 0.05 }
  const said = (el) => norm([el.innerText, el.getAttribute('aria-label'), el.getAttribute('title'), ['submit', 'button', 'reset', 'image'].includes(el.type) ? el.value : '', el.getAttribute('alt'),
    ...[...(el.labels || [])].map((l) => l.innerText), ...[...el.querySelectorAll('img[alt]')].map((i) => i.alt)].filter(Boolean).join(' ')).slice(0, 300)
`
const CLICKABLE = 'a[href], button, [role=button], [role=link], [role=tab], [role=menuitem], input[type=submit], input[type=button], input[type=image], summary'
const CHOOSABLE = 'label, option, [role=radio], [role=option], [role=checkbox], [role=menuitemradio], input[type=radio], input[type=checkbox], button, [role=button], li, a[href]'

/** Finds what to click or choose by its words: the same words first, then the deepest thing that shows them, then words that hold them. */
const pickCode = (kind, words) => `
  const want = norm(${JSON.stringify(words)})
  // A choice in a closed list has no size of its own: the list is what shows.
  const all = [...document.querySelectorAll(${JSON.stringify(kind === 'click' ? CLICKABLE : CHOOSABLE)})].filter((e) => seen(e.tagName === 'OPTION' ? e.closest('select') || e : e))
  let el = all.find((e) => said(e) === want)
  if (!el) el = [...document.body.querySelectorAll('*')].find((e) => norm(e.innerText) === want && seen(e) && ![...e.children].some((c) => norm(c.innerText) === want))
  if (!el) el = all.filter((e) => said(e).includes(want)).sort((a, b) => said(a).length - said(b).length)[0]
  if (!el) return null
  globalThis.picked = el
  const form = el.form || el.closest('form')
  const submits = !!form && (el.type === 'submit' || el.type === 'image' || (el.tagName === 'BUTTON' && !el.getAttribute('type')))
  const holds = form ? [...form.querySelectorAll('input, textarea')].map((f) => [f.type, f.name, f.id, f.getAttribute('autocomplete'), f.placeholder, f.getAttribute('aria-label')].join(' ')).join(' ') : ''
  const link = el.closest('a[href]')
  return { words: said(el) || norm(el.innerText).slice(0, 300), href: link ? link.href : '', submits, holds, option: el.tagName === 'OPTION' }`

/** Where to click what was picked, once it is in view, and whether something else lies over it. */
const AIM = `
  const el = globalThis.picked
  if (!el || !el.isConnected) return null
  el.closest('a[target]')?.removeAttribute('target')
  el.scrollIntoView({ block: 'center', inline: 'center' })
  const r = el.getBoundingClientRect()
  const x = r.left + r.width / 2, y = r.top + r.height / 2
  const hit = document.elementFromPoint(x, y)
  return { x, y, clear: !!hit && (hit === el || el.contains(hit) || hit.contains(el)), over: hit ? said(hit).slice(0, 80) : '' }`

const CHOOSE_OPTION = `
  const el = globalThis.picked, list = el.closest('select')
  if (!list) return false
  list.value = el.value
  list.dispatchEvent(new Event('input', { bubbles: true }))
  list.dispatchEvent(new Event('change', { bubbles: true }))
  return true`

/** Finds a field by its label, the words in it, or its name. */
const fieldCode = (label) => `
  const want = norm(${JSON.stringify(label)})
  const skip = ['hidden', 'submit', 'button', 'reset', 'image', 'checkbox', 'radio', 'file', 'range', 'color']
  const all = [...document.querySelectorAll('input, textarea, select, [contenteditable]')].filter((e) => seen(e) && !(e.tagName === 'INPUT' && skip.includes(e.type)) && e.getAttribute('contenteditable') !== 'false')
  const byIds = (ids) => String(ids || '').split(/\\s+/).map((i) => (i && document.getElementById(i)?.innerText) || '').join(' ')
  const names = (e) => ({ label: norm([...(e.labels || [])].map((l) => l.innerText).join(' ') + ' ' + byIds(e.getAttribute('aria-labelledby'))), aria: norm(e.getAttribute('aria-label')), placeholder: norm(e.getAttribute('placeholder')), name: norm(e.getAttribute('name')), id: norm(e.id) })
  const fits = (e, same) => Object.values(names(e)).some((v) => v && (same ? v === want : v.includes(want)))
  const el = all.find((e) => fits(e, true)) || all.find((e) => fits(e, false))
  if (!el) return null
  globalThis.picked = el
  return { tag: el.tagName.toLowerCase(), type: el.tagName === 'INPUT' ? el.type : el.tagName.toLowerCase(), autocomplete: norm(el.getAttribute('autocomplete')), ...names(el) }`

const FOCUS = `
  const el = globalThis.picked
  if (!el || !el.isConnected) return false
  el.scrollIntoView({ block: 'center' })
  el.focus()
  if (el.select) el.select()
  else { const r = document.createRange(); r.selectNodeContents(el); getSelection().removeAllRanges(); getSelection().addRange(r) }
  return document.activeElement === el`

class StepStopped extends Error {}

async function walk(url, prefix, list) {
  if (!/^https?:\/\//i.test(url || '') || !prefix || list.length === 0) stop('Give an address, a file prefix such as /tmp/brief/quiz, and the steps.')
  let kept = {}
  try {
    kept = JSON.parse(readFileSync(KEPT, 'utf8'))
  } catch {}
  const { steps, why } = parseSteps(list, kept)
  if (why) stop(`Nothing was opened. ${why}`)
  const base = briefFile(prefix.replace(/\.jpe?g$/i, ''))
  const page = await openPage()
  const began = Date.now()
  let shots = 0
  const snap = async () => {
    const file = `${base}-${++shots}.jpg`
    const r = await page.send('Page.captureScreenshot', { format: 'jpeg', quality: 80 })
    writeFileSync(file, Buffer.from(r.data, 'base64'))
    return `saved ${file} (${Math.round(statSync(file).size / 1024)} KB)`
  }
  const click = async (run, s) => {
    const it = await run(pickCode(s.kind, s.words))
    if (!it) throw new StepStopped(`nothing on the page shows the words "${short(s.words)}".`)
    const no = clickRefusal(it)
    if (no) throw new StepStopped(no)
    if (it.option) {
      if (!(await run(CHOOSE_OPTION))) throw new StepStopped('that choice is in a list that could not be set.')
    } else {
      const aim = await run(AIM)
      if (!aim) throw new StepStopped('it went from the page before it could be clicked.')
      if (!aim.clear) throw new StepStopped(`something else lies over it${aim.over ? `: "${aim.over}"` : ''}. Nothing was clicked.`)
      for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) {
        await page.send('Input.dispatchMouseEvent', { type, x: aim.x, y: aim.y, button: type === 'mouseMoved' ? 'none' : 'left', clickCount: type === 'mouseMoved' ? 0 : 1 })
      }
    }
    await sleep(300)
    await page.settle(Date.now() + AFTER_CLICK)
    return `${s.kind === 'click' ? 'clicked' : 'chose'} "${short(it.words)}", ${await snap()}`
  }
  const type = async (run, s) => {
    const f = await run(fieldCode(s.field))
    if (!f) throw new StepStopped(`no field on the page is called "${short(s.field)}".`)
    if (f.tag === 'select') throw new StepStopped('that is a list: use choose: with the words of the choice.')
    const no = fieldRefusal(f)
    if (no) throw new StepStopped(no)
    if (!(await run(FOCUS))) throw new StepStopped('the page moved away from that field. Nothing was typed.')
    await page.send('Input.insertText', { text: s.text })
    await sleep(300)
    return `typed ${s.text.length} characters in "${short(f.label || f.aria || f.placeholder || f.name || f.id)}"`
  }
  try {
    await page.go(url)
    for (const [i, s] of steps.entries()) {
      const at = `Step ${i + 1} (${short(s.raw)})`
      if (Date.now() - began > MOST_WALK) {
        console.error(`${at}: not started. A walk has ${MOST_WALK / 60_000} minutes at most. The page as it is now is below.`)
        process.exitCode = 1
        break
      }
      try {
        let done = ''
        if (s.kind === 'shot') done = await snap()
        else if (s.kind === 'wait') {
          await sleep(s.seconds * 1000)
          done = `waited ${s.seconds} seconds`
        } else if (s.kind === 'type') done = await type(await world(page), s)
        else done = await click(await world(page), s)
        console.log(`${at}: ${done}.`)
      } catch (e) {
        if (!(e instanceof StepStopped)) throw e
        console.error(`${at}: stopped. ${e.message} The page as it is now is below.`)
        process.exitCode = 1
        break
      }
    }
    console.log('')
    await show(page)
  } finally {
    page.close()
  }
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

// Run from the command line, it does what it is told. Imported (by its checks), it does nothing.
const direct = process.argv[1] !== undefined && resolve(process.argv[1]).toLowerCase() === fileURLToPath(import.meta.url).toLowerCase()
if (direct) {
  const [cmd, ...rest] = process.argv.slice(2)
  const full = rest.includes('--full')
  const args = rest.filter((a) => a !== '--full')
  try {
    if (cmd === 'setup') setup()
    else if (cmd === 'text') await text(args[0])
    else if (cmd === 'shot') await shot(args[0], args[1], Math.max(320, Math.min(2400, Number(args[2]) || 1200)), full)
    else if (cmd === 'get') await get(args[0], args[1])
    else if (cmd === 'walk') await walk(rest[0], rest[1], rest.slice(2))
    else if (cmd === 'ticket') {
      if (!/^[A-Za-z0-9_-]{20,80}$/.test(args[0] || '') || !/^(https:\/\/|http:\/\/(localhost|127\.0\.0\.1):\d+\/)/.test(args[1] || '')) stop('Give the word and the address exactly as you were given them.')
      writeFileSync(KEPT, JSON.stringify({ word: args[0], address: args[1] }))
      console.log('Kept for this run.')
    } else if (cmd === 'drop') await drop(args[0], args[1], args[2], args[3])
    else stop('setup | text <url> | shot <url> <file.jpg> [width] [--full] | get <url> <file> | walk <url> <file-prefix> <step>... | ticket <word> <address> | drop file <file> <caption> <page> | drop notes <file.md>')
  } catch (e) {
    if (!(e instanceof Stopped)) {
      console.error(`It did not work: ${e instanceof Error ? e.message : e}`)
      process.exitCode = 1
    }
  }
}
