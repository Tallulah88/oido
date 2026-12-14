import { progressText } from './progress-format.js';
import { reviewLargeFile } from './progress-review.js';
import { normalizeProgressBackup, PROGRESS_LIMIT } from './model.js';

const MAX_FILE_BYTES = 16_000_000; // Older exports were formatted, so their size can exceed the compact payload limit.
const number = new Intl.NumberFormat('es');
const shortDate = new Intl.DateTimeFormat('es', { dateStyle: 'medium' });

function describeHistory(data) {
  const answers = Object.values(data.exercises).reduce((total, exercise) => total + exercise.total, 0);
  const last = Math.max(0, ...data.sessions.map((session) => Date.parse(session.date)).filter(Number.isFinite));
  return `${number.format(answers)} ${answers === 1 ? 'respuesta' : 'respuestas'}${last ? ` · última sesión el ${shortDate.format(last)}` : ''}`;
}

export function bindProgressRestore(store, onRestore, download) {
  const get = (id) => document.getElementById(id);
  const button = get('btn-restore');
  const input = get('restore-file');
  const dialog = get('restore-dialog');
  const status = get('restore-status');
  const review = get('restore-review');
  const copy = get('btn-restore-packed');
  const clearReview=()=>{
    review.hidden=true; review.replaceChildren();
    copy.hidden=true; copy.onclick=null;
  };
  function offerAlternative(raw) {
    const reduced=reviewLargeFile(raw);
    if (!reduced) {
      showMessage(status,status.textContent+' No hay una reducción suficiente sin afectar a los datos protegidos. Conserva el archivo. Lo que solo esté en memoria queda sin guardar en disco.');
      return;
    }
    const p=document.createElement('p'), b=document.createElement('button');
    const list=reduced.contexts;
    p.textContent='Copia alternativa de '+number.format(reduced.bytes)+' bytes. Mantiene preferencias, totales, sesiones, respuestas, exposiciones y talleres. '+
      'Solo en el archivo completo quedarán '+number.format(reduced.variants)+' referencias antiguas de variantes y '+list.length+' contextos inactivos.'+
      (list.length?' Se perderán en la copia reducida sus introducciones, estadísticas por contexto y '+reduced.reviews+' fechas de repaso.':'')+
      ' Conserva el original. Para restaurar la copia alternativa tendrás que abrirla por separado.';
    review.append(p);
    if (list.length) {
      const details=document.createElement('details'), summary=document.createElement('summary'), ul=document.createElement('ul');
      summary.textContent='Revisar los contextos que quedarían solo en el original';
      for (const item of list) {
        const li=document.createElement('li');
        li.textContent=shortDate.format(item.lastAt)+' · '+item.scope+' · '+item.items+' elementos · '+item.answers+' observaciones acumuladas';
        ul.append(li);
      }
      details.append(summary,ul); review.append(details);
    }
    b.type='button'; b.textContent='Descargar una copia reducida';
    b.onclick=()=>download(reduced.text,'progreso-reducido');
    review.append(b); review.hidden=false;
  }
  const error = get('restore-error');
  const cancel = get('btn-restore-cancel');
  const confirm = get('btn-restore-confirm');
  let preview;
  const legacy = get('legacy-preview'), owner = get('legacy-owner');
  function compare(raw,name,size,fromLegacy = false) {
    clearReview();
    const incoming = normalizeProgressBackup(raw);
    const packed = progressText(incoming);
    const bytes = new TextEncoder().encode(packed).length;
    if (bytes > PROGRESS_LIMIT) {
      showMessage(status, `Solo lectura · ${describeHistory(incoming)}. Tras compactar sin pérdida ocupa ${number.format(bytes)} bytes y supera los 4 MB. Se conserva el original. No se ha restaurado ni enviado ningún dato.`);
      if (!fromLegacy) offerAlternative(raw);
      return;
    }
    if (!fromLegacy && size>PROGRESS_LIMIT) {
      copy.hidden=false;
      copy.onclick=()=>download(packed,'progreso-compacto');
    }
    preview = {raw:JSON.parse(packed),revision:store.revision,fromLegacy};
    get('restore-filename').textContent = name;
    get('restore-current').textContent = store.blocked ? 'No se ha podido leer' : describeHistory(store.data);
    get('restore-incoming').textContent = describeHistory(incoming) + (size > PROGRESS_LIMIT
      ? ` · Representación compacta de ${number.format(bytes)} bytes. Se mantiene el archivo original.` : '');
    showMessage(error);
    dialog.showModal();
  }
  owner.onchange = () => { legacy.disabled = !owner.checked; };
  legacy.onclick = () => {
    if (!owner.checked) return;
    try {
      const candidate = store.legacyCandidate();
      compare(candidate,'Borrador anterior del navegador',0,true);
    } catch (e) { showMessage(get('legacy-status'),e.message); }
  };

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
    clearReview();
    button.disabled = true;
    try {
      if (file.size > MAX_FILE_BYTES) throw new Error('El archivo supera el límite de 16 MB.');
      const text = new TextDecoder('utf-8',{fatal:true}).decode(await file.arrayBuffer());
      const raw = JSON.parse(text);
      // Check the file before flushing or proposing any change to the current history.
      const incoming = normalizeProgressBackup(raw);
      if (new TextEncoder().encode(progressText(incoming)).length <= PROGRESS_LIMIT) {
        await store.flush();
        if (store.pending || store.conflict) throw new Error('Hay cambios sin guardar. Si hay un conflicto, usa «Exportar copia local y cargar el servidor» antes de restaurar.');
      }
      compare(raw,file.name,file.size);
    } catch (e) {
      showMessage(status, e instanceof SyntaxError ? 'El archivo no contiene un JSON válido.' : e.message);
    } finally { button.disabled = false; }
  };

  cancel.onclick = () => dialog.close();
  dialog.addEventListener('cancel', (event) => { if (confirm.disabled) event.preventDefault(); });
  dialog.addEventListener('close', () => {
    const previous = preview?.fromLegacy ? legacy : button;
    preview = null; clearReview(); previous.focus();
  });
  confirm.onclick = async () => {
    if (!preview) return;
    confirm.disabled = cancel.disabled = true;
    showMessage(error);
    try {
      if (preview.fromLegacy) {
        if (!owner.checked) throw new Error('Confirma primero la procedencia del borrador.');
        store.legacyCandidate();
      }
      const backup = await store.restore(preview.raw, preview.revision);
      if (preview.fromLegacy) {
        get('legacy-review').hidden = true;
        get('legacy-status').textContent = 'Borrador recuperado. Se conserva el original en el navegador.';
        get('legacy-notice').classList.add('hidden');
      }
      dialog.close();
      showMessage(status, backup ? `Historial restaurado. La copia anterior está en data\\backups\\${backup}` : 'Historial restaurado.');
      onRestore();
    } catch (e) { showMessage(error, e.message); }
    finally { confirm.disabled = cancel.disabled = false; }
  };
}

// A download click does not prove that the browser saved anything. Keep the local
// draft until the student can produce its bytes and explicitly confirms the switch.
export async function verifyDraftFile(file,snapshot) {
  if (typeof snapshot!=='string' || !file) return false;
  const expected=new TextEncoder().encode(snapshot);
  if (file.size!==expected.byteLength) return false;
  const actual=new Uint8Array(await file.arrayBuffer());
  return actual.length===expected.length && actual.every((value,i)=>value===expected[i]);
}

export function bindDraftReview(store,download,onLoad) {
  const byId=id=>document.getElementById(id);
  const review=byId('btn-load-server'), dialog=byId('draft-dialog');
  const picker=byId('btn-check-draft'), input=byId('check-draft-file');
  const confirm=byId('btn-draft-confirm'), cancel=byId('btn-draft-cancel'), status=byId('draft-check-result');
  let snapshot,verified=false,loading=false,sequence=0;
  review.onclick=()=>{
    if (dialog.open || loading || store.blocked) return;
    snapshot=JSON.stringify(store.data);
    verified=false; confirm.disabled=true;
    picker.disabled=cancel.disabled=false;
    status.textContent='';
    dialog.showModal();
    try { download(snapshot,'progreso'); }
    catch { status.textContent='No se pudo iniciar la descarga. Se conserva el borrador.'; }
  };
  picker.onclick=()=>input.click();
  input.onchange=async()=>{
    const [file]=input.files;
    input.value='';
    if (!file || !dialog.open || loading) return;
    const token=++sequence;
    verified=false; confirm.disabled=true;
    status.textContent='Comprobando la descarga…';
    let exact=false;
    try { exact=await verifyDraftFile(file,snapshot); } catch { /* Treat any read error as unverified. */ }
    if (!dialog.open || token!==sequence) return;
    verified=exact && JSON.stringify(store.data)===snapshot;
    status.textContent=!exact?'No coincide con la descarga o no se pudo leer. Se conserva tu borrador.'
      : !verified?'El historial cambió desde la descarga. Cancela y vuelve a exportar.'
      :'Copia comprobada. Coincide con el borrador actual.';
    confirm.disabled=!verified;
    if (verified) confirm.focus();
  };
  cancel.onclick=()=>dialog.close();
  dialog.addEventListener('cancel',e=>{ if (loading) e.preventDefault(); });
  dialog.addEventListener('close',()=>{
    sequence++; snapshot=null; verified=false; review.focus();
  });
  confirm.onclick=async()=>{
    if (!verified || !dialog.open || loading) return;
    loading=confirm.disabled=cancel.disabled=picker.disabled=true;
    try {
      await store.loadServer(snapshot);
    } catch (e) {
      verified=false; status.textContent='Se conserva el borrador. '+e.message;
      return;
    } finally { loading=cancel.disabled=picker.disabled=false; }
    dialog.close();
    await onLoad();
  };
}
