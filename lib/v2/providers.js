// The AI behind a customer's LINE assistant: one tool loop, three providers.
//   anthropic  Claude through the official SDK, with the customer's own key
//   gemini     Gemini through its REST API (generateContent + function calling)
//   openai     OpenAI through Chat Completions. Written against the OpenAI-compatible
//              shape, so another provider that speaks it is one line in COMPAT below.
// Both get the same tools (described once, Anthropic-style, in lib/v2/agent.js)
// and return { text, inTok, outTok, refusal }. Keys come in decrypted from
// lib/v2/connector.js and are never logged.
const MAX_TURNS = 6;
const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
// Server-side refusal fallbacks exist only on these models (Anthropic docs).
const FALLBACK_MODELS = new Set(['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-opus-5', 'claude-fable-5-2', 'claude-fable-5-1']);
const COMPAT = {
  openai: { label: 'OpenAI', base: () => process.env.OPENAI_API_BASE || 'https://api.openai.com/v1' },
};
const LABEL = { anthropic: 'Anthropic', gemini: 'Gemini', openai: 'OpenAI' };
const GEMINI_BASE = () => (process.env.GEMINI_API_BASE || 'https://generativelanguage.googleapis.com').replace(/\/$/, '');

// A short, safe reason for the admin screen. Never echoes the key.
function why(provider, status, message) {
  const s = Number(status) || 0;
  if (s === 401 || s === 403 || /api key|permission|unauthori[sz]ed|invalid x-api-key/i.test(message || '')) return 'API key ไม่ถูกต้อง หรือไม่มีสิทธิ์ใช้รุ่นนี้';
  if (s === 404) return 'ไม่พบรุ่น AI นี้ ตรวจชื่อรุ่น';
  if (s === 429) return 'เกินโควตาหรือเครดิตของบัญชี AI นี้';
  if (s === 400 && /credit|billing/i.test(message || '')) return 'บัญชี AI นี้เครดิตหมดหรือยังไม่ได้ตั้งการชำระเงิน';
  if (s >= 500) return `${LABEL[provider] || 'AI'} ขัดข้องชั่วคราว ลองใหม่อีกครั้ง`;
  return 'เรียก AI ไม่สำเร็จ';
}

// ---------- Anthropic ----------
function anthropicClient(key) {
  const Anthropic = require('@anthropic-ai/sdk');
  return new Anthropic({ apiKey: key, timeout: 60000, maxRetries: 2 });
}
function anthropicParams(model) {
  return FALLBACK_MODELS.has(model) ? { betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' } : {};
}
async function anthropicChat({ key, model, system, tools, question, runTool }) {
  const c = anthropicClient(key);
  const messages = [{ role: 'user', content: question }];
  let inTok = 0, outTok = 0;
  for (let turn = 0; turn < MAX_TURNS; turn++) {
    const res = await c.beta.messages.create({
      model, max_tokens: 4000, system, tools, output_config: { effort: 'low' }, messages, ...anthropicParams(model),
    });
    inTok += num(res.usage && res.usage.input_tokens);
    outTok += num(res.usage && res.usage.output_tokens);
    if (res.stop_reason === 'refusal') return { text: '', inTok, outTok, refusal: true };
    if (res.stop_reason === 'tool_use') {
      messages.push({ role: 'assistant', content: res.content });
      const results = [];
      for (const b of res.content) {
        if (b.type !== 'tool_use') continue;
        const out = await runTool(b.name, b.input || {});
        results.push({ type: 'tool_result', tool_use_id: b.id, content: JSON.stringify(out).slice(0, 20000), ...(out && out.error ? { is_error: true } : {}) });
      }
      messages.push({ role: 'user', content: results });
      continue;
    }
    if (res.stop_reason === 'pause_turn') { messages.push({ role: 'assistant', content: res.content }); continue; }
    return { text: res.content.filter((b) => b.type === 'text').map((b) => b.text).join('\n').trim(), inTok, outTok };
  }
  return { text: '', inTok, outTok, tooLong: true };
}

// ---------- Gemini ----------
// Gemini takes an OpenAPI subset: no additionalProperties, and no empty object.
function geminiSchema(s) {
  if (!s || typeof s !== 'object') return s;
  const out = {};
  for (const [k, v] of Object.entries(s)) {
    if (k === 'additionalProperties') continue;
    if (k === 'properties') out.properties = Object.fromEntries(Object.entries(v).map(([pk, pv]) => [pk, geminiSchema(pv)]));
    else out[k] = v;
  }
  return out;
}
function geminiTools(tools) {
  return [{
    functionDeclarations: tools.map((t) => {
      const props = t.input_schema && t.input_schema.properties;
      return { name: t.name, description: t.description, ...(props && Object.keys(props).length ? { parameters: geminiSchema(t.input_schema) } : {}) };
    }),
  }];
}
async function geminiCall(key, model, body) {
  const res = await fetch(`${GEMINI_BASE()}/v1beta/models/${encodeURIComponent(model)}:generateContent`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(60000),
  });
  const j = await res.json().catch(() => null);
  if (!res.ok) throw Object.assign(new Error((j && j.error && j.error.message) || `Gemini ${res.status}`), { status: res.status });
  return j || {};
}
async function geminiChat({ key, model, system, tools, question, runTool }) {
  const contents = [{ role: 'user', parts: [{ text: question }] }];
  let inTok = 0, outTok = 0;
  for (let turn = 0; turn < MAX_TURNS; turn++) {
    const j = await geminiCall(key, model, { systemInstruction: { parts: [{ text: system }] }, contents, tools: geminiTools(tools) });
    inTok += num(j.usageMetadata && j.usageMetadata.promptTokenCount);
    outTok += num(j.usageMetadata && j.usageMetadata.candidatesTokenCount);
    if (j.promptFeedback && j.promptFeedback.blockReason) return { text: '', inTok, outTok, refusal: true };
    const cand = (j.candidates || [])[0];
    if (!cand) return { text: '', inTok, outTok };
    if (['SAFETY', 'PROHIBITED_CONTENT', 'BLOCKLIST', 'SPII'].includes(cand.finishReason)) return { text: '', inTok, outTok, refusal: true };
    const parts = (cand.content && cand.content.parts) || [];
    const calls = parts.filter((p) => p.functionCall);
    if (calls.length) {
      contents.push({ role: 'model', parts });
      const responses = [];
      for (const p of calls) {
        const out = await runTool(p.functionCall.name, p.functionCall.args || {});
        // Gemini wants an object; keep it to the same size limit as Claude's.
        const s = JSON.stringify(out);
        responses.push({ functionResponse: { name: p.functionCall.name, response: s.length > 20000 ? { result: s.slice(0, 20000) } : out } });
      }
      contents.push({ role: 'user', parts: responses });
      continue;
    }
    return { text: parts.filter((p) => typeof p.text === 'string' && !p.thought).map((p) => p.text).join('\n').trim(), inTok, outTok };
  }
  return { text: '', inTok, outTok, tooLong: true };
}

// ---------- OpenAI-compatible (Chat Completions) ----------
async function compatCall(provider, key, body) {
  const res = await fetch(`${COMPAT[provider].base().replace(/\/$/, '')}/chat/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(60000),
  });
  const j = await res.json().catch(() => null);
  if (!res.ok) throw Object.assign(new Error((j && j.error && j.error.message) || `${provider} ${res.status}`), { status: res.status });
  return j || {};
}
const compatTools = (tools) => tools.map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.input_schema || { type: 'object', properties: {} } } }));
function parseArgs(s) { try { const v = JSON.parse(s || '{}'); return v && typeof v === 'object' && !Array.isArray(v) ? v : null; } catch (e) { return null; } }
async function compatChat({ provider, key, model, system, tools, question, runTool }) {
  const messages = [{ role: 'system', content: system }, { role: 'user', content: question }];
  let inTok = 0, outTok = 0;
  for (let turn = 0; turn < MAX_TURNS; turn++) {
    const j = await compatCall(provider, key, { model, messages, tools: compatTools(tools), tool_choice: 'auto', max_completion_tokens: 4000 });
    inTok += num(j.usage && j.usage.prompt_tokens);
    outTok += num(j.usage && j.usage.completion_tokens);
    const ch = (j.choices || [])[0];
    if (!ch || !ch.message) return { text: '', inTok, outTok };
    const m = ch.message;
    if (m.refusal || ch.finish_reason === 'content_filter') return { text: '', inTok, outTok, refusal: true };
    if (Array.isArray(m.tool_calls) && m.tool_calls.length) {
      messages.push({ role: 'assistant', content: m.content || null, tool_calls: m.tool_calls });
      for (const c of m.tool_calls) {
        const args = parseArgs(c.function && c.function.arguments);
        const out = !c.function || !c.function.name ? { error: 'tool call had no function name' } : args ? await runTool(c.function.name, args) : { error: 'arguments were not valid JSON' };
        messages.push({ role: 'tool', tool_call_id: c.id, content: JSON.stringify(out).slice(0, 20000) });
      }
      continue;
    }
    return { text: String(m.content || '').trim(), inTok, outTok };
  }
  return { text: '', inTok, outTok, tooLong: true };
}

async function chat(opts) {
  try {
    if (COMPAT[opts.provider]) return await compatChat(opts);
    return opts.provider === 'gemini' ? await geminiChat(opts) : await anthropicChat(opts);
  } catch (e) {
    console.error(`v2 ${opts.provider} failed:`, e.status || '', String(e.message || '').slice(0, 200));
    return { text: '', inTok: 0, outTok: 0, error: why(opts.provider, e.status, e.message) };
  }
}

// One tiny call to check a key and a model.
async function ping(provider, key, model) {
  try {
    if (COMPAT[provider]) {
      const j = await compatCall(provider, key, { model, messages: [{ role: 'user', content: 'ตอบคำเดียวว่า OK' }], max_completion_tokens: 200 });
      return { ok: !!(j.choices && j.choices.length), note: 'ใช้ได้' };
    }
    if (provider === 'gemini') {
      const j = await geminiCall(key, model, { contents: [{ role: 'user', parts: [{ text: 'ตอบคำเดียวว่า OK' }] }] });
      return { ok: !!(j.candidates && j.candidates.length), note: 'ใช้ได้' };
    }
    const res = await anthropicClient(key).messages.create({ model, max_tokens: 1024, output_config: { effort: 'low' }, messages: [{ role: 'user', content: 'ตอบคำเดียวว่า OK' }] });
    return { ok: !!res, note: 'ใช้ได้' };
  } catch (e) {
    return { ok: false, note: why(provider, e.status, e.message) };
  }
}

module.exports = { chat, ping, _internals: { geminiTools, geminiSchema, compatTools, parseArgs, why } };
