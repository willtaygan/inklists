"""Asks the running PHP pool for a page over its socket, without Caddy.  fpm-check.py PUBLIC_DIR"""
import socket, struct, sys

def ask(public, method, uri, body=b''):
    def record(kind, data):
        return struct.pack('!BBHHBx', 1, kind, 1, len(data), 0) + data
    env = {'SCRIPT_FILENAME': f'{public}/index.php', 'REQUEST_METHOD': method, 'REQUEST_URI': uri, 'HTTP_HOST': 'check',
           'CONTENT_TYPE': 'application/json', 'CONTENT_LENGTH': str(len(body)), 'SERVER_PROTOCOL': 'HTTP/1.1', 'REMOTE_ADDR': '127.0.0.1'}
    params = b''.join(struct.pack('!II', len(k) | 1 << 31, len(v) | 1 << 31) + k.encode() + v.encode() for k, v in env.items())
    s = socket.socket(socket.AF_UNIX)
    s.settimeout(15)
    s.connect('/run/php/inklists.sock')
    s.sendall(record(1, struct.pack('!HB5x', 1, 0)) + record(4, params) + record(4, b'') + (record(5, body) if body else b'') + record(5, b''))
    raw = b''
    while chunk := s.recv(65536):
        raw += chunk
    out = b''
    while raw:
        _, kind, _, n, pad = struct.unpack('!BBHHBx', raw[:8])
        if kind == 6:
            out += raw[8:8 + n]
        raw = raw[8 + n + pad:]
    return out.decode(errors='replace')

page = ask(sys.argv[1], 'GET', '/')
api = ask(sys.argv[1], 'POST', '/api/v1/sync', b'{}')   # needs the database: "signed out" is the right answer
if '<title>InkLists</title>' not in page or 'Status: 401' not in api or '"signed_out"' not in api:
    sys.exit('fpm-check: unexpected answer:\n' + page[:300] + '\n' + api[:300])
