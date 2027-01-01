"""Transfer a regular file between Pi's private staging area and a task directory."""
import hashlib
import fnmatch
import json
import os
import re
import secrets
import shutil
import stat
import sys

DIR = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW
READ = os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK

def copy_checked(directory, name, limit, dest=None):
    try:
        file = os.open(name, READ, dir_fd=directory)
    except FileNotFoundError:
        return "missing"
    with os.fdopen(file, "rb") as source:
        info = os.fstat(file)
        if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1:
            raise ValueError("需要普通任务文件")
        if info.st_size > limit:
            raise ValueError("文件过大")
        digest = hashlib.sha256()
        size = 0
        while chunk := source.read(65536):
            size += len(chunk)
            if size > limit:
                raise ValueError("文件过大")
            digest.update(chunk)
            if dest:
                dest.write(chunk)
        return digest.hexdigest()

def transfer(action, root, relative, stage, byte_limit, expected=None):
    limit = int(byte_limit)
    parts = relative.split("/")
    if any(p in ("", ".", "..") for p in parts):
        raise ValueError("需要任务内的相对路径")
    directory = os.open(root, DIR)
    try:
        for part in parts[:-1]:
            if action == "commit":
                try:
                    os.mkdir(part, 0o700, dir_fd=directory)
                except FileExistsError:
                    pass
            try:
                child = os.open(part, DIR, dir_fd=directory)
            except FileNotFoundError:
                if action in ("snapshot", "digest"):
                    return "missing"
                raise
            os.close(directory)
            directory = child
        name = parts[-1]
        if action == "digest":
            return copy_checked(directory, name, limit)
        if action == "snapshot":
            with open(stage, "wb") as dest:
                result = copy_checked(directory, name, limit, dest)
            if result == "missing":
                os.unlink(stage)
            return result
        if expected != copy_checked(directory, name, limit):
            raise ValueError("文件已被其他操作修改，请重新读取")
        tmp = ".pi-" + secrets.token_hex(12)
        out = os.open(tmp, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600, dir_fd=directory)
        try:
            with os.fdopen(out, "wb") as dest, open(stage, "rb") as src:
                if expected != "missing":
                    mode = os.stat(name, dir_fd=directory, follow_symlinks=False).st_mode
                    os.fchmod(dest.fileno(), mode & 0o777)
                shutil.copyfileobj(src, dest)
            os.replace(tmp, name, src_dir_fd=directory, dst_dir_fd=directory)
        finally:
            try:
                os.unlink(tmp, dir_fd=directory)
            except FileNotFoundError:
                pass
    finally:
        os.close(directory)

def search(action, root, args):
    # Resolve directories by descriptor, skip symlinks and never descend into
    # shared packages, credentials, caches or another agent's workspace.
    parts = [p for p in args.get("path", ".").split("/") if p != "."]
    if any(p in ("", "..") for p in parts):
        raise ValueError("Use a work-relative path.")
    pattern = args["pattern"]
    if action == "grep":
        regex = re.compile(re.escape(pattern) if args.get("literal") else pattern,
                           re.I if args.get("ignoreCase") else 0)
    hits, limit, scanned = [], args.get("limit", 40), 0

    def walk(fd, prefix, target):
        nonlocal scanned
        names = [target[0]] if target else sorted(os.listdir(fd))
        for name in names:
            if len(hits) >= limit or scanned >= 5000:
                return
            if not target and (name.startswith(".") or name in ("node_modules", "__pycache__")):
                continue
            scanned += 1
            relative = prefix + name
            info = os.stat(name, dir_fd=fd, follow_symlinks=False)
            if stat.S_ISDIR(info.st_mode) and relative.count("/") < 32:
                child = os.open(name, DIR, dir_fd=fd)
                try:
                    walk(child, relative + "/", target[1:])
                finally:
                    os.close(child)
            elif stat.S_ISREG(info.st_mode) and info.st_nlink == 1 and len(target) <= 1:
                if action == "find":
                    if fnmatch.fnmatchcase(name, pattern) or fnmatch.fnmatchcase(relative, pattern):
                        hits.append(relative[:512])
                    continue
                if info.st_size > 50 * 1024 * 1024:
                    continue
                with os.fdopen(os.open(name, READ, dir_fd=fd), "rb") as source:
                    opened = os.fstat(source.fileno())
                    if (not stat.S_ISREG(opened.st_mode) or opened.st_nlink != 1 or
                            b"\0" in source.read(4096)):
                        continue
                    source.seek(0)
                    for line, raw in enumerate(source, 1):
                        text = raw.decode("utf-8", "replace").rstrip("\r\n")
                        match = regex.search(text)
                        if not match:
                            continue
                        start = max(0, match.start() - 130)
                        excerpt = ("…" if start else "") + text[start:start+480]
                        if start + 480 < len(text):
                            excerpt += "…"
                        hits.append(f"{relative[:300]}:{line}: {excerpt}")
                        if len(hits) >= limit:
                            break
    directory = os.open(root, DIR)
    try:
        walk(directory, "", parts)
    finally:
        os.close(directory)
    if len(hits) >= limit or scanned >= 5000:
        hits.append("[Limit reached. Narrow the search.]")
    return "\n".join(hits) or "No matches."

try:
    if sys.argv[1] in ("find", "grep"):
        print(search(sys.argv[1], sys.argv[2], json.loads(sys.argv[3])))
    else:
        print(transfer(*sys.argv[1:]) or "ok")
except (ValueError, OSError, re.error) as error:
    sys.exit(str(error))
