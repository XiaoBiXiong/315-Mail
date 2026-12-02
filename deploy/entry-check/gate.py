import pathlib, base64, hashlib, hmac, html, json, os, time, urllib.parse, urllib.request
from http.cookies import SimpleCookie
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

HOST = 'www.315mail.com'
KEY = os.environ['GATE_KEY'].encode()
SITE = os.environ['TURNSTILE_SITE_KEY']
SECRET = os.environ['TURNSTILE_SECRET_KEY']
TTL = 86400

def signature(value):
    return hmac.new(KEY, value.encode(), hashlib.sha256).hexdigest()

def valid_cookie(raw):
    try:
        c = SimpleCookie(); c.load(raw)
        value, sig = c['__Host-mail315-check'].value.rsplit('.', 1)
        expiry, nonce = value.split(':', 1)
        return 0 < int(expiry) - int(time.time()) <= TTL and len(nonce) == 24 and hmac.compare_digest(sig, signature(value))
    except (KeyError, ValueError):
        return False

def destination(raw):
    return raw if raw.startswith('/') and not raw.startswith('//') and '\\' not in raw and not any(ord(x) < 32 or ord(x) == 127 for x in raw) and not raw.startswith('/_gate/') else '/'

class Handler(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def reply(self, status, body=b'', kind='application/json; charset=utf-8', cookie=None):
        self.send_response(status)
        self.send_header('Content-Type', kind)
        self.send_header('Cache-Control', 'private, no-store')
        self.send_header('X-Content-Type-Options', 'nosniff')
        if cookie: self.send_header('Set-Cookie', cookie)
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        if self.command != 'HEAD': self.wfile.write(body)

    def do_GET(self):
        path = urllib.parse.urlsplit(self.path)
        if path.path == '/_gate/auth':
            return self.reply(204 if valid_cookie(self.headers.get('Cookie', '')) else 401)
        if path.path == '/_gate/privacy': return self.reply(200, pathlib.Path('/app/privacy.html').read_bytes(), 'text/html; charset=utf-8')
        if path.path != '/_gate/check': return self.reply(404, b'{}')
        target = destination(urllib.parse.parse_qs(path.query).get('next', [self.headers.get('X-Original-URI', '/')])[0])
        payload = json.dumps(target).replace('<', '\\u003c')
        page = pathlib.Path('/app/check.html').read_text()
        return self.reply(200, page.replace('SITEKEY', html.escape(SITE, quote=True)).replace('TARGET', payload).encode(), 'text/html; charset=utf-8')

    def do_HEAD(self):
        self.do_GET()

    def do_POST(self):
        if self.path != '/_gate/verify': return self.reply(404, b'{}')
        if self.headers.get('Origin') != 'https://' + HOST: return self.reply(403, b'{"error":"origin"}')
        try:
            size = int(self.headers.get('Content-Length', '0'))
            if not 0 < size <= 8192: return self.reply(413, b'{}')
            token = json.loads(self.rfile.read(size)).get('token', '')
            if not isinstance(token, str) or not 1 <= len(token) <= 2048: return self.reply(400, b'{}')
            body = urllib.parse.urlencode({'secret': SECRET, 'response': token, 'remoteip': self.headers.get('X-Real-IP', '')}).encode()
            request = urllib.request.Request('https://challenges.cloudflare.com/turnstile/v0/siteverify', body)
            with urllib.request.urlopen(request, timeout=15) as r: result = json.load(r)
            if not result.get('success') or result.get('hostname') != HOST or result.get('action') != 'entry': return self.reply(403, b'{"error":"verification_failed"}')
            value = str(int(time.time()) + TTL) + ':' + os.urandom(12).hex()
            cookie = '__Host-mail315-check=' + value + '.' + signature(value) + '; Path=/; Max-Age=' + str(TTL) + '; Secure; HttpOnly; SameSite=Lax'
            return self.reply(200, b'{"ok":true}', cookie=cookie)
        except Exception:
            return self.reply(503, b'{"error":"verification_unavailable"}')

if __name__ == '__main__':
    ThreadingHTTPServer(('0.0.0.0', 8081), Handler).serve_forever()
