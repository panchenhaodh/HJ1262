"""Build an offline trial image with --config tmp/<file>.json (hashes and expiry only)."""

import argparse
import gzip
import io
import json
import re
import tarfile
import tempfile
from pathlib import Path

from pack_nas_image import (
    BASE, FILES as NAS_FILES, ROOT, SECRET, VERSION, digest, encode, pack,
    require, stream_digest, verify, write_bytes,
)


REPOSITORY = "hj1262-trial"
DEST = ROOT / "dist" / f"{REPOSITORY}-{VERSION}-amd64.tar.gz"
BASE_CONFIG = "sha256:98f9bb5782a822b7a796239bc6f7d3d649566e92eaa07bdd0ba0abbd7539b634"
CLOUDFLARED = "sha256:758796d8fdea3c095a6899865e50a7a80b99d12d63a6e0e881ac14dcb1da51c2"
FILES = tuple(name for name in NAS_FILES if name != "init-nas.mjs") + ("public-trial.mjs",)
DIRECTORIES = ("app", "app/lib", "app/public")
SYSTEM_ENV = {"PATH", "NODE_VERSION", "YARN_VERSION"}
COMMAND = ["node", "public-trial.mjs"]


def regular_file(path):
    require(path.is_file() and not path.is_symlink() and path.resolve(strict=True) == path
            and path.stat().st_nlink == 1, f"Expected a regular, unlinked file: {path.name}")
    return path


def trial_config(path):
    path = ROOT / path
    require(path.is_relative_to(ROOT / "tmp") and path.suffix == ".json",
            "Use a JSON configuration file under tmp/")

    def unique_keys(pairs):
        require(len(pairs) == len(dict(pairs)), "Duplicate JSON key")
        return dict(pairs)

    raw = regular_file(path).read_bytes()
    try:
        cfg = json.loads(raw.decode("utf-8-sig"), object_pairs_hook=unique_keys)
    except ValueError:
        raise ValueError("Invalid trial configuration JSON or duplicate key") from None
    require(isinstance(cfg, dict) and set(cfg) == {"codeHashes", "expiresAt"},
            "Expected exactly codeHashes and expiresAt")
    hashes, expiry = cfg["codeHashes"], cfg["expiresAt"]
    require(isinstance(hashes, list) and len(hashes) == 7 and
            all(isinstance(h, str) and re.fullmatch("[0-9a-f]{64}", h) for h in hashes)
            and len(set(hashes)) == 7, "Expected seven distinct lowercase SHA256 hashes")
    require(type(expiry) is int and 10**12 <= expiry <= 8640000000000000,
            "Expected expiresAt as a Unix timestamp in milliseconds")
    # Never copy the source JSON verbatim or use it as image metadata.
    return encode({"codeHashes": hashes, "expiresAt": expiry})


def application(epoch, config):
    layer = io.BytesIO()
    with tarfile.open(fileobj=layer, mode="w", format=tarfile.USTAR_FORMAT) as archive:
        for name in DIRECTORIES:
            info = tarfile.TarInfo(name)
            info.type, info.mtime, info.mode = tarfile.DIRTYPE, epoch, 0o755
            archive.addfile(info)
        for name in FILES:
            data = regular_file(ROOT / name).read_bytes()
            data.decode("utf-8", errors="strict")
            require(data and b"\x00" not in data and not SECRET.search(data),
                    f"Unexpected binary or credential material in {name}")
            if name == "package.json":
                require(json.loads(data)["version"] == VERSION, "Package version mismatch")
            write_bytes(archive, "app/" + name, data, epoch)

        binary = regular_file(ROOT / "tmp" / "cloudflared-linux-amd64").read_bytes()
        require(digest(binary) == CLOUDFLARED, "cloudflared SHA256 mismatch")
        for name, data, mode, owner in (
            ("app/cloudflared", binary, 0o555, 0),
            ("app/trial-config.json", config, 0o400, 1000),
        ):
            info = tarfile.TarInfo(name)
            info.size, info.mtime, info.mode = len(data), epoch, mode
            info.uid = info.gid = owner
            archive.addfile(info, io.BytesIO(data))
    return layer.getvalue()


def configure(cfg):
    system = [v for v in cfg["Env"] if v.partition("=")[0] in SYSTEM_ENV]
    cfg.update(User="node", WorkingDir="/app", Cmd=COMMAND, Env=system + ["TZ=Asia/Shanghai"])
    cfg.pop("ExposedPorts", None)
    cfg.pop("Volumes", None)


def verify_trial(path, config):
    with tarfile.open(path, "r:") as archive:
        manifest, = json.load(archive.extractfile("manifest.json"))
        require(manifest["RepoTags"] == [f"{REPOSITORY}:{VERSION}"], "Unexpected image tag")
        top = manifest["Layers"][-1].split("/")[0]
        require(json.load(archive.extractfile("repositories")) == {REPOSITORY: {VERSION: top}},
                "Unexpected legacy image tag")
        cfg = json.load(archive.extractfile(manifest["Config"]))["config"]
        require(cfg == json.load(archive.extractfile(top + "/json"))["config"], "Legacy config mismatch")
        require(cfg["User"] == "node" and cfg["WorkingDir"] == "/app" and cfg["Cmd"] == COMMAND
                and "ExposedPorts" not in cfg and "Volumes" not in cfg, "Incorrect trial runtime")
        require([v for v in cfg["Env"] if v.partition("=")[0] not in SYSTEM_ENV] == ["TZ=Asia/Shanghai"],
                "Unexpected trial environment")
        with tarfile.open(fileobj=archive.extractfile(manifest["Layers"][-1]), mode="r:") as layer:
            allowed = set(DIRECTORIES) | {"app/" + name for name in FILES}
            allowed.update({"app/cloudflared", "app/trial-config.json"})
            require(set(layer.getnames()) == allowed and len(layer.getmembers()) == len(allowed),
                    "Unexpected application layer entries")
            for member in layer:
                require(member.isdir() if member.name in DIRECTORIES else member.isfile(),
                        "Unexpected application entry type")
            tool = layer.getmember("app/cloudflared")
            require(tool.mode == 0o555 and stream_digest(layer.extractfile(tool)) == CLOUDFLARED,
                    "Incorrect cloudflared executable")
            settings = layer.getmember("app/trial-config.json")
            require((settings.uid, settings.mode) == (1000, 0o400)
                    and layer.extractfile(settings).read() == config, "Incorrect trial configuration")


def build(config_path):
    config = trial_config(config_path)
    require(digest((BASE / "config.json").read_bytes()) == BASE_CONFIG, "Unexpected Node base config")
    DEST.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=DEST.parent) as temp:
        raw = Path(temp) / "image.tar"
        compressed = Path(temp) / "image.tar.gz"
        with raw.open("wb") as out:
            expected = pack(out, repository=REPOSITORY, configure=configure,
                            layer_builder=lambda epoch: application(epoch, config))
        verify(raw, expected)
        verify_trial(raw, config)
        with raw.open("rb") as source, compressed.open("wb") as out:
            with gzip.GzipFile(filename="", mode="wb", fileobj=out, mtime=0, compresslevel=6) as target:
                checksum = stream_digest(source, target)
        with gzip.open(compressed, "rb") as source:
            require(stream_digest(source) == checksum, "Decompressed archive does not match")
        with compressed.open("rb") as source:
            result = stream_digest(source)
        compressed.replace(DEST)
    print(f"{DEST}  {DEST.stat().st_size} bytes  {result}")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--config", type=Path, required=True, help="tmp/<file>.json")
    options = parser.parse_args()
    try:
        build(options.config)
    except (OSError, ValueError, tarfile.TarError) as error:
        parser.error(str(error))
