// Demo mode: a scripted team run for when no Claude credentials are set up.
// The agents' WORDS are scripted, but every step runs through the same tools as
// the AI team, so the claims, overlap, messages, files and finishes are real.

const UI_HTML = `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>Checkout</title><link rel="stylesheet" href="checkout.css"></head>
<body>
  <form id="discount">
    <label for="code">Discount code</label>
    <input id="code" name="code" placeholder="SAVE10" autocomplete="off">
    <button>Apply</button>
    <p id="msg" role="status"></p>
  </form>
  <script>
    document.getElementById('discount').addEventListener('submit', async (e) => {
      e.preventDefault();
      const code = document.getElementById('code').value.trim();
      const res = await fetch('/api/cart/discount', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) });
      const data = await res.json();
      document.getElementById('msg').textContent = res.ok ? \`\${data.percent}% off applied\` : data.error;
    });
  </script>
</body>
</html>
`;

const UI_CSS = `form { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; font-family: system-ui; }
input { padding: 8px; border: 1px solid #ccc; border-radius: 6px; }
button { padding: 8px 14px; border: 0; border-radius: 6px; background: #4f46e5; color: #fff; }
#msg { width: 100%; margin: 0; color: #555; }
`;

const API_JS = `// POST /api/cart/discount  { code }  ->  200 { percent } | 400 { error }
const CODES = { SAVE10: { percent: 10, expires: '2099-12-31' }, OLD20: { percent: 20, expires: '2020-01-01' } };
const MAX_PERCENT = 50;

export function applyDiscount(code, today = new Date()) {
  const entry = CODES[String(code ?? '').toUpperCase()];
  if (!entry) return { status: 400, body: { error: 'Unknown code' } };
  if (new Date(entry.expires) < today) return { status: 400, body: { error: 'This code has expired' } };
  return { status: 200, body: { percent: Math.min(entry.percent, MAX_PERCENT) } };
}
`;

const TEST_JS = `import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyDiscount } from '../src/api/discount.js';

test('valid code gives its percent', () => assert.deepEqual(applyDiscount('save10').body, { percent: 10 }));
test('expired code is refused', () => assert.equal(applyDiscount('OLD20').status, 400));
test('unknown code is refused', () => assert.equal(applyDiscount('NOPE').status, 400));
`;

const chat = (agent, text) => ({ agent, tool: 'post_chat', input: { text } });

export const DEMO_STEPS = [
  chat('lead', 'Morning team 👋 Goal from @you: discount codes at checkout. Plan: @backend builds POST /api/cart/discount, @frontend adds the code field, @qa writes tests. I\'ll write the spec.'),
  { agent: 'lead', tool: 'claim_task', input: { task_id: 'discount-spec', title: 'Discount code spec', files: ['docs/discounts.md'] } },
  { agent: 'lead', tool: 'record_update', input: { task_id: 'discount-spec', kind: 'decision', content: 'Percent codes only, max 50%, expired codes refused. API: POST /api/cart/discount {code} -> {percent} or 400 {error}.' } },
  { agent: 'frontend', tool: 'claim_task', input: { task_id: 'discount-ui', title: 'Discount field on checkout', files: ['src/ui/checkout.html', 'src/ui/checkout.css'] } },
  chat('frontend', 'On it. Taking the checkout page and its CSS.'),
  { agent: 'backend', tool: 'claim_task', input: { task_id: 'discount-api', title: 'Discount endpoint', files: ['src/api/discount.js', 'src/ui/checkout.html'] } },
  chat('backend', 'Oops, Concord says @frontend already owns checkout.html. I only wanted to add the fetch call there.'),
  { agent: 'backend', tool: 'message_agent', input: { to: 'frontend', text: 'Can you add the fetch to /api/cart/discount in checkout.html? I\'ll drop my claim on it and stick to src/api.' } },
  { agent: 'backend', tool: 'release_task', input: { task_id: 'discount-api' } },
  { agent: 'backend', tool: 'claim_task', input: { task_id: 'discount-api-v2', title: 'Discount endpoint', files: ['src/api/discount.js'] } },
  chat('frontend', '@backend yes, I\'ll wire the fetch. Overlap sorted 🙌'),
  { agent: 'backend', tool: 'write_file', input: { path: 'src/api/discount.js', content: API_JS } },
  chat('backend', 'Contract: POST /api/cart/discount {code} → 200 {percent} or 400 {error}. SAVE10 works; OLD20 is expired for testing.'),
  { agent: 'frontend', tool: 'write_file', input: { path: 'src/ui/checkout.html', content: UI_HTML } },
  { agent: 'frontend', tool: 'write_file', input: { path: 'src/ui/checkout.css', content: UI_CSS } },
  { agent: 'qa', tool: 'claim_task', input: { task_id: 'discount-tests', title: 'Tests for discount codes', files: ['test/discount.test.js'] } },
  { agent: 'qa', tool: 'write_file', input: { path: 'test/discount.test.js', content: TEST_JS } },
  chat('qa', 'Tests cover a valid code, an expired code and an unknown code. @backend nice touch capping at 50%.'),
  { agent: 'backend', tool: 'finish_task', input: { task_id: 'discount-api-v2', summary: 'POST /api/cart/discount with expiry and 50% cap' } },
  { agent: 'frontend', tool: 'finish_task', input: { task_id: 'discount-ui', summary: 'Discount field with live result message' } },
  { agent: 'qa', tool: 'finish_task', input: { task_id: 'discount-tests', summary: '3 tests for the discount endpoint' } },
  { agent: 'lead', tool: 'finish_task', input: { task_id: 'discount-spec', summary: 'Spec and API decision recorded' } },
  chat('lead', 'All four tasks are review-ready. @you, the files are in the workspace. Want us to take on anything next?'),
];

/** A scripted answer when the human chats in demo mode. Honest about being a demo. */
export function demoReply(text) {
  const m = String(text).match(/@(lead|frontend|backend|qa)\b/i);
  const from = m ? m[1].toLowerCase() : 'lead';
  return { from, text: `Thanks @you! (Demo mode: our replies are scripted. Run "ant auth login" or set ANTHROPIC_API_KEY and restart to talk to real Claude agents.)` };
}
