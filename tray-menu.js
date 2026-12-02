'use strict';

document.querySelectorAll('[data-icon]').forEach((element) => {
  element.innerHTML = MagpieIcons.icon(element.dataset.icon);
});

function renderState(state) {
  document.getElementById('widget-label').textContent = state.widgetVisible ? '隐藏桌面小窗' : '显示桌面小窗';
}

document.querySelectorAll('[data-command]').forEach((button) => {
  button.addEventListener('click', () => window.magpie.trayMenuCommand(button.dataset.command));
});
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') window.magpie.trayMenuCommand('dismiss');
});
window.magpie.onUiState(renderState);
window.magpie.getUiState().then(renderState);
