"""Bang Bang Private — HTTP + login + static + start policy/socket threads."""
from __future__ import annotations

import argparse
import email.utils
import gzip
import io
import os
import re
import json
import logging
import sys
import threading
import time
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlparse

if sys.stdout and hasattr(sys.stdout, "reconfigure"):
    try:
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    except Exception:
        pass
if sys.stderr and hasattr(sys.stderr, "reconfigure"):
    try:
        sys.stderr.reconfigure(encoding="utf-8", errors="replace")
    except Exception:
        pass

ROOT = Path(__file__).resolve().parents[1]
WWW = ROOT / "www"
# Content-addressed asset request: `?v=<sha256>` (www/html5/m6_assets.js binary()).
HASHED_QUERY = re.compile(r"v=[0-9a-fA-F]{64}")
# Release tag on modules/stylesheets (www/html5/index.html import map).
VERSION_QUERY = re.compile(r"(?:^|&)v=[^&]+")
# Text assets (catalog JSON is tens of MB) are sent gzip-compressed when the
# browser allows it. Compressed bodies are cached per (path, mtime, size).
GZIP_SUFFIXES = (".json", ".js", ".css", ".html", ".xml", ".svg", ".txt")
STATIC_MEDIA_SUFFIXES = (".png", ".jpg", ".jpeg", ".webp", ".gif", ".swf", ".mp3", ".ogg", ".wav")
GZIP_MIN_BYTES = 2048
_GZIP_CACHE: dict[str, tuple[int, int, bytes]] = {}
_GZIP_LOCKS: dict[str, threading.Lock] = {}
_GZIP_LOCKS_GUARD = threading.Lock()
_ANSWERED = object()
DATA = ROOT / "data"

sys.path.insert(0, str(Path(__file__).resolve().parent))


from auth_store import Store
from storage_import import initialize
from storage import connection, SCHEMA_VERSION
from server_logging import configure, get_logger, LEVELS

log = get_logger('http')

STORE = Store()

CHARACTER_IN_USE_MESSAGE = ('Nhân vật này đang mở ở một tab hoặc cửa sổ game khác. '
                            'Hãy dùng tab đó, hoặc đóng nó rồi đăng nhập lại.')


def _character_in_use(username: str, grace: float = 2.0) -> bool:
    """True while another GATE connection holds this account's world lock.

    A tab that logs in again closes its own channels first; the native side
    releases the lock moments later, so wait briefly before reporting a clash.
    """
    import characters
    with connection() as db:
        row = db.execute('SELECT profile_id FROM characters WHERE username=?', (username,)).fetchone()
    if row is None:
        return False
    deadline = time.monotonic() + grace
    while characters.profile_is_online(int(row[0])):
        if time.monotonic() >= deadline:
            return True
        time.sleep(0.1)
    return False


def gzip_body(path: str, stat: os.stat_result) -> bytes:
    """Compressed bytes of one file, built once per (mtime, size).

    Locked per path: compressing a 60 MB catalog must not hold up the many
    small module requests of the same page load."""
    with _GZIP_LOCKS_GUARD:
        lock = _GZIP_LOCKS.setdefault(path, threading.Lock())
    with lock:
        entry = _GZIP_CACHE.get(path)
        if not entry or entry[0] != stat.st_mtime_ns or entry[1] != stat.st_size:
            with open(path, "rb") as source:
                entry = (stat.st_mtime_ns, stat.st_size, gzip.compress(source.read(), 6, mtime=0))
            _GZIP_CACHE[path] = entry
        return entry[2]


def warm_gzip_cache() -> None:
    """Compress the client's text files after a (re)start, smallest first, so
    the first visitors after a deploy don't wait for compression."""
    root = WWW / "html5"
    try:
        files = sorted((p for p in root.iterdir() if p.is_file() and p.suffix.lower() in GZIP_SUFFIXES),
                       key=lambda p: p.stat().st_size)
        for file in files:
            stat = file.stat()
            if stat.st_size >= GZIP_MIN_BYTES:
                gzip_body(str(file), stat)
    except Exception:
        log.exception("[http] gzip warm-up failed")


SEND_STALL_TIMEOUT = 60  # seconds without any progress while sending a body
SEND_CHUNK = 16 * 1024


class Handler(SimpleHTTPRequestHandler):
    # Keep-alive: the client loads ~300 modules/stylesheets/catalogs; one TCP
    # connection per file (HTTP/1.0) cost a round trip each. Every response
    # here carries Content-Length; non-GET/HEAD requests still close (see
    # end_headers), and the WebSocket upgrade sets its own timeout/close.
    protocol_version = "HTTP/1.1"
    timeout = 20  # idle keep-alive connections release their thread

    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(WWW), **kwargs)

    def send_head(self):
        result = self._gzip_head()
        if result is _ANSWERED:
            return None  # 304 already sent.
        return result if result is not None else super().send_head()

    def _gzip_head(self):
        if "gzip" not in (self.headers.get("Accept-Encoding") or "").lower():
            return None
        path = self.translate_path(self.path)
        if os.path.isdir(path) and urlparse(self.path).path.endswith('/'):
            path = os.path.join(path, 'index.html')  # e.g. /html5/ (the game page)
        if not path.lower().endswith(GZIP_SUFFIXES) or not os.path.isfile(path):
            return None
        stat = os.stat(path)
        if stat.st_size < GZIP_MIN_BYTES:
            return None
        # Same If-Modified-Since rule as SimpleHTTPRequestHandler.send_head.
        since = self.headers.get("If-Modified-Since")
        if since and not self.headers.get("If-None-Match"):
            try:
                cached = email.utils.parsedate_to_datetime(since)
                if cached is not None and cached.tzinfo is not None and int(stat.st_mtime) <= cached.timestamp():
                    self.send_response(304)
                    self.send_header("Vary", "Accept-Encoding")
                    self.end_headers()
                    return _ANSWERED
            except (TypeError, ValueError, IndexError, OverflowError):
                pass
        body = gzip_body(path, stat)
        self.send_response(200)
        self.send_header("Content-Type", self.guess_type(path))
        self.send_header("Content-Encoding", "gzip")
        self.send_header("Vary", "Accept-Encoding")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Last-Modified", self.date_time_string(stat.st_mtime))
        self.end_headers()
        return io.BytesIO(body)

    def copyfile(self, source, outputfile) -> None:
        # `timeout` (20 s) is for idle keep-alive reads. While a body is being
        # sent it must mean "no progress", not "whole chunk in 20 s": sendall()
        # applies the timeout to the entire call, so a 64 KiB chunk on a slow,
        # lossy link (a few KB/s) timed out and the browser saw
        # ERR_CONTENT_LENGTH_MISMATCH. Small chunks + a stall timeout fix it.
        previous = self.connection.gettimeout()
        self.connection.settimeout(SEND_STALL_TIMEOUT)
        try:
            # Static files: kernel copy (os.sendfile on Linux). socket.sendfile
            # waits up to the timeout for writability per step = stall timeout.
            if isinstance(source, io.BufferedReader) and outputfile is self.wfile:
                outputfile.flush()
                self.connection.sendfile(source)
                return
            if outputfile is not self.wfile:
                return super().copyfile(source, outputfile)
            # gzip bodies are in memory. send() returns as soon as the kernel
            # accepts some bytes, so the timeout bounds a stall, not a chunk.
            while chunk := source.read(SEND_CHUNK):
                view = memoryview(chunk)
                while view:
                    view = view[self.connection.send(view):]
        finally:
            self.connection.settimeout(previous)

    def send_response(self, code, message=None) -> None:
        self._status = code
        super().send_response(code, message)

    def end_headers(self) -> None:
        parsed = urlparse(getattr(self, 'path', ''))
        path = parsed.path
        if getattr(self, 'command', None) not in ('GET', 'HEAD') and getattr(self, '_status', 0) != 101:
            # A POST handler may answer without reading its whole body.
            self.send_header('Connection', 'close')
            self.close_connection = True
        import admin_buff
        if (getattr(self, 'command', None) in ('GET', 'HEAD') and getattr(self, '_status', 200) in (200, 304)
                and HASHED_QUERY.fullmatch(parsed.query or '')):
            # The client fetches verified assets as `url?v=<sha256>`; that URL
            # never changes content, so the browser may keep it for good.
            self.send_header('Cache-Control', 'public, max-age=31536000, immutable')
        elif (getattr(self, 'command', None) in ('GET', 'HEAD') and getattr(self, '_status', 200) in (200, 304)
                and not admin_buff.page_path(path)):
            lower = path.lower()
            if lower.endswith(('.html', '/')):
                # The page carries the import map (module ?v= tags): always
                # revalidate it so a deploy is picked up on the next load.
                self.send_header('Cache-Control', 'no-cache')
            elif lower.endswith(('.js', '.css')) and VERSION_QUERY.search(parsed.query or ''):
                # Modules/stylesheets requested through a bumped `?v=` tag:
                # skip ~300 revalidation round trips per page load for a day.
                self.send_header('Cache-Control', 'public, max-age=86400')
            elif lower.endswith(STATIC_MEDIA_SUFFIXES):
                # Art/sound requested by bare URL (small UI pieces): reuse for a
                # day instead of a 304 round trip per image on every screen.
                # Battle/HUD URLs carry ?v=<sha256> and are immutable above.
                self.send_header('Cache-Control', 'public, max-age=86400')
        if admin_buff.page_path(path):
            self.send_header('Cache-Control', 'no-store')
            self.send_header('X-Content-Type-Options', 'nosniff')
            self.send_header('Referrer-Policy', 'no-referrer')
            self.send_header('X-Frame-Options', 'DENY')
            self.send_header('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; frame-ancestors 'none'; object-src 'none'; base-uri 'none'; form-action 'self'")
        super().end_headers()

    def do_HEAD(self) -> None:
        path = urlparse(self.path).path
        import admin_buff
        if path.startswith('/api/admin/'):
            return admin_buff.handle(self)
        if admin_buff.page_path(path):
            if not admin_buff.protect_page(self):
                return
        super().do_HEAD()

    def log_message(self, fmt: str, *args) -> None:
        log.info('[http] ' + fmt, *args)

    def log_request(self, code='-', size='-') -> None:
        status = int(code) if str(code).isdigit() else 0
        level = logging.ERROR if status >= 500 else logging.WARNING if status >= 400 else logging.INFO
        if not log.isEnabledFor(level):
            return
        # Log status failures, including JSON responses that do not call send_error.
        # Avoid copying query tokens into persistent diagnostics.
        log.log(level, '[http] %s %s %s %s', self.command,
                urlparse(getattr(self, 'path', '')).path, code, size)

    def log_error(self, fmt: str, *args) -> None:
        # The status/path is recorded once by log_request().
        log.debug('[http] ' + fmt, *args)

    def _json(self, code: int, obj: dict, set_cookie: str | None = None, clear_cookie: bool = False) -> None:
        body = json.dumps(obj, ensure_ascii=False).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=UTF-8")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(body)))
        if clear_cookie:
            self.send_header(
                "Set-Cookie",
                "bb_web_session=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax",
            )
        elif set_cookie:
            self.send_header(
                "Set-Cookie",
                f"bb_web_session={set_cookie}; Path=/; Max-Age=86400; HttpOnly; SameSite=Lax",
            )
        self.end_headers()
        self.wfile.write(body)

    def _read_json(self) -> dict:
        n = int(self.headers.get("Content-Length") or 0)
        raw = self.rfile.read(n) if n else b"{}"
        try:
            return json.loads(raw.decode("utf-8") or "{}")
        except Exception:
            return {}

    def _cookie(self) -> str | None:
        raw = self.headers.get("Cookie") or ""
        for part in raw.split(";"):
            if "=" in part:
                k, v = part.strip().split("=", 1)
                if k == "bb_web_session":
                    return v
        return None

    def do_GET(self) -> None:
        path = urlparse(self.path).path
        import admin_buff
        if path.startswith('/api/admin/'):
            return admin_buff.handle(self)
        if admin_buff.page_path(path):
            if not admin_buff.protect_page(self):
                return
        if path == "/html5/ws":
            from html5_bridge import handle_websocket
            session = STORE.session_from_cookie(self._cookie())
            return handle_websocket(self, session=session, store=STORE)
        if path == "/health":
            from cpp_backend import status as acceleration_status
            with connection() as db:
                db.execute('SELECT 1 FROM worlds LIMIT 1').fetchone()
            return self._json(200, {"ok": True, "service": "bangbang-private",
                                    "storage": "sqlite", "schema": SCHEMA_VERSION, "instance": os.environ.get("BB_LAUNCH_ID", ""),
                                    "combat_acceleration": acceleration_status()})
        from guild_protocol import HTTP_ROUTES
        from character_info import HTTP_ROUTES as CHARACTER_ROUTES
        if path.startswith("/capi") or path == "/goodsshopquery.php" or path.lstrip('/').lower() in HTTP_ROUTES | CHARACTER_ROUTES:
            from capi import handle

            hit = handle(self.path)
            if hit is None:
                self.send_error(404)
                return
            body, ctype = hit
            self.send_response(200)
            self.send_header("Content-Type", ctype)
            self.send_header("Cache-Control", "no-store")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return
        if path in ("/", "/index.html"):
            self.path = "/index.html"
            return super().do_GET()

        file_path = WWW / path.lstrip("/")
        if not file_path.exists():
            # Fully offline: a missing asset is never fetched from the network.
            # XML gets an empty config; anything else falls through to a 404.
            if path.endswith(".xml"):
                log.warning(f"[http] Missing XML fallback for {path}")
                empty_xml = b'<?xml version="1.0" encoding="utf-8"?><config><localDatas></localDatas></config>'
                self.send_response(200)
                self.send_header("Content-Type", "application/xml; charset=utf-8")
                self.send_header("Content-Length", str(len(empty_xml)))
                self.end_headers()
                self.wfile.write(empty_xml)
                return

        return super().do_GET()

    def do_POST(self) -> None:
        path = urlparse(self.path).path
        if path.startswith('/api/admin/'):
            import admin_buff
            return admin_buff.handle(self)
        if path == '/api/bots/trial':
            session = STORE.session_from_cookie(self._cookie())
            if not session:
                return self._json(401,dict(success=False,message='Đăng nhập lại để thử tank.'))
            from bot_setup import arm_trial
            try:
                import characters
                from storage import for_profile
                with for_profile(characters.for_username(session['username'])):
                    setup = arm_trial(self._read_json().get('level'))
                return self._json(200,dict(success=True,setup=setup))
            except ValueError as exc:
                return self._json(400,dict(success=False,message=str(exc)))
        if path in ('/api/bots/get','/api/bots/save'):
            session = STORE.session_from_cookie(self._cookie())
            if not session:
                return self._json(401,dict(success=False,message='Đăng nhập lại để thiết lập trận.'))
            from bot_setup import load_setup, save_setup, AI_TANKS
            try:
                import characters
                from storage import for_profile
                with for_profile(characters.for_username(session['username'])):
                    setup = save_setup(self._read_json()) if path.endswith('/save') else load_setup()
                return self._json(200,dict(success=True,setup=setup,tanks=list(AI_TANKS.values())))
            except ValueError as exc:
                return self._json(400,dict(success=False,message=str(exc)))
        if path == "/api/login":
            payload = self._read_json()
            result = STORE.login(str(payload.get("username") or ""), str(payload.get("password") or ""))
            if result.get("success") and _character_in_use(result["username"]):
                # GATE would reject the second world lock and the browser
                # would only see a bare 1011 close. Explain it before connecting.
                return self._json(200, {"success": False, "message": CHARACTER_IN_USE_MESSAGE})
            if result.get("success"):
                cookie = result.pop("cookie")
                return self._json(200, result, set_cookie=cookie)
            return self._json(200, result, clear_cookie=True)
        if path == "/api/session":
            result = STORE.refresh_from_cookie(self._cookie())
            if result is None:
                return self._json(200, {"success": False}, clear_cookie=True)
            return self._json(200, result)
        if path == "/api/logout":
            STORE.logout_cookie(self._cookie())
            return self._json(200, {"success": True}, clear_cookie=True)
        if path == "/capi":
            return self._json(200, {"ok": True})
        self.send_error(404)


class Server(ThreadingHTTPServer):
    # socketserver's default listen backlog is 5. Two players loading the
    # client fetch hundreds of assets at once: Windows refuses the overflow
    # (ERR_CONNECTION_REFUSED / "Failed to fetch"), Linux drops SYNs and the
    # browser retries 1-3 s later.
    request_queue_size = 256

    def handle_error(self, request, client_address):
        log.exception('[http] Request failed from %s', client_address)


def start_side_servers(html5_local=False, native_port=49119) -> None:
    from policy import start_policy_servers
    from sixcube_server import start_sixcube

    if html5_local:
        import sixcube_server, html5_bridge
        sixcube_server.LISTEN_PORT = native_port
        html5_bridge.TCP_DESTINATION = ("127.0.0.1", native_port)
        start_sixcube(bind="127.0.0.1")
    else:
        start_policy_servers()
        start_sixcube()


def start_https(bind: str, port: int) -> None:
    import ssl

    cert = DATA / "certs" / "cert.pem"
    key = DATA / "certs" / "key.pem"
    if not cert.exists() or not key.exists():
        log.warning("[https] missing certs, skip")
        return
    httpd = Server((bind, port), Handler)
    ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    ctx.load_cert_chain(str(cert), str(key))
    httpd.socket = ctx.wrap_socket(httpd.socket, server_side=True)
    log.info(f"[https] https://{bind}:{port}/")
    threading.Thread(target=httpd.serve_forever, daemon=True).start()


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--html5-local", action="store_true", help="HTML5 loopback only; no Flash policy or HTTPS services")
    parser.add_argument("--native-port", type=int, default=49119)
    parser.add_argument("--port", type=int, default=18083)
    parser.add_argument("--https-port", type=int, default=18443)
    parser.add_argument("--bind", default="0.0.0.0")
    parser.add_argument('--enable-admin-buff', action='store_true',
                        help='Explicitly enable loopback-only gift-mail admin; never grants on startup')
    parser.add_argument('--admin-public', action='store_true',
                        help='Serve the admin panel to any IP (still requires the admin key). Plain HTTP sends the key unencrypted')
    parser.add_argument('--admin-key-file', type=Path,
                        help='Private key file outside www; contents are never printed or logged')
    parser.add_argument("--log-level", choices=LEVELS, default="WARNING", type=str.upper,
                        help="WARNING by default; DEBUG also records raw TCP packets")
    args = parser.parse_args()
    if args.admin_key_file and not args.enable_admin_buff:
        parser.error('--admin-key-file requires --enable-admin-buff')
    if args.admin_public and not args.enable_admin_buff:
        parser.error('--admin-public requires --enable-admin-buff')
    configure(args.log_level)
    from cpp_backend import initialize as initialize_acceleration
    initialize_acceleration()
    DATA.mkdir(parents=True, exist_ok=True)
    WWW.mkdir(parents=True, exist_ok=True)
    initialize()
    import characters
    characters.initialize()
    import guilds
    guilds.initialize()
    import offline_mail
    offline_mail.initialize()
    import world_boss_store
    world_boss_store.initialize()
    import tank_balance
    tank_balance.initialize()
    tank_balance.initialize_stats()
    import boss_difficulty
    boss_difficulty.initialize()
    if args.enable_admin_buff:
        import admin_buff
        key_path = admin_buff.enable(args.admin_key_file, public=args.admin_public)
        print('[admin] ' + ('PUBLIC admin (any IP, key required)' if args.admin_public else 'Local gift-mail admin') +
              ': http://127.0.0.1:' + str(args.port) + '/admin/buff/')
        print('[admin] Operator key file (open locally, never share): ' + str(key_path))
    start_side_servers(args.html5_local, args.native_port)
    if not args.html5_local:
        start_https(args.bind, args.https_port)

    Server.allow_reuse_address = True
    for attempt in range(5):
        try:
            httpd = Server((args.bind, args.port), Handler)
            break
        except OSError as e:
            log.warning(f"[http] bind attempt {attempt+1} failed: {e}, retrying...")
            time.sleep(1)
    else:
        log.error(f"[http] ERROR: Could not bind port {args.port}!")
        return

    log.info(f"[http] http://{args.bind}:{args.port}/  www={WWW}")
    threading.Thread(target=warm_gzip_cache, name="gzip-warm", daemon=True).start()
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        log.info("[http] stop")


if __name__ == "__main__":
    main()
