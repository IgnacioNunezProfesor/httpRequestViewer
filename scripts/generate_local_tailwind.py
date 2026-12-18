import re
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
HTML = ROOT / "httpnocvisualizer-src" / "http-noc-visualizer.html"
OUT = ROOT / "httpnocvisualizer-src" / "assets" / "vendor" / "tailwind-local.css"
text = HTML.read_text(encoding="utf-8")
classes = sorted(set(re.findall(r'class=["\']([^"\']+)["\']', text)))
tokens = sorted({token for value in classes for token in value.split()})

colors = {
    "noc-bg": "#060a12", "noc-panel": "#0c1322", "noc-card": "#111b2e",
    "noc-border": "#1e2d4a", "noc-cyan": "#06b6d4", "noc-emerald": "#10b981",
    "noc-amber": "#f59e0b", "noc-crimson": "#ef4444",
}

css = ["""
*,*::before,*::after{box-sizing:border-box} html{line-height:1.5;-webkit-text-size-adjust:100%} body{margin:0} button,input,select,textarea{font:inherit;color:inherit} button{cursor:pointer} a{color:inherit;text-decoration:inherit}
"""]

def esc(value):
    return value.replace("\\", "\\\\").replace("/", "\\/").replace(":", "\\:").replace("[", "\\[").replace("]", "\\]").replace("%", "\\%").replace(".", "\\.")

def emit(token, declaration):
    css.append(f".{esc(token)}{{{declaration}}}")

for token in tokens:
    if token in ("flex",): emit(token, "display:flex")
    elif token == "inline-flex": emit(token, "display:inline-flex")
    elif token == "grid": emit(token, "display:grid")
    elif token == "block": emit(token, "display:block")
    elif token == "hidden": emit(token, "display:none")
    elif token == "absolute": emit(token, "position:absolute")
    elif token == "relative": emit(token, "position:relative")
    elif token == "fixed": emit(token, "position:fixed")
    elif token.startswith("inset-"):
        emit(token, f"inset:{token.split('-',1)[1]}")
    elif token == "overflow-hidden": emit(token, "overflow:hidden")
    elif token == "overflow-y-auto": emit(token, "overflow-y:auto")
    elif token == "overflow-x-auto": emit(token, "overflow-x:auto")
    elif token == "items-center": emit(token, "align-items:center")
    elif token == "items-start": emit(token, "align-items:flex-start")
    elif token == "justify-center": emit(token, "justify-content:center")
    elif token == "justify-between": emit(token, "justify-content:space-between")
    elif token == "justify-end": emit(token, "justify-content:flex-end")
    elif token == "flex-col": emit(token, "flex-direction:column")
    elif token == "flex-1": emit(token, "flex:1 1 0%")
    elif token == "flex-wrap": emit(token, "flex-wrap:wrap")
    elif token.startswith("grid-cols-"):
        emit(token, f"grid-template-columns:repeat({token.split('-')[-1]},minmax(0,1fr))")
    elif token.startswith("col-span-"):
        emit(token, f"grid-column:span {token.split('-')[-1]} / span {token.split('-')[-1]}")
    elif token in ("w-full",): emit(token, "width:100%")
    elif token in ("h-full",): emit(token, "height:100%")
    elif token.startswith("w-"):
        value = token[2:]
        emit(token, f"width:{value if value[0].isdigit() and ('[' not in value) else '100%'}")
    elif token.startswith("h-"):
        value = token[2:]
        if value.isdigit(): emit(token, f"height:{int(value)*0.25:g}rem")
    elif token.startswith("min-h-"):
        emit(token, f"min-height:{token.split('-')[-1]}")
    elif token.startswith("max-w-"):
        emit(token, f"max-width:{token.split('-')[-1]}")
    elif token.startswith("p"):
        match = re.match(r"^(p|px|py|pt|pb|pl|pr)-([0-9]+)$", token)
        if match:
            prop = {"p":"padding","px":"padding-left;padding-right","py":"padding-top;padding-bottom","pt":"padding-top","pb":"padding-bottom","pl":"padding-left","pr":"padding-right"}[match.group(1)]
            emit(token, prop.replace(";", f":{int(match.group(2))*0.25:g}rem;") + ("" if ";" not in prop else "") )
    elif token.startswith("m"):
        match = re.match(r"^(m|mx|my|mt|mb|ml|mr)-([0-9]+)$", token)
        if match:
            prop = {"m":"margin","mx":"margin-left;margin-right","my":"margin-top;margin-bottom","mt":"margin-top","mb":"margin-bottom","ml":"margin-left","mr":"margin-right"}[match.group(1)]
            value = int(match.group(2))*0.25
            emit(token, ";".join(f"{p}:{value:g}rem" for p in prop.split(";")))
    elif token.startswith("gap-"):
        emit(token, f"gap:{float(token.split('-')[1])*0.25:g}rem")
    elif token.startswith("space-y-"):
        pass
    elif token.startswith("text-"):
        value = token[5:]
        sizes = {"xs":"0.75rem","sm":"0.875rem","base":"1rem","lg":"1.125rem","xl":"1.25rem","2xl":"1.5rem","3xl":"1.875rem","4xl":"2.25rem"}
        if value in sizes: emit(token, f"font-size:{sizes[value]}")
        elif value in ("left","center","right"): emit(token, f"text-align:{value}")
        elif value.startswith("["):
            emit(token, f"color:{value[1:-1]}")
        elif value in {"white","black","slate-200","gray-400","cyan-400","emerald-400","amber-400","red-400","blue-400"}:
            palette={"white":"#fff","black":"#000","slate-200":"#e2e8f0","gray-400":"#9ca3af","cyan-400":"#22d3ee","emerald-400":"#34d399","amber-400":"#fbbf24","red-400":"#f87171","blue-400":"#60a5fa"}
            emit(token, f"color:{palette[value]}")
        elif value in colors: emit(token, f"color:{colors[value]}")
    elif token.startswith("bg-"):
        value = token[3:]
        if value.startswith("["): emit(token, f"background-color:{value[1:-1]}")
        elif value in colors: emit(token, f"background-color:{colors[value]}")
        elif value in {"black","white","gray-800","gray-900","slate-900","cyan-500","emerald-500","red-500","amber-500"}:
            palette={"black":"#000","white":"#fff","gray-800":"#1f2937","gray-900":"#111827","slate-900":"#0f172a","cyan-500":"#06b6d4","emerald-500":"#10b981","red-500":"#ef4444","amber-500":"#f59e0b"}
            emit(token, f"background-color:{palette[value]}")
    elif token.startswith("border"):
        if token == "border": emit(token, "border-width:1px")
        elif token.startswith("border-"):
            value=token[7:]
            if value in colors: emit(token, f"border-color:{colors[value]}")
    elif token.startswith("rounded"):
        emit(token, "border-radius:" + ("9999px" if token=="rounded-full" else "0.375rem"))
    elif token == "font-bold": emit(token, "font-weight:700")
    elif token == "font-semibold": emit(token, "font-weight:600")
    elif token == "font-medium": emit(token, "font-weight:500")
    elif token == "uppercase": emit(token, "text-transform:uppercase")
    elif token == "capitalize": emit(token, "text-transform:capitalize")
    elif token == "truncate": emit(token, "overflow:hidden;text-overflow:ellipsis;white-space:nowrap")
    elif token == "opacity-50": emit(token, "opacity:.5")
    elif token == "shadow-lg": emit(token, "box-shadow:0 10px 15px rgba(0,0,0,.35)")
    elif token.startswith("animate-"):
        emit(token, "animation:"+({"animate-pulse":"pulse 2s cubic-bezier(.4,0,.6,1) infinite","animate-spin":"spin 1s linear infinite"}).get(token, "none"))

OUT.parent.mkdir(parents=True, exist_ok=True)
OUT.write_text("\n".join(css), encoding="utf-8")
print(f"Wrote {OUT} with {len(css)} rules")
