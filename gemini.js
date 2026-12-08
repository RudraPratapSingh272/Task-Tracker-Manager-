/**
 * AI provider: Google Gemini, with Snoopy's built-in agent as fallback.
 *  - chatTurn():  text chat with function calling (generateContent → fallback models → local agent)
 *  - liveToken(): single-use ephemeral token for Gemini Live in the browser
 * The permanent API key never leaves the server.
 */
import { config } from '../config.js';
import { q, qVal, qAll } from '../db.js';
import { functionDeclarations, systemInstruction, executeTool } from './tools.js';
import { localAgent } from './local-agent.js';

export class AiError extends Error {
  constructor(message, status = 502) { super(message); this.status = status; }
}

// Models that recently failed (overload, quota, timeout) are skipped until this time.
const cooldownUntil = new Map();
const MODEL_COOLDOWN_MS = 3 * 60 * 1000;

export const aiConfigured = () => !!config.ai.apiKey && config.ai.apiKey !== 'CHANGE_ME';

async function gemini(path, body, timeoutMs = config.ai.timeoutMs) {
  if (!aiConfigured()) throw new AiError('The AI assistant is not configured yet. An administrator must set GEMINI_API_KEY in .env.', 503);
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  let res;
  try {
    res = await fetch(`${config.ai.apiBase}/${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': config.ai.apiKey },
      body: JSON.stringify(body),
      signal: ctrl.signal,
    });
  } catch (e) {
    const err = new AiError(e.name === 'AbortError' ? 'The AI service took too long to respond. Please try again.' : 'Could not reach the AI service: ' + e.message);
    err.unavailable = true;
    throw err;
  } finally {
    clearTimeout(timer);
  }
  const json = await res.json().catch(() => null);
  if (!res.ok || !json) {
    const msg = json?.error?.message || `HTTP ${res.status}`;
    console.error(`[gemini ${res.status}] ${path}: ${msg}`);
    let err;
    if (res.status === 429) err = new AiError('The AI service is busy (rate limit). Please try again in a moment.', 429);
    else if (res.status === 401 || res.status === 403) err = new AiError('The AI API key was rejected. Please check the configuration.', 502);
    else err = new AiError('The AI service returned an error: ' + msg, 502);
    err.httpStatus = res.status;
    // Overload, quota, outage, bad key or unknown model: worth trying another model / the built-in agent.
    err.unavailable = res.status === 429 || res.status >= 500 || res.status === 401 || res.status === 403 || res.status === 404;
    throw err;
  }
  return json;
}

// ---------------------------------------------------------------- conversation storage
export async function chatConversation(u, convId) {
  if (convId && (await qVal('SELECT 1 FROM chat_conversations WHERE id = ? AND user_id = ?', [convId, u.id]))) return Number(convId);
  const title = 'Conversation ' + new Date().toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
  const r = await q('INSERT INTO chat_conversations (user_id, title) VALUES (?, ?)', [u.id, title]);
  return r.insertId;
}

export async function chatStore(convId, role, content, mode = 'text') {
  await q('INSERT INTO chat_messages (conversation_id, role, content, input_mode) VALUES (?,?,?,?)', [convId, role, content, mode === 'voice' ? 'voice' : 'text']);
  await q('UPDATE chat_conversations SET updated_at = NOW() WHERE id = ?', [convId]);
}

/**
 * Rebuild Gemini `contents` from stored history. Tool rounds are stored with
 * the model's raw content (including thought signatures) so they replay exactly.
 */
async function historyContents(convId, limit = 40) {
  const rows = (await qAll(`SELECT role, content FROM chat_messages WHERE conversation_id = ? ORDER BY id DESC LIMIT ${limit}`, [convId])).reverse();
  while (rows.length && rows[0].role !== 'user') rows.shift();
  const contents = [];
  for (const r of rows) {
    if (r.role === 'user') contents.push({ role: 'user', parts: [{ text: r.content }] });
    else if (r.role === 'assistant') contents.push({ role: 'model', parts: [{ text: r.content }] });
    else {
      try {
        const tool = JSON.parse(r.content);
        if (tool.model && tool.responses) {
          contents.push(tool.model);
          contents.push({ role: 'user', parts: tool.responses });
        }
      } catch { /* skip corrupt row */ }
    }
  }
  // Gemini requires alternating roles: merge consecutive same-role turns.
  const out = [];
  for (const c of contents) {
    const last = out[out.length - 1];
    if (last && last.role === c.role) last.parts = [...last.parts, ...c.parts];
    else out.push({ role: c.role, parts: [...c.parts] });
  }
  return out;
}

/**
 * One user message → reply. Tries the configured Gemini model, then the
 * fallback models (e.g. when the main model is overloaded), and finally
 * Snoopy's built-in agent so the assistant keeps working without Gemini.
 * Returns { reply, actions, data_changed, conversation_id, engine }
 */
export async function chatTurn(u, message, convId, mode = 'text') {
  convId = await chatConversation(u, convId);
  await chatStore(convId, 'user', message, mode);

  if (aiConfigured()) {
    const all = [...new Set([config.ai.textModel, ...config.ai.fallbackModels])];
    // Skip models that failed in the last few minutes (e.g. overloaded), unless all of them did.
    const fresh = all.filter((m) => !(cooldownUntil.get(m) > Date.now()));
    const models = fresh.length ? fresh : all;
    for (const [i, model] of models.entries()) {
      const state = { actions: [], changed: false };
      try {
        // Don't make the user wait long on a model when a backup exists
        const timeout = i < models.length - 1 ? 20000 : config.ai.timeoutMs;
        const out = await geminiTurn(u, message, convId, mode, model, state, timeout);
        cooldownUntil.delete(model);
        return { ...out, conversation_id: convId, engine: model };
      } catch (e) {
        if (state.actions.length) {
          // Some actions already ran – never repeat them; report what was done.
          const text = 'The AI service stopped responding midway. Completed so far: '
            + state.actions.map((a) => `${a.name.replace(/_/g, ' ')} → ${a.result.ok ? 'done' : a.result.error || 'failed'}`).join('; ');
          await chatStore(convId, 'assistant', text, mode);
          return { reply: text, actions: state.actions, data_changed: state.changed, conversation_id: convId, engine: model };
        }
        if (!(e instanceof AiError)) throw e;
        if (e.unavailable) cooldownUntil.set(model, Date.now() + MODEL_COOLDOWN_MS);
        console.warn(`[ai] ${model} unavailable (${e.httpStatus || ''} ${e.message}) – trying next engine`);
      }
    }
  }
  if (!config.ai.localAgent) throw new AiError('The AI service is unavailable right now. Please try again shortly.', 503);
  const out = await localAgent(u, message, convId, mode);
  await chatStore(convId, 'assistant', out.reply, mode);
  return { ...out, conversation_id: convId, engine: 'snoopy-local' };
}

/** Gemini generateContent + function-calling loop for one model. */
async function geminiTurn(u, message, convId, mode, model, state, timeout) {
  const contents = await historyContents(convId);
  const system = await systemInstruction(u, 'text');
  const tools = [{ functionDeclarations: functionDeclarations() }];
  const max = config.ai.maxToolRounds;

  for (let round = 0; round <= max; round++) {
    const resp = await gemini(`models/${model}:generateContent`, {
      systemInstruction: { parts: [{ text: system }] },
      contents,
      tools,
      toolConfig: { functionCallingConfig: { mode: 'AUTO' } },
      generationConfig: { temperature: 0.3 },
    }, timeout);
    const cand = resp.candidates?.[0];
    const modelContent = cand?.content;
    if (!modelContent?.parts?.length) {
      const reason = cand?.finishReason || resp.promptFeedback?.blockReason || 'empty response';
      throw new AiError(`The AI could not produce a reply (${reason}). Please rephrase.`);
    }
    modelContent.role = 'model';
    const calls = modelContent.parts.filter((p) => p.functionCall);

    if (!calls.length) {
      let text = modelContent.parts.filter((p) => !p.thought && p.text).map((p) => p.text).join('').trim();
      if (!text) text = state.actions.length ? 'Done.' : "Sorry, I didn't catch that. Could you rephrase?";
      await chatStore(convId, 'assistant', text, mode);
      return { reply: text, actions: state.actions, data_changed: state.changed };
    }
    if (round === max) break;

    const responses = [];
    for (const part of calls) {
      const fc = part.functionCall;
      const args = fc.args && typeof fc.args === 'object' ? { ...fc.args } : {};
      if (fc.name === 'create_task' && !args.original_instruction) args.original_instruction = message;
      const result = await executeTool(fc.name, args, u, mode === 'voice' ? 'voice' : 'text', convId);
      state.changed = state.changed || !!result.data_changed;
      state.actions.push({ name: fc.name, args, result });
      responses.push({ functionResponse: { name: fc.name, response: result, ...(fc.id ? { id: fc.id } : {}) } });
    }
    await chatStore(convId, 'tool', JSON.stringify({ model: modelContent, responses }), mode);
    contents.push(modelContent, { role: 'user', parts: responses });
  }

  const text = 'I ran several steps but could not finish. Here is what happened: '
    + state.actions.map((a) => `${a.name} → ${a.result.ok ? 'ok' : a.result.error || 'failed'}`).join('; ');
  await chatStore(convId, 'assistant', text, mode);
  return { reply: text, actions: state.actions, data_changed: state.changed };
}

// ---------------------------------------------------------------- Gemini Live (voice)
/** Team names, categories and common technical terms for speech recognition. */
async function voiceVocabulary() {
  const names = (await qAll('SELECT name FROM users WHERE is_active = 1 ORDER BY name LIMIT 70')).map((r) => r.name);
  const cats = (await qAll('SELECT name FROM categories ORDER BY name LIMIT 15')).map((r) => r.name);
  const terms = ['Task Tracker', 'Snoopy', 'Arduino', 'ESP32', 'NodeMCU', 'Raspberry Pi', 'IoT', 'PCB', 'servo motor', 'ultrasonic sensor', '3D printer', 'robotics kit'];
  return [...new Set([...names, ...cats, ...terms])].slice(0, 100);
}

/**
 * Text-to-speech for spoken chat replies (Gemini TTS via the Interactions API).
 * Returns base64 WAV (24 kHz mono) or throws AiError.
 */
export async function speak(text) {
  // Strip markdown, list bullets and emoji so only speakable words remain
  const clean = String(text || '')
    .replace(/\[(.*?)\]\(.*?\)/g, '$1').replace(/[*_`#>|]/g, '').replace(/^\s*[-•]\s+/gm, '')
    .replace(/\p{Extended_Pictographic}/gu, '').replace(/[ \t]+\n/g, '\n').trim().slice(0, 600);
  if (!clean) throw new AiError('Nothing to speak.', 422);
  const resp = await gemini('interactions', {
    model: config.ai.ttsModel,
    input: [{ type: 'user_input', content: [{ type: 'text', text: clean, annotations: [{ type: 'speech_metadata', style: config.ai.voiceStyle }] }] }],
    response_format: { type: 'audio' },
    generation_config: { speech_config: [{ voice: config.ai.ttsVoice }] },
  }, 30000);
  const audio = (resp.steps || []).filter((s) => s.type === 'model_output').flatMap((s) => s.content || []).filter((c) => c.type === 'audio').pop();
  if (!audio?.data) throw new AiError('The voice service returned no audio.');
  return { audio: audio.data, mime: audio.mime_type || 'audio/wav' };
}

/** Setup message the browser sends as its first WebSocket frame. */
export async function liveSetup(u) {
  return {
    model: `models/${config.ai.liveModel}`,
    generationConfig: {
      responseModalities: ['AUDIO'],
      speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: config.ai.liveVoice } } },
    },
    systemInstruction: { parts: [{ text: await systemInstruction(u, 'voice') }] },
    tools: [{ functionDeclarations: functionDeclarations() }],
    // Helps speech recognition with team names and technical words (max ~100 terms works best)
    inputAudioTranscription: { customVocabulary: await voiceVocabulary() },
    outputAudioTranscription: {},
    contextWindowCompression: { slidingWindow: {} },
    sessionResumption: {},
  };
}

/**
 * Create a single-use ephemeral token (v1beta auth_tokens) locked to the Live
 * model and to this user's system instruction + tools, so a token copied out
 * of the browser cannot be reused with a different prompt or toolset.
 */
export async function liveToken(u) {
  const setup = await liveSetup(u);
  const now = Date.now();
  const base = {
    uses: 1,
    expireTime: new Date(now + 30 * 60 * 1000).toISOString(),
    newSessionExpireTime: new Date(now + 2 * 60 * 1000).toISOString(),
  };
  // The REST field is `bidiGenerateContentSetup` (the SDKs call it liveConnectConstraints).
  let tok;
  try {
    tok = await gemini('auth_tokens', { ...base, bidiGenerateContentSetup: setup });
  } catch (e) {
    // If the API rejects some locked fields, fall back to locking the model and output mode only.
    if (e.httpStatus !== 400) throw e;
    tok = await gemini('auth_tokens', { ...base, bidiGenerateContentSetup: { model: setup.model, generationConfig: setup.generationConfig } });
  }
  if (!tok?.name) throw new AiError('Could not create a voice session token.');
  return {
    token: tok.name,
    ws_url: 'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContentConstrained',
    setup,
    expires: base.expireTime,
  };
}
