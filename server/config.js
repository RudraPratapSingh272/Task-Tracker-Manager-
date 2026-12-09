import 'dotenv/config';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

process.env.TZ = process.env.TZ || 'Asia/Kolkata';

const env = (k, d = '') => (process.env[k] ?? '') !== '' ? process.env[k] : d;
const flag = (k, d = '0') => env(k, d) === '1' || env(k, d).toLowerCase() === 'true';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export const config = {
  env: env('NODE_ENV', 'development'),
  port: Number(env('PORT', '3000')),
  app: {
    name: env('APP_NAME', 'Task Tracker'),
    url: env('APP_URL', 'http://localhost:3000').replace(/\/+$/, ''),
    tz: process.env.TZ,
    sessionSecret: env('SESSION_SECRET', 'dev-only-secret-change-me'),
    trustProxy: flag('TRUST_PROXY', '1'),
    maxUploadBytes: Number(env('MAX_UPLOAD_MB', '10')) * 1024 * 1024,
  },
  db: {
    host: env('DB_HOST', 'localhost'),
    port: Number(env('DB_PORT', '3306')),
    database: env('DB_NAME'),
    user: env('DB_USER'),
    password: env('DB_PASS'),
  },
  mail: {
    enabled: flag('MAIL_ENABLED', '0'),
    host: env('MAIL_HOST', 'smtp.hostinger.com'),
    port: Number(env('MAIL_PORT', '465')),
    secure: flag('MAIL_SECURE', '1'),
    user: env('MAIL_USER'),
    pass: env('MAIL_PASS'),
    from: env('MAIL_FROM', env('MAIL_USER')),
    fromName: env('MAIL_FROM_NAME', 'Task Tracker'),
  },
  ai: {
    provider: env('AI_PROVIDER', 'gemini'),
    apiKey: env('GEMINI_API_KEY'),
    textModel: env('GEMINI_TEXT_MODEL', 'gemini-3.8-flash'),
    // Tried in order when the main model is overloaded / unavailable
    fallbackModels: env('GEMINI_FALLBACK_MODELS', 'gemini-3.5-flash-lite').split(',').map((m) => m.trim()).filter(Boolean),
    // Built-in rule-based agent used when no Gemini model is reachable (1 = on)
    localAgent: flag('LOCAL_AGENT', '1'),
    liveModel: env('GEMINI_LIVE_MODEL', 'gemini-3.8-live'),
    // Keep live conversation and spoken chat on the same masculine voice.
    liveVoice: env('GEMINI_LIVE_VOICE', 'Charon'),
    // Spoken replies for typed chat (Gemini text-to-speech)
    ttsModel: env('GEMINI_TTS_MODEL', 'gemini-3.8-flash-tts'),
    ttsVoice: env('GEMINI_TTS_VOICE', 'Charon'),
    voiceStyle: env('AI_VOICE_STYLE', 'speaking in a clearly masculine voice, calmly at a relaxed, unhurried pace with clear, natural pronunciation; warm and professional'),
    apiBase: env('GEMINI_API_BASE', 'https://generativelanguage.googleapis.com/v1beta').replace(/\/+$/, ''),
    maxToolRounds: Number(env('AI_MAX_TOOL_ROUNDS', '6')),
    timeoutMs: 45000,
  },
  internalScheduler: flag('INTERNAL_SCHEDULER', process.env.VERCEL === '1' ? '0' : '1'),
};

if (config.env === 'production' && (!process.env.SESSION_SECRET || process.env.SESSION_SECRET === 'CHANGE_ME')) {
  console.warn('[config] SESSION_SECRET is not set – set a long random value in .env');
}
