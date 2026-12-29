"""Inspect local release artifacts; no execution, downloads, or credentials."""
import hashlib
import io
import json
import re
import sys
import zipfile
import xml.etree.ElementTree as ET
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
VERSION = json.loads((ROOT / "package.json").read_text())["version"]
SENTINELS = [b"only-ide-mock-key", b"idea-synthetic-key", b"persistence-fixture", b"workspace-override", b"-----BEGIN PRIVATE KEY-----"]
def check(z):
    assert not z.testzip(), "ZIP CRC failure"
    names = z.namelist()
    assert len(names) == len(set(names)), "duplicate archive paths"
    for name in names:
        assert not name.startswith("/") and "\\" not in name and ".." not in name.split("/"), name
        assert not re.search(r"(^|/)(\.env(?:\.|$)|\.git(?:/|$)|node_modules/|__tests__/|\.idea/)", name), name
    return names

def assert_clean(data):
    for secret in SENTINELS:
        assert secret not in data, "Release artifact includes a test/private credential marker"

def vscode(path):
    with zipfile.ZipFile(path) as z:
        names = check(z)
        allowed = {"[Content_Types].xml","extension.vsixmanifest","extension/package.json","extension/readme.md","extension/media/devferry.svg","extension/dist/extension.js","extension/dist/ThirdPartyNotices.txt","extension/dist/ui/index.html"}
        assert allowed.issubset(names), sorted(allowed-set(names))
        assert json.loads(z.read("extension/package.json"))["version"] == VERSION
        manifest = ET.fromstring(z.read("extension.vsixmanifest"))
        assert next(e for e in manifest.iter() if e.tag.split("}")[-1] == "Identity").get("Version") == VERSION
        for name in names:
            assert name in allowed or re.fullmatch(r"extension/dist/ui/assets/[\w.-]+\.(js|css)",name), name
            assert_clean(z.read(name))
        assert len([n for n in names if n.endswith(".js")]) >= 2
    print("PASS: VSIX whitelist, CRC, notices and fixture credential scan")

def jetbrains(path, target):
    with zipfile.ZipFile(path) as outer:
        names = check(outer)
        jars = [n for n in names if n.endswith(".jar")]
        assert len(jars)==1, jars
        assert all(n.endswith("/") or n in jars or n.endswith("/README.md") for n in names), names
        with zipfile.ZipFile(io.BytesIO(outer.read(jars[0]))) as jar:
            entries=check(jar)
            required={"META-INF/plugin.xml","META-INF/ThirdPartyNotices.txt","chat-core/stdio.cjs","chat-ui/index.html","chat-runtime/LICENSE","chat-runtime/runtime.properties"}
            assert required.issubset(entries), sorted(required-set(entries))
            assert ET.fromstring(jar.read("META-INF/plugin.xml")).findtext("version") == VERSION
            props=dict(line.split("=",1) for line in jar.read("chat-runtime/runtime.properties").decode().splitlines() if line)
            binary="node.exe" if target=="win-x64" else "node"
            assert props["target"]==target and props["version"]=="22.23.1" and props["filename"]==binary
            assert re.fullmatch(r"[a-f0-9]{64}",props["archiveSha256"])
            node=jar.read("chat-runtime/"+binary)
            assert hashlib.sha256(node).hexdigest()==props["sha256"], "bundled Node hash mismatch"
            assert b"Node.js is licensed" in jar.read("chat-runtime/LICENSE")
            assert "chat-runtime/"+("node" if binary=="node.exe" else "node.exe") not in entries
            assert all(not n.endswith((".kt",".ts",".tsx",".map",".class")) or n.startswith("io/github/smartdengc/devferry/") for n in entries)
            for name in entries:
                if name.endswith((".js",".cjs",".html",".class",".properties",".xml")):assert_clean(jar.read(name))
    print("PASS: JetBrains ZIP/JAR CRC, architecture, embedded Node SHA-256, exact license, credential scan")

if __name__=="__main__":
    target=sys.argv[1] if len(sys.argv)>1 else "darwin-arm64"
    vscode(ROOT/f"extensions/vscode/devferry-{VERSION}.vsix")
    jetbrains(ROOT/"extensions/jetbrains/build/distributions"/f"devferry-jetbrains-{VERSION}-{target}.zip",target)
