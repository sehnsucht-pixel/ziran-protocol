#!/usr/bin/env python3
# Builds the ZIRAN look-and-layout pages (design/ui/canvas/*.dc.html): 12 pages sharing one
# style and menu, with sample data. Run from anywhere:  python3 design/ui/build-mockup.py
# then  python3 design/ui/make-preview.py  to refresh the browser previews.
# The canvas's own layout file (canvas.json) is left alone once it exists.
import json, os, datetime, html

HERE = os.path.dirname(os.path.abspath(__file__))
OUTDIR = os.path.join(HERE, "canvas")
os.makedirs(OUTDIR, exist_ok=True)
LOGO = "/_blob/6e3616b066945509a17b6c9492108567"
LOGO_BIG = "/_blob/b8a99f25352667fb9ff5d8053df79ef5"

d = json.load(open(os.path.join(HERE, "..", "..", "data", "chapters.json"), encoding="utf-8"))
CH = d["chapters"]
CUR = 12                     # sample state: chapter 12, 31 of its 49 characters revealed
K = 31
REVEALED = sum(c["length"] for c in CH[:CUR - 1]) + K          # 613
PER_CHAR = 18910.741301059
MINTED = REVEALED * PER_CHAR
SOLP = 150.0

def f0(x): return f"{x:,.0f}"
def f2(x): return f"{x:,.2f}"

# ---------------------------------------------------------------- icons (stroke svg)
P = {
 "home": '<path d="M3 11l9-7 9 7"/><path d="M5 10v10h14V10"/>',
 "swap": '<path d="M7 4v16"/><path d="M3 8l4-4 4 4"/><path d="M17 20V4"/><path d="M13 16l4 4 4-4"/>',
 "drop": '<path d="M12 3s6 7 6 11a6 6 0 0 1-12 0c0-4 6-11 6-11z"/>',
 "mine": '<path d="M12 3v4"/><path d="M12 17v4"/><path d="M3 12h4"/><path d="M17 12h4"/><circle cx="12" cy="12" r="3"/>',
 "user": '<circle cx="12" cy="8" r="4"/><path d="M4 21c1.5-4 4.5-6 8-6s6.5 2 8 6"/>',
 "users": '<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20c1-3.5 3.5-5 6.5-5s5.5 1.5 6.5 5"/><path d="M16 4.5a3.5 3.5 0 0 1 0 7"/><path d="M18 15c2 .7 3.2 2.3 3.8 5"/>',
 "book": '<path d="M4 5a2 2 0 0 1 2-2h13v16H6a2 2 0 0 0-2 2z"/><path d="M4 21V5"/><path d="M8 7h7"/>',
 "vault": '<rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="12" cy="12" r="3.5"/><path d="M12 8.5V7"/><path d="M3 9h2"/><path d="M3 15h2"/>',
 "shield": '<path d="M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z"/><path d="M9 12l2 2 4-4"/>',
 "server": '<rect x="3" y="4" width="18" height="7" rx="1.5"/><rect x="3" y="13" width="18" height="7" rx="1.5"/><path d="M7 7.5h.01"/><path d="M7 16.5h.01"/>',
 "vote": '<rect x="4" y="3" width="16" height="18" rx="2"/><path d="M8 12l3 3 5-6"/>',
 "info": '<circle cx="12" cy="12" r="9"/><path d="M12 11v5"/><path d="M12 8h.01"/>',
 "chev": '<path d="M6 9l6 6 6-6"/>',
 "clock": '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
 "gift": '<rect x="3" y="8" width="18" height="4" rx="1"/><path d="M5 12v9h14v-9"/><path d="M12 8v13"/><path d="M12 8c-2-4-6-4-6-1.5S9 8 12 8c3 0 6-.5 6-2.5S14 4 12 8z"/>',
 "bolt": '<path d="M13 2L4 14h7l-1 8 9-12h-7z"/>',
 "flame": '<path d="M12 3c1 4 5 5.5 5 10a5 5 0 0 1-10 0c0-2.5 1.5-3.5 2-5 1 1.5 1.5 2 2.5 2 0-3-.5-5 .5-7z"/>',
 "arrow": '<path d="M12 5v14"/><path d="M6 13l6 6 6-6"/>',
 "arrowr": '<path d="M5 12h14"/><path d="M13 6l6 6-6 6"/>',
 "check": '<path d="M5 12l5 5 9-10"/>',
 "lock": '<rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/>',
 "wallet": '<rect x="3" y="6" width="18" height="14" rx="2"/><path d="M3 10h18"/><path d="M16 15h2"/>',
 "alert": '<path d="M12 3l10 18H2z"/><path d="M12 10v5"/><path d="M12 18h.01"/>',
 "plus": '<path d="M12 5v14"/><path d="M5 12h14"/>',
}
def ic(name, size=18, cls="ic"):
    return (f'<svg class="{cls}" width="{size}" height="{size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" '
            f'stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">{P[name]}</svg>')

PAGES = [  # file, label, icon, frame height (desktop, 1440 wide)
 ("Main.dc.html", "Home", "home", 2850),
 ("Swap.dc.html", "Swap", "swap", 1180),
 ("Liquidity.dc.html", "Liquidity", "drop", 1480),
 ("Mining.dc.html", "Mining", "mine", 1760),
 ("Personal.dc.html", "Personal Stats", "user", 1640),
 ("Community.dc.html", "Community Stats", "users", 2050),
 ("Chapters.dc.html", "Chapters", "book", 1960),
 ("Treasury.dc.html", "Treasury", "vault", 1780),
 ("AssetBacking.dc.html", "Asset Backing", "shield", 2160),
 ("Keepers.dc.html", "Keepers", "server", 1900),
 ("Governance.dc.html", "Governance", "vote", 2000),
 ("HowTo.dc.html", "How To", "info", 2700),
]

CSS = r"""
body{margin:0;background:#05070A}
.app{--bg:#05070A;--s1:#0A0F14;--s2:#0F151C;--line:rgba(127,227,255,.10);--line2:rgba(255,255,255,.06);
 --ink:#E6F3F9;--ink2:#A3B4C2;--mut:#72879A;--glow:#7FE3FF;--deep:#1B9CCB;--good:#3DBE5C;--warn:#F2B33D;--bad:#E5534B;
 background:#05070A;color:#E6F3F9;font-family:'Geist',system-ui,sans-serif;font-size:15px;line-height:1.5;min-height:100vh;
 -webkit-font-smoothing:antialiased}
.app *{box-sizing:border-box}
.app h1,.app h2,.app h3,.app h4,.app p{margin:0}
a{color:#7FE3FF;text-decoration:none}a:hover{color:#B8F0FF}
.num{font-family:'Geist Mono',ui-monospace,monospace;font-variant-numeric:tabular-nums;letter-spacing:-.01em}
.cjk{font-family:'Noto Serif TC',serif}
.wrap{max-width:1200px;margin:0 auto;padding:0 32px}
.ic{flex:none}
/* nav */
.nav{position:sticky;top:0;z-index:20;background:rgba(5,7,10,.82);backdrop-filter:blur(14px);border-bottom:1px solid rgba(255,255,255,.06)}
.nav-in{max-width:1200px;margin:0 auto;padding:0 32px;height:68px;display:flex;align-items:center;gap:16px}
.brandw{position:relative}
.brand{display:flex;align-items:center;gap:10px;background:none;border:0;color:#E6F3F9;font:inherit;cursor:pointer;padding:8px 10px 8px 0;min-height:44px}
.brand img{width:34px;height:34px;filter:drop-shadow(0 0 8px rgba(127,227,255,.45))}
.brand .bt{font-weight:600;letter-spacing:.02em}
.brand .bp{color:#72879A}
.brand .bc{color:#A3B4C2}
.menu{position:absolute;top:58px;left:0;width:264px;background:#0B1117;border:1px solid rgba(127,227,255,.14);border-radius:14px;padding:6px;
 box-shadow:0 24px 60px rgba(0,0,0,.6);display:flex;flex-direction:column}
.mi{display:flex;align-items:center;gap:12px;padding:10px 12px;border-radius:9px;color:#A3B4C2;font-size:14px;min-height:42px}
.mi:hover{background:rgba(127,227,255,.07);color:#E6F3F9}
.mi.on{color:#7FE3FF;background:rgba(127,227,255,.06)}
.msep{height:1px;background:rgba(255,255,255,.06);margin:6px 8px}
.nav-r{margin-left:auto;display:flex;align-items:center;gap:18px}
.pill{font-size:11px;letter-spacing:.08em;text-transform:uppercase;color:#72879A;border:1px solid rgba(255,255,255,.08);border-radius:999px;padding:4px 10px}
.health{display:flex;align-items:center;gap:8px;font-size:13px;color:#A3B4C2}
.dot{width:8px;height:8px;border-radius:50%;background:#3DBE5C;box-shadow:0 0 0 3px rgba(61,190,92,.15)}
.price{display:flex;flex-direction:column;align-items:flex-end;line-height:1.2}
.price .l{font-size:11px;color:#72879A;letter-spacing:.06em;text-transform:uppercase}
.price .v{font-size:14px}
.up{color:#3DBE5C}.down{color:#E5534B}
/* buttons */
.btn{display:inline-flex;align-items:center;justify-content:center;gap:8px;min-height:44px;padding:0 18px;border-radius:10px;font:inherit;font-weight:500;font-size:14px;cursor:pointer;border:1px solid transparent;white-space:nowrap}
.btn-p{background:#7FE3FF;color:#03141C}
.btn-p:hover{background:#A6ECFF;color:#03141C}
.btn-g{background:transparent;color:#E6F3F9;border-color:rgba(255,255,255,.12)}
.btn-g:hover{border-color:rgba(127,227,255,.4);color:#E6F3F9}
.btn-d{background:#141B22;color:#5E7180;cursor:not-allowed}
.btn.block{width:100%}
.btn.lg{min-height:52px;font-size:15px}
/* page scaffolding */
.page{padding:48px 0 96px;display:flex;flex-direction:column;gap:28px}
.ph{display:flex;align-items:flex-end;justify-content:space-between;gap:20px;flex-wrap:wrap}
.eyebrow{font-size:12px;letter-spacing:.14em;text-transform:uppercase;color:#72879A}
.ph h1{font-size:34px;font-weight:500;letter-spacing:-.02em;margin-top:6px}
.ph p{color:#A3B4C2;margin-top:6px}
.card{background:#0A0F14;border:1px solid rgba(255,255,255,.06);border-radius:16px;padding:24px}
.card.hi{border-color:rgba(127,227,255,.14)}
.ch{display:flex;justify-content:space-between;align-items:center;gap:12px;margin-bottom:18px}
.ch h2,.ch h3{font-size:16px;font-weight:500}
.sec{font-size:13px;letter-spacing:.12em;text-transform:uppercase;color:#72879A;font-weight:500}
.g2{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:20px}
.g3{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:20px}
.g4{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:20px}
.split{display:grid;grid-template-columns:minmax(0,1.5fr) minmax(0,1fr);gap:20px;align-items:start}
.stat{display:flex;flex-direction:column;gap:6px}
.stat .l{font-size:13px;color:#72879A;display:flex;align-items:center;gap:8px}
.stat .v{font-size:28px;font-weight:500;letter-spacing:-.02em}
.stat .s{font-size:13px;color:#A3B4C2}
.rows{display:flex;flex-direction:column}
.row{display:flex;justify-content:space-between;gap:12px;padding:11px 0;border-bottom:1px solid rgba(255,255,255,.05);font-size:14px}
.row:last-child{border-bottom:0}
.row .k{color:#A3B4C2}
.bar{height:6px;border-radius:3px;background:#161E26;overflow:hidden}
.bar>div{height:100%;border-radius:3px;background:#1B9CCB}
.bar.glow>div{background:#7FE3FF;box-shadow:0 0 12px rgba(127,227,255,.55)}
.barl{display:flex;justify-content:space-between;font-size:13px;color:#A3B4C2;margin-bottom:8px}
.tabs{display:inline-flex;gap:4px;padding:4px;max-width:100%;overflow-x:auto;background:#0A0F14;border:1px solid rgba(255,255,255,.06);border-radius:12px}
.tab{background:none;border:0;color:#A3B4C2;font:inherit;font-size:14px;padding:0 16px;min-height:40px;border-radius:9px;cursor:pointer}
.tab:hover{color:#E6F3F9}
.tab.on{background:#141C24;color:#E6F3F9;box-shadow:inset 0 0 0 1px rgba(127,227,255,.18)}
.tag{display:inline-flex;align-items:center;gap:6px;font-size:12px;padding:3px 10px;border-radius:999px;border:1px solid rgba(255,255,255,.1);color:#A3B4C2}
.tag.c{color:#7FE3FF;border-color:rgba(127,227,255,.3)}
.tag.g{color:#3DBE5C;border-color:rgba(61,190,92,.35)}
.tag.w{color:#F2B33D;border-color:rgba(242,179,61,.35)}
.tag.r{color:#E5534B;border-color:rgba(229,83,75,.35)}
.note{display:flex;gap:12px;align-items:flex-start;padding:14px 16px;border-radius:12px;background:rgba(127,227,255,.04);border:1px solid rgba(127,227,255,.10);color:#A3B4C2;font-size:14px}
.note .ic{color:#7FE3FF;margin-top:2px}
.muted{color:#72879A}.ink2{color:#A3B4C2}.cy{color:#7FE3FF}
.small{font-size:13px}
/* the token ring */
.ring{position:relative;width:200px;height:200px;border-radius:50%;border:2px solid rgba(127,227,255,.8);display:grid;place-items:center;flex:none;
 box-shadow:0 0 28px rgba(127,227,255,.35),inset 0 0 28px rgba(127,227,255,.14)}
.ring::before{content:"";position:absolute;inset:9px;border-radius:50%;border:1px solid rgba(127,227,255,.5)}
.ring .gl{font-family:'Noto Serif TC',serif;font-size:104px;line-height:1;color:#DDF7FF;text-shadow:0 0 18px rgba(127,227,255,.85),0 0 42px rgba(127,227,255,.35)}
.ring.sm{width:120px;height:120px}.ring.sm .gl{font-size:60px}.ring.sm::before{inset:6px}
.field{display:flex;flex-direction:column;gap:8px;padding:16px;border-radius:14px;background:#0F151C;border:1px solid rgba(255,255,255,.06)}
.field label{font-size:13px;color:#72879A}
.fin{display:flex;align-items:center;gap:12px}
.fin input{flex:1;min-width:0;background:none;border:0;color:#E6F3F9;font:500 28px 'Geist Mono',monospace;outline:none;padding:0}
.tok{display:inline-flex;align-items:center;gap:8px;padding:0 12px;min-height:40px;border-radius:999px;background:#141C24;border:1px solid rgba(255,255,255,.08);color:#E6F3F9;font:inherit;font-size:14px;cursor:pointer}
.tdot{width:20px;height:20px;border-radius:50%;display:grid;place-items:center;font-size:11px;font-weight:600}
.t-ziran{background:#0C2A35;color:#7FE3FF;font-family:'Noto Serif TC',serif}
.t-sol{background:#221B3A;color:#B7A6FF}
.t-usdc{background:#10233F;color:#8DB8FF}
input.txt{width:100%;background:#0F151C;border:1px solid rgba(255,255,255,.08);border-radius:10px;color:#E6F3F9;font:inherit;padding:0 14px;min-height:46px;outline:none}
input.txt:focus{border-color:rgba(127,227,255,.4)}
.chipc{display:grid;place-items:center;width:40px;height:40px;border-radius:10px;background:#0F151C;border:1px solid rgba(255,255,255,.06);color:#7FE3FF}
.foot{border-top:1px solid rgba(255,255,255,.06);padding:28px 0 40px;color:#72879A;font-size:13px}
.foot .wrap{display:flex;justify-content:space-between;gap:12px;flex-wrap:wrap}
@media (max-width:1000px){.g4{grid-template-columns:repeat(2,minmax(0,1fr))}.g3{grid-template-columns:repeat(1,minmax(0,1fr))}.split{grid-template-columns:minmax(0,1fr)}}
@media (max-width:720px){.wrap,.nav-in{padding:0 16px}.g2,.g4{grid-template-columns:minmax(0,1fr)}.price,.pill,.health span{display:none}
 .ph h1{font-size:28px}.page{padding:32px 0 64px}.brand .bp,.brand .bc{display:none}.card{padding:18px}}
"""

HEAD_FONTS = ('<link rel="preconnect" href="https://fonts.googleapis.com">'
  '<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Geist:wght@300;400;500;600&amp;family=Geist+Mono:wght@400;500&amp;family=Noto+Serif+TC:wght@500;600&amp;display=swap">')

def nav(cur_file, cur_label):
    items = []
    for i, (f, lab, icn, _) in enumerate(PAGES):
        on = " on" if f == cur_file else ""
        items.append(f'<a class="mi{on}" href="{f}">{ic(icn)}<span>{lab}</span></a>')
        if f in ("Liquidity.dc.html", "Community.dc.html", "AssetBacking.dc.html"):
            items.append('<div class="msep"></div>')
    menu = "\n".join(items)
    return f'''<header class="nav"><div class="nav-in">
<div class="brandw">
<button class="brand" onClick="{{{{toggleMenu}}}}" aria-label="Open the page menu">
<img src="{LOGO}" alt="" width="34" height="34"><span class="bt">Ziran Protocol</span><span class="bp">/</span><span class="bc">{cur_label}</span>{ic("chev",16)}
</button>
<sc-if value="{{{{menuOpen}}}}" hint-placeholder-val="{{{{false}}}}">
<nav class="menu" aria-label="Pages">
{menu}
</nav>
</sc-if>
</div>
<div class="nav-r">
<span class="pill">Sample data</span>
<div class="health"><i class="dot"></i><span>Protocol healthy</span></div>
<div class="price"><span class="l">ZIRAN</span><span class="v num">$0.0214 <span class="up">+3.8%</span></span></div>
<button class="btn btn-p">{ic("wallet",16)}Connect wallet</button>
</div>
</div></header>'''

FOOT = '''<footer class="foot"><div class="wrap"><span>Ziran Protocol · Genesis · chapter 12 of 81</span><span>No team. No pre-mine. The code is the treasury's only key.</span></div></footer>'''

def page(file, label, body, state="{}", extra_vals="", methods=""):
    import re as _re
    extra = "".join(_re.findall(r"<style>(.*?)</style>", body, _re.S))
    body = _re.sub(r"<style>.*?</style>", "", body, flags=_re.S)
    return f'''<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>Ziran Protocol · {label}</title>
<script src="./support.js"></script>
</head>
<body>
<x-dc>
<helmet>
{HEAD_FONTS}
<style>{CSS}{extra}</style>
</helmet>
<div class="app">
{nav(file, label)}
<main class="wrap">
{body}
</main>
{FOOT}
</div>
</x-dc>
<script type="text/x-dc" data-dc-script data-props='{{"$preview":{{"width":1440,"height":{dict((p[0],p[3]) for p in PAGES)[file]}}}}}'>
class Component extends DCLogic {{
  constructor(props) {{ super(props); this.state = Object.assign({{ menu: false }}, {state}); }}
{methods}
  renderVals() {{
    const s = this.state;
    return Object.assign({{
      menuOpen: s.menu,
      toggleMenu: () => this.setState({{ menu: !s.menu }})
    }}, this.vals ? this.vals(s) : {{}});
  }}
}}
</script>
</body>
</html>
'''

def stat(label, value, sub, icon=None):
    i = ic(icon, 16) if icon else ""
    return f'<div class="card stat"><span class="l">{i}{label}</span><span class="v num">{value}</span><span class="s">{sub}</span></div>'

def row(k, v):
    return f'<div class="row"><span class="k">{k}</span><span class="num">{v}</span></div>'

def barrow(label, pct, right=None):
    r = right if right is not None else f"{pct:.1f}%"
    return f'<div><div class="barl"><span>{label}</span><span class="num">{r}</span></div><div class="bar"><div style="width:{min(pct,100):.1f}%"></div></div></div>'

ch = CH[CUR - 1]
txt = ch["text"]
last_char = txt[K - 1]
eng = ch["english"]
eng_shown = eng[: int(len(eng) * K / ch["length"])]
eng_hidden = len(eng) - len(eng_shown)

def char_grid():
    cells = []
    for i, c in enumerate(txt):
        if i < K:
            cls = "cc last" if i == K - 1 else "cc"
            cells.append(f'<span class="{cls}" title="Character {i+1} of chapter {CUR}">{c}</span>')
        elif i == K:
            cells.append('<span class="cc now" title="Being mined now">?</span>')
        else:
            cells.append('<span class="cc off">·</span>')
    return "".join(cells)

files = {}

# ================================================================ HOME
# The unveiling: the text runs through the token ring; the ring's outer arc is the window's time.
ELAPSED = 0.43                      # share of the 3-hour window gone (1:42:18 left)
RR = 132                            # progress arc radius
CIRC = 2 * 3.14159265 * RR
prev_line = "".join(CH[CUR-2]["text"][-6:]) + txt[:K]        # flows in from chapter 11
prev_line = prev_line[-14:]
prev_cells = "".join(f'<span style="opacity:{0.18 + 0.82*(i+1)/len(prev_line):.2f}">{c}</span>' for i, c in enumerate(prev_line))
next_cells = "".join(f'<span style="opacity:{0.5 - 0.4*i/12:.2f}">·</span>' for i in range(12))
recent = [  # window, char, participants, winners, ZIRAN per participant, ago
 (REVEALED,     txt[K-1], 598, 236, "28.6", "1 h 18 m"),
 (REVEALED - 1, txt[K-2], 611, 244, "28.0", "4 h 18 m"),
 (REVEALED - 2, txt[K-3], 587, 229, "29.1", "7 h 18 m"),
 (REVEALED - 3, txt[K-4], 640, 251, "26.7", "10 h 18 m"),
 (REVEALED - 4, txt[K-5], 603, 240, "28.3", "13 h 18 m"),
]
recent_rows = "".join(f'''<div class="rl"><span class="rc">{c}</span><span><span class="num">Character {w:,}</span><span class="small muted"> · {ago} ago</span></span>
<span class="small ink2"><span class="num">{p}</span> took part</span><span class="small ink2"><span class="num">{h}</span> hash winners</span><span class="small"><span class="num">{t}</span> <span class="muted">ZIRAN each, on average</span></span></div>''' for w, c, p, h, t, ago in recent)
journey = "".join(
    f'<span class="js{" done" if n < CUR else (" cur" if n == CUR else "")}" title="Chapter {n}"></span>' for n in range(1, 82))
home = f'''
<style>
.stage{{position:relative;display:flex;flex-direction:column;align-items:center;gap:22px;padding:56px 0 8px;text-align:center}}
.stage::before{{content:"";position:absolute;left:50%;top:40px;width:min(760px,100%);height:420px;transform:translateX(-50%);
 background:radial-gradient(closest-side,rgba(127,227,255,.10),transparent);pointer-events:none}}
.eyeb{{font-size:12px;letter-spacing:.22em;text-transform:uppercase;color:#72879A}}
.line{{position:relative;display:grid;grid-template-columns:minmax(0,1fr) auto minmax(0,1fr);align-items:center;gap:28px;width:100%}}
.side{{font-family:'Noto Serif TC',serif;font-size:30px;letter-spacing:.18em;color:#BFD9E4;white-space:nowrap;overflow:hidden}}
.side.l{{text-align:right}}
.side.r{{text-align:left;color:#7FE3FF}}
.big{{position:relative;width:300px;height:300px;display:grid;place-items:center}}
.big svg.arc{{position:absolute;inset:0;width:100%;height:100%;transform:rotate(-90deg)}}
.big .ring{{width:236px;height:236px}}
.big .ring .gl{{font-size:110px}}
.big .ring.wait .gl{{color:rgba(127,227,255,.55);font-family:'Geist',sans-serif;font-weight:200;font-size:90px;animation:br 4s ease-in-out infinite}}
@keyframes br{{50%{{opacity:.55;text-shadow:0 0 30px rgba(127,227,255,.9)}}}}
@media (prefers-reduced-motion:reduce){{.big .ring.wait .gl{{animation:none}}}}
.cdown{{font-size:44px;font-weight:300;letter-spacing:-.02em}}
.where{{font-size:17px;color:#C9DAE3}}
.journey{{display:flex;gap:3px;width:100%;max-width:880px}}
.js{{flex:1;height:6px;border-radius:2px;background:#16202A}}
.js.done{{background:#1B9CCB}}
.js.cur{{background:#7FE3FF;box-shadow:0 0 10px rgba(127,227,255,.8)}}
.chap{{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:40px;padding:36px}}
.cgrid{{display:flex;flex-wrap:wrap;gap:4px;margin-top:18px}}
.cc{{width:34px;height:40px;display:grid;place-items:center;font-family:'Noto Serif TC',serif;font-size:22px;color:#BFD9E4;border-radius:6px;background:#0F151C}}
.cc.last{{color:#DDF7FF;background:rgba(127,227,255,.10);box-shadow:inset 0 0 0 1px rgba(127,227,255,.35);text-shadow:0 0 10px rgba(127,227,255,.7)}}
.cc.now{{color:#7FE3FF;font-family:'Geist',sans-serif;font-size:15px;background:transparent;border:1px dashed rgba(127,227,255,.45)}}
.cc.off{{color:#34434F;background:transparent}}
.eng{{font-size:18px;line-height:1.75;color:#C9DAE3;font-family:'Noto Serif TC',Georgia,serif;font-weight:500}}
.eng .h{{color:#2E3B45;letter-spacing:.2em}}
.rl{{display:grid;grid-template-columns:auto minmax(0,1.3fr) repeat(3,minmax(0,1fr));gap:18px;align-items:center;padding:14px 0;border-bottom:1px solid rgba(255,255,255,.05)}}
.rl:last-child{{border-bottom:0}}
.rc{{width:44px;height:44px;border-radius:50%;display:grid;place-items:center;font-family:'Noto Serif TC',serif;font-size:24px;color:#DDF7FF;
 border:1px solid rgba(127,227,255,.4);box-shadow:0 0 12px rgba(127,227,255,.18)}}
.yw{{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:20px}}
.qa{{display:flex;gap:16px;align-items:flex-start;padding:22px;border-radius:16px;background:#0A0F14;border:1px solid rgba(255,255,255,.06);color:#E6F3F9;min-height:44px}}
.qa:hover{{border-color:rgba(127,227,255,.3);color:#E6F3F9}}
.qa h3{{font-size:15px;font-weight:500}}
.qa p{{font-size:13px;color:#A3B4C2;margin-top:4px}}
@media (max-width:960px){{.chap{{grid-template-columns:minmax(0,1fr);padding:22px}}.rl{{grid-template-columns:auto minmax(0,1fr)}}.rl > span:nth-child(n+3){{display:none}}.yw{{grid-template-columns:repeat(2,minmax(0,1fr))}}}}
@media (max-width:720px){{.side{{display:none}}.line{{grid-template-columns:minmax(0,1fr)}}.big{{width:260px;height:260px;justify-self:center}}.big .ring{{width:204px;height:204px}}.cdown{{font-size:36px}}}}
</style>

<section class="stage" aria-label="The unveiling">
<span class="eyeb">The unveiling · Genesis</span>
<div class="line">
<div class="side l" aria-hidden="true">{prev_cells}</div>
<div class="big">
<svg class="arc" viewBox="0 0 300 300" width="300" height="300" aria-hidden="true">
<circle cx="150" cy="150" r="{RR}" fill="none" stroke="#121B23" stroke-width="3"/>
<circle cx="150" cy="150" r="{RR}" fill="none" stroke="#7FE3FF" stroke-width="3" stroke-linecap="round"
 stroke-dasharray="{CIRC*ELAPSED:.1f} {CIRC:.1f}" style="filter:drop-shadow(0 0 6px rgba(127,227,255,.8))"/>
</svg>
<div class="ring wait"><span class="gl" aria-label="Hidden until the window closes">?</span></div>
</div>
<div class="side r" aria-hidden="true">{next_cells}</div>
</div>
<div class="where">Character <span class="num">{REVEALED+1:,}</span> of <span class="num">5,288</span> · 第十二章 The Five Colors</div>
<div><div class="small muted">Revealed in</div><div class="cdown num">1:42:18</div></div>
<div style="display:flex;gap:12px;flex-wrap:wrap;justify-content:center">
<a class="btn btn-p lg" href="Mining.dc.html">{ic("mine",16)}Take part in this window</a>
<a class="btn btn-g lg" href="Chapters.dc.html">{ic("book",16)}Read what's revealed</a>
</div>
<div style="width:100%;max-width:880px;display:flex;flex-direction:column;gap:8px;margin-top:18px">
<div class="journey" aria-label="Chapter {CUR} of 81">{journey}</div>
<div class="barl"><span>Chapter 1</span><span class="num">{REVEALED:,} of 5,288 characters · {REVEALED/5288*100:.1f}%</span><span>Chapter 81</span></div>
</div>
</section>

<section class="card hi chap">
<div>
<div class="eyeb">第十二章 · Chapter {CUR}</div>
<h2 style="font-size:30px;font-weight:500;margin-top:8px">The Five Colors</h2>
<div class="cgrid" aria-label="Chapter {CUR} characters">{char_grid()}</div>
<div style="margin-top:22px">{barrow(f"{K} of {ch['length']} characters", K/ch["length"]*100)}</div>
</div>
<div style="display:flex;flex-direction:column;justify-content:center;gap:14px">
<span class="eyeb">The meaning, unfolding</span>
<p class="eng">{html.escape(eng_shown)}<span class="h"> {"·"*min(eng_hidden//4,40)}</span></p>
</div>
</section>

<section class="card">
<div class="ch"><h2>Your window</h2><a class="small" href="Mining.dc.html">Open mining →</a></div>
<div class="yw">
<div class="stat"><span class="l">Your transactions counted</span><span class="v num">6</span><span class="s">Outcomes rolled after the window closes</span></div>
<div class="stat"><span class="l">Chance of a hash win</span><span class="v num">32%</span><span class="s">at least one of 6 attempts, 1 in 16 each</span></div>
<div class="stat"><span class="l">Your maturation</span><span class="v num">82.1%</span><span class="s">100% in 25 days, sooner with acceleration</span></div>
<div class="stat"><span class="l">ZIRAN per SOL spent</span><span class="v num">31,610</span><span class="s">4,318 ZIRAN for 0.137 SOL (gift, boosts, fees)</span></div>
</div>
</section>

<section class="card">
<div class="ch"><h2>Recent unveilings</h2><a class="small" href="Chapters.dc.html">All chapters →</a></div>
{recent_rows}
</section>

<div class="g4">
{stat("Chapters revealed", f"{CUR-1} / 81", f"{REVEALED/5288*100:.1f}% of the text", "book")}
{stat("Total ZIRAN mined", f0(MINTED), "of 100,000,000", "mine")}
{stat("Blessed wallets", "9,412", "of 215,859 possible", "users")}
{stat("ZIRAN price", "$0.0214", '<span class="up">+3.8%</span> last 24 h', "swap")}
</div>

<section style="display:flex;flex-direction:column;gap:16px">
<h2 class="sec">Quick actions</h2>
<div class="g3">
<a class="qa" href="Mining.dc.html"><span class="chipc">{ic("mine")}</span><span><h3>Start mining</h3><p>Receive your blessing and begin mining ZIRAN</p></span></a>
<a class="qa" href="Swap.dc.html"><span class="chipc">{ic("swap")}</span><span><h3>Swap tokens</h3><p>Trade ZIRAN for SOL or USDC</p></span></a>
<a class="qa" href="Liquidity.dc.html"><span class="chipc">{ic("drop")}</span><span><h3>Add liquidity</h3><p>Provide liquidity and keep the fees it earns</p></span></a>
<a class="qa" href="Chapters.dc.html"><span class="chipc">{ic("book")}</span><span><h3>View chapters</h3><p>Read the revealed chapters of the Tao Te Ching</p></span></a>
<a class="qa" href="Governance.dc.html"><span class="chipc">{ic("vote")}</span><span><h3>Governance</h3><p>Vote on protocol proposals</p></span></a>
<a class="qa" href="HowTo.dc.html"><span class="chipc">{ic("info")}</span><span><h3>How it works</h3><p>Learn the protocol's mechanics</p></span></a>
</div>
</section>
'''
files["Main.dc.html"] = page("Main.dc.html", "Home", f'<div class="page" style="padding-top:0">{home}</div>')

# ================================================================ SWAP
# constant-product quote: 1.5 SOL into ZIRAN/SOL
x, y = 344.2, 2_410_000
dx = 1.5 * 0.997
out = y * dx / (x + dx)
pts = [0.0198,0.0201,0.0199,0.0203,0.0206,0.0204,0.0202,0.0205,0.0209,0.0207,0.0206,0.0210,0.0213,0.0211,0.0209,0.0212,0.0215,0.0213,0.0211,0.0214,0.0216,0.0214,0.0212,0.0214]
lo, hi = 0.0195, 0.0218
W, H = 640, 220
coords = [(i*(W/(len(pts)-1)), H-((p-lo)/(hi-lo))*H) for i,p in enumerate(pts)]
line = " ".join(("M" if i==0 else "L")+f"{a:.1f} {b:.1f}" for i,(a,b) in enumerate(coords))
area = line + f" L{W} {H} L0 {H} Z"
vols = [3,5,4,6,8,5,4,7,9,6,5,8,11,7,6,9,12,8,6,9,10,7,6,8]
volbars = "".join(f'<rect x="{i*(W/len(vols))+3:.1f}" y="{60-v*4.5:.1f}" width="{W/len(vols)-6:.1f}" height="{v*4.5:.1f}" rx="2" fill="#1B3A48"/>' for i,v in enumerate(vols))
swap_body = f'''
<style>
.swapc{{display:flex;flex-direction:column;gap:6px}}
.flip{{align-self:center;margin:-14px 0;z-index:1;width:40px;height:40px;border-radius:12px;background:#0A0F14;border:1px solid rgba(255,255,255,.1);color:#7FE3FF;display:grid;place-items:center;cursor:pointer}}
.chart svg{{width:100%;height:auto;display:block}}
.tf{{display:inline-flex;gap:2px}}
.tf button{{background:none;border:0;color:#72879A;font:inherit;font-size:13px;padding:0 10px;min-height:32px;border-radius:7px;cursor:pointer}}
.tf button.on{{background:#141C24;color:#E6F3F9}}
</style>
<div class="page">
<div class="ph"><div><div class="eyebrow">Trade</div><h1>Swap</h1><p>Swap ZIRAN against SOL or USDC in the protocol's own pools.</p></div></div>
<div class="split">
<section class="card chart">
<div class="ch"><div><div class="small muted">ZIRAN price</div><div class="num" style="font-size:30px;font-weight:500">$0.0214 <span class="up" style="font-size:15px">↑ 3.8%</span></div></div>
<div class="tf" role="group" aria-label="Time frame"><button>1H</button><button>4H</button><button class="on">1D</button><button>1W</button></div></div>
<svg viewBox="0 0 {W} {H}" preserveAspectRatio="none" role="img" aria-label="ZIRAN price over the last day, rising from $0.0198 to $0.0214">
<defs><linearGradient id="pg" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#1B9CCB" stop-opacity=".28"/><stop offset="1" stop-color="#1B9CCB" stop-opacity="0"/></linearGradient></defs>
<line x1="0" y1="55" x2="{W}" y2="55" stroke="#1A232C"/><line x1="0" y1="110" x2="{W}" y2="110" stroke="#1A232C"/><line x1="0" y1="165" x2="{W}" y2="165" stroke="#1A232C"/>
<path d="{area}" fill="url(#pg)"/>
<path d="{line}" fill="none" stroke="#1B9CCB" stroke-width="2"/>
<circle cx="{coords[-1][0]:.1f}" cy="{coords[-1][1]:.1f}" r="4" fill="#7FE3FF"/>
</svg>
<svg viewBox="0 0 {W} 60" preserveAspectRatio="none" style="margin-top:10px" role="img" aria-label="Trading volume per hour">{volbars}</svg>
<div class="g3" style="margin-top:20px">
<div class="stat"><span class="l">24 h volume</span><span class="num">$18,420</span></div>
<div class="stat"><span class="l">ZIRAN / SOL pool</span><span class="num">$103,260</span></div>
<div class="stat"><span class="l">ZIRAN / USDC pool</span><span class="num">$69,380</span></div>
</div>
</section>
<section class="card hi swapc">
<div class="ch"><div class="tabs" role="tablist">
<button class="tab{{{{buyOn}}}}" onClick="{{{{setBuy}}}}">Buy ZIRAN</button><button class="tab{{{{sellOn}}}}" onClick="{{{{setSell}}}}">Sell ZIRAN</button></div>
<span class="small muted">Fee 0.30%</span></div>
<sc-if value="{{{{isBuy}}}}" hint-placeholder-val="{{{{true}}}}">
<div class="field"><label for="pay">You pay</label><div class="fin"><input id="pay" value="1.5" inputmode="decimal"><button class="tok"><span class="tdot t-sol">S</span>SOL{ic("chev",14)}</button></div><span class="small muted">Balance 4.21 SOL · <a href="#">Max</a></span></div>
<button class="flip" aria-label="Switch direction">{ic("arrow",18)}</button>
<div class="field"><label for="get">You receive</label><div class="fin"><input id="get" value="{out:,.0f}" readonly><span class="tok"><span class="tdot t-ziran">道</span>ZIRAN</span></div><span class="small muted">≈ ${out*0.0214:,.2f}</span></div>
</sc-if>
<sc-if value="{{{{isSell}}}}" hint-placeholder-val="{{{{false}}}}">
<div class="field"><label for="pay2">You pay</label><div class="fin"><input id="pay2" value="10,000" inputmode="decimal"><span class="tok"><span class="tdot t-ziran">道</span>ZIRAN</span></div><span class="small muted">Balance 24,806 ZIRAN · <a href="#">Max</a></span></div>
<button class="flip" aria-label="Switch direction">{ic("arrow",18)}</button>
<div class="field"><label for="get2">You receive</label><div class="fin"><input id="get2" value="212.94" readonly><button class="tok"><span class="tdot t-usdc">$</span>USDC{ic("chev",14)}</button></div><span class="small muted">From the ZIRAN / USDC pool</span></div>
</sc-if>
<div class="rows" style="margin:10px 0 6px">
{row("Rate", "1 SOL = 6,997 ZIRAN")}
{row("Price impact", '<span class="up">0.43%</span>')}
{row("Minimum received (0.5% slippage)", f"{out*0.995:,.0f} ZIRAN")}
{row("Pool", "ZIRAN / SOL")}
</div>
<button class="btn btn-p block lg">Connect wallet to swap</button>
</section>
</div>
</div>'''
files["Swap.dc.html"] = page("Swap.dc.html", "Swap", swap_body, state="{ side: 'buy' }",
    methods="""  vals(s) { return { isBuy: s.side === 'buy', isSell: s.side === 'sell', buyOn: s.side === 'buy' ? ' on' : '', sellOn: s.side === 'sell' ? ' on' : '',
    setBuy: () => this.setState({ side: 'buy' }), setSell: () => this.setState({ side: 'sell' }) }; }""")

# ================================================================ LIQUIDITY
liq = f'''
<style>
.pool{{display:flex;flex-direction:column;gap:14px;cursor:pointer;text-align:left;font:inherit;color:inherit;background:#0A0F14;border:1px solid rgba(255,255,255,.06);border-radius:16px;padding:22px}}
.pool.on{{border-color:rgba(127,227,255,.4);box-shadow:0 0 0 1px rgba(127,227,255,.15)}}
.pair{{display:flex;align-items:center;gap:10px;font-weight:500;font-size:17px}}
.pair .tdot{{width:26px;height:26px;font-size:13px}}
.pair .tdot+.tdot{{margin-left:-14px;box-shadow:0 0 0 2px #0A0F14}}
.pos{{display:grid;grid-template-columns:minmax(0,1.3fr) repeat(3,minmax(0,1fr)) auto;gap:16px;align-items:center;padding:18px 0;border-bottom:1px solid rgba(255,255,255,.05)}}
.pos:last-child{{border-bottom:0}}
@media (max-width:900px){{.pos{{grid-template-columns:minmax(0,1fr) minmax(0,1fr)}}}}
</style>
<div class="page">
<div class="ph"><div><div class="eyebrow">Earn</div><h1>Liquidity</h1><p>Add to a pool at its current ratio and keep every fee your share earns.</p></div></div>
<div class="g2">
<button class="pool{{{{solOn}}}}" onClick="{{{{pickSol}}}}">
<span style="display:flex;justify-content:space-between;align-items:center"><span class="pair"><span class="tdot t-ziran">道</span><span class="tdot t-sol">S</span>ZIRAN / SOL</span><span class="tag g">{ic("check",12)}Open</span></span>
<span class="g3" style="gap:12px"><span class="stat"><span class="l">ZIRAN</span><span class="num">2.41M</span></span><span class="stat"><span class="l">SOL</span><span class="num">344.2</span></span><span class="stat"><span class="l">Value</span><span class="num">$103.3K</span></span></span>
<span class="small muted">Fee 0.30% · 24 h fees $31.40</span>
</button>
<button class="pool{{{{usdcOn}}}}" onClick="{{{{pickUsdc}}}}">
<span style="display:flex;justify-content:space-between;align-items:center"><span class="pair"><span class="tdot t-ziran">道</span><span class="tdot t-usdc">$</span>ZIRAN / USDC</span><span class="tag g">{ic("check",12)}Open</span></span>
<span class="g3" style="gap:12px"><span class="stat"><span class="l">ZIRAN</span><span class="num">1.62M</span></span><span class="stat"><span class="l">USDC</span><span class="num">34,690</span></span><span class="stat"><span class="l">Value</span><span class="num">$69.4K</span></span></span>
<span class="small muted">Fee 0.30% · 24 h fees $23.86</span>
</button>
</div>
<div class="split">
<section class="card hi" style="display:flex;flex-direction:column;gap:14px">
<div class="ch" style="margin-bottom:4px"><div class="tabs"><button class="tab{{{{addOn}}}}" onClick="{{{{setAdd}}}}">Add liquidity</button><button class="tab{{{{remOn}}}}" onClick="{{{{setRem}}}}">Remove liquidity</button></div><span class="small muted">{{{{poolName}}}}</span></div>
<sc-if value="{{{{isAdd}}}}" hint-placeholder-val="{{{{true}}}}">
<div class="field"><label for="a1">ZIRAN</label><div class="fin"><input id="a1" value="10,000"><span class="tok"><span class="tdot t-ziran">道</span>ZIRAN</span></div><span class="small muted">Balance 24,806 ZIRAN · <a href="#">Max</a></span></div>
<div class="field"><label for="a2">{{{{quote}}}}</label><div class="fin"><input id="a2" value="{{{{quoteAmt}}}}" readonly><span class="tok">{{{{quote}}}}</span></div><span class="small muted">Matched to the pool's ratio automatically</span></div>
<div class="rows">{row("You receive", "≈ 1,512.4 LP units")}{row("Your share of the pool", "0.41%")}</div>
<button class="btn btn-p block lg">Connect wallet to add</button>
</sc-if>
<sc-if value="{{{{isRem}}}}" hint-placeholder-val="{{{{false}}}}">
<div class="field"><label for="r1">Amount to withdraw</label><div class="fin"><input id="r1" value="50%"></div>
<div style="display:flex;gap:8px"><button class="tok">25%</button><button class="tok">50%</button><button class="tok">75%</button><button class="tok">Max</button></div></div>
<div class="rows">{row("You get back", "≈ 5,006 ZIRAN + 0.715 SOL")}{row("Fees included", "$0.84")}</div>
<button class="btn btn-p block lg">Connect wallet to withdraw</button>
</sc-if>
</section>
<section class="card">
<div class="ch"><h2>How pool liquidity works</h2></div>
<div class="rows">
{row("Adding", "Both tokens, at the pool's current ratio")}
{row("Your fees", "100% of what your share earns")}
{row("Withdrawing", "Any time, even when paused")}
{row("Swap fee", "0.30% (governance: 0.10–0.50%)")}
</div>
</section>
</div>
<section class="card">
<div class="ch"><h2>Your liquidity positions</h2><span class="small muted">2 positions · $486.20</span></div>
<div class="pos"><span class="pair" style="font-size:15px"><span class="tdot t-ziran">道</span><span class="tdot t-sol">S</span>ZIRAN / SOL</span>
<span class="stat"><span class="l">Value</span><span class="num">$312.44</span></span><span class="stat"><span class="l">Share</span><span class="num">0.30%</span></span><span class="stat"><span class="l">Fees earned</span><span class="num up">$4.12</span></span>
<span style="display:flex;gap:8px"><button class="btn btn-g">Add</button><button class="btn btn-g">Withdraw</button></span></div>
<div class="pos"><span class="pair" style="font-size:15px"><span class="tdot t-ziran">道</span><span class="tdot t-usdc">$</span>ZIRAN / USDC</span>
<span class="stat"><span class="l">Value</span><span class="num">$173.76</span></span><span class="stat"><span class="l">Share</span><span class="num">0.25%</span></span><span class="stat"><span class="l">Fees earned</span><span class="num up">$2.37</span></span>
<span style="display:flex;gap:8px"><button class="btn btn-g">Add</button><button class="btn btn-g">Withdraw</button></span></div>
</section>
</div>'''
files["Liquidity.dc.html"] = page("Liquidity.dc.html", "Liquidity", liq, state="{ pool: 'sol', mode: 'add' }",
    methods="""  vals(s) { const sol = s.pool === 'sol'; return {
    solOn: sol ? ' on' : '', usdcOn: sol ? '' : ' on', pickSol: () => this.setState({ pool: 'sol' }), pickUsdc: () => this.setState({ pool: 'usdc' }),
    poolName: sol ? 'ZIRAN / SOL' : 'ZIRAN / USDC', quote: sol ? 'SOL' : 'USDC', quoteAmt: sol ? '1.428' : '214.14',
    isAdd: s.mode === 'add', isRem: s.mode === 'rem', addOn: s.mode === 'add' ? ' on' : '', remOn: s.mode === 'rem' ? ' on' : '',
    setAdd: () => this.setState({ mode: 'add' }), setRem: () => this.setState({ mode: 'rem' }) }; }""")

# ================================================================ MINING
mining = f'''
<style>
.mhero{{display:grid;grid-template-columns:auto minmax(0,1fr) minmax(0,.8fr);gap:40px;align-items:center}}
.big{{position:relative;display:grid;place-items:center;flex:none}}
.big svg.arc{{position:absolute;inset:0;width:100%;height:100%;transform:rotate(-90deg)}}
.ring.wait .gl{{color:rgba(127,227,255,.55);font-family:'Geist',sans-serif;font-weight:200;animation:br 4s ease-in-out infinite}}
@keyframes br{{50%{{opacity:.55;text-shadow:0 0 30px rgba(127,227,255,.9)}}}}
.timer{{display:flex;flex-direction:column;gap:6px;padding:20px;border-radius:14px;background:#0F151C;border:1px solid rgba(255,255,255,.06)}}
.timer .t{{font-size:36px;font-weight:500}}
.feat{{display:flex;gap:14px;align-items:flex-start}}
.feat h3{{font-size:15px;font-weight:500}}
.feat p{{font-size:14px;color:#A3B4C2;margin-top:2px}}
.giftbox{{display:flex;justify-content:space-between;align-items:center;padding:18px 20px;border-radius:14px;background:rgba(127,227,255,.05);border:1px solid rgba(127,227,255,.18)}}
.tx{{display:grid;grid-template-columns:minmax(0,1.6fr) minmax(0,1fr) minmax(0,.8fr) auto;gap:16px;align-items:center;padding:14px 0;border-bottom:1px solid rgba(255,255,255,.05);font-size:14px}}
.tx:last-child{{border-bottom:0}}
.nib{{display:inline-grid;place-items:center;width:26px;height:26px;border-radius:7px;background:#141C24;font-family:'Geist Mono',monospace}}
.nib.m{{background:rgba(61,190,92,.14);color:#3DBE5C;box-shadow:inset 0 0 0 1px rgba(61,190,92,.4)}}
@media (max-width:1000px){{.mhero{{grid-template-columns:minmax(0,1fr);justify-items:start}}.tx{{grid-template-columns:minmax(0,1fr) auto}}}}
</style>
<div class="page">
<div class="ph"><div><div class="eyebrow">Genesis mining</div><h1>Mining</h1><p>81 chapters · 5,288 characters · one character each 3-hour window</p></div>
<div class="tabs" role="tablist">
<button class="tab{{{{t_overview}}}}" onClick="{{{{go_overview}}}}">This window</button>
<button class="tab{{{{t_blessing}}}}" onClick="{{{{go_blessing}}}}">Blessing</button>
<button class="tab{{{{t_stats}}}}" onClick="{{{{go_stats}}}}">Statistics</button>
<button class="tab{{{{t_monitor}}}}" onClick="{{{{go_monitor}}}}">Monitor</button>
</div></div>

<sc-if value="{{{{is_overview}}}}" hint-placeholder-val="{{{{true}}}}">
<section class="card hi" style="padding:32px">
<div class="mhero">
<div class="big" style="width:220px;height:220px">
<svg class="arc" viewBox="0 0 300 300" width="220" height="220" aria-hidden="true"><circle cx="150" cy="150" r="132" fill="none" stroke="#121B23" stroke-width="4"/><circle cx="150" cy="150" r="132" fill="none" stroke="#7FE3FF" stroke-width="4" stroke-linecap="round" stroke-dasharray="356.6 829.4" style="filter:drop-shadow(0 0 6px rgba(127,227,255,.8))"/></svg>
<div class="ring wait" style="width:172px;height:172px"><span class="gl" style="font-size:66px">?</span></div>
</div>
<div style="display:flex;flex-direction:column;gap:10px">
<div class="muted small" style="letter-spacing:.08em">第十二章 · CHAPTER {CUR} · THE FIVE COLORS</div>
<div style="font-size:26px;font-weight:500">Character <span class="num">{REVEALED+1:,}</span> is being mined</div>
<div class="small ink2">It's revealed when the window closes. Then the roll decides every attempt at once.</div>
<div style="display:flex;flex-direction:column;gap:14px;margin-top:8px">{barrow("Window elapsed", 43, "1:17:42 of 3:00:00")}{barrow("Blessing slots used", 52/70*100, "52 of 70")}</div>
</div>
<div style="display:flex;flex-direction:column;gap:14px">
<div class="timer"><span class="small muted">{ic("clock",14)} Revealed in</span><span class="t num">1:42:18</span></div>
<div class="rows">{row("Taking part so far", "598 wallets")}{row("Attempts so far", "4,724")}{row("Reward this character", "18,910.74 ZIRAN")}</div>
</div>
</div>
</section>
<div class="split">
<section class="card"><div class="ch"><h3>Your attempts this window</h3><span class="tag c">6 counted</span></div>
<div class="tx"><span class="num ink2">4Rt2…mN8s</span><span class="small">Counted by 5 of 7 keepers</span><span class="small muted">12 min ago</span><span class="tag">Awaiting the roll</span></div>
<div class="tx"><span class="num ink2">8Kd1…pQ3v</span><span class="small">Counted by 5 of 7 keepers</span><span class="small muted">31 min ago</span><span class="tag">Awaiting the roll</span></div>
<div class="tx"><span class="num ink2">1Ws9…cX7a</span><span class="small">Reported, keepers voting</span><span class="small muted">just now</span><span class="tag w">Confirming</span></div>
<div class="small muted" style="padding-top:12px">+ 4 more counted</div>
</section>
<section class="card"><div class="ch"><h3>Your odds this window</h3></div><div class="rows">
{row("Chance of at least one hash win", "32%")}{row("If you win: hash pool share", "≈ 42 ZIRAN × 82.1%")}{row("If you don't: participation weight", "6<sup>0.7</sup> = 3.5")}{row("Lottery ticket", "1 of 598")}</div>
<p class="small muted" style="margin-top:12px">More attempts raise your chance of a hash win, but every winner splits the same pool. Losing attempts still earn participation.</p></section>
</div>
<div class="g4">
{stat("Blessed wallets", "9,412", "598 taking part now", "users")}
{stat("ZIRAN per participant", "28.6", "last window, on average", "mine")}
{stat("ZIRAN per SOL spent", "31,610", "yours, all time", "swap")}
{stat("Avg chapter time", "5d 19h", "Historical average", "clock")}
</div>
</sc-if>

<sc-if value="{{{{is_blessing}}}}" hint-placeholder-val="{{{{false}}}}">
<sc-if value="{{{{notBlessed}}}}" hint-placeholder-val="{{{{true}}}}">
<section class="card hi" style="max-width:760px;margin:0 auto;width:100%;padding:36px;display:flex;flex-direction:column;gap:24px">
<div style="text-align:center;display:flex;flex-direction:column;align-items:center;gap:10px"><span class="chipc" style="width:56px;height:56px;border-radius:16px">{ic("gift",26)}</span><h2 style="font-size:26px;font-weight:500">Receive your blessing</h2><p class="ink2">Begin your journey on the path</p></div>
<div class="g3">
<div class="feat"><span class="chipc">{ic("gift")}</span><div><h3>A one-time gift</h3><p>0.1 SOL blesses your wallet for good. All of it becomes the protocol's own liquidity.</p></div></div>
<div class="feat"><span class="chipc">{ic("bolt")}</span><div><h3>Passive mining</h3><p>Every transaction you make after blessing is an attempt. Nothing to run.</p></div></div>
<div class="feat"><span class="chipc">{ic("book")}</span><div><h3>Reveal wisdom</h3><p>Help reveal the Tao Te Ching, one character each window.</p></div></div>
</div>
<div class="giftbox"><div><div style="font-weight:500">Blessing gift</div><div class="small muted">One per wallet · non-refundable · 18 of 70 slots left this window</div></div><div class="num" style="font-size:24px">0.1 SOL</div></div>
<button class="btn btn-p block lg">Connect wallet to receive your blessing</button>
</section>
</sc-if>
<sc-if value="{{{{blessed}}}}" hint-placeholder-val="{{{{false}}}}">
<div class="g2">
<section class="card hi" style="display:flex;flex-direction:column;gap:20px">
<div style="display:flex;align-items:center;gap:14px"><span class="chipc" style="width:52px;height:52px">{ic("gift",24)}</span><div><h2 style="font-size:22px;font-weight:500">Blessing active</h2><p class="ink2 small">Your journey on the path continues</p></div></div>
<div class="g2" style="gap:14px">
<div class="stat"><span class="l">Blessed since</span><span class="num">Aug 14</span></div>
<div class="stat"><span class="l">Days active</span><span class="num">31 days</span></div>
<div class="stat"><span class="l">ZIRAN mined</span><span class="num">4,318</span></div>
<div class="stat"><span class="l">ZIRAN per SOL spent</span><span class="num">31,610</span></div>
</div>
<div><div class="barl"><span>Wallet maturation</span><span class="num">82.1%</span></div><div class="bar glow"><div style="width:82.1%"></div></div><div class="small muted" style="margin-top:8px">50% at blessing → 100% at day 70. The unmatured part of each reward goes to the treasury.</div></div>
</section>
<section class="card" style="display:flex;flex-direction:column;gap:18px">
<div style="display:flex;align-items:center;gap:12px"><span class="chipc">{ic("bolt")}</span><h3 style="font-size:17px;font-weight:500">Maturation acceleration</h3></div>
<div class="g2" style="gap:14px"><div class="stat"><span class="l">Accelerations used</span><span class="num">2 / 8</span></div><div class="stat"><span class="l">Next cost</span><span class="num">0.04 SOL</span></div></div>
<p class="small ink2">Each acceleration adds 5% maturation at once. The cost doubles each time, and there's a 3-day cooldown between them.</p>
<div class="timer"><span class="small muted">Next acceleration available in</span><span class="num" style="font-size:22px">1d 06h 12m</span></div>
<button class="btn btn-d block lg" disabled>On cooldown</button>
</section>
</div>
</sc-if>
</sc-if>

<sc-if value="{{{{is_stats}}}}" hint-placeholder-val="{{{{false}}}}">
<div class="g2">
<section class="card"><div class="ch"><h3>Network statistics</h3></div><div class="rows">
{row("Blessed wallets","9,412")}{row("Total attempts","3,184,420")}{row("Hash wins","199,113")}{row("ZIRAN per participant, last window","28.6")}{row("Attempts today","48,306")}{row("Busiest hour","4,912")}</div></section>
<section class="card"><div class="ch"><h3>Chapter progress</h3></div><div class="rows">
{row("Current chapter", f"{CUR} of 81")}{row("Characters revealed", f"{REVEALED:,} / 5,288")}{row("Avg chapter time","5d 19h")}{row("Fastest chapter","3d 15h · ch. 6")}{row("Slowest chapter","11d 12h · ch. 2")}{row("Blessings this chapter","1,622")}</div></section>
</div>
<section class="card"><div class="ch"><h3>Activity distribution</h3><span class="small muted">Today</span></div>
<div style="display:flex;flex-direction:column;gap:16px">{barrow("Peak hours (6 pm–midnight UTC)", 41.3, "19,950 · 41.3%")}{barrow("Off-peak hours", 58.7, "28,356 · 58.7%")}</div></section>
</sc-if>

<sc-if value="{{{{is_monitor}}}}" hint-placeholder-val="{{{{false}}}}">
<div class="split">
<section class="card" style="display:flex;flex-direction:column;gap:16px">
<div><h2 style="font-size:18px;font-weight:500">Wallet monitor</h2><p class="small ink2">Watch any wallet's attempts in the current window.</p></div>
<label class="small muted" for="mw">Solana wallet address</label>
<input class="txt num" id="mw" value="7xKp…93Qd">
<button class="btn btn-p">Stop monitoring</button>
<div class="note">{ic("info",16)}<span>A transaction counts if it lands while the window is open, after the wallet's blessing. Its outcome is rolled once the window's reporting deadline has passed.</span></div>
</section>
<section class="card hi" style="display:flex;gap:24px;align-items:center">
<div class="ring sm"><span class="gl">?</span></div>
<div class="rows" style="flex:1">{row("Now mining", f"character {REVEALED+1:,}")}{row("Hex target", "revealed at close")}{row("Attempts counted", "6")}{row("Chance of a hash win", "32%")}</div>
</section>
</div>
<div class="g4">
{stat("Your attempts","1,208","since blessing")}
{stat("Windows with a hash win","61","of 248 taken part in")}
{stat("ZIRAN per SOL spent","31,610","0.137 SOL: gift, boosts, fees")}
{stat("Your ZIRAN","4,318","hash wins + participation")}
</div>
<section class="card"><div class="ch"><h3>Your transaction history</h3><span class="small muted">Window {REVEALED} · settled</span></div>
<div class="tx"><span class="num ink2">5Jx9…qP2a</span><span class="small">Outcome <span class="nib">3</span> · target <span class="nib">b</span></span><span class="small muted">slot 318,442,901</span><span class="tag">No match</span></div>
<div class="tx"><span class="num ink2">2Ab7…Lw8c</span><span class="small">Outcome <span class="nib m">b</span> · target <span class="nib">b</span></span><span class="small muted">slot 318,441,622</span><span class="tag g">{ic("check",12)}Match · +34.8 ZIRAN</span></div>
<div class="tx"><span class="num ink2">9Qm1…Zt4e</span><span class="small">Outcome <span class="nib">e</span> · target <span class="nib">b</span></span><span class="small muted">slot 318,440,015</span><span class="tag">No match</span></div>
</section>
</sc-if>
</div>'''
files["Mining.dc.html"] = page("Mining.dc.html", "Mining", mining, state="{ tab: 'overview' }",
    methods="""  vals(s) { const o = {}; ['overview','blessing','stats','monitor'].forEach((t) => { o['is_' + t] = s.tab === t; o['t_' + t] = s.tab === t ? ' on' : ''; o['go_' + t] = () => this.setState({ tab: t }); });
    const b = this.props.blessed ?? false; o.blessed = b; o.notBlessed = !b; return o; }""")
files["Mining.dc.html"] = files["Mining.dc.html"].replace(
    '\'{"$preview":{"width":1440,"height":1760}}\'',
    '\'{"blessed":{"editor":"boolean","default":false,"section":"Preview"},"$preview":{"width":1440,"height":1760}}\'')

# ================================================================ PERSONAL
ach = [("First Light","Received a blessing","Earned",True),("Hash Winner","Matched a character's target","Earned",True),
       ("Chapter Witness","Mined in every window of a chapter","Earned",True),("Fortune's Favor","Won a window's lottery","Rare",False),
       ("Fully Matured","Reached 100% maturation","Locked",False),("Pillar","Held liquidity for 30 days","Locked",False),
       ("Voice","Voted on a proposal","Earned",True),("Long Road","Mined in 10 chapters","Locked",False)]
achh = "".join(f'<div class="card" style="padding:18px;display:flex;gap:14px;align-items:center;{"opacity:.55" if not e else ""}"><span class="chipc">{ic("check" if e else "lock",18)}</span><div><div style="font-weight:500">{n}</div><div class="small ink2">{dsc}</div></div></div>' for n,dsc,_,e in ach)
personal = f'''
<div class="page">
<div class="ph"><div><div class="eyebrow">Your wallet</div><h1>Personal statistics</h1><p class="num">7xKp…93Qd · blessed Aug 14</p></div></div>
<div class="g4">
{stat("Total value","$574.70","ZIRAN + SOL + LP","wallet")}
{stat("ZIRAN balance","4,120","≈ $88.17","mine")}
{stat("ZIRAN mined","4,318","198 sold","flame")}
{stat("Rank","#1,284","of 9,412 miners","users")}
</div>
<section class="card hi"><div class="ch"><h2>Mining performance</h2></div>
<div class="g2">
<div style="display:flex;flex-direction:column;gap:10px"><div class="stat"><span class="l">ZIRAN per SOL spent</span><span class="v num">31,610</span><span class="s">4,318 ZIRAN for 0.137 SOL · network average 24,900</span></div><div class="bar glow"><div style="width:63%"></div></div></div>
<div style="display:flex;flex-direction:column;gap:10px"><div class="stat"><span class="l">Mining efficiency</span><span class="v num">3.6 ZIRAN</span><span class="s">per attempt, hash wins and participation</span></div><div class="bar"><div style="width:54%"></div></div></div>
</div></section>
<div class="g2">
<section class="card"><div class="ch"><h3>Activity</h3></div><div class="rows">{row("Days active","31")}{row("Current streak","9 days")}{row("Longest streak","14 days")}{row("Avg daily activity","39 transactions")}{row("Last mining","14 min ago")}</div></section>
<section class="card"><div class="ch"><h3>Transactions</h3></div><div class="rows">{row("Total transactions","1,322")}{row("Mining attempts","1,208")}{row("Windows with a hash win","61")}{row("SOL given","0.13 (blessing + 2 accelerations)")}{row("Lottery wins","0")}</div></section>
</div>
<section style="display:flex;flex-direction:column;gap:16px"><h2 class="sec">Achievements</h2><div class="g4">{achh}</div></section>
</div>'''
files["Personal.dc.html"] = page("Personal.dc.html", "Personal Stats", personal)

# ================================================================ COMMUNITY
arche = [("Holders — never sell",3210,46.1),("Accumulators — rarely sell",2140,24.8),("Occasional sellers",1880,15.2),("Traders — regular",1402,9.6),("Flippers — frequent",780,4.3)]
archh1 = "".join(barrow(n, c/9412*100, f"{c:,}") for n,c,_ in arche)
archh2 = "".join(barrow(n, p, f"{p}%") for n,_,p in arche)
community = f'''
<div class="page">
<div class="ph"><div><div class="eyebrow">Everyone on the path</div><h1>Community statistics</h1></div></div>
<div class="g3">
{stat("Blessed wallets","9,412","of 215,859 possible","users")}
{stat("Active this week","3,806","40.4% of blessed","bolt")}
{stat("24 h volume","$18,420","Both pools","swap")}
</div>
<section style="display:flex;flex-direction:column;gap:16px">
<div class="ph" style="align-items:center"><h2 class="sec">Blessing activity</h2>
<div class="tabs"><button class="tab{{{{p_w}}}}" onClick="{{{{go_w}}}}">This window</button><button class="tab{{{{p_d}}}}" onClick="{{{{go_d}}}}">24 hours</button><button class="tab{{{{p_7}}}}" onClick="{{{{go_7}}}}">7 days</button><button class="tab{{{{p_30}}}}" onClick="{{{{go_30}}}}">30 days</button></div></div>
<div class="g2">
<section class="card"><div class="ch"><h3>{{{{periodName}}}}</h3></div><div class="rows">{row("Participating wallets","{{participating}}")}{row("Hash winners","{{winners}}")}{row("Avg attempts per wallet","{{avg}}")}{row("New blessings","{{newB}}")}{row("Blessing slots","{{slots}}")}</div></section>
<section class="card"><div class="ch"><h3>Miner demographics</h3></div><div style="display:flex;flex-direction:column;gap:16px">{barrow("Casual (1–5 per window)",52.4,"52.4%")}{barrow("Active (6–30 per window)",38.1,"38.1%")}{barrow("Intense (31+ per window)",9.5,"9.5%")}</div></section>
<section class="card"><div class="ch"><h3>Protocol health</h3></div><div class="rows">{row("SOL given in blessings","941.2 SOL")}{row("Avg time since blessing","38 days")}{row("Wallets returning within 24 h","71%")}{row("ZIRAN per participant, last window","28.6")}{row("ZIRAN burned","0 · burns begin in the Eternal Journey")}</div></section>
<section class="card"><div class="ch"><h3>Slot utilization</h3><span class="small muted">Lifetime</span></div><div class="rows">{row("Slots offered","44,280")}{row("Slots used","9,412")}{row("Slots gone unused","34,798")}{row("Utilization","21.3%")}{row("Slots left in Genesis","171,579")}</div></section>
</div>
<div class="note">{ic("info",16)}<span>Each window, one participant chosen at random wins the lottery pool (4.5% of the character's reward). Every payout is scaled by the winner's maturation.</span></div>
</section>
<section style="display:flex;flex-direction:column;gap:16px"><h2 class="sec">ZIRAN distribution</h2>
<div class="g2">
<section class="card"><div class="ch"><h3>Holder tiers</h3></div><div class="rows">{row("Holding 1,000+ ZIRAN","2,106")}{row("Holding 100+ ZIRAN","4,880")}{row("Holding 10+ ZIRAN","6,944")}{row("Any balance","8,771")}</div></section>
<section class="card"><div class="ch"><h3>Distribution metrics</h3></div><div class="g2" style="gap:18px">
<div class="stat"><span class="l">Top miner</span><span class="num" style="font-size:20px">184,210</span><span class="s">ZIRAN held</span></div>
<div class="stat"><span class="l">Average</span><span class="num" style="font-size:20px">1,092</span><span class="s">ZIRAN per miner</span></div>
<div class="stat"><span class="l">Median</span><span class="num" style="font-size:20px">214</span><span class="s">ZIRAN per miner</span></div>
<div class="stat"><span class="l">Gini coefficient</span><span class="num" style="font-size:20px">0.71</span><span class="s">0 = even, 1 = one holder</span></div></div></section>
</div></section>
<section style="display:flex;flex-direction:column;gap:16px"><h2 class="sec">Holder archetypes</h2>
<div class="g2"><section class="card"><div class="ch"><h3>Wallet counts</h3></div><div style="display:flex;flex-direction:column;gap:14px">{archh1}</div></section>
<section class="card"><div class="ch"><h3>ZIRAN holdings by type</h3></div><div style="display:flex;flex-direction:column;gap:14px">{archh2}</div></section></div>
</section>
</div>'''
files["Community.dc.html"] = page("Community.dc.html", "Community Stats", community, state="{ p: 'w' }",
    methods="""  vals(s) { const D = { w: ['This window','598','rolled at close','7.9','52','52 of 70'], d: ['Last 24 hours','2,944','1,902','8.3','311','311 of 560'],
      7: ['Last 7 days','3,806','2,780','8.1','1,622','1,622 of 3,850'], 30: ['Last 30 days','5,410','11,902','7.6','5,120','5,120 of 17,440'] }[s.p];
    const o = { periodName: D[0], participating: D[1], winners: D[2], avg: D[3], newB: D[4], slots: D[5] };
    ['w','d','7','30'].forEach((k) => { o['p_' + k] = s.p === k ? ' on' : ''; o['go_' + k] = () => this.setState({ p: k }); }); return o; }""")

# ================================================================ CHAPTERS
NUM = "零一二三四五六七八九"
def cn(n):
    if n < 10: return NUM[n]
    t, o = divmod(n, 10)
    return ("" if t == 1 else NUM[t]) + "十" + ("" if o == 0 else NUM[o])
tiles = []
for c in CH:
    n = c["chapter_num"]
    if n < CUR:
        st, cls, prev = '<span class="tag g">Revealed</span>', "ct", c["text"][:8]
    elif n == CUR:
        st, cls, prev = '<span class="tag c">Current</span>', "ct cur", c["text"][:K][:8]
    else:
        st, cls, prev = f'<span class="tag">{ic("lock",11)}Locked</span>', "ct lk", "·" * 8
    tiles.append(f'<a class="{cls}" href="#" aria-label="Chapter {n}"><span style="display:flex;justify-content:space-between;align-items:center"><span class="num small muted">{n:02d}</span>{st}</span><span class="cjk cn">第{cn(n)}章</span><span class="cjk pv">{prev}</span></a>')
chapters = f'''
<style>
.cgr{{display:grid;grid-template-columns:repeat(6,minmax(0,1fr));gap:12px}}
.ct{{display:flex;flex-direction:column;gap:8px;padding:14px;border-radius:14px;background:#0A0F14;border:1px solid rgba(255,255,255,.06);color:#E6F3F9;min-height:44px}}
.ct:hover{{border-color:rgba(127,227,255,.35);color:#E6F3F9}}
.ct .cn{{font-size:20px}}
.ct .pv{{font-size:14px;color:#8FA6B4;letter-spacing:.08em;white-space:nowrap;overflow:hidden}}
.ct.cur{{border-color:rgba(127,227,255,.45);box-shadow:0 0 22px rgba(127,227,255,.12)}}
.ct.cur .cn{{color:#DDF7FF;text-shadow:0 0 12px rgba(127,227,255,.6)}}
.ct.lk{{opacity:.45}}
@media (max-width:1100px){{.cgr{{grid-template-columns:repeat(4,minmax(0,1fr))}}}}
@media (max-width:720px){{.cgr{{grid-template-columns:repeat(2,minmax(0,1fr))}}}}
</style>
<div class="page">
<div class="ph"><div><div class="eyebrow">道德經</div><h1>Tao Te Ching</h1><p>81 chapters, revealed one character each window. Open a revealed chapter to read it.</p></div>
<div style="min-width:280px">{barrow(f"{CUR-1} of 81 chapters revealed", (CUR-1)/81*100, f"{REVEALED:,} / 5,288 characters")}</div></div>
<div class="cgr">{"".join(tiles)}</div>
</div>'''
files["Chapters.dc.html"] = page("Chapters.dc.html", "Chapters", chapters)

# ================================================================ TREASURY
treasury = f'''
<div class="page">
<div class="ph"><div><div class="eyebrow">Protocol-owned</div><h1>Treasury</h1><p>Reserves and liquidity the protocol owns. No person can withdraw from it.</p></div></div>
<div class="split">
<section class="card hi" style="display:flex;flex-direction:column;gap:18px">
<div class="stat"><span class="l">Total treasury reserves</span><span class="v num" style="font-size:44px;font-weight:400">$100,340</span><span class="s">SOL and USDC reserves · ZIRAN in the pools is counted below</span></div>
<div class="g2">{stat("SOL reserve","412.6 SOL","$61,890")}{stat("USDC reserve","38,450","USDC")}</div>
</section>
<section class="card"><div class="ch"><h3>Trading volume</h3></div><div class="rows">{row("Last 24 hours","$18,420")}{row("Last 7 days","$121,300")}{row("Last 30 days","$496,800")}</div>
<div class="note" style="margin-top:16px">{ic("vault",16)}<span><b style="color:#E6F3F9;font-weight:500">ZIRAN waiting room:</b> <span class="num">96,420 ZIRAN</span> of protocol ZIRAN waiting to be paired into the pools.</span></div></section>
</div>
<section style="display:flex;flex-direction:column;gap:16px"><h2 class="sec">AMM pools</h2>
<div class="g2">
<section class="card"><div class="ch"><h3>ZIRAN / SOL pool</h3><span class="tag g">{ic("check",12)}Open</span></div><div class="rows">{row("ZIRAN in pool","2,410,000")}{row("SOL in pool","344.2")}{row("Protocol's share","92.4%")}{row("Fees, last 24 h","$31.40")}</div></section>
<section class="card"><div class="ch"><h3>ZIRAN / USDC pool</h3><span class="tag g">{ic("check",12)}Open</span></div><div class="rows">{row("ZIRAN in pool","1,620,000")}{row("USDC in pool","34,690")}{row("Protocol's share","91.8%")}{row("Fees, last 24 h","$23.86")}</div></section>
</div></section>
<div class="g2">
<section class="card"><div class="ch"><h3>Where the protocol's fees go</h3></div>
<p class="small ink2" style="margin-bottom:18px">Of the fees the protocol's own liquidity earns, 60% stays in the pool and 40% pays for operations:</p>
<div style="display:flex;flex-direction:column;gap:14px">{barrow("Treasury reserve",50,"50%")}{barrow("Indexers",40,"40%")}{barrow("Keepers",10,"10%")}</div>
<div class="note" style="margin-top:18px">{ic("info",16)}<span>Anyone else who adds liquidity keeps 100% of the fees their share earns. Operations are paid only from the protocol's own share.</span></div></section>
<section class="card"><div class="ch"><h3>Protocol economics</h3></div><div class="rows">
{row("Blessing gift","0.1 SOL · fixed forever")}{row("Where the gift goes","100% into protocol liquidity")}{row("Swap fee","0.30% · governance 0.10–0.50%")}{row("Reward per character", f"{PER_CHAR:,.2f} ZIRAN")}{row("Treasury share of each reward","10%")}{row("Supply cap","100,000,000 ZIRAN")}</div></section>
</div>
</div>'''
files["Treasury.dc.html"] = page("Treasury.dc.html", "Treasury", treasury)

# ================================================================ ASSET BACKING
bk = [0.0071,0.0084,0.0093,0.0101,0.0110,0.0118,0.0124,0.0131,0.0138,0.0144,0.0151,0.0158]
bW, bH = 1000, 200
bc = [(i*(bW/(len(bk)-1)), bH-(v/0.018)*bH) for i,v in enumerate(bk)]
bl = " ".join(("M" if i==0 else "L")+f"{a:.1f} {b:.1f}" for i,(a,b) in enumerate(bc))
asset = f'''
<div class="page">
<div class="ph"><div><div class="eyebrow">What stands behind each token</div><h1>Asset backing</h1><p>Protocol assets divided by ZIRAN in existence. Every token has the same claim.</p></div></div>
<section class="card hi" style="display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:24px">
<div class="stat"><span class="l">Backing per ZIRAN</span><span class="v num" style="font-size:40px;font-weight:400;color:#DDF7FF">$0.0158</span><span class="s">Market price <span class="num" style="color:#E6F3F9">$0.0214</span> · backing is 74% of price</span></div>
<div class="stat"><span class="l">Reserves</span><span class="v num">$100,340</span><span class="s">412.6 SOL + 38,450 USDC</span></div>
<div class="stat"><span class="l">Protocol liquidity (SOL and USDC side)</span><span class="v num">$79,415</span><span class="s">318.0 SOL + 31,715 USDC</span></div>
</section>
<div class="g2">
<section class="card"><div style="display:flex;gap:14px"><span class="chipc">{ic("lock")}</span><div><h3 style="font-size:16px;font-weight:500">No one can rug you</h3><p class="small ink2" style="margin-top:6px">There is no team, no admin key and no withdrawal function. The protocol's assets belong to ZIRAN holders, and the code enforces it.</p></div></div></section>
<section class="card"><div style="display:flex;gap:14px"><span class="chipc">{ic("users")}</span><div><h3 style="font-size:16px;font-weight:500">Equal treatment, always</h3><p class="small ink2" style="margin-top:6px">100 ZIRAN or a million, every token has the same claim. No insiders, no vesting, no team allocation.</p></div></div></section>
<section class="card"><div style="display:flex;gap:14px"><span class="chipc">{ic("drop")}</span><div><h3 style="font-size:16px;font-weight:500">Assets grow with activity</h3><p class="small ink2" style="margin-top:6px">Every blessing gift becomes protocol liquidity, and trading fees add to the reserve, so backing grows as the protocol is used.</p></div></div></section>
<section class="card"><div style="display:flex;gap:14px"><span class="chipc">{ic("flame")}</span><div><h3 style="font-size:16px;font-weight:500">Wind-down: the last resort</h3><p class="small ink2" style="margin-top:6px">If 60% of all blessed wallets vote for it, or 2/3 of keepers call an emergency, the protocol winds down. After a 7-day withdrawal period, you burn ZIRAN and receive your share of SOL and USDC.</p></div></div></section>
</div>
<section class="card"><div class="ch"><h3>What counts as protocol assets?</h3></div><div class="rows">
{row("Treasury SOL reserve","Counted")}{row("Treasury USDC reserve","Counted")}{row("SOL and USDC side of the protocol's pool positions","Counted")}{row("ZIRAN held anywhere, including the pools","Not counted")}</div></section>
<section class="card"><div class="ch"><h3>Backing over time</h3><span class="small muted">Per ZIRAN · last 12 weeks</span></div>
<svg viewBox="0 0 {bW} {bH}" preserveAspectRatio="none" style="width:100%;height:220px;display:block" role="img" aria-label="Backing per ZIRAN rising from $0.0071 to $0.0158 over 12 weeks">
<line x1="0" y1="{bH/3:.0f}" x2="{bW}" y2="{bH/3:.0f}" stroke="#1A232C"/><line x1="0" y1="{2*bH/3:.0f}" x2="{bW}" y2="{2*bH/3:.0f}" stroke="#1A232C"/>
<path d="{bl}" fill="none" stroke="#1B9CCB" stroke-width="2.5"/><circle cx="{bc[-1][0]:.0f}" cy="{bc[-1][1]:.1f}" r="5" fill="#7FE3FF"/></svg>
<div class="barl" style="margin-top:8px"><span>12 weeks ago · $0.0071</span><span>Now · $0.0158</span></div></section>
<section class="card" style="display:flex;flex-direction:column;gap:16px;opacity:.9">
<div class="ch" style="margin:0"><h3>Burn ZIRAN and claim</h3><span class="tag">{ic("lock",11)}Opens only after a wind-down</span></div>
<p class="small ink2">In the terminal state, burn any amount of ZIRAN and receive its share of the protocol's SOL and USDC at once.</p>
<div class="field"><label for="bt">ZIRAN to burn</label><div class="fin"><input id="bt" value="0" disabled><span class="tok"><span class="tdot t-ziran">道</span>ZIRAN</span></div></div>
<button class="btn btn-d block lg" disabled>Not available while the protocol runs</button>
</section>
</div>'''
files["AssetBacking.dc.html"] = page("AssetBacking.dc.html", "Asset Backing", asset)

# ================================================================ KEEPERS (Network Security)
def opcard(name, role, desc, floor, rate, cap, uptime, share, count):
    return f'''<section class="card hi" style="display:flex;flex-direction:column;gap:18px">
<div style="display:flex;justify-content:space-between;align-items:center"><div style="display:flex;gap:12px;align-items:center"><span class="chipc">{ic("server" if name=="Keeper" else "users")}</span><div><h2 style="font-size:20px;font-weight:500">{name} network</h2><div class="small muted">{count} active</div></div></div><span class="tag">Not a {name.lower()}</span></div>
<div><div class="sec" style="font-size:12px;margin-bottom:6px">Role: {role}</div><p class="small ink2">{desc}</p></div>
<div><div class="sec" style="font-size:12px;margin-bottom:4px">Requirements</div><div class="rows">
{row("Stake", f"{floor}–{cap} SOL")}{row("How the stake is set", f"{rate} of protocol assets, within the range")}{row("Uptime for rewards", uptime)}{row("Leaving", "7-day cooldown, then stake returned")}</div></div>
<div><div class="sec" style="font-size:12px;margin-bottom:4px">Reward pool</div><div class="rows">{row("Share of protocol operations fees", share)}{row("Paid", "Daily, by periods present")}</div></div>
<div class="note">{ic("info",16)}<span>If a rising requirement leaves your stake short, you have 14 days to top up; after that, pay stops until you do. Stake is never slashed for downtime.</span></div>
<button class="btn btn-p block lg">Stake {floor} SOL and become a{"n" if name=="Indexer" else ""} {name.lower()}</button>
</section>'''
keepers = f'''
<style>
.flow{{display:grid;grid-template-columns:minmax(0,1fr) auto minmax(0,1fr) auto minmax(0,1fr);gap:16px;align-items:center}}
.fbox{{padding:18px;border-radius:14px;background:#0F151C;border:1px solid rgba(255,255,255,.07);text-align:center}}
.fbox b{{font-weight:500;display:block}}
.farr{{color:#7FE3FF}}
@media (max-width:900px){{.flow{{grid-template-columns:minmax(0,1fr)}}.farr{{transform:rotate(90deg);justify-self:center}}}}
</style>
<div class="page">
<div class="ph"><div><div class="eyebrow">Operators</div><h1>Network security</h1><p>Choose to be an <span class="cy">indexer</span>, a <span class="cy">keeper</span>, or both. Operators are paid only from the protocol's own trading fees.</p></div></div>
<div class="g2">
{opcard("Indexer","data collection","Indexers watch every blessed wallet for transactions and report them to the keepers. They stake, send a heartbeat each period, and earn.","1.0","0.10%","5.0","95% of the last 56 periods","40%","7")}
{opcard("Keeper","validation and consensus","Keepers check indexer reports and vote on each one; 5 of the 7 on duty must agree. They open and close windows and crank payouts.","0.5","0.05%","2.5","90% of the last 56 periods","10%","7")}
</div>
<section class="card"><div class="ch"><h3>Two-layer architecture</h3></div>
<div class="flow">
<div class="fbox"><b>Blessed wallets</b><span class="small ink2">transact as usual</span></div><span class="farr">{ic("arrow",20)}</span>
<div class="fbox"><b>Indexers</b><span class="small ink2">find and report each attempt</span></div><span class="farr">{ic("arrow",20)}</span>
<div class="fbox" style="border-color:rgba(127,227,255,.3)"><b>Keepers</b><span class="small ink2">5 of 7 confirm · rewards paid</span></div>
</div>
<p class="small ink2" style="margin-top:18px">Separating data collection from validation means no single operator can invent or hide an attempt. Vouching for two versions of the same transaction costs the keeper its whole stake.</p>
</section>
</div>'''
keepers = keepers.replace('<span class="farr">'+ic("arrow",20)+'</span>', '<span class="farr">'+ic("arrowr",20)+'</span>')
files["Keepers.dc.html"] = page("Keepers.dc.html", "Keepers", keepers)

# ================================================================ GOVERNANCE
def prop(title, desc, status, tagc, forp, votes, quorum, action):
    return f'''<section class="card" style="display:flex;flex-direction:column;gap:14px">
<div style="display:flex;justify-content:space-between;gap:12px;align-items:flex-start"><div><h3 style="font-size:17px;font-weight:500">{title}</h3><p class="small ink2" style="margin-top:4px">{desc}</p></div><span class="tag {tagc}">{status}</span></div>
<div><div class="barl"><span>For <span class="num">{forp}%</span></span><span>Against <span class="num">{100-forp}%</span></span></div>
<div class="bar" style="background:#3A2A2A"><div style="width:{forp}%"></div></div></div>
<div class="small muted">{votes} · {quorum}</div>
{action}
</section>'''
voteb = '<div style="display:flex;gap:10px"><button class="btn btn-p">Vote for</button><button class="btn btn-g">Vote against</button></div>'
gov = f'''
<div class="page">
<div class="ph"><div><div class="eyebrow">Autonomous by design</div><h1>Governance</h1><p>Blessed wallets adjust a few technical settings, within limits set in code.</p></div>
<div class="tabs"><button class="tab{{{{oOn}}}}" onClick="{{{{goO}}}}">Overview</button><button class="tab{{{{pOn}}}}" onClick="{{{{goP}}}}">Proposals</button></div></div>
<div class="g2">
<div class="note" style="margin:0">{ic("vote",16)}<span><b style="color:#E6F3F9;font-weight:500">Governance active.</b> 1 open proposal. Proposals need a 2 SOL bond, returned if quorum is reached and at least 25% vote for.</span></div>
<div class="note" style="margin:0">{ic("users",16)}<span><b style="color:#E6F3F9;font-weight:500">Your vote weight: 2.</b> 1–4 by time since blessing, plus 1 if you mined in the last 30 days (5 at most).</span></div>
</div>
<sc-if value="{{{{isO}}}}" hint-placeholder-val="{{{{true}}}}">
<section class="card hi"><div class="ch"><h2>How governance works</h2></div>
<div class="g3">
<div class="feat" style="display:flex;gap:14px"><span class="chipc num">1</span><div><h3 style="font-size:15px;font-weight:500">Create a proposal</h3><p class="small ink2">Any blessed wallet can propose one change to one setting, inside its bounds. One open proposal per wallet and per setting.</p></div></div>
<div class="feat" style="display:flex;gap:14px"><span class="chipc num">2</span><div><h3 style="font-size:15px;font-weight:500">Vote</h3><p class="small ink2">Seven days of voting. Passes with a majority of weighted votes and a quorum of 5% of blessed wallets.</p></div></div>
<div class="feat" style="display:flex;gap:14px"><span class="chipc num">3</span><div><h3 style="font-size:15px;font-weight:500">Execute</h3><p class="small ink2">After a 2-day waiting period, anyone can apply the change. No person holds the key.</p></div></div>
</div></section>
<div class="g2">
<section class="card"><div class="ch"><h3>What can change</h3></div><div class="rows">{row("Swap fee","0.10–0.50%")}{row("Keeper stake rate","0–0.10%")}{row("Indexer stake rate","0–0.20%")}{row("Keeper uptime","85–99%")}{row("Indexer uptime","90–99%")}{row("Keepers on duty","3–11")}</div>
<p class="small muted" style="margin-top:14px">The core mechanics can't be changed by a vote. The treasury pays for operations only.</p></section>
<div style="display:flex;flex-direction:column;gap:20px">
<section class="card"><div class="ch"><h3>Wind-down vote</h3><span class="tag w">Last resort</span></div><p class="small ink2">Ends the protocol and makes its assets claimable. Needs 60% of all blessed wallets voting for, one wallet one vote. Then a 7-day withdrawal period.</p><button class="btn btn-g" style="margin-top:16px">Create wind-down proposal</button></section>
<section class="card"><div class="ch"><h3>Emergency signal</h3><span class="tag r">Keepers only</span></div><p class="small ink2">For a critical flaw: when 2/3 of active keepers signal, the wind-down starts at once.</p><button class="btn btn-d" style="margin-top:16px" disabled>Signal emergency (keepers only)</button></section>
</div></div>
</sc-if>
<sc-if value="{{{{isP}}}}" hint-placeholder-val="{{{{false}}}}">
<div style="display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap"><div class="tabs"><button class="tab on">All</button><button class="tab">Active</button><button class="tab">Passed</button><button class="tab">Rejected</button></div><button class="btn btn-p">{ic("plus",16)}Create proposal</button></div>
{prop("Lower the swap fee to 0.25%","Swap fee 0.30% → 0.25%. Proposed by 4hQe…xR1m.","Active · 4d 11h left","c",61,"1,203 weighted votes from 412 wallets","quorum 412 / 471 wallets",voteb)}
{prop("Raise keeper uptime to 92%","Keeper uptime 90% → 92%.","Passed · applies in 1d 3h","g",74,"3,018 weighted votes from 1,106 wallets","quorum met",'')}
{prop("Put 9 keepers on duty","Keepers on duty 7 → 9.","Rejected","r",38,"2,440 weighted votes from 902 wallets","quorum met · bond returned (at least 25% for)",'')}
</sc-if>
</div>'''
files["Governance.dc.html"] = page("Governance.dc.html", "Governance", gov, state="{ t: 'o' }",
    methods="""  vals(s) { return { isO: s.t === 'o', isP: s.t === 'p', oOn: s.t === 'o' ? ' on' : '', pOn: s.t === 'p' ? ' on' : '',
    goO: () => this.setState({ t: 'o' }), goP: () => this.setState({ t: 'p' }) }; }""")

# ================================================================ HOW TO
def hsec(title, intro, items):
    it = "".join(f'<div class="card" style="padding:20px"><h3 style="font-size:15px;font-weight:500">{a}</h3><p class="small ink2" style="margin-top:6px">{b}</p></div>' for a,b in items)
    grid = f'<div class="g2">{it}</div>' if items else ""
    return f'<section style="display:flex;flex-direction:column;gap:16px"><h2 style="font-size:24px;font-weight:500;letter-spacing:-.01em">{title}</h2><p class="ink2" style="max-width:820px">{intro}</p>{grid}</section>'
howto = f'''
<style>.htoc{{display:flex;gap:8px;flex-wrap:wrap}}</style>
<div class="page" style="max-width:980px;margin:0 auto">
<div class="ph"><div><div class="eyebrow">Guide</div><h1>How Ziran Protocol works</h1></div></div>
<nav class="htoc" aria-label="Sections"><a class="tag" href="#">What it is</a><a class="tag" href="#">Mining</a><a class="tag" href="#">Token economics</a><a class="tag" href="#">Operators</a><a class="tag" href="#">Trading</a><a class="tag" href="#">Governance</a></nav>
{hsec("What is Ziran Protocol?", "An experiment in revealing a text together. The Tao Te Ching's 5,288 characters are revealed one per 3-hour window, over about two years, by the ordinary transactions of blessed wallets. Every ZIRAN in existence is mined this way.", [])}
{hsec("How mining works", "", [
 ("1. Receive your blessing","Give a one-time 0.1 SOL blessing gift while a window is open. Each window offers a limited number of blessing slots, fewer in each chapter, and unused slots are gone for good."),
 ("2. Mine passively","Every transaction your wallet makes while a window is open is an attempt. Indexers find it; keepers confirm it."),
 ("3. The outcome","After the window's reporting deadline, a roll from later blocks is combined with each attempt's signature. If the result's last hex digit matches the character's target, that attempt wins: a 1 in 16 chance."),
 ("4. Maturation","A wallet starts at 50% and reaches 100% at day 70. Each payout is scaled by it. Up to 8 accelerations add 5% each."),
])}
{hsec("Where each character's reward goes", f"Each character mints {PER_CHAR:,.2f} ZIRAN, paid automatically. Nobody has to claim.", [
 ("Hash winners · 54%","Split equally among every wallet with a winning attempt. With no winners, it goes to participation."),
 ("Participation · 31.5%","Shared by the other participants, weighted by attempts to the power 0.7, so spamming pays less and less."),
 ("Lottery · 4.5%","One participant, drawn at random, takes it all."),
 ("Treasury · 10%","Becomes protocol-owned liquidity."),
])}
{hsec("Token economics", "", [
 ("Fixed supply","100,000,000 ZIRAN, capped in code. Minting ends for good after the last character."),
 ("Fair distribution","No pre-mine, no team allocation, no presale. At most 215,859 wallets can ever be blessed."),
 ("The Eternal Journey","After Genesis, mining becomes ceremonial. Half the ZIRAN from fees goes to a burn vault, burned at each chapter's end, down to a floor of 10M."),
 ("Blessing gifts build liquidity","All blessing and acceleration SOL goes into the protocol's pools, never to a person."),
])}
{hsec("The keeper and indexer network", "Indexers watch blessed wallets and report attempts; keepers vote on each report, and 5 of the 7 on duty must agree. Both stake SOL, send heartbeats, and are paid daily from the protocol's own trading fees.", [])}
{hsec("Trading and liquidity", "", [
 ("Swap ZIRAN","Trade against SOL or USDC in two pools. The fee is 0.30%, and prices follow each pool's reserves."),
 ("Provide liquidity","Add both tokens at the pool's ratio and keep all the fees your share earns. Withdraw any time."),
])}
{hsec("Governance", "The protocol runs itself after launch. Blessed wallets can adjust a few technical settings within limits written in code: a 7-day vote, a 5% quorum, a 2-day wait before changes apply, and a 2 SOL bond per proposal.", [])}
</div>'''
files["HowTo.dc.html"] = page("HowTo.dc.html", "How To", howto)

# ---------------------------------------------------------------- write + canvas index
for f, s in files.items():
    open(os.path.join(OUTDIR, f), "w", encoding="utf-8").write(s)

boards, order = {}, []
W_ = 1440
rows = [PAGES[0:4], PAGES[4:8], PAGES[8:12]]
y = 0
for r in rows:
    x = 0
    for f, lab, _, h in r:
        boards[f] = {"x": x, "y": y, "w": W_, "h": h, "title": lab, "expand": "fill", "is_interactive": True}
        order.append(f)
        x += W_ + 80
    y += max(p[3] for p in r) + 300
canvas = {"v": 3, "createdOnFiles": {"v": 1, "at": datetime.datetime.utcnow().replace(microsecond=0).isoformat() + "Z"},
  "title": "Ziran Protocol UI — Look & Layout", "launch": {"view": "canvas"}, "pages": [], "boards": boards, "order": order,
  "notes": {"t": {"x": 0, "y": -300, "text": "Ziran Protocol · look & layout · sample data", "kind": "title1", "maxW": 5920}},
  "designSystems": []}
if not os.path.exists(os.path.join(OUTDIR, "canvas.json")):
    open(os.path.join(OUTDIR, "canvas.json"), "w", encoding="utf-8").write(json.dumps(canvas, indent=1, ensure_ascii=False))
print("ok", REVEALED, len(files), [len(v) for v in files.values()])
