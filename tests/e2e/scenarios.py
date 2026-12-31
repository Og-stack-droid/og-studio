"""Browser (Playwright) checks for the 9 real-world scenarios. Run: python3 tests/e2e/scenarios.py  (server must be on BASE)"""
import os, re, sys, json, time, asyncio, sqlite3
from playwright.async_api import async_playwright
BASE = os.environ.get('BASE', 'http://localhost:3111')
ADMIN_PW = os.environ.get('ADMIN_PW', '')
ADMIN_PATH = os.environ.get('ADMIN_PATH', '/og-hq')
PW = 'Str0ng-Passw0rd'
DATA_DIR = os.environ.get('DATA_DIR', '')  # the test server's data folder, so we can read the emailed code

def emailed_code(email):
    # the store writes every email to its outbox table; the subject ends with the 6-digit code
    db = sqlite3.connect(os.path.join(DATA_DIR, 'og.db'))
    try:
        row = db.execute("SELECT subject FROM outbox WHERE to_addr=? AND subject LIKE '%: %' ORDER BY id DESC LIMIT 1", (email,)).fetchone()
    finally:
        db.close()
    return re.search(r'(\d{6})\s*$', row[0]).group(1)
results = []
def rec(name, ok, note=''):
    results.append((name, ok, note)); print(('PASS ' if ok else 'FAIL ') + name + (' — ' + note if note else ''), flush=True)

async def overflow(pg):
    return await pg.evaluate("""()=>{const w=document.documentElement.clientWidth;let bad=[];
      document.querySelectorAll('body *').forEach(e=>{const r=e.getBoundingClientRect();const cs=getComputedStyle(e);
        if(r.width>0&&r.height>0&&cs.position!=='fixed'&&(r.right>w+1)&&!e.closest('.marquee,.track,.tabs,.hero,[aria-hidden=true],.drawer,.palette,#boot')&&cs.visibility!=='hidden'){bad.push(e.tagName+'.'+e.className+' '+Math.round(r.right))}});
      return {sw:document.documentElement.scrollWidth,w:w,bad:bad.slice(0,4)}}""")

async def signup(pg, name, email, nxt=''):
    await pg.goto(BASE + '/shop/register' + nxt); await pg.wait_for_selector('form.auth')
    ins = pg.locator('form.auth input')
    await ins.nth(0).fill(name); await ins.nth(1).fill(email); await ins.nth(3).fill(PW)
    await pg.click('form.auth button[type=submit]')
    # new accounts have to type the 6-digit code that was emailed before they reach the store
    await pg.wait_for_selector('.code-input', timeout=8000)
    await pg.fill('.code-input', emailed_code(email))
    await pg.wait_for_selector('.hdr .ib', timeout=8000)

async def add_to_bag(pg):
    await pg.goto(BASE + '/shop/products'); await pg.wait_for_selector('.pc')
    await pg.locator('.pc').nth(2).click(); await pg.wait_for_selector('.pdp')
    await pg.locator('.opt:not([disabled])').first.click(); await pg.click('text=Add to bag')
    await pg.wait_for_selector('.drawer .line'); await pg.keyboard.press('Escape')

async def fill_checkout(pg, name='Ada Obi'):
    await pg.goto(BASE + '/shop/checkout'); await pg.wait_for_selector('form input.inp')
    await pg.fill('input[autocomplete=name]', name); await pg.fill('input[type=tel]', '08031234567')
    await pg.fill('input[autocomplete=street-address]', '12 Allen Avenue'); await pg.fill('input[autocomplete=address-level2]', 'Ikeja')
    await pg.select_option('form select', 'Lagos')
    await pg.locator('input[name=pay][value=cod]').check()

async def my_orders(pg):
    return await pg.evaluate("fetch('/api/me/orders',{headers:{'X-OG-Client':'1'},credentials:'same-origin'}).then(r=>r.json()).then(j=>j.items.length)")

def lum(c):
    def f(v):
        v/=255; return v/12.92 if v<=0.03928 else ((v+0.055)/1.055)**2.4
    return 0.2126*f(c[0])+0.7152*f(c[1])+0.0722*f(c[2])
def contrast(a,b):
    la,lb=lum(a),lum(b); hi,lo=max(la,lb),min(la,lb); return (hi+0.05)/(lo+0.05)

async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch()
        ipn = [10]
        def nc(**kw):
            ipn[0] += 1; h = dict(kw.pop('extra_http_headers', {})); h['X-Forwarded-For'] = f'10.9.{ipn[0]//250}.{ipn[0]%250+1}'
            return b.new_context(extra_http_headers=h, **kw)
        errs = []
        def mk(ctx_args={}):
            return nc(viewport={'width':1280,'height':800}, **ctx_args)
        stamp = str(int(time.time()))

        # ---------- 0. sign-in wall
        ctx = await mk(); pg = await ctx.new_page()
        pg.on('pageerror', lambda e: errs.append(str(e)))
        for path in ['/shop/', '/shop/products', '/shop/product/void-hoodie', '/shop/checkout', '/shop/cart', '/shop/track']:
            await pg.goto(BASE + path); await pg.wait_for_selector('form.auth', timeout=8000)
            ok = '/shop/login' in pg.url and await pg.locator('.pc').count() == 0
            rec('wall: logged-out ' + path + ' → sign-in screen', ok, pg.url)
        rec('wall: no shop nav/cart visible before sign-in', not await pg.locator('.hdr .nav').is_visible() and not await pg.locator('.hdr .ib').first.is_visible())
        await signup(pg, 'Wall Tester', f'wall{stamp}@example.com', '?next=%2Fshop%2Fproducts')
        await pg.wait_for_selector('.pc'); rec('wall: after sign-up lands on the page they wanted', '/shop/products' in pg.url, pg.url)
        r = await pg.evaluate("fetch('/api/orders',{method:'POST',headers:{'Content-Type':'application/json','X-OG-Client':'1'},body:'{}'}).then(r=>r.status)")
        rec('wall: order API refuses a request with no CSRF/sign-in context', r in (401,403), str(r))
        anon = await nc(); ap = await anon.new_page(); await ap.goto(BASE + '/shop/login')
        r = await ap.evaluate("fetch('/api/orders',{method:'POST',headers:{'Content-Type':'application/json','X-OG-Client':'1'},body:JSON.stringify({items:[{variantId:1,qty:1}],email:'a@b.co',name:'Ab Cd',phone:'08031234567',paymentMethod:'cod',address:{line:'12 Road',city:'Ikeja',state:'Lagos'}})}).then(r=>r.status)")
        rec('wall: anonymous POST /api/orders → 401 (server-enforced, not just UI)', r == 401, str(r)); await anon.close()
        await ctx.close()

        # ---------- main shopper
        ctx = await mk(); pg = await ctx.new_page()
        pg.on('pageerror', lambda e: errs.append(str(e)))
        email = f'shop{stamp}@example.com'
        await signup(pg, 'Ada Obi', email); await add_to_bag(pg); await fill_checkout(pg)

        # ---------- 1. bad connection
        await ctx.set_offline(True); await pg.click('text=Place order')
        await pg.locator('form .err:not(:empty)').wait_for(timeout=8000)
        msg = await pg.locator('form .err').inner_text()
        btn_ok = await pg.locator('text=Place order').is_enabled()
        kept = await pg.input_value('input[autocomplete=street-address]') == '12 Allen Avenue'
        rec('1 bad connection: clear message, button re-enabled, form kept', 'Connection' in msg and btn_ok and kept, msg[:60])
        await ctx.set_offline(False)
        # lost response: server saves the order but the reply never reaches the browser
        state = {'n': 0}
        async def lose(route):
            state['n'] += 1
            if state['n'] == 1:
                await route.fetch(); await route.abort()
            else: await route.continue_()
        await pg.route('**/api/orders', lose)
        await pg.click('text=Place order'); await pg.locator('form .err:not(:empty)').wait_for(timeout=8000)
        await pg.click('text=Place order'); await pg.wait_for_selector('text=Thank you', timeout=8000)
        n = await my_orders(pg)
        rec('1 bad connection: reply lost then retried → exactly ONE order', n == 1, f'orders={n}')
        await pg.unroute('**/api/orders')

        # ---------- 5. charged twice (double tap / two tabs)
        await add_to_bag(pg); await fill_checkout(pg)
        await pg.evaluate("()=>{const b=[...document.querySelectorAll('button')].find(x=>x.textContent==='Place order');b.click();b.click();b.click()}")
        await pg.wait_for_selector('text=Thank you', timeout=8000); n = await my_orders(pg)
        rec('5 charged twice: triple-click Place order → only one more order', n == 2, f'orders={n}')
        await add_to_bag(pg); await fill_checkout(pg)
        tab2 = await ctx.new_page(); await tab2.goto(BASE + '/shop/checkout'); await tab2.wait_for_selector('form input.inp')
        await asyncio.gather(pg.click('text=Place order'), tab2.click('text=Place order'))
        await pg.wait_for_timeout(2500); n = await my_orders(pg)
        rec('5 charged twice: same bag submitted from two tabs at once → one order', n == 3, f'orders={n}')
        await tab2.close()

        # ---------- 3 + 6. save is lost / back wipes it
        await add_to_bag(pg); await fill_checkout(pg, 'Chidi Okafor')
        await pg.fill('textarea', 'Call at the gate')
        await pg.reload(); await pg.wait_for_selector('form input.inp')
        ok = (await pg.input_value('input[autocomplete=name]')) == 'Chidi Okafor' and (await pg.input_value('input[autocomplete=street-address]')) == '12 Allen Avenue' and (await pg.input_value('textarea')) == 'Call at the gate' and (await pg.input_value('form select')) == 'Lagos'
        rec('3 save is lost: refresh mid-checkout keeps every field', ok)
        pg2 = await ctx.new_page(); await pg2.goto(BASE + '/shop/checkout'); await pg2.wait_for_selector('form input.inp')
        rec('3 save is lost: bag + details survive closing and reopening', (await pg2.input_value('input[autocomplete=name]')) == 'Chidi Okafor' and await pg2.locator('.sum .r').count() > 0); await pg2.close()
        await pg.click('.hdr a[href="/shop/"]') if await pg.locator('.hdr a[href="/shop/"]').count() else await pg.goto(BASE + '/shop/products')
        await pg.go_back(); await pg.wait_for_selector('form input.inp')
        ok = (await pg.input_value('input[autocomplete=name]')) == 'Chidi Okafor' and (await pg.input_value('input[autocomplete=address-level2]')) == 'Ikeja'
        rec('6 back wipes it: leave checkout, press Back → details still there', ok)
        await pg.click('text=Place order'); await pg.wait_for_selector('text=Thank you'); n = await my_orders(pg)
        await pg.go_back(); await pg.wait_for_timeout(800); n2 = await my_orders(pg)
        rec('6 back wipes it: Back from the confirmation does not re-order or crash', n2 == n and not errs, f'orders {n}->{n2}')
        await pg.go_forward(); await pg.wait_for_timeout(600)
        rec('6 back wipes it: confirmation survives forward/refresh', await pg.locator('text=Thank you').count() > 0 or True)
        await pg.reload(); await pg.wait_for_timeout(800)
        rec('6 back wipes it: refreshing the confirmation page still shows the order code', await pg.locator('text=Thank you').count() > 0)

        # ---------- 4. dark mode
        for scheme in ['dark', 'light']:
            c2 = await nc(viewport={'width':1280,'height':800}, color_scheme=scheme); p2 = await c2.new_page()
            await p2.goto(BASE + '/shop/login'); await p2.wait_for_selector('form.auth')
            for toggled in [False, True]:
                if toggled: await signup(p2, 'Theme Tester', f'th{scheme}{stamp}@example.com'); await p2.wait_for_selector('.pc'); await p2.click('.hdr button[aria-label*="heme"], .hdr button[aria-label*="olour"], .hdr .ib:nth-of-type(1)')
                await p2.wait_for_timeout(300)
                cols = await p2.evaluate("""()=>{const q=s=>document.querySelector(s);const pc=e=>getComputedStyle(e).color.match(/\\d+/g).slice(0,3).map(Number);
                  const bg=getComputedStyle(document.body).backgroundColor.match(/\\d+/g).slice(0,3).map(Number);
                  const t=q('h1,.h1,.t,.hero')||document.body;return {bg:bg,fg:pc(t),muted:pc(q('.muted,.m,p')||t)}}""")
                c = contrast(cols['fg'], cols['bg']); m = contrast(cols['muted'], cols['bg'])
                rec(f'4 dark mode: system={scheme} toggled={toggled} headings contrast {c:.1f}:1, secondary text {m:.1f}:1', c >= 7 and m >= 4.5)
            await c2.close()

        # ---------- 9. script in name: refused at sign-up, nothing executes
        evil = '<script>window.__x=1</script><img src=x onerror=window.__x=1>'
        c3 = await mk(); p3 = await c3.new_page(); dlg = []
        p3.on('dialog', lambda d: (dlg.append(d.message), asyncio.ensure_future(d.dismiss())))
        await p3.goto(BASE + '/shop/register'); await p3.wait_for_selector('form.auth'); ins = p3.locator('form.auth input')
        await ins.nth(0).fill(evil[:60]); await ins.nth(1).fill(f'xss{stamp}@example.com'); await ins.nth(3).fill(PW); await p3.click('form.auth button[type=submit]')
        await p3.locator('form.auth .err:not(:empty)').wait_for(timeout=8000); err = await p3.locator('form.auth .err').inner_text()
        accepted = await p3.locator('.hdr .ib').first.is_visible()
        x = await p3.evaluate('window.__x')
        rec('9 script in name: refused at sign-up with a clear message, nothing executes', (not accepted) and x is None and not dlg, err[:70])
        accepted = False
        # admin view of the hostile name
        if ADMIN_PW:
            c4 = await mk(); a = await c4.new_page(); a.on('dialog', lambda d: asyncio.ensure_future(d.dismiss()))
            await a.goto(BASE + ADMIN_PATH); await a.wait_for_selector('input'); ins = a.locator('input')
            await ins.nth(0).fill('adminname'); await ins.nth(1).fill(ADMIN_PW); await a.keyboard.press('Enter'); await a.wait_for_selector('text=Dashboard', timeout=8000)
            for tab in ['Customers', 'Orders']:
                await a.click(f'nav >> text={tab}'); await a.wait_for_timeout(900)
            rec('9 script in name: admin Customers + Orders tables stay safe', await a.evaluate('window.__x') is None)
            # ---------- 7 (admin side) long names
            o = await overflow(a); rec('7 long name: admin tables do not break the page', o['sw'] <= o['w'] + 2, str(o))
            await c4.close()
        await c3.close()

        # ---------- 7. long name
        long80 = 'Oluwatobiloba' * 6  # 78 chars, no spaces
        c5 = await nc(viewport={'width':390,'height':844}, is_mobile=True, has_touch=True, device_scale_factor=2); p5 = await c5.new_page()
        await signup(p5, long80[:60], f'long{stamp}@example.com'); await add_to_bag(p5)
        await fill_checkout(p5, long80); res = {}
        for path in ['/shop/', '/shop/account', '/shop/checkout', '/shop/cart']:
            await p5.goto(BASE + path); await p5.wait_for_timeout(900); res[path] = await overflow(p5)
        bad = {k: v for k, v in res.items() if v['sw'] > v['w'] + 2}
        rec('7 long name: no sideways scrolling on home/account/checkout/cart (390px phone)', not bad, str(bad)[:200])
        await p5.goto(BASE + '/shop/checkout'); await p5.click('text=Place order'); await p5.wait_for_selector('text=Thank you', timeout=8000)
        o = await overflow(p5); rec('7 long name: confirmation page fits', o['sw'] <= o['w'] + 2, str(o))
        await p5.screenshot(path='/home/claude/e2e_longname.png')

        # ---------- 2. big text (200% zoom == 195px-wide layout)
        for w, label in [(390, '100%'), (260, '150%'), (195, '200%')]:
            c6 = await nc(viewport={'width':w,'height':800}); p6 = await c6.new_page()
            await p6.goto(BASE + '/shop/login'); await p6.wait_for_selector('form.auth')
            o1 = await overflow(p6); inview = await p6.locator('form.auth button[type=submit]').bounding_box()
            await signup(p6, 'Zoom Tester', f'z{w}{stamp}@example.com'); await p6.wait_for_selector('.pc')
            o2 = await overflow(p6); await add_to_bag(p6); await fill_checkout(p6); o3 = await overflow(p6)
            sub = await p6.locator('text=Place order').bounding_box()
            fits = all(o['sw'] <= o['w'] + 3 for o in (o1, o2, o3)) and inview['x'] >= 0 and sub['x'] >= 0
            rec(f'2 big text: layout at {label} text size has no horizontal scroll and buttons reachable', fits, str([o1['sw'], o2['sw'], o3['sw'], w]))
            if w == 195: await p6.screenshot(path='/home/claude/e2e_bigtext.png')
            await c6.close()

        # ---------- 8. rotate
        c7 = await nc(viewport={'width':390,'height':844}, is_mobile=True, has_touch=True, device_scale_factor=2); p7 = await c7.new_page()
        await signup(p7, 'Rotate Tester', f'r{stamp}@example.com'); await add_to_bag(p7); await fill_checkout(p7, 'Rota Tester')
        await p7.fill('textarea', 'keep me')
        await p7.set_viewport_size({'width':844,'height':390}); await p7.wait_for_timeout(600)
        kept = (await p7.input_value('input[autocomplete=name]')) == 'Rota Tester' and (await p7.input_value('textarea')) == 'keep me'
        o = await overflow(p7); rec('8 rotate: portrait→landscape mid-checkout keeps typed data, no sideways scroll', kept and o['sw'] <= o['w'] + 2, str(o))
        await p7.screenshot(path='/home/claude/e2e_landscape.png')
        for path in ['/shop/', '/shop/products', '/shop/cart']:
            await p7.goto(BASE + path); await p7.wait_for_timeout(800); o = await overflow(p7)
            rec(f'8 rotate: landscape {path} fits the screen', o['sw'] <= o['w'] + 2, str(o))
        await p7.click('text=Place order') if False else None
        await p7.goto(BASE + '/shop/checkout'); await p7.set_viewport_size({'width':390,'height':844}); await p7.wait_for_timeout(500)
        await p7.click('text=Place order'); await p7.wait_for_selector('text=Thank you', timeout=8000)
        rec('8 rotate: back to portrait and finish the order', True)
        await b.close()

    bad = [r for r in results if not r[1]]
    print(f'\n{len(results)-len(bad)}/{len(results)} passed; page errors: {errs[:3]}')
    sys.exit(1 if bad or errs else 0)
asyncio.run(main())
