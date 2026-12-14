"""Exercise startup, stale binaries and the previous browser cache in an entirely separate copy."""
import json
from pathlib import Path
import shutil
import subprocess
import tempfile

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent


def run(url, folder):
    with sync_playwright() as pw:
        browser = pw.chromium.launch(channel='msedge', headless=True,
                                     args=['--mute-audio', '--autoplay-policy=no-user-gesture-required'])
        ctx = browser.new_context()
        ctx.add_init_script("""Object.defineProperty(navigator,'requestMIDIAccess',{
            configurable:true,value:async opts=>{
                window.attemptedMidi=(window.attemptedMidi||0)+1;
                if (opts.sysex !== false) throw new Error('unexpected sysex');
                if (window.attemptedMidi<3) throw new DOMException('Denied','NotAllowedError');
                await new Promise(resolve=>{window.allowPiano=resolve});
                const port={id:'piano',name:'Piano de prueba',state:'connected'};
                return {inputs:new Map([[port.id,port]]),outputs:new Map()};
            }})""")
        page = ctx.new_page()
        writes = []
        errors = []
        page.on('pageerror', lambda e: errors.append(str(e)))
        page.on('request',lambda r: writes.append(r.url) if r.method=='PUT' else None)
        beat = ctx.request.get(url + '/api/heartbeat').json()
        assert beat['version']==5 and beat['stale'] is False
        for changes in [dict(data='f'*64),dict(version=4),dict(stale=True)]:
            page.route('**/api/heartbeat',lambda route: route.fulfill(json={**beat,**changes}))
            page.goto(url)
            page.wait_for_selector('#startup-error')
            assert not page.evaluate('!!window.attemptedMidi')
            assert not writes
            page.unroute('**/api/heartbeat')
        page.route('**/api/heartbeat',lambda route: route.abort())
        page.reload()
        page.wait_for_selector('#startup-error')
        assert not writes
        page.unroute('**/api/heartbeat')
        page.click('#startup-error button')
        page.wait_for_selector('#card-songs')
        # A refused permission is not an implicit grant. Verify again before retry,
        # ignore duplicate requests and let Edge approve it without a reload.
        retry=page.locator('#retry-midi')
        retry.wait_for()
        assert page.evaluate('window.attemptedMidi') == 1
        page.route('**/api/heartbeat',lambda route: route.fulfill(json={**beat,'stale':True}))
        retry.click()
        page.wait_for_function("() => document.querySelector('#retry-midi-status').textContent.includes('cambiado')")
        assert page.evaluate('window.attemptedMidi') == 1
        page.unroute('**/api/heartbeat')
        retry.click()
        page.wait_for_function("() => document.querySelector('#retry-midi-status').textContent.includes('bloqueado')")
        assert retry.is_enabled() and page.evaluate('window.attemptedMidi') == 2
        retry.click()
        page.wait_for_function('() => !!window.allowPiano')
        assert retry.is_disabled()
        page.evaluate("document.querySelector('#retry-midi').click(); window.allowPiano()")
        retry.wait_for(state='hidden')
        assert 'Piano de prueba' in page.inner_text('#pill-midi')
        assert page.evaluate('window.attemptedMidi') == 3
        prior = page.evaluate("""() => {
            const data=structuredClone(oido.store.data);
            data.exercises.reading.total=31;
            data.settings.midiIn='not this instrument';
            const draft=JSON.stringify({data,revision:oido.store.revision,dirty:true});
            localStorage.setItem('oido-progress',draft);
            return draft;
        }""")
        page.reload()
        page.wait_for_selector('#legacy-notice')
        page.wait_for_selector('#card-songs')
        assert page.evaluate('oido.store.data.exercises.reading.total') == 0
        assert page.evaluate('oido.store.cacheKey')=='oido-progress:'+beat['data']
        page.click('[data-go="settings"]')
        assert page.locator('#legacy-preview').is_disabled()
        page.check('#legacy-owner')
        page.click('#legacy-preview')
        assert '31 respuestas' in page.inner_text('#restore-incoming')
        page.click('#btn-restore-cancel')
        assert page.evaluate('oido.store.data.exercises.reading.total') == 0
        page.click('#legacy-preview')
        page.click('#btn-restore-confirm')
        page.wait_for_function('() => oido.store.data.exercises.reading.total===31')
        assert page.evaluate('localStorage.getItem("oido-progress")') == prior
        assert page.evaluate('oido.store.data.settings.midiIn') != 'not this instrument'
        assert ctx.request.get(url+'/api/progress').json()['exercises']['reading']['total']==31
        assert ctx.request.put(url+'/api/progress',data={},headers={'X-Oido-Instance':'another'}).status == 412
        # The test copy contains no private assets or live instruments.
        with (folder/'public/js/app.js').open('a',encoding='utf-8') as file:
            file.write('\n// test hot replacement\n')
        before=len(writes)
        page.evaluate("""async () => {
            oido.store.data.exercises.reading.total=32;
            await oido.store.save(true);
        }""")
        assert len(writes)==before
        assert 'cambiado' in page.inner_text('#save-notice')
        assert page.evaluate('JSON.parse(localStorage.getItem(oido.store.cacheKey)).dirty')
        assert ctx.request.get(url+'/api/progress').json()['exercises']['reading']['total']==31
        assert ctx.request.get(url+'/api/heartbeat').json()['stale']
        page.reload()
        page.wait_for_selector('#startup-error')
        assert not page.evaluate('!!window.attemptedMidi')
        assert not errors, errors
        browser.close()


if __name__ == '__main__':
    with tempfile.TemporaryDirectory(prefix='oido-instance-') as tmp:
        folder=Path(tmp)
        for directory in ['lib','public/css','public/js','public/fonts']:
            shutil.copytree(ROOT/directory,folder/directory)
        for name in ['package.json','server.mjs','public/index.html','public/icon.svg','tools/live-host.py','tools/live-core.py']:
            (folder/name).parent.mkdir(exist_ok=True,parents=True)
            shutil.copyfile(ROOT/name,folder/name)
        server = subprocess.Popen(['node',str(folder/'server.mjs'),'--port','0','--no-pianoteq','--data-dir',str(folder/'data')],
                                  stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, encoding='utf-8')
        try:
            url=next(line.strip().split('Oído at ')[1] for line in server.stdout if 'Oído at ' in line)
            run(url,folder)
            print('Instance handshake, MIDI retry, legacy draft and coordinated restart OK')
        finally:
            server.terminate()
            server.wait(timeout=10)
