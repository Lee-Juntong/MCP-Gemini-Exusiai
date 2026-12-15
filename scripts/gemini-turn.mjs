// Executed in the new tab. Only inspect the composer and this turn's response.
export async function chatTurn(prompt, limit, deadline, rawCode = false, selection = { mode: 'chat' }) {
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
  const editor = () => document.querySelector('.ql-editor.textarea[contenteditable="true"]');
  const fresh = () => location.origin === 'https://gemini.google.com' && location.pathname === '/app'
    && !document.querySelector('user-query,model-response');
  const signed = () => document.querySelector('a[href*="SignOutOptions"]');
  const busy = () => !!document.querySelector('button[aria-label^="Stop" i], button.stop-button');
  const temporary = () => !!document.querySelector('button[aria-label="Turn off temporary chat" i]');
  const sidebarHidden = () => [...document.querySelectorAll('mat-sidenav,[aria-label="Side Navigation" i]')]
    .every(el => getComputedStyle(el).visibility === 'hidden' || getComputedStyle(el).display === 'none');
  if (!fresh() || !signed() || !sidebarHidden()) return { error: 'Private chat unavailable.' };
  if (!temporary()) {
    const toggle = document.querySelector('button[aria-label="Turn on temporary chat" i]');
    if (!toggle) return { error: 'Temporary chat unavailable. Nothing sent.' };
    toggle.click();
    for (let i = 0; i < 40 && !temporary(); i++) await wait(100);
    await wait(300);
  }
  if (!temporary() || !sidebarHidden()) return { error: 'Temporary chat unconfirmed. Nothing sent.' };
  const input = editor();
  if (!fresh() || !signed() || !input || input.innerText.trim() || busy()) {
    return { error: 'Expected an empty signed-in Gemini chat.' };
  }
  const control = name => [...(input.closest?.('input-area-v2')?.querySelectorAll(
    'button,[role=tab],[role=radio]') || [])].find(el =>
    el.getClientRects().length && !el.disabled && el.innerText.trim().toLowerCase() === name);
  const selected = el => ['aria-pressed', 'aria-selected', 'aria-checked']
    .some(key => el?.getAttribute(key) === 'true');
  const task = control('task');
  const useTask = selection.mode === 'task' || (selection.mode === 'prefer-task' && !!task);
  const chosen = useTask ? task : control('chat');
  const confirmed = () => useTask ? selected(control('task')) : !selected(control('task'));
  if (useTask && !task) return { error: 'Task unavailable in temporary chat. Nothing sent.' };
  if (chosen && !selected(chosen)) {
    chosen.click();
    await wait(500);
  }
  if (!confirmed() || !temporary() || !fresh() || !sidebarHidden()) {
    return { error: 'Private mode unconfirmed. Nothing sent.' };
  }
  if (selection.effort) {
    const picker = document.querySelector('bard-mode-switcher button');
    const level = () => document.querySelector('[role=menu] [value=thinking_level]');
    const option = () => [...(level()?.querySelectorAll('gem-menu-item') || [])]
      .find(el => el.innerText.trim().split(/\s+/)[0].toLowerCase() === selection.effort);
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
    if (!selected(option())) return { error: 'Thinking level unavailable. Nothing sent.' };
    picker.click();
    await wait(400);
  }
  if (!temporary() || !confirmed() || !fresh() || editor() !== input || input.innerText.trim() || !sidebarHidden()) {
    return { error: 'Private composer changed. Nothing sent.' };
  }
  input.focus();
  input.textContent = prompt;
  input.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: prompt }));
  let sent = false;
  let stage = 'waiting for send';
  let previous = '';
  let stableSince = 0;
  let route;
  while (Date.now() < deadline - 1500) {
    await wait(sent ? 300 : 100);
    if (Date.now() >= deadline) break;
    if (!sent) {
      if (!confirmed() || !temporary() || !sidebarHidden() || !fresh() || busy() || editor() !== input || input.innerText.trim().replaceAll('\r', '') !== prompt.replaceAll('\r', '')) {
        return { error: 'Gemini draft changed. Send cancelled.' };
      }
      const send = document.querySelector('button[aria-label="Send message"],button.send-button');
      if (!send?.getClientRects().length || send.disabled) continue;
      sent = true;
      send.click();
      continue;
    }
    const path = location.pathname;
    if (path !== '/app') route ??= path;
    const users = document.querySelectorAll('user-query');
    const replies = document.querySelectorAll('model-response');
    if ((route && route !== path) || users.length > 1 || replies.length > 1) {
      return { error: 'Gemini conversation changed.' };
    }
    const reply = replies[0];
    const body = reply?.querySelector('message-content, .model-response-text');
    if (rawCode && body?.querySelectorAll('pre').length > 1) throw new Error('Expected one code block.');
    const code = rawCode && body?.querySelector('pre');
    const text = (code ? code.textContent : body?.innerText)?.trim();
    const finished = reply?.querySelector('button[aria-label="Good response"],button[aria-label="Redo"],button[aria-label="Bad response"]');
    stage = busy() ? 'generating' : !users.length ? 'waiting for prompt' : !text ? 'waiting for answer' : !finished ? 'waiting for completion' : 'settling';
    if (stage !== 'settling') {
      previous = '';
      continue;
    }
    if (text !== previous) {
      previous = text;
      stableSince = Date.now();
    } else if (Date.now() - stableSince >= 800) {
      return { text: text.slice(0, limit + 1) };
    }
  }
  return { error: 'Gemini timed out while ' + stage + '.' };
}
