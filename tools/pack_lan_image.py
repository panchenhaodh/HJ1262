"""Build the single-port LAN Docker archive. Add --gzip for a second .tar.gz copy."""

import argparse
import gzip
import io
import json
import shutil
import tarfile
import tempfile
from datetime import datetime, timezone
from pathlib import Path

from pack_nas_image import (
    BASE, ROOT, VERSION, SECRET, base_layer, digest, encode, load_base,
    require, stream_digest, verify, write_bytes,
)


REPOSITORY = "hj1262-lan"
IMAGE_VERSION = f"{VERSION}-single"
TAG = f"{REPOSITORY}:{IMAGE_VERSION}"
DEST = ROOT / "dist" / f"{REPOSITORY}-{IMAGE_VERSION}-amd64.tar"
BASE_CONFIG = "sha256:98f9bb5782a822b7a796239bc6f7d3d649566e92eaa07bdd0ba0abbd7539b634"
ENV = ["LAB_DOCKER=1", "LAB_PORT=18080", "LAB_LAN_IP=192.168.42.23",
       "LAB_LAN_TEST=1", "LAB_LAN_SINGLE=1", "TZ=Asia/Shanghai"]
COMMAND = ["node", "server.mjs"]
DIRECTORIES = ("app", "app/lib", "app/public", "app/data")
PORTS = {"18080/tcp": {}}
FILES = (
    "server.mjs", "package.json",
    "lib/calculation.mjs", "lib/examples.mjs", "lib/experiment.mjs", "lib/sequence.mjs",
    "lib/lan-access.mjs", "lib/roster.mjs",
    "public/air.svg", "public/app.css", "public/app.js", "public/import.mjs",
    "public/index.html", "public/panel.css", "public/panel.html", "public/panel.js",
    "public/sequence.css", "public/sequence.js",
    "public/roster.css", "public/roster.js",
    "public/record-print.js", "public/record-desk.js", "public/result-layout.js", "public/archive-desk.js",
    "public/JL071.svg", "public/JL072.svg", "public/JL074.svg",
)


def application(epoch):
    # The LAN image has no TLS files, NAS authentication helpers or private directory.
    # Never copy a populated host directory, including data, into the archive.
    layer = io.BytesIO()
    with tarfile.open(fileobj=layer, mode="w", format=tarfile.USTAR_FORMAT) as archive:
        for name in DIRECTORIES:
            info = tarfile.TarInfo(name)
            info.type, info.mtime, info.mode = tarfile.DIRTYPE, epoch, 0o755
            if name == "app/data":
                info.uid = info.gid = 1000
                info.mode = 0o700
            archive.addfile(info)
        for name in FILES:
            path = ROOT / name
            require(path.is_file() and not path.is_symlink() and path.resolve(strict=True) == path
                    and path.stat().st_nlink == 1, f"Unexpected path: {name}")
            payload = path.read_bytes()
            payload.decode("utf-8", errors="strict")
            require(payload and b"\x00" not in payload and not SECRET.search(payload),
                    f"Unexpected binary or credentials in {name}")
            if name == "server.mjs":
                require(b"LAB_LAN_TEST" in payload and b"LAB_LAN_SINGLE" in payload,
                        "Server is missing single-port LAN test controls")
            if name == "package.json":
                require(json.loads(payload)["version"] == VERSION, "Package version mismatch")
            write_bytes(archive, "app/" + name, payload, epoch)
    return layer.getvalue()


def pack(output):
    require(digest((BASE / "config.json").read_bytes()) == BASE_CONFIG, "Unexpected Node base config")
    descriptors, image = load_base()
    now = datetime.now(timezone.utc).replace(microsecond=0)
    epoch = int(now.timestamp())
    image["created"] = now.isoformat().replace("+00:00", "Z")
    cfg = image["config"]
    cfg["Env"] = [s for s in cfg["Env"] if not s.startswith(("LAB_", "TZ="))] + ENV
    cfg.update(User="node", WorkingDir="/app", Cmd=COMMAND,
               Volumes={"/app/data": {}}, ExposedPorts=PORTS)
    layer = application(epoch)
    diff_ids = image["rootfs"]["diff_ids"]
    diff_ids.append(digest(layer))
    image["history"].append({"created": image["created"], "created_by": f"COPY {TAG} /app"})
    history = [h for h in image["history"] if not h.get("empty_layer")]
    config = encode(image)
    config_name = digest(config)[7:] + ".json"
    expected = {}
    with tarfile.open(fileobj=output, mode="w", format=tarfile.USTAR_FORMAT) as archive:
        def put(name, data):
            write_bytes(archive, name, data, epoch)
            expected[name] = digest(data)

        # Keep the legacy Docker archive metadata alongside manifest.json for DSM.
        paths, parent = [], None
        for i, diff_id in enumerate(diff_ids):
            chain = diff_id if parent is None else digest(f"sha256:{parent} {diff_id}".encode())
            layer_id = chain[7:]
            path = layer_id + "/layer.tar"
            paths.append(path)
            legacy = {"id": layer_id, "created": history[i]["created"], "os": "linux", "architecture": "amd64"}
            if parent is not None:
                legacy["parent"] = parent
            if i == len(descriptors):
                legacy["config"] = cfg
                put(path, layer)
            else:
                base_layer(archive, path, i, descriptors[i], diff_id, epoch)
                expected[path] = diff_id
            put(layer_id + "/VERSION", b"1.0")
            put(layer_id + "/json", encode(legacy))
            parent = layer_id
        put(config_name, config)
        put("repositories", encode({REPOSITORY: {IMAGE_VERSION: parent}}))
        put("manifest.json", encode([{"Config": config_name, "RepoTags": [TAG], "Layers": paths}]))
    return expected


def verify_lan(path):
    with tarfile.open(path, "r:") as archive:
        manifest, = json.load(archive.extractfile("manifest.json"))
        require(manifest["RepoTags"] == [TAG], "Incorrect image tag")
        top = manifest["Layers"][-1].split("/")[0]
        require(json.load(archive.extractfile("repositories")) == {REPOSITORY: {IMAGE_VERSION: top}},
                "Incorrect legacy Docker image tag")
        cfg = json.load(archive.extractfile(manifest["Config"]))["config"]
        require(cfg["Volumes"] == {"/app/data": {}} and cfg["User"] == "node", "Incorrect data volume")
        require(cfg["ExposedPorts"] == PORTS and cfg["Cmd"] == COMMAND, "Incorrect LAN setup")
        require([v for v in cfg["Env"] if v.startswith(("LAB_", "TZ="))] == ENV, "Incorrect LAN environment")
        with tarfile.open(fileobj=archive.extractfile(manifest["Layers"][-1]), mode="r:") as app:
            data = app.getmember("app/data")
            require(data.isdir() and (data.uid, data.gid, data.mode) == (1000, 1000, 0o700),
                    "Incorrect data directory permissions")
            allowed = set(DIRECTORIES) | {"app/" + name for name in FILES}
            require(set(app.getnames()) == allowed and len(app.getmembers()) == len(allowed),
                    "Unexpected application files")
            for name in FILES:
                require(app.extractfile("app/" + name).read() == (ROOT / name).read_bytes(),
                        f"Application changed during build: {name}")


def compress_archive(checksum):
    destination = DEST.with_suffix(".tar.gz")
    temp = tempfile.NamedTemporaryFile(dir=DEST.parent, suffix=".tar.gz.part", delete=False)
    path = Path(temp.name)
    try:
        with temp, DEST.open("rb") as source:
            with gzip.GzipFile(filename="", mode="wb", fileobj=temp, compresslevel=6, mtime=0) as target:
                shutil.copyfileobj(source, target, length=1024 * 1024)
        with gzip.open(path, "rb") as source:
            require(stream_digest(source) == checksum, "Decompressed Docker archive does not match")
        with path.open("rb") as source:
            compressed_checksum = stream_digest(source)
        path.replace(destination)
        print(f"{destination}  {destination.stat().st_size} bytes  {compressed_checksum}")
    finally:
        path.unlink(missing_ok=True)


def main():
    global IMAGE_VERSION, TAG, DEST, FILES, DIRECTORIES, COMMAND
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--gzip", action="store_true", help="Also create and verify the full .tar.gz archive")
    parser.add_argument("--handoff", type=Path, help="Use only the digest of a verified LAN snapshot for a same-address handoff")
    args = parser.parse_args()
    if args.handoff:
        # No experiment or identity data is copied into the layers.
        snapshot_hash = digest(args.handoff.read_bytes())[7:]
        IMAGE_VERSION = f"{VERSION}-transfer"
        TAG = f"{REPOSITORY}:{IMAGE_VERSION}"
        DEST = ROOT / "dist" / f"{REPOSITORY}-{IMAGE_VERSION}-amd64.tar"
        DIRECTORIES += ("app/tools",)
        FILES += ("tools/lan-transfer.mjs", "tools/start-upgrade.mjs")
        COMMAND = ["node", "tools/start-upgrade.mjs"]
        ENV[0] = "LAB_DOCKER=0"
        ENV.append("LAB_TRANSFER_SHA256=" + snapshot_hash)
    DEST.parent.mkdir(parents=True, exist_ok=True)
    temp = tempfile.NamedTemporaryFile(dir=DEST.parent, suffix=".tar.part", delete=False)
    path = Path(temp.name)
    try:
        with temp:
            expected = pack(temp)
        verify(path, expected)
        verify_lan(path)
        with path.open("rb") as stream:
            checksum = stream_digest(stream)
        path.replace(DEST)
        print(f"{DEST}  {DEST.stat().st_size} bytes  {checksum}")
        if args.gzip:
            compress_archive(checksum)
    finally:
        path.unlink(missing_ok=True)


if __name__ == "__main__":
    main()
