// Runs before Gemini's application loads. Reads no chat data.
export function hideGeminiSidebar() {
  const selectors = 'bard-sidenav, mat-sidenav, [aria-label="Side Navigation" i]';
  const style = document.createElement('style');
  style.textContent = `${selectors} { display:none!important;visibility:hidden!important }`;
  const ensure = () => {
    if (document.documentElement && !style.isConnected) document.documentElement.append(style);
    for (const sidebar of document.querySelectorAll(selectors)) {
      if (sidebar.style.getPropertyValue('display') !== 'none' || sidebar.style.getPropertyPriority('display') !== 'important') {
        sidebar.style.setProperty('display', 'none', 'important');
      }
      if (sidebar.style.getPropertyValue('visibility') !== 'hidden' || sidebar.style.getPropertyPriority('visibility') !== 'important') {
        sidebar.style.setProperty('visibility', 'hidden', 'important');
      }
    }
  };
  // Hydration can replace the early document children and remove an injected style.
  new MutationObserver(ensure).observe(document, {
    childList: true, subtree: true, attributes: true, attributeFilter: ['style'],
  });
  ensure();
}
