#!/usr/bin/env python3
"""
12-Flat Apartment Maintenance & Corpus Tracker
Zero-dependency Python 3 server + SQLite backend.
"""

from __future__ import annotations

import hashlib
import hmac
import json
import os
import secrets
import sqlite3
import urllib.parse
from datetime import date, datetime
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent
DB_PATH = BASE_DIR / "building.db"
STATIC_DIR = BASE_DIR / "static"
SECRET_KEY_PATH = BASE_DIR / ".secret_key"
DATABASE_URL = os.environ.get("DATABASE_URL", "").strip()

DEFAULT_FLATS = [
    ("101", "rented", "Owner 101", "Tenant 101"),
    ("102", "owner", "Owner 102", ""),
    ("103", "rented", "Owner 103", "Tenant 103"),
    ("201", "rented", "Owner 201", "Tenant 201"),
    ("202", "owner", "Owner 202", ""),
    ("203", "rented", "Owner 203", "Tenant 203"),
    ("301", "rented", "Owner 301", "Tenant 301"),
    ("302", "owner", "Owner 302", ""),
    ("303", "rented", "Owner 303", "Tenant 303"),
    ("401", "owner", "Owner 401", ""),
    ("402", "rented", "Owner 402", "Tenant 402"),
    ("403", "rented", "Owner 403", "Tenant 403"),
]


def get_secret_key() -> bytes:
    env_key = os.environ.get("SECRET_KEY", "").strip()
    if env_key:
        return env_key.encode("utf-8")
    if SECRET_KEY_PATH.exists():
        return SECRET_KEY_PATH.read_bytes()
    key = secrets.token_bytes(32)
    SECRET_KEY_PATH.write_bytes(key)
    return key


SECRET_KEY = get_secret_key()


class _PgConn:
    """Thin wrapper around psycopg2 connection matching sqlite3.Connection API used here."""

    def __init__(self, raw_conn):
        self._conn = raw_conn

    def cursor(self):
        return _PgCursor(self._conn.cursor())

    def execute(self, sql: str, params=()):
        cur = self.cursor()
        cur.execute(sql, params)
        return cur

    def commit(self):
        self._conn.commit()

    def close(self):
        self._conn.close()


class _PgCursor:
    def __init__(self, raw_cur):
        self._cur = raw_cur

    def execute(self, sql: str, params=()):
        self._cur.execute(sql.replace("?", "%s"), params)
        return self

    def executescript(self, script: str):
        pg_script = script.replace("INTEGER PRIMARY KEY AUTOINCREMENT", "SERIAL PRIMARY KEY")
        for stmt in pg_script.split(";"):
            stmt = stmt.strip()
            if stmt:
                self._cur.execute(stmt)

    def fetchone(self):
        return self._cur.fetchone()

    def fetchall(self):
        return self._cur.fetchall()


def get_db():
    if DATABASE_URL:
        import psycopg2
        import psycopg2.extras

        raw = psycopg2.connect(DATABASE_URL, cursor_factory=psycopg2.extras.RealDictCursor)
        return _PgConn(raw)
    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON")
    return conn


def current_ym() -> str:
    return date.today().strftime("%Y-%m")


def iter_months(start_ym: str, end_ym: str) -> list[str]:
    sy, sm = map(int, start_ym.split("-"))
    ey, em = map(int, end_ym.split("-"))
    months = []
    y, m = sy, sm
    while (y, m) <= (ey, em):
        months.append(f"{y:04d}-{m:02d}")
        m += 1
        if m > 12:
            m = 1
            y += 1
    return months


def init_db() -> None:
    conn = get_db()
    cur = conn.cursor()
    cur.executescript(
        """
        CREATE TABLE IF NOT EXISTS settings (
            id INTEGER PRIMARY KEY CHECK (id = 1),
            building_name TEXT NOT NULL DEFAULT 'My 12-Flat Apartment',
            monthly_fee INTEGER NOT NULL DEFAULT 1500,
            monthly_opening_balance INTEGER NOT NULL DEFAULT 0,
            corpus_opening_balance INTEGER NOT NULL DEFAULT 0,
            start_month TEXT NOT NULL,
            tenant_pin TEXT NOT NULL DEFAULT '1111',
            owner_pin TEXT NOT NULL DEFAULT '2222',
            admin_pin TEXT NOT NULL DEFAULT '9999',
            setup_complete INTEGER NOT NULL DEFAULT 0
        );

        CREATE TABLE IF NOT EXISTS flats (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            flat_number TEXT NOT NULL UNIQUE,
            occupancy_type TEXT NOT NULL DEFAULT 'rented',
            owner_name TEXT NOT NULL DEFAULT '',
            tenant_name TEXT NOT NULL DEFAULT '',
            opening_due_amount INTEGER NOT NULL DEFAULT 0,
            sort_order INTEGER NOT NULL DEFAULT 0
        );

        CREATE TABLE IF NOT EXISTS payments (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            flat_id INTEGER NOT NULL REFERENCES flats(id) ON DELETE CASCADE,
            amount INTEGER NOT NULL,
            paid_at TEXT NOT NULL,
            mode TEXT NOT NULL DEFAULT 'UPI',
            paid_by_role TEXT NOT NULL DEFAULT 'Tenant',
            paid_by_name TEXT NOT NULL DEFAULT '',
            note TEXT NOT NULL DEFAULT '',
            created_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS expenses (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            fund TEXT NOT NULL DEFAULT 'monthly',
            month TEXT NOT NULL,
            category TEXT NOT NULL,
            amount INTEGER NOT NULL,
            description TEXT NOT NULL DEFAULT '',
            expense_date TEXT NOT NULL,
            created_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS drives (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            title TEXT NOT NULL,
            amount_per_flat INTEGER NOT NULL,
            visibility TEXT NOT NULL DEFAULT 'owners',
            status TEXT NOT NULL DEFAULT 'active',
            created_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS drive_payments (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            drive_id INTEGER NOT NULL REFERENCES drives(id) ON DELETE CASCADE,
            flat_id INTEGER NOT NULL REFERENCES flats(id) ON DELETE CASCADE,
            amount INTEGER NOT NULL,
            mode TEXT NOT NULL DEFAULT 'UPI',
            paid_by_name TEXT NOT NULL DEFAULT '',
            paid_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS drive_expenses (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            drive_id INTEGER NOT NULL REFERENCES drives(id) ON DELETE CASCADE,
            description TEXT NOT NULL,
            amount INTEGER NOT NULL,
            expense_date TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS corpus_inflows (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            description TEXT NOT NULL,
            amount INTEGER NOT NULL,
            inflow_date TEXT NOT NULL,
            created_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS payment_claims (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            flat_id INTEGER NOT NULL REFERENCES flats(id) ON DELETE CASCADE,
            amount INTEGER NOT NULL,
            mode TEXT NOT NULL DEFAULT 'UPI',
            paid_by_role TEXT NOT NULL DEFAULT 'Tenant',
            paid_by_name TEXT NOT NULL DEFAULT '',
            paid_at TEXT NOT NULL,
            note TEXT NOT NULL DEFAULT '',
            status TEXT NOT NULL DEFAULT 'pending',
            created_at TEXT NOT NULL
        );
        """
    )

    row = cur.execute("SELECT id FROM settings WHERE id = 1").fetchone()
    if not row:
        cur.execute(
            """
            INSERT INTO settings (id, building_name, monthly_fee, monthly_opening_balance,
                                  corpus_opening_balance, start_month, tenant_pin, owner_pin, admin_pin, setup_complete)
            VALUES (1, 'Sunrise Residency', 1500, 0, 0, ?, '1111', '2222', '9999', 0)
            """,
            (current_ym(),),
        )

    flat_count = cur.execute("SELECT COUNT(*) AS c FROM flats").fetchone()["c"]
    if flat_count == 0:
        for idx, (num, occ, owner, tenant) in enumerate(DEFAULT_FLATS, start=1):
            cur.execute(
                """
                INSERT INTO flats (flat_number, occupancy_type, owner_name, tenant_name, opening_due_amount, sort_order)
                VALUES (?, ?, ?, ?, 0, ?)
                """,
                (num, occ, owner, tenant, idx),
            )

    conn.commit()
    conn.close()


def sign_token(role: str) -> str:
    payload = f"{role}:{int(datetime.utcnow().timestamp())}"
    sig = hmac.new(SECRET_KEY, payload.encode(), hashlib.sha256).hexdigest()
    return f"{payload}:{sig}"


def verify_token(token: str) -> str | None:
    if not token:
        return None
    parts = token.split(":")
    if len(parts) != 3:
        return None
    role, ts, sig = parts
    if role not in ("tenant", "owner", "admin"):
        return None
    expected = hmac.new(SECRET_KEY, f"{role}:{ts}".encode(), hashlib.sha256).hexdigest()
    if not hmac.compare_digest(sig, expected):
        return None
    return role


def compute_flat_dues(flat_row: sqlite3.Row, total_paid: int, months: list[str], monthly_fee: int) -> dict:
    """FIFO allocation of total_paid against opening_due_amount followed by each month."""
    remaining_paid = total_paid
    opening_due = flat_row["opening_due_amount"]
    opening_unpaid = max(0, opening_due - remaining_paid)
    remaining_paid = max(0, remaining_paid - opening_due)

    unpaid_months = []
    month_statuses = {}
    for ym in months:
        if remaining_paid >= monthly_fee:
            month_statuses[ym] = "paid"
            remaining_paid -= monthly_fee
        elif remaining_paid > 0:
            month_statuses[ym] = "partial"
            unpaid_months.append({"month": ym, "due": monthly_fee - remaining_paid})
            remaining_paid = 0
        else:
            month_statuses[ym] = "unpaid"
            unpaid_months.append({"month": ym, "due": monthly_fee})

    total_due = opening_unpaid + sum(m["due"] for m in unpaid_months)
    advance_credit = remaining_paid

    return {
        "opening_unpaid": opening_unpaid,
        "unpaid_months": unpaid_months,
        "month_statuses": month_statuses,
        "total_due": total_due,
        "advance_credit": advance_credit,
    }


def build_state(role: str, selected_month: str | None = None) -> dict:
    conn = get_db()
    settings = dict(conn.execute("SELECT * FROM settings WHERE id = 1").fetchone())
    ym_now = current_ym()
    view_month = selected_month or ym_now
    start_month = settings["start_month"]
    if view_month < start_month:
        view_month = start_month

    months = iter_months(start_month, max(ym_now, view_month))
    monthly_fee = settings["monthly_fee"]

    flats_rows = conn.execute("SELECT * FROM flats ORDER BY sort_order, flat_number").fetchall()
    payments_rows = conn.execute(
        "SELECT * FROM payments ORDER BY paid_at DESC, id DESC"
    ).fetchall()
    pending_claims = [
        dict(r)
        for r in conn.execute(
            """
            SELECT c.*, f.flat_number
            FROM payment_claims c
            JOIN flats f ON f.id = c.flat_id
            WHERE c.status = 'pending'
            ORDER BY c.id DESC
            """
        ).fetchall()
    ]
    pending_by_flat: dict[int, int] = {}
    for c in pending_claims:
        pending_by_flat[c["flat_id"]] = pending_by_flat.get(c["flat_id"], 0) + c["amount"]

    payments_by_flat: dict[int, list[dict]] = {}
    total_paid_by_flat: dict[int, int] = {}
    for p in payments_rows:
        pd = dict(p)
        fid = pd["flat_id"]
        payments_by_flat.setdefault(fid, []).append(pd)
        total_paid_by_flat[fid] = total_paid_by_flat.get(fid, 0) + pd["amount"]

    flats_data = []
    total_outstanding_dues = 0
    for f in flats_rows:
        fid = f["id"]
        paid = total_paid_by_flat.get(fid, 0)
        dues = compute_flat_dues(f, paid, months, monthly_fee)
        total_outstanding_dues += dues["total_due"]
        flats_data.append(
            {
                "id": fid,
                "flat_number": f["flat_number"],
                "occupancy_type": f["occupancy_type"],
                "owner_name": f["owner_name"],
                "tenant_name": f["tenant_name"],
                "opening_due_amount": f["opening_due_amount"],
                "total_paid": paid,
                "total_due": dues["total_due"],
                "old_due": dues["opening_unpaid"]
                + sum(m["due"] for m in dues["unpaid_months"] if m["month"] < view_month),
                "opening_unpaid": dues["opening_unpaid"],
                "unpaid_months": dues["unpaid_months"],
                "view_month_status": dues["month_statuses"].get(view_month, "unpaid"),
                "advance_credit": dues["advance_credit"],
                "pending_claim_amount": pending_by_flat.get(fid, 0),
                "recent_payments": payments_by_flat.get(fid, [])[:15],
            }
        )

    # Monthly fund passbook calculations
    monthly_expenses_all = [
        dict(r)
        for r in conn.execute(
            "SELECT * FROM expenses WHERE fund = 'monthly' ORDER BY expense_date DESC, id DESC"
        ).fetchall()
    ]

    # Cumulative monthly balance up to view_month
    collected_before_view = sum(
        p["amount"] for p in payments_rows if p["paid_at"][:7] < view_month
    )
    collected_in_view = sum(
        p["amount"] for p in payments_rows if p["paid_at"][:7] == view_month
    )
    collected_all_time = sum(p["amount"] for p in payments_rows)

    spent_before_view = sum(
        e["amount"] for e in monthly_expenses_all if e["month"] < view_month
    )
    spent_in_view = sum(
        e["amount"] for e in monthly_expenses_all if e["month"] == view_month
    )
    spent_all_time = sum(e["amount"] for e in monthly_expenses_all)

    opening_for_view = (
        settings["monthly_opening_balance"] + collected_before_view - spent_before_view
    )
    closing_for_view = opening_for_view + collected_in_view - spent_in_view
    current_monthly_balance = (
        settings["monthly_opening_balance"] + collected_all_time - spent_all_time
    )

    # Drives
    if role == "tenant":
        drives_rows = conn.execute(
            "SELECT * FROM drives WHERE visibility = 'all' ORDER BY id DESC"
        ).fetchall()
    else:
        drives_rows = conn.execute("SELECT * FROM drives ORDER BY id DESC").fetchall()

    drives_data = []
    for d in drives_rows:
        did = d["id"]
        dp_rows = [
            dict(r)
            for r in conn.execute(
                "SELECT dp.*, f.flat_number FROM drive_payments dp JOIN flats f ON f.id = dp.flat_id WHERE dp.drive_id = ? ORDER BY dp.paid_at DESC, dp.id DESC",
                (did,),
            ).fetchall()
        ]
        de_rows = [
            dict(r)
            for r in conn.execute(
                "SELECT * FROM drive_expenses WHERE drive_id = ? ORDER BY expense_date DESC, id DESC",
                (did,),
            ).fetchall()
        ]
        paid_by_flat_drive: dict[int, int] = {}
        for dp in dp_rows:
            paid_by_flat_drive[dp["flat_id"]] = (
                paid_by_flat_drive.get(dp["flat_id"], 0) + dp["amount"]
            )
        flat_statuses = []
        for f in flats_rows:
            p_amt = paid_by_flat_drive.get(f["id"], 0)
            flat_statuses.append(
                {
                    "flat_id": f["id"],
                    "flat_number": f["flat_number"],
                    "paid_amount": p_amt,
                    "due_amount": max(0, d["amount_per_flat"] - p_amt),
                    "status": "paid"
                    if p_amt >= d["amount_per_flat"]
                    else ("partial" if p_amt > 0 else "unpaid"),
                }
            )
        total_collected_drive = sum(dp["amount"] for dp in dp_rows)
        total_spent_drive = sum(de["amount"] for de in de_rows)
        drives_data.append(
            {
                "id": did,
                "title": d["title"],
                "amount_per_flat": d["amount_per_flat"],
                "visibility": d["visibility"],
                "status": d["status"],
                "created_at": d["created_at"],
                "total_collected": total_collected_drive,
                "total_spent": total_spent_drive,
                "balance": total_collected_drive - total_spent_drive,
                "flat_statuses": flat_statuses,
                "payments": dp_rows,
                "expenses": de_rows,
            }
        )

    # Corpus (ONLY for admin)
    corpus_data = None
    if role == "admin":
        inflows = [
            dict(r)
            for r in conn.execute(
                "SELECT * FROM corpus_inflows ORDER BY inflow_date DESC, id DESC"
            ).fetchall()
        ]
        corpus_expenses = [
            dict(r)
            for r in conn.execute(
                "SELECT * FROM expenses WHERE fund = 'corpus' ORDER BY expense_date DESC, id DESC"
            ).fetchall()
        ]
        total_inflows = sum(i["amount"] for i in inflows)
        total_corpus_spent = sum(e["amount"] for e in corpus_expenses)
        corpus_balance = (
            settings["corpus_opening_balance"] + total_inflows - total_corpus_spent
        )
        corpus_data = {
            "opening_balance": settings["corpus_opening_balance"],
            "total_inflows": total_inflows,
            "total_spent": total_corpus_spent,
            "current_balance": corpus_balance,
            "inflows": inflows,
            "expenses": corpus_expenses,
        }

    # Sanitize settings for non-admins
    public_settings = {
        "building_name": settings["building_name"],
        "monthly_fee": settings["monthly_fee"],
        "monthly_opening_balance": settings["monthly_opening_balance"],
        "start_month": settings["start_month"],
        "setup_complete": bool(settings["setup_complete"]),
    }
    if role == "admin":
        public_settings["corpus_opening_balance"] = settings["corpus_opening_balance"]
        public_settings["tenant_pin"] = settings["tenant_pin"]
        public_settings["owner_pin"] = settings["owner_pin"]
        public_settings["admin_pin"] = settings["admin_pin"]

    conn.close()

    return {
        "role": role,
        "view_month": view_month,
        "available_months": months,
        "settings": public_settings,
        "monthly_summary": {
            "opening_balance": opening_for_view,
            "collected": collected_in_view,
            "spent": spent_in_view,
            "closing_balance": closing_for_view,
            "current_balance": current_monthly_balance,
            "total_outstanding_dues": total_outstanding_dues,
        },
        "flats": flats_data,
        "pending_claims": pending_claims,
        "monthly_expenses": [
            e for e in monthly_expenses_all if e["month"] == view_month
        ],
        "drives": drives_data,
        "corpus": corpus_data,
    }


class AppHandler(BaseHTTPRequestHandler):
    def log_message(self, format, *args):
        # Clean concise server logs
        pass

    def _send_json(self, status: int, data: dict) -> None:
        body = json.dumps(data).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def _read_json(self) -> dict:
        length = int(self.headers.get("Content-Length", "0"))
        raw = self.rfile.read(length) if length > 0 else b"{}"
        return json.loads(raw.decode("utf-8"))

    def _require_role(self, allowed: tuple[str, ...]) -> str | None:
        auth = self.headers.get("Authorization", "")
        token = auth[7:] if auth.startswith("Bearer ") else ""
        role = verify_token(token)
        if not role:
            self._send_json(HTTPStatus.UNAUTHORIZED, {"error": "Unauthorized"})
            return None
        if role not in allowed:
            self._send_json(HTTPStatus.FORBIDDEN, {"error": "Forbidden"})
            return None
        return role

    def do_GET(self):
        parsed = urllib.parse.urlparse(self.path)
        path = parsed.path

        if path == "/api/public-info":
            conn = get_db()
            row = conn.execute(
                "SELECT building_name, setup_complete FROM settings WHERE id = 1"
            ).fetchone()
            conn.close()
            self._send_json(
                HTTPStatus.OK,
                {
                    "building_name": row["building_name"],
                    "setup_complete": bool(row["setup_complete"]),
                },
            )
            return

        if path == "/api/state":
            role = self._require_role(("tenant", "owner", "admin"))
            if not role:
                return
            qs = urllib.parse.parse_qs(parsed.query)
            month = qs.get("month", [None])[0]
            self._send_json(HTTPStatus.OK, build_state(role, month))
            return

        # Serve static files
        if path == "/":
            file_path = STATIC_DIR / "index.html"
        else:
            rel = path.lstrip("/")
            file_path = (STATIC_DIR / rel).resolve()
            if not str(file_path).startswith(str(STATIC_DIR.resolve())):
                self.send_error(HTTPStatus.FORBIDDEN)
                return

        if not file_path.exists() or not file_path.is_file():
            self.send_error(HTTPStatus.NOT_FOUND)
            return

        ext = file_path.suffix.lower()
        content_types = {
            ".html": "text/html; charset=utf-8",
            ".css": "text/css; charset=utf-8",
            ".js": "application/javascript; charset=utf-8",
            ".json": "application/json; charset=utf-8",
            ".svg": "image/svg+xml",
            ".png": "image/png",
        }
        ctype = content_types.get(ext, "application/octet-stream")
        data = file_path.read_bytes()
        self.send_response(HTTPStatus.OK)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_POST(self):
        parsed = urllib.parse.urlparse(self.path)
        path = parsed.path

        try:
            body = self._read_json()
        except Exception:
            self._send_json(HTTPStatus.BAD_REQUEST, {"error": "Invalid JSON"})
            return

        if path == "/api/auth":
            pin = str(body.get("pin", "")).strip()
            conn = get_db()
            s = conn.execute(
                "SELECT tenant_pin, owner_pin, admin_pin FROM settings WHERE id = 1"
            ).fetchone()
            conn.close()
            role = None
            if pin == s["admin_pin"]:
                role = "admin"
            elif pin == s["owner_pin"]:
                role = "owner"
            elif pin == s["tenant_pin"]:
                role = "tenant"

            if not role:
                self._send_json(HTTPStatus.UNAUTHORIZED, {"error": "Invalid passcode"})
                return
            self._send_json(HTTPStatus.OK, {"role": role, "token": sign_token(role)})
            return

        if path == "/api/payments":
            if not self._require_role(("admin",)):
                return
            flat_id = int(body["flat_id"])
            amount = int(body["amount"])
            mode = body.get("mode", "UPI")
            paid_at = body.get("paid_at") or date.today().isoformat()
            note = body.get("note", "").strip()
            if amount <= 0:
                self._send_json(HTTPStatus.BAD_REQUEST, {"error": "Amount must be > 0"})
                return

            conn = get_db()
            flat = conn.execute("SELECT * FROM flats WHERE id = ?", (flat_id,)).fetchone()
            if not flat:
                conn.close()
                self._send_json(HTTPStatus.NOT_FOUND, {"error": "Flat not found"})
                return

            paid_by_role = body.get("paid_by_role") or (
                "Tenant" if flat["occupancy_type"] == "rented" else "Owner"
            )
            paid_by_name = body.get("paid_by_name") or (
                flat["tenant_name"] if paid_by_role == "Tenant" else flat["owner_name"]
            )
            conn.execute(
                """
                INSERT INTO payments (flat_id, amount, paid_at, mode, paid_by_role, paid_by_name, note, created_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    flat_id,
                    amount,
                    paid_at,
                    mode,
                    paid_by_role,
                    paid_by_name,
                    note,
                    datetime.utcnow().isoformat(),
                ),
            )
            conn.commit()
            conn.close()
            self._send_json(HTTPStatus.CREATED, {"ok": True})
            return

        if path == "/api/claims":
            role = self._require_role(("tenant", "owner", "admin"))
            if not role:
                return
            flat_id = int(body["flat_id"])
            amount = int(body["amount"])
            mode = body.get("mode", "UPI")
            paid_at = body.get("paid_at") or date.today().isoformat()
            note = body.get("note", "").strip()
            if amount <= 0:
                self._send_json(HTTPStatus.BAD_REQUEST, {"error": "Amount must be > 0"})
                return
            conn = get_db()
            flat = conn.execute("SELECT * FROM flats WHERE id = ?", (flat_id,)).fetchone()
            if not flat:
                conn.close()
                self._send_json(HTTPStatus.NOT_FOUND, {"error": "Flat not found"})
                return
            paid_by_role = body.get("paid_by_role") or (
                "Owner" if role == "owner" else ("Tenant" if flat["occupancy_type"] == "rented" else "Owner")
            )
            paid_by_name = body.get("paid_by_name") or (
                flat["tenant_name"] if paid_by_role == "Tenant" else flat["owner_name"]
            )
            conn.execute(
                """
                INSERT INTO payment_claims (flat_id, amount, mode, paid_by_role, paid_by_name, paid_at, note, status, created_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', ?)
                """,
                (flat_id, amount, mode, paid_by_role, paid_by_name, paid_at, note, datetime.utcnow().isoformat()),
            )
            conn.commit()
            conn.close()
            self._send_json(HTTPStatus.CREATED, {"ok": True})
            return

        if path.startswith("/api/claims/") and path.endswith("/approve"):
            if not self._require_role(("admin",)):
                return
            cid = int(path.split("/")[3])
            conn = get_db()
            claim = conn.execute(
                "SELECT * FROM payment_claims WHERE id = ? AND status = 'pending'", (cid,)
            ).fetchone()
            if not claim:
                conn.close()
                self._send_json(HTTPStatus.NOT_FOUND, {"error": "Pending claim not found"})
                return
            conn.execute("UPDATE payment_claims SET status = 'approved' WHERE id = ?", (cid,))
            conn.execute(
                """
                INSERT INTO payments (flat_id, amount, paid_at, mode, paid_by_role, paid_by_name, note, created_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    claim["flat_id"],
                    claim["amount"],
                    claim["paid_at"],
                    claim["mode"],
                    claim["paid_by_role"],
                    claim["paid_by_name"],
                    claim["note"],
                    datetime.utcnow().isoformat(),
                ),
            )
            conn.commit()
            conn.close()
            self._send_json(HTTPStatus.OK, {"ok": True})
            return

        if path.startswith("/api/claims/") and path.endswith("/reject"):
            if not self._require_role(("admin",)):
                return
            cid = int(path.split("/")[3])
            conn = get_db()
            conn.execute("UPDATE payment_claims SET status = 'rejected' WHERE id = ?", (cid,))
            conn.commit()
            conn.close()
            self._send_json(HTTPStatus.OK, {"ok": True})
            return

        if path == "/api/expenses":
            if not self._require_role(("admin",)):
                return
            fund = body.get("fund", "monthly")
            if fund not in ("monthly", "corpus"):
                self._send_json(HTTPStatus.BAD_REQUEST, {"error": "Invalid fund"})
                return
            amount = int(body["amount"])
            category = body.get("category", "Other").strip() or "Other"
            description = body.get("description", "").strip()
            expense_date = body.get("expense_date") or date.today().isoformat()
            month = body.get("month") or expense_date[:7]
            if amount <= 0:
                self._send_json(HTTPStatus.BAD_REQUEST, {"error": "Amount must be > 0"})
                return
            conn = get_db()
            conn.execute(
                """
                INSERT INTO expenses (fund, month, category, amount, description, expense_date, created_at)
                VALUES (?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    fund,
                    month,
                    category,
                    amount,
                    description,
                    expense_date,
                    datetime.utcnow().isoformat(),
                ),
            )
            conn.commit()
            conn.close()
            self._send_json(HTTPStatus.CREATED, {"ok": True})
            return

        if path == "/api/corpus/inflows":
            if not self._require_role(("admin",)):
                return
            amount = int(body["amount"])
            description = body.get("description", "").strip() or "Corpus Addition"
            inflow_date = body.get("inflow_date") or date.today().isoformat()
            if amount <= 0:
                self._send_json(HTTPStatus.BAD_REQUEST, {"error": "Amount must be > 0"})
                return
            conn = get_db()
            conn.execute(
                """
                INSERT INTO corpus_inflows (description, amount, inflow_date, created_at)
                VALUES (?, ?, ?, ?)
                """,
                (description, amount, inflow_date, datetime.utcnow().isoformat()),
            )
            conn.commit()
            conn.close()
            self._send_json(HTTPStatus.CREATED, {"ok": True})
            return

        if path == "/api/drives":
            if not self._require_role(("admin",)):
                return
            title = body.get("title", "").strip()
            amount_per_flat = int(body["amount_per_flat"])
            visibility = body.get("visibility", "owners")
            if not title or amount_per_flat <= 0 or visibility not in ("owners", "all"):
                self._send_json(HTTPStatus.BAD_REQUEST, {"error": "Invalid drive data"})
                return
            conn = get_db()
            conn.execute(
                """
                INSERT INTO drives (title, amount_per_flat, visibility, status, created_at)
                VALUES (?, ?, ?, 'active', ?)
                """,
                (title, amount_per_flat, visibility, datetime.utcnow().isoformat()),
            )
            conn.commit()
            conn.close()
            self._send_json(HTTPStatus.CREATED, {"ok": True})
            return

        if path.startswith("/api/drives/") and path.endswith("/payments"):
            if not self._require_role(("admin",)):
                return
            drive_id = int(path.split("/")[3])
            flat_id = int(body["flat_id"])
            amount = int(body["amount"])
            mode = body.get("mode", "UPI")
            paid_at = body.get("paid_at") or date.today().isoformat()
            conn = get_db()
            flat = conn.execute("SELECT * FROM flats WHERE id = ?", (flat_id,)).fetchone()
            if not flat:
                conn.close()
                self._send_json(HTTPStatus.NOT_FOUND, {"error": "Flat not found"})
                return
            paid_by_name = body.get("paid_by_name") or (
                flat["tenant_name"]
                if flat["occupancy_type"] == "rented" and flat["tenant_name"]
                else flat["owner_name"]
            )
            conn.execute(
                """
                INSERT INTO drive_payments (drive_id, flat_id, amount, mode, paid_by_name, paid_at)
                VALUES (?, ?, ?, ?, ?, ?)
                """,
                (drive_id, flat_id, amount, mode, paid_by_name, paid_at),
            )
            conn.commit()
            conn.close()
            self._send_json(HTTPStatus.CREATED, {"ok": True})
            return

        if path.startswith("/api/drives/") and path.endswith("/expenses"):
            if not self._require_role(("admin",)):
                return
            drive_id = int(path.split("/")[3])
            description = body.get("description", "").strip() or "Drive Expense"
            amount = int(body["amount"])
            expense_date = body.get("expense_date") or date.today().isoformat()
            conn = get_db()
            conn.execute(
                """
                INSERT INTO drive_expenses (drive_id, description, amount, expense_date)
                VALUES (?, ?, ?, ?)
                """,
                (drive_id, description, amount, expense_date),
            )
            conn.commit()
            conn.close()
            self._send_json(HTTPStatus.CREATED, {"ok": True})
            return

        if path == "/api/setup":
            if not self._require_role(("admin",)):
                return
            conn = get_db()
            cur = conn.cursor()
            cur.execute(
                """
                UPDATE settings
                SET building_name = ?,
                    monthly_fee = ?,
                    monthly_opening_balance = ?,
                    corpus_opening_balance = ?,
                    start_month = ?,
                    tenant_pin = ?,
                    owner_pin = ?,
                    admin_pin = ?,
                    setup_complete = 1
                WHERE id = 1
                """,
                (
                    body["building_name"].strip(),
                    int(body.get("monthly_fee", 1500)),
                    int(body.get("monthly_opening_balance", 0)),
                    int(body.get("corpus_opening_balance", 0)),
                    body.get("start_month") or current_ym(),
                    str(body["tenant_pin"]).strip(),
                    str(body["owner_pin"]).strip(),
                    str(body["admin_pin"]).strip(),
                ),
            )
            if body.get("replace_flats"):
                cur.execute("DELETE FROM flats")
                for idx, item in enumerate(body.get("flats", []), start=1):
                    cur.execute(
                        """
                        INSERT INTO flats (flat_number, occupancy_type, owner_name, tenant_name, opening_due_amount, sort_order)
                        VALUES (?, ?, ?, ?, ?, ?)
                        """,
                        (
                            item["flat_number"].strip(),
                            item["occupancy_type"],
                            item.get("owner_name", "").strip(),
                            item.get("tenant_name", "").strip(),
                            int(item.get("opening_due_amount", 0)),
                            idx,
                        ),
                    )
            else:
                for idx, item in enumerate(body.get("flats", []), start=1):
                    if item.get("id"):
                        cur.execute(
                            """
                            UPDATE flats
                            SET flat_number = ?, occupancy_type = ?, owner_name = ?, tenant_name = ?, opening_due_amount = ?, sort_order = ?
                            WHERE id = ?
                            """,
                            (
                                item["flat_number"].strip(),
                                item["occupancy_type"],
                                item.get("owner_name", "").strip(),
                                item.get("tenant_name", "").strip(),
                                int(item.get("opening_due_amount", 0)),
                                idx,
                                int(item["id"]),
                            ),
                        )
                    else:
                        cur.execute(
                            """
                            INSERT INTO flats (flat_number, occupancy_type, owner_name, tenant_name, opening_due_amount, sort_order)
                            VALUES (?, ?, ?, ?, ?, ?)
                            """,
                            (
                                item["flat_number"].strip(),
                                item["occupancy_type"],
                                item.get("owner_name", "").strip(),
                                item.get("tenant_name", "").strip(),
                                int(item.get("opening_due_amount", 0)),
                                idx,
                            ),
                        )
            conn.commit()
            conn.close()
            self._send_json(HTTPStatus.OK, {"ok": True})
            return

        if path == "/api/flats":
            if not self._require_role(("admin",)):
                return
            flat_number = body.get("flat_number", "").strip()
            if not flat_number:
                self._send_json(HTTPStatus.BAD_REQUEST, {"error": "Flat number is required"})
                return
            conn = get_db()
            max_sort = conn.execute("SELECT COALESCE(MAX(sort_order), 0) AS m FROM flats").fetchone()["m"]
            try:
                conn.execute(
                    """
                    INSERT INTO flats (flat_number, occupancy_type, owner_name, tenant_name, opening_due_amount, sort_order)
                    VALUES (?, ?, ?, ?, ?, ?)
                    """,
                    (
                        flat_number,
                        body.get("occupancy_type", "rented"),
                        body.get("owner_name", "").strip(),
                        body.get("tenant_name", "").strip(),
                        int(body.get("opening_due_amount", 0)),
                        max_sort + 1,
                    ),
                )
                conn.commit()
            except Exception as exc:
                conn.close()
                self._send_json(HTTPStatus.BAD_REQUEST, {"error": str(exc)})
                return
            conn.close()
            self._send_json(HTTPStatus.CREATED, {"ok": True})
            return

        self._send_json(HTTPStatus.NOT_FOUND, {"error": "Not found"})

    def do_PUT(self):
        parsed = urllib.parse.urlparse(self.path)
        path = parsed.path

        try:
            body = self._read_json()
        except Exception:
            self._send_json(HTTPStatus.BAD_REQUEST, {"error": "Invalid JSON"})
            return

        if path.startswith("/api/flats/"):
            role = self._require_role(("owner", "admin"))
            if not role:
                return
            flat_id = int(path.split("/")[3])
            conn = get_db()
            existing = conn.execute("SELECT opening_due_amount FROM flats WHERE id = ?", (flat_id,)).fetchone()
            if not existing:
                conn.close()
                self._send_json(HTTPStatus.NOT_FOUND, {"error": "Flat not found"})
                return
            opening_due = (
                int(body.get("opening_due_amount", existing["opening_due_amount"]))
                if role == "admin"
                else existing["opening_due_amount"]
            )
            conn.execute(
                """
                UPDATE flats
                SET occupancy_type = ?, owner_name = ?, tenant_name = ?, opening_due_amount = ?
                WHERE id = ?
                """,
                (
                    body["occupancy_type"],
                    body.get("owner_name", "").strip(),
                    body.get("tenant_name", "").strip(),
                    opening_due,
                    flat_id,
                ),
            )
            conn.commit()
            conn.close()
            self._send_json(HTTPStatus.OK, {"ok": True})
            return

        if path.startswith("/api/expenses/"):
            if not self._require_role(("admin",)):
                return
            eid = int(path.split("/")[3])
            amount = int(body["amount"])
            category = body.get("category", "Other").strip() or "Other"
            description = body.get("description", "").strip()
            expense_date = body.get("expense_date") or date.today().isoformat()
            month = body.get("month") or expense_date[:7]
            if amount <= 0:
                self._send_json(HTTPStatus.BAD_REQUEST, {"error": "Amount must be > 0"})
                return
            conn = get_db()
            conn.execute(
                """
                UPDATE expenses
                SET month = ?, category = ?, amount = ?, description = ?, expense_date = ?
                WHERE id = ?
                """,
                (month, category, amount, description, expense_date, eid),
            )
            conn.commit()
            conn.close()
            self._send_json(HTTPStatus.OK, {"ok": True})
            return

        if path == "/api/settings/pins":
            if not self._require_role(("admin",)):
                return
            t_pin = str(body["tenant_pin"]).strip()
            o_pin = str(body["owner_pin"]).strip()
            a_pin = str(body["admin_pin"]).strip()
            if len({t_pin, o_pin, a_pin}) < 3:
                self._send_json(
                    HTTPStatus.BAD_REQUEST,
                    {"error": "All 3 passcodes must be unique"},
                )
                return
            conn = get_db()
            conn.execute(
                "UPDATE settings SET tenant_pin = ?, owner_pin = ?, admin_pin = ? WHERE id = 1",
                (t_pin, o_pin, a_pin),
            )
            conn.commit()
            conn.close()
            self._send_json(HTTPStatus.OK, {"ok": True})
            return

        self._send_json(HTTPStatus.NOT_FOUND, {"error": "Not found"})

    def do_DELETE(self):
        parsed = urllib.parse.urlparse(self.path)
        path = parsed.path

        if path.startswith("/api/payments/"):
            if not self._require_role(("admin",)):
                return
            pid = int(path.split("/")[3])
            conn = get_db()
            conn.execute("DELETE FROM payments WHERE id = ?", (pid,))
            conn.commit()
            conn.close()
            self._send_json(HTTPStatus.OK, {"ok": True})
            return

        if path.startswith("/api/expenses/"):
            if not self._require_role(("admin",)):
                return
            eid = int(path.split("/")[3])
            conn = get_db()
            conn.execute("DELETE FROM expenses WHERE id = ?", (eid,))
            conn.commit()
            conn.close()
            self._send_json(HTTPStatus.OK, {"ok": True})
            return

        if path.startswith("/api/flats/"):
            if not self._require_role(("admin",)):
                return
            fid = int(path.split("/")[3])
            conn = get_db()
            conn.execute("DELETE FROM flats WHERE id = ?", (fid,))
            conn.commit()
            conn.close()
            self._send_json(HTTPStatus.OK, {"ok": True})
            return

        self._send_json(HTTPStatus.NOT_FOUND, {"error": "Not found"})


def main():
    init_db()
    port = int(os.environ.get("PORT", "8080"))
    server = ThreadingHTTPServer(("0.0.0.0", port), AppHandler)
    print(f"Apartment Tracker running at http://localhost:{port}")
    server.serve_forever()


if __name__ == "__main__":
    main()
