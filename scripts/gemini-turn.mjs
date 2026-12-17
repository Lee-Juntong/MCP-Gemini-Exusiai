// Executed in the new tab. Only inspect the composer and this turn's response.
export async function chatTurn(prompt, limit, deadline, rawCode = false, selection = { mode: 'chat' }) {
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
  const editor = () => document.querySelector(
    '.ql-editor.textarea[contenteditable="true"], rich-textarea .ql-editor[contenteditable="true"], ' +
    '[contenteditable="true"][role="textbox"], textarea[aria-label*="prompt" i]');
  const fresh = () => location.origin === 'https://gemini.google.com' && location.pathname === '/app'
    && !document.querySelector('user-query,model-response');
  const signed = () => document.querySelector(
    'a[href*="SignOutOptions"], [aria-label*="Google Account" i], ' +
    '[aria-label*="account" i][role="button"], [data-email]');
  const busy = () => !!document.querySelector('button[aria-label^="Stop" i], button.stop-button');
  const temporary = () => !!document.querySelector(
    'button[aria-label="Turn off temporary chat" i], ' +
    '[aria-label*="temporary chat" i][aria-pressed="true"], ' +
    '[role="switch"][aria-label*="temporary" i][aria-checked="true"]');
  const temporaryToggle = () => document.querySelector(
    'button[aria-label="Turn on temporary chat" i], ' +
    '[aria-label*="temporary chat" i][aria-pressed="false"], ' +
    '[role="switch"][aria-label*="temporary" i][aria-checked="false"]');
  const sidebarHidden = () => {
    const sidebars = [...document.querySelectorAll('bard-sidenav,mat-sidenav,[aria-label="Side Navigation" i]')];
    return sidebars.length > 0 && sidebars.every(el => {
      const style = getComputedStyle(el);
      return style.visibility === 'hidden' || style.display === 'none';
    });
  };
  if (!fresh() || !signed() || !sidebarHidden()) return { error: 'Private chat unavailable.' };
  // Regular chats no longer expose the old toggle in every composer revision.
  const regular = () => !temporary();
  const correctSession = (selection.marker || selection.savedTask) ? regular : temporary;
  if (selection.marker || selection.savedTask) {
    for (let i = 0; i < 60 && !regular() && fresh(); i++) await wait(150);
    if (!regular()) return { error: 'Regular chat unavailable. Nothing sent.' };
  } else if (!temporary()) {
    const findToggle = () => temporaryToggle();
    for (let i = 0; i < 25 && !findToggle() && fresh(); i++) await wait(150);
    const toggle = findToggle();
    if (!toggle || !fresh() || !sidebarHidden()) return { error: 'Temporary chat unavailable. Nothing sent.' };
    toggle.click();
    for (let i = 0; i < 40 && !temporary(); i++) await wait(100);
    await wait(300);
  }
  if (!correctSession() || !sidebarHidden()) return { error: 'Temporary chat or regular session unconfirmed. Nothing sent.' };
  let input = editor();
  if (!fresh() || !signed() || !input || input.innerText.trim() || busy()) {
    return { error: 'Expected an empty signed-in Gemini chat.' };
  }
  const control = name => [...(selection.savedTask ? document.querySelectorAll('gem-segmented-button button[aria-pressed]') : []), ...(input.closest?.('input-area-v2')?.querySelectorAll(
    'button,[role=tab],[role=radio]') || [])].find(el =>
    el.getClientRects?.().length && !el.closest?.("bard-sidenav,mat-sidenav") && !el.disabled && el.innerText.trim().toLowerCase() === name);
  const selected = el => ['aria-pressed', 'aria-selected', 'aria-checked']
    .some(key => el?.getAttribute(key) === 'true');
  const useTask = selection.mode === 'task';
  if (useTask) {
    for (let i=0; i<150 && !control('task') && fresh(); i++) await wait(150);
  }
  const task = control('task');
  const chosen = useTask ? task : control('chat');
  const confirmed = () => useTask ? selected(control('task')) :
    !selected(control('task')) && (!control('chat') || selected(control('chat')));
  if (useTask && !task) return { error: 'Task unavailable in this composer. Nothing sent.' };
  if (chosen && !selected(chosen)) {
    chosen.click();
    await wait(500);
    for (let i=0; i<30 && (!confirmed() || !editor()); i++) await wait(150);
    input = editor();
    if (!input) return {error:'Mode switch lost composer. Nothing sent.'};
  }
  if (!confirmed() || !correctSession() || !fresh() || !sidebarHidden()) {
    return { error: 'Private mode unconfirmed. Nothing sent.' };
  }
  const modelPicker = () => document.querySelector('bard-mode-switcher button');
  let model = selection.model;
  const modelMatches = () => !model ||
    modelPicker()?.ariaLabel?.toLowerCase().split(/\s+/).includes(model);
  for (let i = 0; model && !modelPicker()?.ariaLabel && i < 30; i++) await wait(150);
  if (!modelMatches()) {
    modelPicker()?.click();
    for (let i = 0; !document.querySelector('[role=menu] gem-menu-item[aria-checked]') && i < 20; i++) await wait(150);
    const available = name => [...document.querySelectorAll('[role=menu] gem-menu-item[aria-checked]')]
      .find(el => el.getClientRects().length && !el.disabled && el.getAttribute('aria-disabled') !== 'true' &&
        el.innerText.trim().toLowerCase().split(/\s+/).at(-1) === name);
    // Keep the same profile, mode and effort. Never retry a submitted prompt.
    if (model === 'carbon' && !available('carbon') && available('neon')) model = 'neon';
    const choice = available(model);
    if (!choice) return { error: 'Model unavailable. Nothing sent.' };
    if (modelMatches()) modelPicker().click();
    else choice.click();
    for (let i = 0; !modelMatches() && i < 20; i++) await wait(150);
    if (!modelMatches()) return { error: 'Model unconfirmed. Nothing sent.' };
  }
  let checkedEffort, modeEvidence;
  if (selection.effort) {
    const picker = document.querySelector('bard-mode-switcher button');
    const level = () => document.querySelector('[role=menu] [value=thinking_level]');
    // Desktop menus render thinking options in a sibling overlay.
    const option = () => [...document.querySelectorAll('[role=menu] gem-menu-item[aria-checked]')]
      .find(el => el.getClientRects().length && !el.disabled &&
        el.getAttribute('aria-disabled') !== 'true' &&
        el.innerText.trim().split(/\s+/)[0].toLowerCase() === selection.effort);
    const open = async () => {
      if (!level()) { picker?.click(); await wait(500); }
      if (!option()) { level()?.click(); await wait(400); }
    };
    await open();
    if (!selected(option())) {
      option()?.click();
      await wait(500);
      await open();
    }
    if (option()?.getAttribute('aria-checked') !== 'true') return { error: 'Thinking level unavailable. Nothing sent.' };
    checkedEffort = option().innerText.trim().split(/\s+/)[0].toLowerCase();
    if (level()) picker.click();
    await wait(1200);
  }
  if (!correctSession() || !confirmed() || !fresh() || editor() !== input || input.innerText.trim() || !sidebarHidden()) {
    return { error: 'Private composer changed. Nothing sent.' };
  }
  if (selection.prepareOnly) return { ready: true };
  input.focus();
  if (prompt.includes('\n') || !document.execCommand?.('insertText', false, prompt)) {
    input.textContent = prompt;
    input.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: prompt }));
  }
  let sent = false, submitted, first, progressed = false;
  const sendBy = Date.now() + 60000;
  let stage = 'waiting for send';
  let previous = '';
  let stableSince = 0;
  let route, continuation, originalUser, originalReply;
  const sameTurn = (users, replies) => users[0] === originalUser && replies[0] === originalReply;

  while (Date.now() < deadline - 1500) {
    await wait(sent ? (useTask && Date.now() - submitted > 60000 ? 2000 : 300) : 100);
    if (Date.now() >= deadline) break;
    if (!sent) {
      if (Date.now() >= sendBy) return {error:'Send control unavailable. Nothing sent.'};
      if (!modelMatches() || !confirmed() || !correctSession() || !sidebarHidden() || !fresh() || busy() || editor() !== input || input.innerText.trim().replaceAll('\r', '') !== prompt.replaceAll('\r', '')) {
        return { error: 'Gemini draft changed. Send cancelled.' };
      }
      const send = document.querySelector('button[aria-label="Send message"],button.send-button');
      if (!send?.getClientRects().length || send.disabled) continue;
      modeEvidence = useTask ? 'task' : selected(control('chat')) ? 'chat' : 'chat-inferred';
      sent = true;
      submitted = Date.now();
      send.click();
      continue;
    }
    const path = location.pathname;
    if (path !== '/app') route ??= path;
    const users = document.querySelectorAll('user-query');
    const replies = document.querySelectorAll('model-response');
    if (selection.persistTask) {
      if (route && route !== path) return {error:'Task changed. Submission uncertain. Do not replay.'};
      if (/^\/app\/[a-z0-9]+$/i.test(path) && users.length) {
        const lines = [...users[0].querySelectorAll('.query-text-line')];
        const normalize = s => s.trim().replace(/\s+/g,' ');
        if (normalize(lines.map(el=>el.textContent).join(' ')) === normalize(prompt))
          return {path, timing:{model,mode:modeEvidence}};
      }
      if (Date.now()-submitted > 120000) return {error:'Task URL unconfirmed after submission. Do not replay.'};
      continue;
    }
    // Only inspect this turn. A spinner, stop button or empty shell is not progress.
    if (!useTask && !progressed) {
      const current = replies[continuation === 'message' ? 1 : 0];
      const thinking = current?.querySelector('spark-thinking-indicator,model-thoughts,[class*="thinking"],[role="status"]');
      const status = thinking?.innerText?.trim();
      progressed = !!(current?.querySelector('message-content, .model-response-text')?.innerText?.trim() ||
        (status && !/^(thinking|loading|working|generating)[. …]*$/i.test(status)) ||
        current?.innerText?.split('\n').some(line => /^(considering|analyzing|analysing|examining|checking|exploring|reviewing|reasoning about)\s+\S/i.test(line.trim())));
      if (!progressed && Date.now() - submitted >= 300000)
        return {error:'Chat received no response or thinking update for five minutes. Already submitted.'};
    }
    if (selection.marker) {
      if (route && route !== path || users.length > 1) return { error: 'Chat changed. Cleanup unconfirmed.' };
      if (/^\/app\/[a-z0-9]+$/i.test(path) && users.length === 1 && users[0].textContent.includes(selection.marker)) {
        return { path, progressed, submitted, timing: { model, effort: checkedEffort, mode: modeEvidence } };
      }
      const owned = users.length === 1 && users[0].textContent.includes(selection.marker);
      const body = owned && replies[0]?.querySelector('message-content, .model-response-text');
      const service = body && /^(I seem to be encountering an error|I encountered an error|I'm having a hard time fulfilling)/i.test(body.innerText.trim());
      const state = !users.length ? 'no turn' : !owned ? 'marker missing' : service ? 'service error' :
        busy() ? 'generating' : body?.innerText?.trim() ? 'reply visible' : 'no reply';
      stage = 'waiting for chat URL (' + (path === '/app' ? 'home' : 'unknown route') + ', ' + state + '). Cleanup unconfirmed';
      continue;
    }
    const limitTurns = continuation === 'message' ? 2 : 1;
    if ((route && route !== path) || (selection.savedTask ? [...users].slice(1).some(u=>u.textContent.trim()) : users.length > limitTurns || replies.length > limitTurns) ||
        (continuation && !sameTurn(users, replies))) {
      return { error: 'Gemini conversation changed.' };
    }
    const reply = replies[selection.savedTask ? replies.length - 1 : limitTurns - 1];
    const body = reply?.querySelector('message-content, .model-response-text');
    if (rawCode && body?.querySelectorAll('pre').length > 1) throw new Error('Expected one code block.');
    const code = rawCode && body?.querySelector('pre');
    const text = (code ? code.textContent : body?.innerText)?.trim();
    if (text) first ??= Date.now();
    const finished = reply?.querySelector('button[aria-label="Good response"],button[aria-label="Redo"],button[aria-label="Bad response"]');
    const resume = reply?.querySelector('button[aria-label="Continue generating" i]');
    const canResume = resume?.getClientRects().length && !resume.disabled;
    stage = busy() ? 'generating' : !users.length ? 'waiting for prompt' : !text ? 'waiting for answer' : !finished && !canResume ? 'waiting for completion' : 'settling';
    // Task progress updates can have their own feedback controls and remain stable for minutes.
    const serviceError = /^(?:I seem to be encountering an error\. Can I try something else for you\?|I encountered an error doing what you asked\. Could you try again\?|I'm having a hard time fulfilling your request\. Can I help you with something else instead\?)$/i;
    const complete = serviceError.test(text) || !selection.finalLine || body?.innerText?.trim().split('\n').at(-1).trim() === selection.finalLine;
    if (!complete) stage = 'waiting for final Task response';
    if (stage !== 'settling') {
      previous = '';
      continue;
    }
    if (text !== previous) {
      previous = text;
      stableSince = Date.now();
    } else if (Date.now() - stableSince >= (selection.savedTask ? 5000 : 800)) {
      if (serviceError.test(text)) {
        return { ...(selection.savedTask && {path:route}), error: 'Gemini service error. No automatic retry or account switch. ' + text, code: 'GEMINI_SERVICE_ERROR' };
      }
      const incomplete = rawCode && text.startsWith('<<<EDIT ') && !text.endsWith('<<<END>>>');
      if (!useTask && !continuation && (canResume || incomplete) && text.length < limit &&
          Date.now() + 3000 < deadline && temporary() && sidebarHidden() && signed() && users.length === 1 &&
          replies.length === 1 && modelMatches()) {
        originalUser = users[0];
        originalReply = reply;
        if (canResume) {
          continuation = 'button';
          resume.click();
        } else {
          // Request a complete replacement answer. Never concatenate partial edits.
          const follow = 'Continue. Return the entire corrected set of EDIT blocks from the beginning, ending in <<<END>>>.';
          const box = editor();
          if (!box || box.innerText.trim()) return { error: 'Continuation composer unavailable.' };
          box.focus();
          if (!document.execCommand('insertText', false, follow)) return { error: 'Cannot prepare continuation.' };
          await wait(600);
          const send = document.querySelector('button[aria-label="Send message"],button.send-button');
          if (!send?.getClientRects().length || send.disabled || busy() || box.innerText.trim() !== follow ||
              editor() !== box || location.pathname !== path || !signed() || !temporary() || !sidebarHidden() || !modelMatches() ||
              !sameTurn(document.querySelectorAll('user-query'), document.querySelectorAll('model-response'))) {
            return { error: 'Conversation changed. Continuation cancelled.' };
          }
          continuation = 'message';
          progressed = false;
          submitted = Date.now();
          send.click();
        }
        previous = '';
        continue;
      }
      if (canResume || incomplete) return { error: 'Incomplete answer. No edits applied.' };
      return { ...(selection.savedTask && {path:route}), text: (selection.finalLine && !code ? text.slice(0,-selection.finalLine.length).trimEnd() : text).slice(0, limit + 1), timing: {
        model, effort: checkedEffort, mode: modeEvidence, continuations: Number(!!continuation),
        first: first - submitted, generation: stableSince - first, settle: Date.now() - stableSince,
      } };
    }
  }
  return { ...(selection.savedTask && {path:route}), error: 'Gemini timed out while ' + stage + '.' };
}
