#!/usr/bin/env python3
"""Turns the design canvas pages (canvas/*.dc.html) into plain HTML pages (preview/*.html)
that open in any browser straight from this folder: same look, working menu and tabs.

    python3 design/ui/make-preview.py

The canvas pages use the Design canvas's own template format ({{name}} holes, <sc-if>
blocks, a small Component class). This script swaps those for ordinary HTML plus a tiny
script that runs the same Component class. Nothing here is part of the protocol or the app.
"""
import os, re, glob

HERE = os.path.dirname(os.path.abspath(__file__))
SRC, OUT = os.path.join(HERE, "canvas"), os.path.join(HERE, "preview")
os.makedirs(OUT, exist_ok=True)

# The canvas serves the token images as uploaded files; the preview uses the repo's copies.
BLOBS = {
    "/_blob/6e3616b066945509a17b6c9492108567": "../../../app/public/brand/dao_logo_transparent_128x128.png",
    "/_blob/b8a99f25352667fb9ff5d8053df79ef5": "../../../app/public/brand/dao_logo_transparent_512x512.png",
}

RUNTIME = r"""
<script>
// A stand-in for the canvas's runtime: just enough to run each page's Component class.
class DCLogic {
  constructor(props) { this.props = props || {}; this.state = {}; }
  setState(p) { Object.assign(this.state, p); window.__dcRender(); }
}
</script>
"""

RENDER = r"""
<script>
(function () {
  const c = new Component({});
  function render() {
    const v = c.renderVals();
    document.querySelectorAll('[data-if]').forEach(function (el) { el.hidden = !v[el.dataset.if]; });
    document.querySelectorAll('[data-cls]').forEach(function (el) { el.className = el.dataset.base + (v[el.dataset.cls] || ''); });
    document.querySelectorAll('[data-text]').forEach(function (el) { el.textContent = v[el.dataset.text]; });
    document.querySelectorAll('[data-value]').forEach(function (el) { el.value = v[el.dataset.value]; });
  }
  window.__dcRender = render;
  document.addEventListener('click', function (e) {
    const el = e.target.closest('[data-click]');
    if (el) { const f = c.renderVals()[el.dataset.click]; if (typeof f === 'function') f(); }
  });
  render();
})();
</script>
"""

for path in sorted(glob.glob(os.path.join(SRC, "*.dc.html"))):
    s = open(path, encoding="utf-8").read()
    for blob, rel in BLOBS.items():
        s = s.replace(blob, rel)
    s = re.sub(r'href="([A-Za-z]+)\.dc\.html"', r'href="\1.html"', s)
    s = s.replace('<script src="./support.js"></script>\n', "")
    # the canvas's <helmet> holds fonts and styles: they belong in <head>
    helmet = re.search(r"<helmet>(.*?)</helmet>", s, re.S).group(1)
    s = re.sub(r"<helmet>.*?</helmet>\n?", "", s, flags=re.S)
    s = s.replace("</head>", helmet + "</head>")
    s = s.replace("<x-dc>\n", "").replace("</x-dc>\n", "")
    # template pieces -> plain HTML the small runtime fills in
    s = re.sub(r'<sc-if value="\{\{(\w+)\}\}"[^>]*>', r'<div data-if="\1">', s)
    s = s.replace("</sc-if>", "</div>")
    s = re.sub(r'class="([^"{]*)\{\{(\w+)\}\}"', r'class="\1" data-base="\1" data-cls="\2"', s)
    s = re.sub(r'onClick="\{\{(\w+)\}\}"', r'data-click="\1"', s)
    s = re.sub(r'value="\{\{(\w+)\}\}"', r'data-value="\1"', s)
    s = re.sub(r"\{\{(\w+)\}\}", r'<span data-text="\1"></span>', s)
    # the Component class becomes an ordinary script
    s = re.sub(r"<script type=\"text/x-dc\" data-dc-script data-props='[^']*'>", RUNTIME + "<script>", s)
    s = s.replace("</body>", RENDER + "</body>")
    assert "{{" not in s, path
    name = os.path.basename(path).replace(".dc.html", ".html")
    if name == "Main.html":
        name = "index.html"
    s = s.replace('href="Main.html"', 'href="index.html"')
    open(os.path.join(OUT, name), "w", encoding="utf-8").write(s)
    print("wrote preview/" + name)
