"""Muted, disposable Edge contexts for tests with simulated MIDI only."""
def edge(pw, headed=False):
    return pw.chromium.launch(channel='msedge', headless=not headed, args=[
        '--autoplay-policy=no-user-gesture-required', '--mute-audio',
        '--use-fake-device-for-media-stream', '--disable-background-networking'])


def isolated_context(browser, **options):
    ctx = browser.new_context(**options)
    ctx.add_init_script("""Object.defineProperty(navigator,'requestMIDIAccess',{
        configurable:true, value:async()=>({inputs:new Map(),outputs:new Map(),onstatechange:null})
    })""")
    return ctx
