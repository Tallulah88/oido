import { normalizeProgressBackup } from './model.js';

const MAX_FILE_BYTES = 16_000_000; // Older exports were formatted, so their size can exceed the compact payload limit.
const number = new Intl.NumberFormat('es');
const shortDate = new Intl.DateTimeFormat('es', { dateStyle: 'medium' });

function describeHistory(data) {
  const answers = Object.values(data.exercises).reduce((total, exercise) => total + exercise.total, 0);
  const last = Math.max(0, ...data.sessions.map((session) => Date.parse(session.date)).filter(Number.isFinite));
  return `${number.format(answers)} ${answers === 1 ? 'respuesta' : 'respuestas'}${last ? ` · última sesión el ${shortDate.format(last)}` : ''}`;
}

export function bindProgressRestore(store, onRestore) {
  const get = (id) => document.getElementById(id);
  const button = get('btn-restore');
  const input = get('restore-file');
  const dialog = get('restore-dialog');
  const status = get('restore-status');
  const error = get('restore-error');
  const cancel = get('btn-restore-cancel');
  const confirm = get('btn-restore-confirm');
  let preview;

  function showMessage(element, message = '') {
    element.textContent = message;
    element.hidden = !message;
  }

  button.onclick = () => input.click();
  input.onchange = async () => {
    const [file] = input.files;
    input.value = '';
    if (!file) return;
    showMessage(status);
    button.disabled = true;
    try {
      if (file.size > MAX_FILE_BYTES) throw new Error('El archivo supera el límite de 16 MB.');
      const raw = JSON.parse((await file.text()).replace(/^\uFEFF/, ''));
      const incoming = normalizeProgressBackup(raw);
      await store.flush();
      if (store.pending || store.conflict) throw new Error('Hay cambios sin guardar. Si hay un conflicto, usa «Exportar copia local y cargar el servidor» antes de restaurar.');
      preview = { raw, revision: store.revision };
      get('restore-filename').textContent = file.name;
      get('restore-current').textContent = describeHistory(store.data);
      get('restore-incoming').textContent = describeHistory(incoming);
      showMessage(error);
      dialog.showModal();
    } catch (e) {
      showMessage(status, e instanceof SyntaxError ? 'El archivo no contiene un JSON válido.' : e.message);
    } finally { button.disabled = false; }
  };

  cancel.onclick = () => dialog.close();
  dialog.addEventListener('cancel', (event) => { if (confirm.disabled) event.preventDefault(); });
  dialog.addEventListener('close', () => { preview = null; button.focus(); });
  confirm.onclick = async () => {
    if (!preview) return;
    confirm.disabled = cancel.disabled = true;
    showMessage(error);
    try {
      const backup = await store.restore(preview.raw, preview.revision);
      dialog.close();
      showMessage(status, backup ? `Historial restaurado. La copia anterior está en data\\backups\\${backup}` : 'Historial restaurado.');
      onRestore();
    } catch (e) { showMessage(error, e.message); }
    finally { confirm.disabled = cancel.disabled = false; }
  };
}
