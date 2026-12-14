// Executed in the new tab. Only inspect the composer and this turn's response.
export async function chatTurn(prompt, limit, deadline, rawCode = false) {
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
      if (!temporary() || !sidebarHidden() || !fresh() || busy() || editor() !== input || input.innerText.trim().replaceAll('\r', '') !== prompt.replaceAll('\r', '')) {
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
