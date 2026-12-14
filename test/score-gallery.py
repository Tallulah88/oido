"""Regenerate the synthetic gallery and reach the last system through a normal viewport."""
from pathlib import Path
import subprocess
from browser_lab import edge, isolated_context
from playwright.sync_api import sync_playwright


def main():
    root = Path(__file__).resolve().parents[1]
    out = root / 'test' / 'out'
    subprocess.run(['node', 'tools/score-gallery.mjs'], cwd=root, check=True)
    with sync_playwright() as pw:
        browser = edge(pw)
        try:
            page = isolated_context(browser, viewport={'width': 1100, 'height': 740}).new_page()
            page.goto((out / 'gallery.html').as_uri())
            page.evaluate('document.fonts.ready')
            headings = page.locator('h4')
            assert headings.count() >= 17 and 'advanced, narrow' in headings.last.inner_text()
            drawings = page.locator('svg')
            assert drawings.count() >= headings.count()
            # A programmatic scrollIntoView can reach overflow:hidden content that a wheel cannot.
            before = page.evaluate('window.scrollY')
            page.mouse.move(450, 480)
            page.mouse.wheel(0, page.evaluate('document.documentElement.scrollHeight'))
            page.wait_for_function('''() => {
                const end = [...document.querySelectorAll("svg")].at(-1).getBoundingClientRect();
                return end.width > 0 && end.height > 0 && end.bottom <= innerHeight+1 && end.bottom > 0;
            }''', timeout=5000)
            after = page.evaluate('window.scrollY')
            assert after > before
            page.screenshot(path=out / 'gallery-end.png')
            print(f'{headings.count()} scores, {drawings.count()} SVGs, scrolled {after-before} px to last system')
        finally:
            browser.close()


if __name__ == '__main__':
    main()
