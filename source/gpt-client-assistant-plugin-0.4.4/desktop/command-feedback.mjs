export function applyCommandFeedback(ui, feedback) {
  if (!ui) return false;
  const message = String(feedback);
  ui.notice = message;
  if (ui.noticeElement) ui.noticeElement.textContent = message;
  return true;
}

export function createCommandFeedbackExpression(feedback) {
  const message = JSON.stringify(String(feedback));
  return `(() => {
    const toolbar = document.getElementById("gpt-client-assistant-toolbar-root");
    return (${applyCommandFeedback.toString()})(toolbar?.__gcaUi, ${message});
  })()`;
}
