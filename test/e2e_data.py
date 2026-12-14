"""Exercise large file review and conflict protection without sending a real history."""
import json
from pathlib import Path
import tempfile
from e2e_workshops import isolated


def review(page):
    page.set_viewport_size(dict(width=320, height=700))
    page.click('[data-go="settings"]')
    page.evaluate('oido.store.flush()')
    page.wait_for_function('() => !oido.store.inFlight && !oido.store.pending')
    requests = []
    page.on('request', lambda r: requests.append(r.method) if '/api/progress' in r.url and r.method != 'GET' else None)
    original = page.evaluate('JSON.stringify(oido.store.data)')
    d = json.loads(original)
    variants = ['a'*221+str(i) for i in range(128)]
    state = d['exercises']['songs']
    state['items'] = {str(81000+i): dict(n=1,ok=1,variants=variants) for i in range(160)}
    state.update(total=160,correct=160)
    with tempfile.TemporaryDirectory() as tmp:
        path=Path(tmp)/'largo.json'
        payload=json.dumps(d,ensure_ascii=False,separators=(',',':')).encode('utf-8')
        assert len(payload)>4_000_000
        path.write_bytes(payload)
        page.locator('#restore-file').set_input_files(path)
        page.wait_for_selector('#restore-review button')
        assert not page.locator('#restore-dialog').is_visible()
        assert 'Solo lectura' in page.inner_text('#restore-status')
        assert 'referencias antiguas' in page.inner_text('#restore-review')
        assert page.evaluate('document.documentElement.scrollWidth <= innerWidth')
        with page.expect_download() as downloaded:
            page.click('#restore-review button')
        reduced=Path(tmp)/'copia.json'
        downloaded.value.save_as(reduced)
        assert reduced.stat().st_size<4_000_000
        assert path.read_bytes()==payload
        assert json.loads(reduced.read_bytes())['exercises']['songs']['total']==160
        page.locator('#restore-file').set_input_files(reduced)
        page.wait_for_selector('#restore-dialog')
        assert not page.locator('#restore-review').is_visible()
        assert '160 respuestas' in page.inner_text('#restore-incoming')
        page.click('#btn-restore-cancel')
        # Whitespace-heavy older exports can be downloaded compactly without a restoration.
        path.write_text(' '*4_100_000+original,encoding='utf-8')
        page.locator('#restore-file').set_input_files(path)
        page.wait_for_selector('#btn-restore-packed')
        with page.expect_download() as packed:
            page.click('#btn-restore-packed')
        compact=Path(tmp)/'compacto.json'
        packed.value.save_as(compact)
        assert compact.stat().st_size<4_000_000
        assert json.loads(compact.read_bytes())['exercises']['songs']['total']==0
        page.click('#btn-restore-cancel')
        assert page.evaluate('JSON.stringify(oido.store.data)')==original
        assert not requests,requests

        # Byte-level receipt and the draft must both still match after download.
        with page.expect_download() as downloaded:
            page.click('#btn-load-server')
        draft=Path(tmp)/'draft.json'
        downloaded.value.save_as(draft)
        page.locator('#check-draft-file').set_input_files(draft)
        page.wait_for_selector('#btn-draft-confirm:enabled')
        page.evaluate('oido.store.data.settings.sessionLength=51')
        page.click('#btn-draft-confirm')
        page.wait_for_function('() => document.querySelector("#draft-check-result").textContent.includes("desde la descarga")')
        assert page.evaluate('oido.store.data.settings.sessionLength')==51
        assert page.is_disabled('#btn-draft-confirm')
        assert not requests
        page.click('#btn-draft-cancel')


if __name__ == '__main__':
    isolated(review)
    print('Local review, separate copy, receipts and zero writes OK')
