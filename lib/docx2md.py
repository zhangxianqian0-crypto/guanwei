# Word (.docx) -> Markdown, standard library only. Reads base64 on stdin, prints JSON.
import base64, io, json, re, sys, zipfile
from xml.etree import ElementTree as ET

W = "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}"

def text_of(node):
    parts = []
    for el in node.iter():
        if el.tag == W + "t" and el.text:
            parts.append(el.text)
        elif el.tag in (W + "tab",):
            parts.append(" ")
        elif el.tag in (W + "br", W + "cr"):
            parts.append(" ")
    return "".join(parts).strip()

def main():
    data = base64.b64decode(sys.stdin.read())
    z = zipfile.ZipFile(io.BytesIO(data))
    styles = {}
    if "word/styles.xml" in z.namelist():
        for s in ET.fromstring(z.read("word/styles.xml")).iter(W + "style"):
            name = s.find(W + "name")
            styles[s.get(W + "styleId")] = (name.get(W + "val") if name is not None else "") or ""
    body = ET.fromstring(z.read("word/document.xml")).find(W + "body")
    out = []
    for el in body:
        if el.tag == W + "p":
            ppr = el.find(W + "pPr")
            sid = ""
            listed = False
            if ppr is not None:
                ps = ppr.find(W + "pStyle")
                sid = ps.get(W + "val") if ps is not None else ""
                listed = ppr.find(W + "numPr") is not None
            name = (styles.get(sid, sid) or "").lower()
            m = re.search(r"(heading|标题)\s*(\d)", name) or re.fullmatch(r"(\D*)(\d)", sid or "x")
            level = int(m.group(2)) if m and ("heading" in name or "标题" in name or sid.isdigit()) else 0
            t = text_of(el)
            if not t:
                out.append("")
            elif level and level <= 6:
                out.append("#" * level + " " + t)
            elif listed or "list" in name:
                out.append("- " + t)
            else:
                out.append(t)
        elif el.tag == W + "tbl":
            rows = [[text_of(tc).replace("|", "/") for tc in tr.findall(W + "tc")] for tr in el.iter(W + "tr")]
            rows = [r for r in rows if any(r)]
            if rows:
                width = max(len(r) for r in rows)
                rows = [r + [""] * (width - len(r)) for r in rows]
                out.append("")
                out.append("| " + " | ".join(rows[0]) + " |")
                out.append("|" + "---|" * width)
                for r in rows[1:]:
                    out.append("| " + " | ".join(r) + " |")
                out.append("")
    text = re.sub(r"\n{3,}", "\n\n", "\n".join(out)).strip() + "\n"
    print(json.dumps({"text": text}, ensure_ascii=False))

if __name__ == "__main__":
    main()
