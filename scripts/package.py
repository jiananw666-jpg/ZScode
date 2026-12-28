"""Build source and portable ZIPs from explicit inputs, then verify each entry."""
import argparse
import hashlib
import json
import re
import stat
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
FILES = [
    ".gitattributes", ".gitignore", ".npmrc", "AGENTS.md", "README.md", "ZScode.cmd",
    "package.json", "package-lock.json", "tsconfig.json", "win-build.cmd", "win-cli.cmd",
]
SOURCE = {
    "assets": {".gz"},
    "src": {".ts"},
    "rules": {".md"},
    "tests": {".mjs"},
    "scripts": {".mjs", ".ps1", ".py"},
    "docs": {".md", ".json", ".png"},
}
PORTABLE = [
    "dist", "vendor/bin", "vendor/node", "vendor/licenses", "vendor/git",
    "node_modules/@types/node", "node_modules/typescript", "node_modules/undici-types",
    "node_modules/typescript-language-server", "node_modules/pdfjs-dist",
    "node_modules/@napi-rs/canvas", "node_modules/@napi-rs/canvas-win32-x64-msvc",
    "node_modules/quickjs-emscripten-core", "node_modules/@jitl/quickjs-ffi-types",
    "node_modules/@jitl/quickjs-wasmfile-release-sync",
]


def regular(path):
    attrs = getattr(path.lstat(), "st_file_attributes", 0)
    if path.is_symlink() or attrs & stat.FILE_ATTRIBUTE_REPARSE_POINT:
        raise ValueError("Unexpected link " + str(path))
    if not path.is_file() or ROOT not in path.resolve().parents:
        raise ValueError("Expected a project file " + str(path))
    return path.relative_to(ROOT).as_posix()


def collect(portable):
    files = [regular(ROOT / name) for name in FILES]
    for name, suffixes in SOURCE.items():
        entries = [regular(p) for p in (ROOT / name).iterdir()
                   if not p.name.startswith(".") and p.suffix in suffixes]
        if not entries:
            raise ValueError("Missing sources in " + name)
        files.extend(entries)
    if portable:
        packages = json.loads((ROOT / "package-lock.json").read_text(encoding="utf-8"))["packages"]
        expected = {p for p, spec in packages.items() if p and not spec.get("optional")}
        if not expected.issubset(PORTABLE):
            raise ValueError("Dependencies missing from packaging list " + str(expected.difference(PORTABLE)))
        for name in PORTABLE:
            directory = ROOT / name
            if not directory.is_dir() or directory.is_symlink() or directory.resolve() != directory:
                raise ValueError("Invalid dependency " + name)
            if name.startswith("node_modules/"):
                spec = json.loads((directory / "package.json").read_text(encoding="utf-8"))
                if spec["version"] != packages[name]["version"] or name != "node_modules/" + spec["name"]:
                    raise ValueError("Dependency mismatch " + name)
            for path in directory.rglob("*"):
                if path.is_dir():
                    if path.resolve() != path:
                        raise ValueError("Unexpected directory link " + str(path))
                    continue
                relative = regular(path)
                if name == "dist" and (path.suffix != ".js" or not (ROOT / "src" / (path.stem + ".ts")).is_file()):
                    raise ValueError("Unknown compiled file " + relative)
                files.append(relative)
        for src in (ROOT / "src").glob("*.ts"):
            if "dist/" + src.stem + ".js" not in files:
                raise ValueError("Build first " + src.name)
        for name in ("vendor/bin/rg.exe", "vendor/node/node.exe", "vendor/git/cmd/git.exe",
                     "node_modules/typescript/bin/tsc", "dist/cli.js",
                     "node_modules/typescript-language-server/lib/cli.mjs",
                     "node_modules/@napi-rs/canvas-win32-x64-msvc/skia.win32-x64-msvc.node",
                     "node_modules/pdfjs-dist/legacy/build/pdf.worker.mjs",
                     "node_modules/@jitl/quickjs-wasmfile-release-sync/dist/emscripten-module.wasm"):
            if name not in files:
                raise ValueError("Missing runtime file " + name)
    if len(set(x.casefold() for x in files)) != len(files):
        raise ValueError("Duplicate release paths")
    for name in files:
        if re.search(r"(?i)(^|/)(\.git|\.env(?:\..*)?|\.test-home|\.zscode|settings\.json|history\.jsonl)(/|$)|\.(dpapi|log|tmp)$", name):
            raise ValueError("Unexpected private file " + name)
    return sorted(files)


def digest(path):
    sha = hashlib.sha256()
    with path.open("rb") as inp:
        for buf in iter(lambda: inp.read(1024 * 1024), b""):
            sha.update(buf)
    return sha.hexdigest()


def build(out, portable):
    version = json.loads((ROOT / "package.json").read_text(encoding="utf-8"))["version"]
    flavor = "Windows-x64" if portable else "Source"
    path = out / ("ZScode-" + version + "-" + flavor + ".zip")
    names = collect(portable)
    with zipfile.ZipFile(path, "x", zipfile.ZIP_DEFLATED, compresslevel=6) as package:
        for name in names:
            # Normalize file metadata so repeated builds from the same inputs have the same bytes.
            entry = zipfile.ZipInfo("ZScode/" + name, date_time=(2020, 1, 1, 0, 0, 0))
            entry.create_system = 3
            entry.external_attr = (0o100755 if name.endswith((".exe", ".cmd", ".sh")) else 0o100644) << 16
            package.writestr(entry, (ROOT / name).read_bytes(), zipfile.ZIP_DEFLATED, compresslevel=6)
    with zipfile.ZipFile(path) as package:
        if package.namelist() != ["ZScode/" + n for n in names]:
            raise ValueError("Invalid file list")
        for name in names:
            if hashlib.sha256(package.read("ZScode/" + name)).hexdigest() != digest(ROOT / name):
                raise ValueError("Bad release entry " + name)
    line = digest(path) + "  " + path.name
    print(len(names), path.stat().st_size, line)
    return line


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--out", type=Path, required=True)
    parser.add_argument("--source-only", action="store_true")
    args = parser.parse_args()
    args.out.mkdir(exist_ok=True, parents=True)
    checksums = [build(args.out, False)]
    if not args.source_only:
        checksums.append(build(args.out, True))
    with (args.out / "SHA256SUMS.txt").open("x", encoding="ascii", newline="\n") as f:
        f.write("\n".join(checksums) + "\n")
