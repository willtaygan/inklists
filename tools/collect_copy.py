"""Brings last night's InkLists copy from the server to a folder on a Windows computer. Optional; run it daily with
Task Scheduler. USER is the COPY_USER given to go-live.sh, with an SSH key that needs no password.

    python tools/collect_copy.py USER@lists.example.com "D:\\InkLists copies" --key C:\\path\\to\\key

The copy is fetched to a local temp folder, checked there, and only then added to the folder as
inklists-YYYY-MM-DD-HHMM.sqlite (when the server made it, UTC). Nothing already in that folder is overwritten;
the newest 30 are kept. It tries for ten minutes, because a laptop that just woke has no network yet, and then shows
a message box, because a copy that quietly stopped is worse than none.
"""
import argparse, ctypes, datetime as dt, hashlib, json, re, shutil, sqlite3, subprocess, sys, tempfile, time
from pathlib import Path

FOLDER = '/var/lib/inklists/offsite'
KEEP = 30


def fetch(work: Path, server: str, key: Path | None) -> None:
    subprocess.run(['scp', '-q', *(['-i', str(key)] if key else []), '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=20',
                    f'{server}:{FOLDER}/inklists-offsite.*', str(work)], check=True, timeout=120, capture_output=True, text=True,
                   creationflags=subprocess.CREATE_NO_WINDOW)


def check(work: Path, now: dt.datetime) -> tuple[Path, dt.datetime]:
    copy, info = work / 'inklists-offsite.sqlite', json.loads((work / 'inklists-offsite.json').read_text())
    if hashlib.sha256(copy.read_bytes()).hexdigest() != info['sha256']:
        raise RuntimeError('the copy does not match its description')
    made = dt.datetime.fromisoformat(info['created_at'].replace('Z', '+00:00'))
    if now - made > dt.timedelta(hours=36):
        raise RuntimeError(f'the server has not made a new copy since {made:%B %d}')
    db = sqlite3.connect(f'{copy.as_uri()}?mode=ro&immutable=1', uri=True)
    try:
        if db.execute('PRAGMA integrity_check').fetchone() != ('ok',):
            raise RuntimeError('the copy is damaged')
        if db.execute('SELECT count(*) FROM items').fetchone()[0] != info['counts']['items']:
            raise RuntimeError('the copy is missing items')
    finally:
        db.close()
    return copy, made


def keep(copy: Path, made: dt.datetime, folder: Path) -> Path:
    if not folder.is_dir():
        raise RuntimeError(f'{folder} is not there. If it is a cloud folder, is that program running?')
    target = folder / f'inklists-{made:%Y-%m-%d-%H%M}.sqlite'
    if not target.exists():
        part = target.with_suffix('.part')
        shutil.copyfile(copy, part)
        if part.read_bytes() != copy.read_bytes():
            raise RuntimeError('the folder did not store the copy correctly')
        part.rename(target)
    mine = sorted(p for p in folder.iterdir() if re.fullmatch(r'inklists-\d{4}-\d\d-\d\d-\d{4}\.sqlite', p.name))
    for old in mine[:-KEEP]:
        old.unlink()
    return target


def main() -> int:
    a = argparse.ArgumentParser()
    a.add_argument('server', help='USER@ADDRESS')
    a.add_argument('folder', type=Path)
    a.add_argument('--key', type=Path, help='the SSH key file')
    a.add_argument('--quiet', action='store_true', help='print problems instead of showing a message box')
    a.add_argument('--from-folder', type=Path, help='take the copy from here instead of the server (tests)')
    args = a.parse_args()
    for left in range(0 if args.quiet else 10, -1, -1):
        try:
            with tempfile.TemporaryDirectory() as temp:
                work = args.from_folder or Path(temp)
                if not args.from_folder:
                    fetch(work, args.server, args.key)
                target = keep(*check(work, dt.datetime.now(dt.timezone.utc)), args.folder)
        except Exception as e:  # whatever went wrong, someone has to hear about it
            reason = (getattr(e, 'stderr', None) or str(e)).strip()
        else:
            if sys.stdout:  # pythonw has no window to print in
                sys.stdout.reconfigure(errors='replace')  # a folder's name may have letters this window cannot show
                print(f'Saved {target}')
            return 0
        if left:
            time.sleep(60)
    print(f'collect_copy: {reason}', file=sys.stderr)
    if not args.quiet:  # a warning box, in front of other windows
        ctypes.windll.user32.MessageBoxW(None, f'The daily InkLists copy was not saved.\n\n{reason}', 'InkLists', 0x40030)
    return 1


if __name__ == '__main__':
    sys.exit(main())
