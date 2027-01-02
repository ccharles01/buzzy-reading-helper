// The walk's locks: what the helper may never type, type in, or click. `node --test tools/web.test.mjs` runs them. Every value here is made up.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { briefFile, clickRefusal, fieldRefusal, parseSteps, typedRefusal } from './web.mjs'

const KEPT = { word: 'Zq3xV9mK2pL8rT5wY1nB7cD4fG6hJ0aS_-eU', address: 'https://example.test/api/mcp/drop' }

test('made-up words may be typed; the ticket’s word, an email, a card or a phone number may not', () => {
  for (const ok of ['Alex', 'I like long walks by the sea', '25', 'Kuala Lumpur']) assert.equal(typedRefusal(ok, KEPT), null, ok)
  assert.match(typedRefusal(`hello ${KEPT.word}`, KEPT) ?? '', /ticket’s word/)
  assert.match(typedRefusal(KEPT.address, KEPT) ?? '', /drop box’s address/)
  assert.match(typedRefusal('someone@example.com', KEPT) ?? '', /email/)
  assert.match(typedRefusal('4242 4242 4242 4242', KEPT) ?? '', /card/)
  assert.match(typedRefusal('4242-4242-4242-4242', KEPT) ?? '', /card/)
  assert.match(typedRefusal('+60 12-345 6789', KEPT) ?? '', /phone/)
  assert.match(typedRefusal('(555) 123-4567', KEPT) ?? '', /phone/)
})

test('a field for an email, a password, a card, a phone or an address is never typed in', () => {
  for (const f of [{ type: 'password' }, { type: 'email' }, { type: 'tel' }, { type: 'text', name: 'user_email' }, { type: 'text', label: 'phone number' }, { type: 'text', autocomplete: 'cc-number' }, { type: 'text', placeholder: 'CVV' }, { type: 'text', label: 'street address' }, { type: 'text', label: 'card number' }])
    assert.match(fieldRefusal(f) ?? '', /^Refused/, JSON.stringify(f))
  for (const ok of [{ type: 'text', label: 'your first name' }, { type: 'text', placeholder: 'favourite colour' }, { type: 'textarea', label: 'describe your perfect date' }, { type: 'number', name: 'age' }])
    assert.equal(fieldRefusal(ok), null, JSON.stringify(ok))
})

test('words that pay, subscribe, sign in or up, or send are never clicked; a quiz’s own buttons are', () => {
  for (const w of ['Join Waitlist', 'Sign up free', 'Sign in', 'Log in', 'Login', 'Subscribe', 'Buy now', 'Checkout', 'Add to cart', 'Post comment', 'Send', 'Publish', 'Share my result', 'Continue with Google', 'Start free trial', 'Create an account', 'Upgrade', 'Pay $9.99'])
    assert.match(clickRefusal({ words: w.toLowerCase() }) ?? '', /^Refused/, w)
  for (const ok of ['Next', 'Back', 'See my result', 'Start the quiz', 'A quiet dinner at home', 'Submit', 'Accept cookies', 'Show more', 'Posts', 'Shareholders'])
    assert.equal(clickRefusal({ words: ok.toLowerCase() }), null, ok)
  assert.match(clickRefusal({ words: 'continue', href: 'https://example.com/login?next=/quiz' }) ?? '', /leads to/)
  assert.match(clickRefusal({ words: 'go', href: 'https://shop.example/checkout' }) ?? '', /leads to/)
  assert.equal(clickRefusal({ words: 'next', href: 'https://example.com/quiz/step-2' }), null)
  assert.match(clickRefusal({ words: 'next', submits: true, holds: 'text name  email email  ' }) ?? '', /sends a form/)
  assert.equal(clickRefusal({ words: 'next', submits: true, holds: 'radio answer q1  ' }), null)
  assert.equal(clickRefusal({ words: 'next', submits: false, holds: 'password' }), null, 'a button that sends nothing is judged by its words')
})

test('a walk is checked whole before the page is opened', () => {
  assert.deepEqual(parseSteps(['click:Start', 'choose:A quiet dinner', 'type:Your name=Alex', 'wait:2', 'shot'], KEPT).steps?.map((s) => s.kind), ['click', 'choose', 'type', 'wait', 'shot'])
  assert.match(parseSteps([], KEPT).why ?? '', /at least one step/)
  assert.match(parseSteps(Array(41).fill('shot'), KEPT).why ?? '', /40 steps at most/)
  assert.match(parseSteps(['press:Enter'], KEPT).why ?? '', /Step 1/)
  assert.match(parseSteps(['click:Next', 'type:Name=me@example.com'], KEPT).why ?? '', /Step 2.*email/)
  assert.match(parseSteps(['click:Next', 'click:Sign up free'], KEPT).why ?? '', /Step 2.*Refused/)
  assert.match(parseSteps([`type:Name=${KEPT.word}`], KEPT).why ?? '', /ticket’s word/)
  assert.match(parseSteps(['wait:99'], KEPT).why ?? '', /30 at most/)
  assert.match(parseSteps(['type:Name'], KEPT).why ?? '', /type:/)
  assert.match(parseSteps(['shot:now'], KEPT).why ?? '', /nothing after/)
})

test('files are written in /tmp/brief only, so nothing fetched can write over the helper’s tools', () => {
  assert.ok(briefFile('/tmp/brief/quiz-1.jpg').endsWith('quiz-1.jpg'))
  for (const bad of ['tools/web.mjs', '/tmp/brief/../x.jpg', '/tmp/briefing/x.jpg', '/tmp/brief', '.claude/check.py', ''])
    assert.throws(() => briefFile(bad), /Files go in \/tmp\/brief/, bad)
  process.exitCode = 0 // each refusal above marks the command as failed, as it should on the command line
})
