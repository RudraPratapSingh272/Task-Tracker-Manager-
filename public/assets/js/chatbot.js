/* Snoopy – floating AI assistant (text + Gemini Live voice). */
(function () {
  'use strict';
  const $ = (s) => document.querySelector(s);

  const store = {
    get(k, d) { try { const v = localStorage.getItem('fg.ai.' + k); return v === null ? d : JSON.parse(v); } catch (_) { return d; } },
    set(k, v) { try { localStorage.setItem('fg.ai.' + k, JSON.stringify(v)); } catch (_) { /* private mode */ } },
  };

  const SUGGESTIONS = FG.canEdit ? [
    'Show me all pending tasks', 'Which tasks are overdue?', 'Remind me about tomorrow\'s deadlines',
    'How many tasks did the team complete this week?', 'Which team member has the most pending tasks?', 'Give me a weekly task report',
  ] : [
    'Show my pending tasks', 'What is due this week?', 'Mark my latest task as in progress', 'Which of my tasks are overdue?',
  ];

  let panel, body, text, mic, live = null, convId = null, loaded = false, busy = false;
  let speak = store.get('speak', !!FG.voiceRepliesDefault);
  let liveUserBubble = null, liveBotBubble = null, liveUserText = '', liveBotText = '';
  let recog = null;

  document.addEventListener('DOMContentLoaded', init);

  function init() {
    panel = $('#aiPanel'); body = $('#aiMessages'); text = $('#aiText'); mic = $('#aiMic');
    if (!panel) return;
    $('#aiFab').addEventListener('click', open);
    $('#aiClose').addEventListener('click', close);
    $('#aiMin').addEventListener('click', () => { panel.classList.toggle('minimized'); store.set('min', panel.classList.contains('minimized')); });
    $('#aiNew').addEventListener('click', newConversation);
    $('#aiSpeakToggle').addEventListener('click', () => setSpeak(!speak));
    $('#aiForm').addEventListener('submit', (e) => { e.preventDefault(); send(); });
    text.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); } });
    text.addEventListener('input', autosize);
    mic.addEventListener('click', toggleVoice);
    $('#aiLiveStop').addEventListener('click', stopVoice);
    $('#aiSuggest').innerHTML = SUGGESTIONS.map((s) => `<button type="button">${FG.esc(s)}</button>`).join('');
    $('#aiSuggest').addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) { text.value = b.textContent; send(); } });
    setSpeak(speak);
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !panel.hidden && document.activeElement === text) close(); });
  }

  function open() {
    panel.hidden = false; $('#aiFab').classList.add('hidden');
    panel.classList.toggle('minimized', store.get('min', false));
    store.set('open', true);
    if (!loaded) loadHistory();
    setTimeout(() => text.focus(), 50);
  }
  function close() {
    stopVoice();
    panel.hidden = true; $('#aiFab').classList.remove('hidden'); store.set('open', false);
  }
  function autosize() { text.style.height = 'auto'; text.style.height = Math.min(120, text.scrollHeight) + 'px'; }
  function scroll() { body.scrollTop = body.scrollHeight; }

  function setSpeak(on) {
    speak = on; store.set('speak', on);
    const b = $('#aiSpeakToggle');
    b.classList.toggle('on', on);
    b.innerHTML = `<i class="bi bi-volume-${on ? 'up' : 'mute'}"></i>`;
    b.title = on ? 'Spoken replies: on' : 'Spoken replies: off';
    if (live) live.setMuted(!on);
    if (!on) stopSpeaking();
  }

  // ------------------------------------------------------------ history
  async function loadHistory() {
    loaded = true;
    body.innerHTML = '<div class="typing"><span></span><span></span><span></span></div>';
    try {
      const d = await FG.api('ai.history');
      convId = d.conversation_id;
      body.innerHTML = '';
      if (!d.configured) setEngine('snoopy-local');
      if (!d.messages.length) greet();
      d.messages.forEach((m) => (m.role === 'user' ? addUser(m.content, m.input_mode === 'voice') : addBot(m.content)));
      scroll();
    } catch (e) { body.innerHTML = ''; addBot('Could not load chat history: ' + e.message, true); }
  }
  function greet() {
    addBot(`Namaste ${FG.user.name.split(' ')[0]}! 👋 I'm **Snoopy**, your task assistant.\n\nType or tap the 🎙 mic and speak in English, Hindi or Hinglish. Tell me what needs to be done, who should do it and by when – or ask about pending, overdue or completed tasks.`);
  }
  async function newConversation() {
    stopVoice();
    try { const d = await FG.api('ai.new', { body: {} }); convId = d.conversation_id; } catch (_) { convId = null; }
    body.innerHTML = ''; greet();
  }

  // ------------------------------------------------------------ rendering
  function addUser(t, voice = false) {
    const el = document.createElement('div');
    el.className = 'msg user';
    el.innerHTML = FG.esc(t) + (voice ? '<span class="via"><i class="bi bi-mic-fill"></i> voice</span>' : '');
    body.appendChild(el); scroll(); return el;
  }
  function addBot(t, err = false) {
    const el = document.createElement('div');
    el.className = 'msg bot' + (err ? ' err' : '');
    el.innerHTML = FG.md(t);
    body.appendChild(el); scroll(); return el;
  }
  function typing(on) {
    let t = body.querySelector('.typing');
    if (on && !t) { t = document.createElement('div'); t.className = 'typing'; t.innerHTML = '<span></span><span></span><span></span>'; body.appendChild(t); scroll(); }
    if (!on && t) t.remove();
  }

  const ACTION_TITLES = {
    create_task: 'Task created', update_task: 'Task updated', assign_task: 'Task assigned', change_task_status: 'Status updated',
    update_deadline: 'Deadline updated', delete_task: 'Task deleted', bulk_update_tasks: 'Tasks updated', add_comment: 'Comment added',
    add_team_member: 'Team member added',
  };
  // Results that are a question back to the user, not a failure
  const QUIET_CODES = ['confirmation_required', 'missing_deadline', 'missing_assignee', 'ambiguous_member', 'missing_title', 'new_member', 'member_not_found', 'already_member', 'details_needed', 'pending_member'];

  /** Visible, database-confirmed receipt for every change the AI made. */
  function addActionCard(name, result) {
    if (!ACTION_TITLES[name]) return;
    if (!result.ok && QUIET_CODES.includes(result.code)) return;
    const el = document.createElement('div');
    el.className = 'action-card' + (result.ok ? '' : ' fail');
    const t = result.task || result.deleted;
    let rows = '';
    const row = (k, v) => { if (v) rows += `<div class="ac-row"><span>${k}</span><span>${v}</span></div>`; };
    if (result.ok && t) {
      row('Task', `<a href="task?id=${t.id}">#${t.id} ${FG.esc(t.title)}</a>`);
      if (name === 'create_task') row('Details', FG.esc(t.description || ''));
      row('Assigned', FG.esc(t.assigned_to || 'Unassigned'));
      row('Deadline', t.deadline ? FG.fmtDate(t.deadline, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' }) : '');
      row('Priority', FG.priorityBadge(t.priority));
      row('Status', FG.statusBadge(t.status));
      if (result.email) row('Email', FG.esc(result.email));
    } else if (result.ok && result.member) {
      const m = result.member;
      row('Name', `<a href="team">${FG.esc(m.name)}</a> <span class="text-secondary">@${FG.esc(m.username)}</span>`);
      row('Role', FG.esc(m.designation || ''));
      row('Email', FG.esc(m.email || 'Not given'));
      row('Login', FG.esc(m.invite));
    } else if (result.ok && result.updated) {
      row('Updated', result.updated.map((u) => `<a href="task?id=${u.id}">#${u.id}</a>`).join(', '));
      if (result.failed && result.failed.length) row('Skipped', result.failed.map((f) => '#' + f.id).join(', '));
    } else if (!result.ok) {
      row('Error', FG.esc(result.error || 'Failed'));
    }
    el.innerHTML = `<div class="ac-head"><i class="bi bi-${result.ok ? 'database-check text-success' : 'x-octagon text-danger'}"></i>${result.ok ? ACTION_TITLES[name] : 'Not saved'}
      <small class="text-muted ms-auto">${result.ok ? 'saved to database' : ''}</small></div>${rows}
      ${result.ok && result.undo_id ? `<button class="btn btn-link btn-sm p-0 mt-1 ac-undo" data-undo="${result.undo_id}"><i class="bi bi-arrow-counterclockwise"></i> Undo</button>` : ''}`;
    el.querySelector('.ac-undo')?.addEventListener('click', async (e) => {
      try { await FG.api('tasks.undo', { body: { undo_id: e.currentTarget.dataset.undo } }); e.currentTarget.replaceWith(Object.assign(document.createElement('small'), { className: 'text-muted', textContent: 'Undone' })); FG.changed(); }
      catch (err) { FG.toast(err.message, 'error'); }
    });
    body.appendChild(el); scroll();
  }

  // Spoken replies use the configured masculine Gemini voice. The browser
  // fallback is restricted to voices that can be identified as masculine.
  let player = null;
  function stopSpeaking() {
    if (player) { player.pause(); player = null; }
    if (window.speechSynthesis) speechSynthesis.cancel();
  }
  async function speakText(t) {
    if (!speak) return;
    stopSpeaking();
    const plain = t.replace(/[*_`#>]/g, '').replace(/\[(.*?)\]\(.*?\)/g, '$1').slice(0, 600);
    $('#aiStatus').textContent = 'Preparing voice…';
    try {
      const d = await FG.api('ai.tts', { body: { text: plain } });
      if (!speak) return;
      // Play from a blob: URL (allowed by the page's security policy, unlike data: URLs)
      const bytes = Uint8Array.from(atob(d.audio), (c) => c.charCodeAt(0));
      const url = URL.createObjectURL(new Blob([bytes], { type: d.mime }));
      player = new Audio(url);
      player.addEventListener('ended', () => URL.revokeObjectURL(url));
      player.onended = () => { player = null; };
      await player.play();
    } catch (_) {
      if (!browserSpeak(plain)) FG.toast('No identifiable male voice is available in this browser.', 'error');
    } finally {
      if (!live && !recog) $('#aiStatus').textContent = idleStatus;
    }
  }
  function browserSpeak(plain) {
    if (!window.speechSynthesis) return false;
    const voices = speechSynthesis.getVoices();
    const devanagari = /[ऀ-ॿ]/.test(plain);
    const hinglish = /\b(hai|hain|ho gaya|kar|ko|ka|ki|ke|aap|kya|tak|nahi)\b/i.test(plain);
    const want = devanagari || hinglish ? ['hi-IN', 'en-IN'] : ['en-IN', 'hi-IN'];
    const isMale = (v) => !/\b(female|feminine|woman)\b/i.test(v.name)
      && (/\b(male|masculine|man)\b/i.test(v.name)
        || /\b(ravi|madhur|hemant|prabhat|madhav|amit|arjun|rohan|rahul|raj|david|mark|james|daniel|alex|guy|aarav)\b/i.test(v.name));
    const pick = want.map((l) => voices.find((v) => v.lang === l && /Google/i.test(v.name) && isMale(v))
      || voices.find((v) => v.lang === l && isMale(v))).find(Boolean);
    if (!pick) return false;
    const u = new SpeechSynthesisUtterance(plain);
    u.voice = pick; u.lang = pick.lang;
    u.rate = 0.88;   // a little slower than default for clarity
    u.pitch = 0.9;
    speechSynthesis.speak(u);
    return true;
  }

  // ------------------------------------------------------------ text pipeline
  async function send(forced = null, mode = 'text') {
    const msg = (forced ?? text.value).trim();
    if (!msg || busy) return;
    text.value = ''; autosize();

    // While a live voice session is open, typed text goes into the same session.
    if (live && live.isOpen()) {
      addUser(msg);
      logTranscript('user', msg);
      live.sendText(msg);
      return;
    }

    addUser(msg, mode === 'voice');
    busy = true; $('#aiSend').disabled = true; typing(true);
    try {
      const d = await FG.api('ai.chat', { body: { message: msg, conversation_id: convId, mode } });
      convId = d.conversation_id;
      typing(false);
      (d.actions || []).forEach((a) => addActionCard(a.name, a.result));
      addBot(d.reply);
      setEngine(d.engine);
      speakText(d.reply);
      if (d.data_changed) FG.changed();
    } catch (e) {
      typing(false);
      addBot(e.message || 'Something went wrong.', true);
    } finally {
      busy = false; $('#aiSend').disabled = false; text.focus();
    }
  }

  // Shows whether Gemini or Snoopy's built-in engine answered.
  let idleStatus = 'English · हिंदी · Hinglish';
  function setEngine(engine) {
    if (!engine) return;
    idleStatus = engine === 'snoopy-local' ? 'Built-in mode · English · Hinglish' : 'English · हिंदी · Hinglish';
    if (!live && !recog) $('#aiStatus').textContent = idleStatus;
  }

  // ------------------------------------------------------------ voice
  function setLiveUI(state, label) {
    const box = $('#aiLive');
    box.hidden = state === 'idle';
    mic.classList.toggle('active', state !== 'idle');
    box.classList.toggle('idle', state === 'listening');
    const labels = { connecting: 'Connecting…', listening: 'Listening… speak naturally', working: 'Working on it…', reconnecting: 'Reconnecting…', speaking: 'Snoopy is speaking…', browser: 'Listening (browser speech)…' };
    $('#aiLiveLabel').textContent = label || labels[state] || '';
    $('#aiStatus').textContent = state === 'idle' ? idleStatus : 'Voice';
  }

  async function toggleVoice() {
    if (live || recog) { stopVoice(); return; }
    if (window.GeminiLive && GeminiLive.supported()) {
      try { await startLive(); return; }
      catch (e) {
        if (live) { live.cleanup(); live = null; }
        setLiveUI('idle');
        if (/permission|microphone/i.test(e.message)) { FG.toast(e.message, 'warning'); return; }
        FG.toast('Voice connection unavailable – switched to your browser\'s speech recognition.', 'warning');
      }
    }
    startBrowserSpeech();
  }

  async function startLive() {
    if (!loaded) await loadHistory();
    live = new GeminiLive({
      onState: (s) => { if (s === 'idle') { setLiveUI('idle'); live = null; } else setLiveUI(s); },
      onConversation: (id) => { convId = id; },
      onLevel: (lvl) => {
        const bars = document.querySelectorAll('#aiLive .ai-wave span');
        bars.forEach((b, i) => { b.style.height = Math.max(6, Math.min(28, lvl * 260 * (0.6 + ((i * 37) % 10) / 15))) + 'px'; });
      },
      onSpeaking: (on) => { $('#aiLive').classList.toggle('speaking', on); if (on) setLiveUI('speaking'); else if (live) setLiveUI('listening'); },
      onUserText: (t) => {
        flushBot();
        liveUserText += t;
        if (!liveUserBubble) liveUserBubble = addUser('', true);
        liveUserBubble.innerHTML = FG.esc(liveUserText.trim()) + '<span class="via"><i class="bi bi-mic-fill"></i> voice</span>';
        $('#aiLiveTranscript').textContent = liveUserText.trim();
        scroll();
      },
      onModelText: (t) => {
        flushUser();
        liveBotText += t;
        if (!liveBotBubble) liveBotBubble = addBot('');
        liveBotBubble.innerHTML = FG.md(liveBotText.trim());
        scroll();
      },
      onInterrupted: () => flushBot(),
      onTurnComplete: () => { flushUser(); flushBot(); },
      onToolCall: async (fc) => {
        flushUser();
        typing(true);
        try {
          const d = await FG.api('ai.tool', { body: { name: fc.name, args: fc.args || {}, conversation_id: convId } });
          addActionCard(fc.name, d.result);
          if (d.result.data_changed) FG.changed();
          return d.result;
        } finally { typing(false); }
      },
      onError: (e) => { addBot('🎙 ' + e.message + ' You can continue by typing.', true); setLiveUI('idle'); live = null; },
    });
    live.setMuted(!speak);
    setLiveUI('connecting');
    await live.start(convId);
    if (!speak) FG.toast('Spoken replies are off – Snoopy will reply in text. Tap 🔊 to hear replies.', 'info');
  }

  function flushUser() {
    if (liveUserBubble && liveUserText.trim()) logTranscript('user', liveUserText.trim());
    liveUserBubble = null; liveUserText = '';
  }
  function flushBot() {
    if (liveBotBubble && liveBotText.trim()) logTranscript('assistant', liveBotText.trim());
    liveBotBubble = null; liveBotText = '';
  }
  function logTranscript(role, t) {
    FG.api('ai.log', { body: { role, text: t, conversation_id: convId } }).then((d) => { convId = d.conversation_id; }).catch(() => {});
  }

  // Fallback: Web Speech API → same text pipeline (Gemini function calling).
  function startBrowserSpeech() {
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SR) { FG.toast('Voice input is not supported in this browser. Please type your request.', 'info'); text.focus(); return; }
    recog = new SR();
    recog.lang = store.get('srLang', 'en-IN'); // en-IN handles Indian English & most Hinglish
    recog.interimResults = true; recog.continuous = false;
    let finalText = '';
    setLiveUI('browser');
    recog.onresult = (e) => {
      let interim = '';
      for (let i = e.resultIndex; i < e.results.length; i++) {
        if (e.results[i].isFinal) finalText += e.results[i][0].transcript; else interim += e.results[i][0].transcript;
      }
      $('#aiLiveTranscript').textContent = (finalText + ' ' + interim).trim() || 'Listening…';
      text.value = (finalText + ' ' + interim).trim();
    };
    recog.onerror = (e) => { if (e.error !== 'no-speech' && e.error !== 'aborted') FG.toast('Speech recognition error: ' + e.error, 'warning'); };
    recog.onend = () => {
      recog = null; setLiveUI('idle');
      if (finalText.trim()) { text.value = ''; send(finalText.trim(), 'voice'); }
    };
    recog.start();
  }

  function stopVoice() {
    if (live) { flushUser(); flushBot(); live.stop(); live = null; }
    if (recog) { try { recog.stop(); } catch (_) { /* ignore */ } }
    setLiveUI('idle');
  }

  window.FGChat = { open, send };
})();
