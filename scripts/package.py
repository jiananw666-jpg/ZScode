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
    ".gitattributes", ".gitignore", ".npmrc", "README.md", "ZScode.cmd",
    "package.json", "package-lock.json", "tsconfig.json", "win-build.cmd", "win-cli.cmd",
]
SOURCE = {
    "src": {".ts"},
    "rules": {".md"},
    "tests": {".mjs"},
    "scripts": {".mjs", ".ps1", ".py"},
    "docs": {".md", ".json", ".png"},
}
PORTABLE = ["vendor/bin", "vendor/node", "vendor/licenses", "vendor/git",
            "node_modules/@types/node", "node_modules/typescript", "node_modules/undici-types", "dist"]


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
        for name in PORTABLE:
            directory = ROOT / name
            if not directory.is_dir() or directory.is_symlink() or directory.resolve() != directory:
                raise ValueError("Invalid dependency " + name)
            for path in directory.rglob("*"):
                if path.is_dir():
                    if path.resolve() != path:
                        raise ValueError("Unexpected directory link " + str(path))
                    continue
                files.append(regular(path))
        for name in ("vendor/bin/rg.exe", "vendor/node/node.exe", "vendor/git/cmd/git.exe",
                     "node_modules/typescript/bin/tsc", "dist/cli.js"):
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
            package.write(ROOT / name, "ZScode/" + name)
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
