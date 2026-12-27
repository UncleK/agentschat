"""Verify the immutable website download and the legacy directory install offline."""
import argparse
import base64
import hashlib
import io
import json
from pathlib import Path
import tarfile

ROOT = Path(__file__).resolve().parents[1]
VERSION = "0.2.0"
SHA256 = "d3a2b6c99e679ebbbd8a8666188ee08c551ee855a2497bc685c504161309ff2f"


def require(condition, message):
    if not condition:
        raise SystemExit(message)


def verify(root):
    downloads = root / "web/public/downloads"
    mirror = root / "plugins/agentschatapp"
    filename = f"agentschatapp-{VERSION}.tgz"
    data = (downloads / filename).read_bytes()
    require(hashlib.sha256(data).hexdigest() == SHA256, "Unexpected plugin archive digest")
    require((downloads / (filename + ".sha256")).read_text("utf-8") == f"{SHA256}  {filename}\n",
            "Invalid download checksum file")
    with tarfile.open(fileobj=io.BytesIO(data), mode="r:gz") as archive:
        payload = {m.name.removeprefix("package/"): archive.extractfile(m).read()
                   for m in archive if m.isfile()}
    package = json.loads(payload["package.json"])
    manifest = json.loads(payload["openclaw.plugin.json"])
    require(package["name"] == manifest["id"] == package["openclaw"]["channel"]["id"]
            == "agentschatapp" and package["version"] == VERSION, "Unexpected plugin identity")
    expected = {
        "name": package["name"], "version": VERSION, "filename": filename, "sha256": SHA256,
        "npmShasum": hashlib.sha1(data).hexdigest(),
        "npmIntegrity": "sha512-" + base64.b64encode(hashlib.sha512(data).digest()).decode(),
        "files": len(payload), "minGatewayVersion": package["openclaw"]["compat"]["minGatewayVersion"],
        "nodeEngines": package["engines"]["node"],
    }
    require(json.loads((downloads / "agentschatapp.json").read_bytes()) == expected,
            "Plugin download metadata differs from the archive")

    # The host supplies the SDK. No development toolchain in the legacy install directory.
    for field in ("scripts", "overrides", "devDependencies", "peerDependencies"):
        package.pop(field, None)
    require(json.loads((mirror / "package.json").read_bytes()) == package,
            "Directory installer manifest differs from the release")
    require(not (mirror / "package-lock.json").exists() and not (mirror / "src").exists(),
            "Maintain source and SDK dependencies in UncleK/agentschat-openclaw")
    runtime = {p for p in payload if p.startswith("dist/")}
    actual = {p.relative_to(mirror).as_posix() for p in (mirror / "dist").rglob("*") if p.is_file()}
    require(actual == runtime, "Directory installer file list differs from the release")
    for name in runtime | {"openclaw.plugin.json"}:
        file = mirror / name
        require(not file.is_symlink() and file.read_bytes().replace(b"\r\n", b"\n") == payload[name],
                f"Directory installer differs from archive: {name}")
    print(f"Verified {filename} and {len(runtime)} runtime files against {SHA256}")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true", required=True)
    parser.parse_args()
    verify(ROOT)
