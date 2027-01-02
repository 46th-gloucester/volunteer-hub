import tomllib
from pathlib import Path
from subprocess import run


def wheels():
    for package in tomllib.loads(Path("pylock.toml").read_text(encoding="utf-8"))["packages"]:
        for wheel in package["wheels"]:
            yield package["name"], package["version"], wheel["hashes"]["sha256"]


if __name__ == "__main__":
    run(["uv", "export", "--locked", "--no-emit-project", "-o", "pylock.toml", "--quiet"], check=True)
    locked = set(wheels())
    run(["pywrangler", "sync", "--force"], check=True)
    for name, version, digest in set(wheels()) - locked:
        raise SystemExit(f"Unrecognised Worker wheel for {name} {version} ({digest})")
