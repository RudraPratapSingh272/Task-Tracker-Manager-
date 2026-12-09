/* Gemini Live – real-time voice client (browser ⇄ Gemini over WebSocket).
 *
 * Flow: PHP issues a short-lived, constrained ephemeral token (api ai.live_token)
 * → browser opens the Live WebSocket with it and sends the setup message
 * → microphone audio is streamed as 16 kHz 16-bit PCM
 * → Gemini replies with 24 kHz PCM audio + transcriptions
 * → function calls are relayed to PHP (api ai.tool), which runs them with the
 *   signed-in user's permissions, and the results are returned as toolResponse.
 * The permanent Gemini API key never reaches the browser.
 */
(function () {
  'use strict';

  const INPUT_RATE = 16000;
  const OUTPUT_RATE = 24000;

  // AudioWorklet: downsample mic audio to 16 kHz Int16 and report level.
  const WORKLET_SRC = `
  class PcmCapture extends AudioWorkletProcessor {
    constructor(opts) {
      super();
      this.ratio = sampleRate / ${INPUT_RATE};
      this.buf = new Int16Array(${INPUT_RATE / 10}); // 100 ms chunks
      this.len = 0; this.pos = 0; this.levelAcc = 0; this.levelN = 0;
    }
    process(inputs) {
      const ch = inputs[0] && inputs[0][0];
      if (!ch) return true;
      for (let i = 0; i < ch.length; i++) { this.levelAcc += ch[i] * ch[i]; this.levelN++; }
      // linear-interpolation resample
      while (this.pos < ch.length) {
        const i0 = Math.floor(this.pos), f = this.pos - i0;
        const s = i0 + 1 < ch.length ? ch[i0] * (1 - f) + ch[i0 + 1] * f : ch[i0];
        const v = Math.max(-1, Math.min(1, s));
        this.buf[this.len++] = v < 0 ? v * 0x8000 : v * 0x7fff;
        if (this.len === this.buf.length) {
          this.port.postMessage({ pcm: this.buf.slice(0).buffer, level: Math.sqrt(this.levelAcc / Math.max(1, this.levelN)) }, []);
          this.len = 0; this.levelAcc = 0; this.levelN = 0;
        }
        this.pos += this.ratio;
      }
      this.pos -= ch.length;
      return true;
    }
  }
  registerProcessor('pcm-capture', PcmCapture);`;

  function toBase64(buffer) {
    const bytes = new Uint8Array(buffer); let bin = '';
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return btoa(bin);
  }
  function fromBase64(b64) {
    const bin = atob(b64); const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return bytes.buffer;
  }

  class GeminiLive {
    constructor(handlers) {
      this.h = handlers || {};
      this.ws = null; this.state = 'idle';
      this.resumeHandle = null; this.userStopped = false; this.reconnects = 0;
      this.playCtx = null; this.playHead = 0; this.sources = new Set();
      this.muted = false; this.convId = null; this.tokenInfo = null;
    }

    static supported() {
      return !!(window.WebSocket && window.AudioContext && window.AudioWorkletNode && navigator.mediaDevices && navigator.mediaDevices.getUserMedia);
    }

    setState(s, detail) { this.state = s; this.h.onState && this.h.onState(s, detail); }

    async start(conversationId) {
      this.userStopped = false; this.convId = conversationId; this.reconnects = 0;
      this.setState('connecting');
      // Ask for the microphone first so a permission denial fails fast.
      try {
        this.stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
      } catch (e) {
        throw new Error(e && e.name === 'NotAllowedError' ? 'Microphone permission was denied. You can keep typing instead.' : 'No microphone available. You can keep typing instead.');
      }
      this.playCtx = new AudioContext({ sampleRate: OUTPUT_RATE });
      await this.connect();
    }

    async connect(fromResume = false) {
      if (!this.tokenInfo || !fromResume) {
        const d = await FG.api('ai.live_token', { body: { conversation_id: this.convId } });
        this.tokenInfo = d; this.convId = d.conversation_id;
        this.h.onConversation && this.h.onConversation(d.conversation_id);
      }
      const info = this.tokenInfo;
      return new Promise((resolve, reject) => {
        let settled = false;
        const ws = new WebSocket(info.ws_url + '?access_token=' + encodeURIComponent(info.token));
        this.ws = ws;
        ws.onopen = () => {
          const setup = JSON.parse(JSON.stringify(info.setup));
          if (this.resumeHandle) setup.sessionResumption = { handle: this.resumeHandle };
          ws.send(JSON.stringify({ setup }));
        };
        ws.onmessage = async (ev) => {
          const raw = typeof ev.data === 'string' ? ev.data : await ev.data.text();
          let msg; try { msg = JSON.parse(raw); } catch (_) { return; }
          if (msg.setupComplete) {
            if (!settled) { settled = true; resolve(); }
            this.reconnects = 0;
            await this.startMic();
            this.setState('listening');
            return;
          }
          this.handleMessage(msg);
        };
        ws.onerror = () => { if (!settled) { settled = true; reject(new Error('Could not connect to the voice service.')); } };
        ws.onclose = (ev) => {
          this.stopMic();
          if (!settled) { settled = true; reject(new Error('Voice connection closed' + (ev.reason ? ': ' + ev.reason : '.'))); return; }
          if (this.userStopped) { this.setState('idle'); return; }
          // Unexpected close / goAway: resume the session transparently.
          if (this.resumeHandle && this.reconnects < 3) {
            this.reconnects++;
            this.setState('reconnecting');
            this.connect(true).catch(() => this.connect(false)).catch((e) => this.fail(e));
          } else {
            this.fail(new Error('Voice session ended' + (ev.reason ? ': ' + ev.reason : '.')));
          }
        };
      });
    }

    fail(err) {
      this.cleanup();
      this.setState('idle');
      this.h.onError && this.h.onError(err);
    }

    async startMic() {
      if (this.micNode) return;
      this.micCtx = new AudioContext();
      const url = URL.createObjectURL(new Blob([WORKLET_SRC], { type: 'application/javascript' }));
      await this.micCtx.audioWorklet.addModule(url);
      URL.revokeObjectURL(url);
      this.micSrc = this.micCtx.createMediaStreamSource(this.stream);
      this.micNode = new AudioWorkletNode(this.micCtx, 'pcm-capture');
      this.micNode.port.onmessage = (e) => {
        this.h.onLevel && this.h.onLevel(e.data.level);
        if (this.ws && this.ws.readyState === 1) {
          this.ws.send(JSON.stringify({ realtimeInput: { audio: { data: toBase64(e.data.pcm), mimeType: 'audio/pcm;rate=' + INPUT_RATE } } }));
        }
      };
      this.micSrc.connect(this.micNode);
    }

    stopMic() {
      try { this.micSrc && this.micSrc.disconnect(); this.micNode && this.micNode.disconnect(); } catch (_) { /* ignore */ }
      this.micNode = null; this.micSrc = null;
      if (this.micCtx) { this.micCtx.close().catch(() => {}); this.micCtx = null; }
    }

    async handleMessage(msg) {
      if (msg.sessionResumptionUpdate) {
        const u = msg.sessionResumptionUpdate;
        if (u.resumable && u.newHandle) this.resumeHandle = u.newHandle;
      }
      if (msg.goAway) { try { this.ws.close(4000, 'goAway'); } catch (_) { /* reconnect via onclose */ } return; }

      const sc = msg.serverContent;
      if (sc) {
        if (sc.interrupted) { this.stopPlayback(); this.h.onInterrupted && this.h.onInterrupted(); }
        if (sc.inputTranscription && sc.inputTranscription.text) this.h.onUserText && this.h.onUserText(sc.inputTranscription.text);
        if (sc.outputTranscription && sc.outputTranscription.text) this.h.onModelText && this.h.onModelText(sc.outputTranscription.text);
        if (sc.modelTurn && sc.modelTurn.parts) {
          for (const p of sc.modelTurn.parts) {
            if (p.inlineData && p.inlineData.data && String(p.inlineData.mimeType || '').startsWith('audio/')) this.play(p.inlineData.data);
          }
        }
        if (sc.turnComplete || sc.generationComplete) this.h.onTurnComplete && this.h.onTurnComplete(!!sc.turnComplete);
      }

      if (msg.toolCall && msg.toolCall.functionCalls) {
        this.setState('working');
        const responses = [];
        for (const fc of msg.toolCall.functionCalls) {
          let result;
          try { result = await this.h.onToolCall(fc); }
          catch (e) { result = { ok: false, error: e.message || 'Tool failed' }; }
          responses.push({ id: fc.id, name: fc.name, response: result });
        }
        if (this.ws && this.ws.readyState === 1) this.ws.send(JSON.stringify({ toolResponse: { functionResponses: responses } }));
        this.setState('listening');
      }
    }

    play(b64) {
      if (this.muted || !this.playCtx) return;
      const pcm = new Int16Array(fromBase64(b64));
      const buf = this.playCtx.createBuffer(1, pcm.length, OUTPUT_RATE);
      const ch = buf.getChannelData(0);
      for (let i = 0; i < pcm.length; i++) ch[i] = pcm[i] / 0x8000;
      const src = this.playCtx.createBufferSource();
      src.buffer = buf; src.connect(this.playCtx.destination);
      const now = this.playCtx.currentTime;
      this.playHead = Math.max(this.playHead, now + 0.02);
      src.start(this.playHead);
      this.playHead += buf.duration;
      this.sources.add(src);
      this.h.onSpeaking && this.h.onSpeaking(true);
      src.onended = () => { this.sources.delete(src); if (!this.sources.size) this.h.onSpeaking && this.h.onSpeaking(false); };
    }

    stopPlayback() {
      for (const s of this.sources) { try { s.stop(); } catch (_) { /* ignore */ } }
      this.sources.clear(); this.playHead = 0;
      this.h.onSpeaking && this.h.onSpeaking(false);
    }

    setMuted(m) { this.muted = m; if (m) this.stopPlayback(); }

    /** Send typed text into the live session (keeps one shared context). */
    sendText(text) {
      if (!this.ws || this.ws.readyState !== 1) return false;
      this.ws.send(JSON.stringify({ realtimeInput: { text } }));
      return true;
    }

    isOpen() { return this.ws && this.ws.readyState === 1 && this.state !== 'connecting'; }

    stop() {
      this.userStopped = true;
      try { if (this.ws && this.ws.readyState === 1) this.ws.send(JSON.stringify({ realtimeInput: { audioStreamEnd: true } })); } catch (_) { /* ignore */ }
      this.cleanup();
      this.setState('idle');
    }

    cleanup() {
      this.stopMic(); this.stopPlayback();
      if (this.ws) { try { this.ws.close(1000); } catch (_) { /* ignore */ } }
      this.ws = null;
      if (this.stream) { this.stream.getTracks().forEach((t) => t.stop()); this.stream = null; }
      if (this.playCtx) { this.playCtx.close().catch(() => {}); this.playCtx = null; }
      this.resumeHandle = null; this.tokenInfo = null;
    }
  }

  window.GeminiLive = GeminiLive;
})();
