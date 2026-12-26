"""Regenerate release attribution using Python 3.11+ and the locked Cargo graph."""
import hashlib
import json
from pathlib import Path
import re
import subprocess
import tomllib

ROOT = Path(__file__).resolve().parents[1]
CWD = ROOT / "app/src-tauri"
TARGETS = ["aarch64-linux-android", "aarch64-apple-darwin", "x86_64-pc-windows-msvc"]
# Fallback when a workspace's license is absent from the crates.io package.
# Keys come from .cargo_vcs_info.json in the exact locked package.
EXTRA = {
    "64d77b7a5f119d7b55b4e2c169a4668067ff59e6": "jni",
    "34d25f741765a0bdb894f8271852e633299352d8": "MPL-2.0",
    "49bbbba16c58ff63cb8a0ad0eca5a9fb7ecaec25": "ndk",
    "10f2ba388fca20f7349996ebae26ccda7a6fda5c": "ndk",
    "0a81fd6928ea3b33c8cd484aa4575d50ffb98012": "alloc",
    "edc2caf886175ccaebe86078c9cfe1ae2a187328": "webview",
    "dffa41a8a46d3f5565eefbff2de57d38d399f158": "webview",
    "d7d2fa23ceaa5e6096c923b081040e5d81b3b9df": "objc",
    "8d214f5477365ffcbcbb7de058c86ed9a518efb7": "objc",
    "7b1abfd750a2cacaea71d6a56ecfb83cb7de560b": "objc",
    "b4167b582b2f75f9a1be75495c41b765344fd03c": "objc",
    "8852b424193ca41602281b3d7540d7c8ed51e49a": "objc",
    "84e2028314b03e481a7f6890973a992b0c733301": "mac-notification",
}

def cargo(*args):
    return subprocess.check_output(["cargo", *args, "--locked"], cwd=CWD, encoding="utf-8")

def index(package):
    return package["name"], package["version"]

def texts(pkg):
    folder = Path(pkg["manifest_path"]).parent
    sources = [f for f in sorted(folder.iterdir()) if f.is_file() and
               re.match(r"^(COPYING|LICEN[CS]E|UNLICENSE|COPYRIGHT|NOTICE)", f.name, re.I)]
    if not sources:
        revision = json.loads((folder / ".cargo_vcs_info.json").read_text())["git"]["sha1"]
        if revision not in EXTRA:
            raise ValueError(f"Review missing license for {index(pkg)} at {revision}")
        sources.append(ROOT / "licenses/rust" / (EXTRA[revision] + ".txt"))
    for path in sources:
        yield "\n".join(s.rstrip() for s in path.read_text(encoding="utf-8").strip().splitlines())

def main():
    lock = (CWD / "Cargo.lock").read_text(encoding="utf-8")
    checksums = {index(p):p.get("checksum") for p in tomllib.loads(lock)["package"]}
    packages, platforms = {}, {}
    for target in TARGETS:
        meta = json.loads(cargo("metadata", "--format-version", "1", "--filter-platform", target))
        packages.update({index(p):p for p in meta["packages"]})
        tree = cargo("tree", "--edges", "normal", "--target", target, "--prefix", "none", "-f", "{p}")
        for line in tree.splitlines()[1:]:
            name, version = line.split()[:2]
            platforms.setdefault((name, version.removeprefix("v")),set()).add(target)
    blocks, rows = {}, []
    for key, targets in sorted(platforms.items()):
        p = packages[key]
        if not p["license"] or not checksums[key]:
            raise ValueError(f"Missing license or checksum for {key}")
        refs = [blocks.setdefault(body,len(blocks)+1) for body in texts(p)]
        name,version = key
        rows.append(dict(name=name,version=version,license=p["license"],targets=sorted(targets),
                         source=f"https://crates.io/api/v1/crates/{name}/{version}/download",
                         sha256=checksums[key],texts=refs))
    out = CWD / "licenses"
    out.mkdir(exist_ok=True)
    data = dict(scope="Cargo normal dependency graph including macros, not a binary scan",
                lockSha256=hashlib.sha256(lock.encode()).hexdigest(),packages=rows)
    intro = "Rust dependencies by version. Source for each component, including MPL files, is available at the listed URL.\n"
    listing = "\n".join(f"{r['name']} {r['version']} | {r['license']} | {r['texts']} | {r['source']}" for r in rows)
    sections = "".join(f"\n\n[{num}]\n{body}" for body,num in blocks.items())
    (out/"RUST-NOTICES.txt").write_text(intro+listing+sections+"\n",encoding="utf-8",newline="\n")
    data["noticesSha256"] = hashlib.sha256((out/"RUST-NOTICES.txt").read_bytes()).hexdigest()
    (out/"cargo-inventory.json").write_text(json.dumps(data,indent=2)+"\n",encoding="utf-8",newline="\n")
    print(len(rows), "Cargo packages,", len(blocks), "distinct texts")

if __name__ == "__main__":
    main()
