"""Daily plans, no-device fallback, focused link rehearsal and return. Synthetic catalogue only."""
from e2e_workshops import isolated, answer, done
from e2e_pieces import press, wait_phase, play_study, report, take
from e2e_songs import choose_song, home
from e2e_continuation import complete


def check(page):
    page.set_default_timeout(10000)
    page.set_viewport_size(dict(width=320, height=700))
    page.wait_for_function("() => oido.midi.status==='nodevice'")
    page.select_option('#plan-time','5')
    page.click('#practice-plan summary')
    page.select_option('#plan-goal','reading')
    assert 'Lectura' in page.inner_text('.plan-controls') and 'quedará sin comprobar' in page.inner_text('#practice-plan')
    page.select_option('#plan-goal','rhythm')
    assert 'Cuatro pulsos sin clic' in page.inner_text('.plan-overview')
    page.select_option('#plan-goal','balanced')
    first=page.inner_text('.plan-overview')
    assert 'Eco' in first and 'silencio' in first
    page.click('#change-0')
    assert page.inner_text('.plan-overview')!=first
    assert page.evaluate('document.activeElement.id')=='change-0'
    assert page.evaluate('document.documentElement.scrollWidth <= innerWidth')
    page.select_option('#plan-goal','listen')
    page.set_viewport_size(dict(width=1280,height=800))
    page.click('#btn-plan')
    answer(page)
    for n in [64,62,60]:
        page.locator(f'#ov-kb [data-note="{n}"]').press('Enter')
        page.wait_for_timeout(55)
    assert '✓' in done(page)
    assert page.evaluate("oido.store.data.workshops.rows.at(-1).source")=='screen'
    page.click('#ws-continue')
    page.click('#ws-begin')
    page.wait_for_selector('#ws-choice')
    page.click('[data-answer="0"]')
    done(page)
    page.click('#ws-continue')
    answer(page)
    press(page,[60])
    done(page)
    assert page.inner_text('#ws-continue')=='Terminar el plan'
    page.click('#ws-continue')
    page.wait_for_selector('#home.active')
    assert page.evaluate("oido.store.data.workshops.rows.length")==3
    assert page.evaluate("Object.values(oido.store.data.exercises).every(e=>!e.total)")
    assert '3 respuestas en talleres' in page.inner_text('#today-line')
    page.click('[data-go="stats"]')
    assert 'Aún no hay práctica' not in page.inner_text('#stats-body')
    assert page.locator('.workshop-history [data-revisit]').count()==3
    page.select_option('#stats-filter','functional')
    assert page.locator('.workshop-history [data-revisit]').count()==1
    assert 'sin práctica' not in page.locator('#stats-filter option:checked').inner_text()
    page.set_viewport_size(dict(width=320,height=700))
    assert page.evaluate('document.documentElement.scrollWidth <= innerWidth')
    page.click('[data-revisit="produce-1"]')
    page.wait_for_selector('#ws-begin')
    page.click('#ws-stop')
    page.wait_for_selector('#home.active')
    assert page.evaluate("oido.store.data.workshops.rows.length")==3
    page.set_viewport_size(dict(width=1280,height=800))
    print('First plan, history, filters and new workshop without MIDI OK', flush=True)

    page.evaluate("""() => {
        oido.midi.status='connected';
        oido.midi.dispatchEvent(new CustomEvent('status'));
    }""")
    choose_song(page,8363)
    page.select_option('[data-practice-setting="songHand"]','right')
    page.select_option('[data-practice-setting="songMode"]','tempo')
    page.select_option('#plan-goal','repertoire')
    assert 'Visitas' in page.inner_text('.plan-overview')
    page.click('#plan-play')
    page.wait_for_selector('#ov-go')
    page.click('#ov-go')
    wait_phase(page,'answering')
    assert page.evaluate('oido.trainer.plan') is None
    complete(page,True)
    home(page)
    # Reuse the exact material, route and assessment contract of this disposable take.
    page.evaluate("""() => {
        const d=oido.store.data, c=d.passages.at(-1), row=c.takes.at(-1);
        c.takes=[1,2,3,4].map(n=>({...row,session:'s'+n,id:'t'+n,at:row.at-(5-n)*86400000,
            day:'2026-01-0'+n,issues:n===3?[]:[[4,'pitch']]}));
        oido.show('home');
    }""")
    assert 'Enlace' in page.inner_text('.plan-overview')
    assert '3 de 4' in page.locator('#practice-plan').text_content()
    # Start on the chosen focus here. The other test exercises transitions from complete question blocks.
    page.evaluate("""() => {
        const t=oido.trainer; t.startPlan();
    }""")
    page.wait_for_function('() => oido.trainer.plan?.blocks[1]?.link')
    page.evaluate("""() => {
        const t=oido.trainer, p=t.plan;
        t.finish(); p.index=1; t.startPlanBlock(p);
    }""")
    wait_phase(page,'answering')
    assert take(page)['purpose']=='bridge'
    assert page.evaluate('oido.trainer.q.assisted')
    play_study(page,take(page))
    report(page)
    assert page.evaluate('oido.store.data.exercises.songs.total')==1
    assert 'Volver al pasaje original' in page.inner_text('#p-report button.primary')
    page.keyboard.press('Enter')
    wait_phase(page,'answering')
    assert page.evaluate("oido.trainer.q.trace.kind")=='practice'
    complete(page,False)
    assert page.evaluate('oido.store.data.exercises.songs.total')==2
    assert page.evaluate("oido.store.data.exercises.songs.trials.at(-1).kind")=='practice'
    page.evaluate('oido.trainer.session.timer.elapsed=350000')
    page.keyboard.press('Enter')
    page.wait_for_selector('#home.active')
    assert page.evaluate('oido.store.data.sessions.at(-1).activeSec')>=350
    assert page.evaluate('oido.store.data.settings.song')==8363
    print('Assigned link, return and elapsed budget OK',flush=True)
    check_return_without_rehearsal(page)


def check_return_without_rehearsal(page):
    # The correctly played whole passage above must not automatically prompt the same drill.
    page.select_option('#plan-time','12')
    page.select_option('#plan-goal','balanced')
    assert 'Enlace ·' not in page.inner_text('.plan-overview')
    assert 'Sin ensayo previo' not in page.inner_text('.plan-overview')

    def next_day():
        # Advance only this synthetic example. Respect local dates even around midnight or DST.
        page.evaluate("""async () => {
            const {localDay} = await import('./js/learning-evidence.js');
            const d=oido.store.data, state=d.exercises.songs, last=state.trials.at(-1);
            const c=d.passages.at(-1), exposure=d.ledger.exposures[last.trace.material];
            const at=Date.now()-2*86400000;
            for (const [i,r] of c.takes.entries()) {
                r.at=at-(c.takes.length-1-i)*86400000;
                r.day=localDay(r.at);
            }
            for(const r of Object.values(d.ledger.exposures)) if (r.family===exposure.family) {
                r.at=at+1; r.day=localDay(r.at);
            }
            last.trace.at=at; last.trace.day=localDay(at); last.at=at;
            const item=state.contexts[last.scope]?.items[last.item];
            if (item?.lessonAt) item.lessonAt=at-100;
            oido.store.save(true);
        }""")
        page.wait_for_function('() => !oido.store.inFlight && !oido.store.pending')
        page.reload()
        page.wait_for_selector('#card-songs')
        page.evaluate("""() => {
            oido.midi.status='connected';
            oido.midi.dispatchEvent(new CustomEvent('status'));
        }""")
        page.select_option('#plan-time','12')
        page.select_option('#plan-goal','balanced')
        view=page.inner_text('.plan-overview')
        assert 'Sin ensayo previo' in view and 'compás' not in view,view

    next_day()
    page.locator('.song-preview summary').click()
    page.wait_for_function("""() => !document.querySelector('.plan-overview').textContent.includes('Sin ensayo previo')""")
    page.locator('.song-preview summary').click()
    assert page.evaluate('oido.store.data.exercises.songs.total')==2
    next_day()
    page.evaluate("""() => {oido.trainer.startPlan();}""")
    page.wait_for_function('() => oido.trainer.plan?.blocks.some(b=>b.recall)')
    page.evaluate("""() => {
        const t=oido.trainer,p=t.plan;
        t.finish(); p.index=p.blocks.findIndex(b=>b.recall); t.startPlanBlock(p);
    }""")
    wait_phase(page,'answering')
    assert take(page)['mode']=='tempo' and take(page)['purpose']=='piece'
    assert page.evaluate("""() => {
        const {q,take}=oido.trainer;
        return q.linkCheck.index===4 && q.linkSpaced && !q.assisted && !q.trace.help && take.scored;
    }""")
    complete(page,False)
    text=page.inner_text('#p-report')
    assert 'Enlace en compás 2' in text and 'sin ensayo previo' in text,text
    assert page.evaluate('oido.store.data.exercises.songs.total')==3
    assert page.evaluate("oido.store.data.passages.at(-1).takes.at(-1).delayed")
    assert page.evaluate("!('linkSpaced' in oido.store.data.exercises.songs.trials.at(-1).trace)")
    assert page.evaluate("""async () => {
        const {passageSuggestion}=await import('./js/passages.js');
        return !passageSuggestion(oido.store.data.passages.at(-1).takes);
    }""")
    home(page)
    next_plan=page.inner_text('.plan-overview')
    assert 'Sin ensayo previo' not in next_plan and 'Enlace ·' not in next_plan
    print('Spaced full return, preview deferral, evidence at the target, and retirement OK',flush=True)


def check_musical_followup(page):
    # Sufficient overall result at 50% with an inaccurate arrival. Enter should repair, not accelerate.
    page.evaluate("""() => {
        oido.midi.status='connected';
        oido.midi.dispatchEvent(new CustomEvent('status'));
    }""")
    choose_song(page,8363)
    for name,value in [('songHand','right'),('songMode','tempo'),('songTempo','50')]:
        page.select_option(f'[data-practice-setting="{name}"]',value)
    page.click('#plan-play')
    page.click('#ov-go')
    wait_phase(page,'answering')

    def attempt(wrong):
        page.evaluate("""async wrong => {
            const t=oido.trainer;
            t.q.source='midi';
            const a=t.take;
            a.played=a.compiled.perf.map((e,i)=>({
                t:a.entryTime+10+60000*e.beat/a.bpm,midi:e.notes[0]+(wrong===i?1:0)}));
            await t.finishTake();
        }""",wrong)
        return report(page)

    first=attempt(4)
    assert 'Superada' in first['title'] and 'revisa el enlace' in first['title'],first
    assert any('Subir tempo' in b for b in first['buttons']) and 'enlace' in first['buttons'][0],first
    assert 'pasaje entero' in first['action']
    page.keyboard.press('Enter')
    wait_phase(page,'answering')
    assert take(page)['purpose']=='bridge'
    play_study(page,take(page))
    report(page)
    page.keyboard.press('Enter')
    wait_phase(page,'answering')
    assert take(page)['bpm']==120 and take(page)['mode']=='tempo'
    # A pitch problem on attack 1 has no previous attack. Its bar can still be studied freely.
    other=attempt(0)
    assert 'Practicar compás 1' in other['buttons'][0] and 'a tu ritmo' in other['action'],other
    page.keyboard.press('Enter')
    wait_phase(page,'answering')
    assert take(page)['mode']=='study' and take(page)['purpose']=='bar'
    assert page.evaluate('!oido.trainer.take.accomp && !oido.trainer.take.click')
    play_study(page,take(page))
    report(page)
    page.keyboard.press('Enter')
    wait_phase(page,'answering')
    assert take(page)['bpm']==120 and take(page)['mode']=='tempo'
    good=attempt(None)
    assert 'Subir tempo' in good['buttons'][0] and 'siguiente tempo' in good['action'],good
    assert page.evaluate('oido.store.data.exercises.songs.total')==3
    assert page.evaluate('oido.store.data.settings.songTempo')==50
    print('Song repair, free bar, original tempo and optional acceleration OK',flush=True)


if __name__ == '__main__':
    isolated(check)
    isolated(check_musical_followup)
