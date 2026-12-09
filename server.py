#!/usr/bin/env python3
import hmac
import json
import math
import os
from pathlib import Path
import sqlite3
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlsplit

ROOT = Path(__file__).resolve().parent
DB = os.environ.get('DESK_DB', str(ROOT / 'desk.db'))
DASHBOARD_TOKEN = os.environ.get('DESK_DASHBOARD_TOKEN', '')
DEVICE_TOKEN = os.environ.get('DESK_DEVICE_TOKEN', '')
MAX_BODY = 8192


def connect():
    db = sqlite3.connect(DB, timeout=10)
    db.row_factory = sqlite3.Row
    return db


def init_db():
    with connect() as db:
        db.executescript('''
        PRAGMA journal_mode=WAL;
        CREATE TABLE IF NOT EXISTS readings (
          id INTEGER PRIMARY KEY, received_at INTEGER NOT NULL,
          distance_cm REAL, motion INTEGER, light REAL,
          state TEXT NOT NULL, work_seconds INTEGER NOT NULL,
          led INTEGER NOT NULL, buzzer INTEGER NOT NULL, servo INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS commands (
          id INTEGER PRIMARY KEY, created_at INTEGER NOT NULL,
          kind TEXT NOT NULL, value TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending',
          acknowledged_at INTEGER, result TEXT
        );
        ''')
        columns = {r['name'] for r in db.execute('PRAGMA table_info(readings)')}
        for name in ('work_interval_seconds', 'break_elapsed_seconds', 'break_duration_seconds', 'buzzer_mode'):
            if name not in columns:
                db.execute(f'ALTER TABLE readings ADD COLUMN {name} INTEGER')


def numeric(v, lo, hi):
    return isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v) and lo <= v <= hi


def validate_reading(d):
    if not isinstance(d, dict): return 'Expected an object'
    if d.get('distance_cm') is not None and not numeric(d['distance_cm'], 0, 500): return 'Invalid distance_cm'
    if d.get('light') is not None and not numeric(d['light'], 0, 1023): return 'Invalid light'
    if d.get('motion') not in (None, True, False) or (d.get('motion') is not None and not isinstance(d['motion'], bool)): return 'Invalid motion'
    if d.get('state') not in ('unknown', 'away', 'working', 'break_due', 'break_detected'): return 'Invalid state'
    if not isinstance(d.get('work_seconds'), int) or isinstance(d['work_seconds'], bool) or not 0 <= d['work_seconds'] <= 604800: return 'Invalid work_seconds'
    for k in ('work_interval_seconds', 'break_elapsed_seconds', 'break_duration_seconds'):
        v = d.get(k)
        if v is not None and (not isinstance(v, int) or isinstance(v, bool) or not 0 <= v <= 604800):
            return 'Invalid ' + k
    if d.get('buzzer_mode') is not None and (not isinstance(d['buzzer_mode'], int) or isinstance(d['buzzer_mode'], bool) or not 0 <= d['buzzer_mode'] <= 3): return 'Invalid buzzer_mode'
    if d.get('break_elapsed_seconds') is not None and d.get('break_duration_seconds') is not None and d['break_elapsed_seconds'] > d['break_duration_seconds']:
        return 'Invalid break duration'
    for k in ('led', 'buzzer', 'servo'):
        if not isinstance(d.get(k), bool): return 'Invalid ' + k
    return None


def validate_command(d):
    if not isinstance(d, dict): return 'Expected an object'
    kind, value = d.get('kind'), d.get('value')
    if kind in ('led', 'buzzer', 'servo') and isinstance(value, bool): return None
    if kind == 'interval_minutes' and isinstance(value, int) and not isinstance(value, bool) and 1 <= value <= 180: return None
    if kind in ('focus_seconds', 'break_seconds') and isinstance(value, int) and not isinstance(value, bool) and 1 <= value <= 10800: return None
    if kind in ('snooze', 'acknowledge') and value is True: return None
    return 'Invalid command or value'


class Handler(BaseHTTPRequestHandler):
    def log_message(self, fmt, *args):
        
        super().log_message(fmt, *args)

    def send_json(self, status, data):
        payload = json.dumps(data, separators=(',', ':'), allow_nan=False).encode()
        self.send_response(status)
        self.send_header('Content-Type', 'application/json; charset=utf-8')
        self.send_header('Cache-Control', 'no-store')
        self.send_header('X-Content-Type-Options', 'nosniff')
        self.send_header('Content-Length', str(len(payload)))
        self.end_headers()
        self.wfile.write(payload)

    def authorized(self, token):
        supplied = self.headers.get('Authorization', '')
        return bool(token) and hmac.compare_digest(supplied, 'Bearer ' + token)

    def body(self):
        try:
            size = int(self.headers.get('Content-Length', '0'))
            if size < 1 or size > MAX_BODY: raise ValueError()
            return json.loads(self.rfile.read(size))
        except (ValueError, UnicodeDecodeError):
            raise ValueError('Invalid or oversized JSON body')

    def do_GET(self):
        path = urlsplit(self.path).path
        files = {'/': ('index.html', 'text/html; charset=utf-8'), '/app.js': ('app.js', 'text/javascript; charset=utf-8'), '/camera.js': ('camera.js', 'text/javascript; charset=utf-8'), '/style.css': ('style.css', 'text/css; charset=utf-8')}
        if path in files:
            filename, content_type = files[path]
            data = (ROOT / 'static' / filename).read_bytes()
            self.send_response(200)
            self.send_header('Content-Type', content_type)
            self.send_header('Content-Length', str(len(data)))
            self.send_header('X-Content-Type-Options', 'nosniff')
            self.send_header('Cache-Control', 'no-store')
            self.end_headers(); self.wfile.write(data); return
        if path == '/health': return self.send_json(200, {'ok': True})
        if path.startswith('/api/device/'):
            if not self.authorized(DEVICE_TOKEN): return self.send_json(401, {'error': 'Unauthorized'})
            if path == '/api/device/commands':
                with connect() as db:
                    db.execute("UPDATE commands SET status='expired', result='Not received within five minutes' WHERE status='pending' AND created_at < ?", (int(time.time()) - 300,))
                    
                    rows = db.execute("SELECT id,kind,value,created_at FROM commands WHERE status='pending' ORDER BY id LIMIT 20").fetchall()
                return self.send_json(200, {'commands': [dict(r) | {'value': json.loads(r['value'])} for r in rows]})
        elif path.startswith('/api/'):
            if not self.authorized(DASHBOARD_TOKEN): return self.send_json(401, {'error': 'Unauthorized'})
            if path == '/api/dashboard':
                try:
                    hours = min(168, max(1, int(parse_qs(urlsplit(self.path).query).get('hours', ['24'])[0])))
                except ValueError: return self.send_json(400, {'error': 'Invalid hours'})
                with connect() as db:
                    db.execute("UPDATE commands SET status='expired', result='Not received within five minutes' WHERE status='pending' AND created_at < ?", (int(time.time()) - 300,))
                    latest = db.execute('SELECT * FROM readings ORDER BY id DESC LIMIT 1').fetchone()
                    rows = db.execute('SELECT * FROM readings WHERE received_at >= ? ORDER BY id DESC LIMIT 1000', (int(time.time()) - hours * 3600,)).fetchall()
                    commands = db.execute('SELECT * FROM commands ORDER BY id DESC LIMIT 20').fetchall()
                return self.send_json(200, {'now': int(time.time()), 'latest': dict(latest) if latest else None, 'readings': [dict(r) for r in reversed(rows)], 'commands': [dict(r) | {'value': json.loads(r['value'])} for r in commands]})
        return self.send_json(404, {'error': 'Not found'})

    def do_POST(self):
        path = urlsplit(self.path).path
        is_device = path.startswith('/api/device/')
        if not self.authorized(DEVICE_TOKEN if is_device else DASHBOARD_TOKEN): return self.send_json(401, {'error': 'Unauthorized'})
        try: data = self.body()
        except ValueError as e: return self.send_json(400, {'error': str(e)})
        if path == '/api/device/readings':
            error = validate_reading(data)
            if error: return self.send_json(400, {'error': error})
            with connect() as db:
                db.execute('INSERT INTO readings (received_at,distance_cm,motion,light,state,work_seconds,led,buzzer,servo,work_interval_seconds,break_elapsed_seconds,break_duration_seconds,buzzer_mode) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)', (int(time.time()), data.get('distance_cm'), data.get('motion'), data.get('light'), data['state'], data['work_seconds'], data['led'], data['buzzer'], data['servo'], data.get('work_interval_seconds'), data.get('break_elapsed_seconds'), data.get('break_duration_seconds'), data.get('buzzer_mode')))
            return self.send_json(201, {'ok': True})
        if path == '/api/commands':
            error = validate_command(data)
            if error: return self.send_json(400, {'error': error})
            with connect() as db:
                cursor = db.execute('INSERT INTO commands (created_at,kind,value) VALUES (?,?,?)', (int(time.time()), data['kind'], json.dumps(data['value'])))
                command_id = cursor.lastrowid
            return self.send_json(201, {'id': command_id, 'status': 'pending'})
        if path == '/api/device/ack':
            if not isinstance(data, dict) or not isinstance(data.get('id'), int) or isinstance(data.get('id'), bool) or data.get('status') not in ('executed', 'failed') or not isinstance(data.get('result', ''), str) or len(data.get('result', '')) > 200:
                return self.send_json(400, {'error': 'Invalid acknowledgement'})
            with connect() as db:
                cur = db.execute("UPDATE commands SET status=?,acknowledged_at=?,result=? WHERE id=? AND status='pending'", (data['status'], int(time.time()), data.get('result', ''), data['id']))
            return self.send_json(200 if cur.rowcount else 404, {'ok': bool(cur.rowcount)})
        return self.send_json(404, {'error': 'Not found'})


def main():
    if not DASHBOARD_TOKEN or not DEVICE_TOKEN or hmac.compare_digest(DASHBOARD_TOKEN, DEVICE_TOKEN):
        raise SystemExit('Set different DESK_DASHBOARD_TOKEN and DESK_DEVICE_TOKEN environment variables before starting.')
    init_db()
    host = os.environ.get('DESK_HOST', '127.0.0.1')
    port = int(os.environ.get('PORT', '8000'))
    print(f'Smart Desk listening on http://{host}:{port}', flush=True)
    ThreadingHTTPServer((host, port), Handler).serve_forever()


if __name__ == '__main__': main()
