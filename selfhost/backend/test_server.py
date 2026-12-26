#!/usr/bin/env python3
"""End-to-end HTTP + persistence tests for the self-hosted PokéRogue backend."""

from __future__ import annotations

import json
import sqlite3
import tempfile
import threading
import unittest
import urllib.error
import urllib.parse
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from server import PokerogueHTTPServer, PokerogueStore


class PokerogueBackendTest(unittest.TestCase):
    def setUp(self) -> None:
        self._tmpdir = tempfile.TemporaryDirectory()
        self.db_path = Path(self._tmpdir.name) / "test.db"
        self._start_server()

    def tearDown(self) -> None:
        self._stop_server()
        self._tmpdir.cleanup()

    def _start_server(self) -> None:
        self.store = PokerogueStore(self.db_path)
        self.httpd = PokerogueHTTPServer(("127.0.0.1", 0), self.store)
        self.port = self.httpd.server_address[1]
        self.base = f"http://127.0.0.1:{self.port}"
        self._thread = threading.Thread(target=self.httpd.serve_forever, daemon=True)
        self._thread.start()

    def _stop_server(self) -> None:
        self.httpd.shutdown()
        self.httpd.server_close()
        self._thread.join(timeout=2)

    def _req_raw(
        self,
        method: str,
        path: str,
        *,
        token: str = "",
        cookie: str = "",
        extra_headers: dict[str, str] | None = None,
        form: dict[str, str] | None = None,
        json_body: object | None = None,
        raw_body: str | None = None,
    ) -> tuple[int, dict[str, str], bytes]:
        headers: dict[str, str] = {"PKR-Client-Version": "1.12.3.3"}
        if token:
            headers["Authorization"] = token
        if cookie:
            headers["Cookie"] = cookie
        if extra_headers:
            headers.update(extra_headers)
        data: bytes | None = None
        if form is not None:
            data = urllib.parse.urlencode(form).encode("utf-8")
            headers["Content-Type"] = "application/x-www-form-urlencoded"
        elif json_body is not None:
            data = json.dumps(json_body).encode("utf-8")
            headers["Content-Type"] = "application/json"
        elif raw_body is not None:
            data = raw_body.encode("utf-8")
            headers["Content-Type"] = "application/json"

        req = urllib.request.Request(self.base + path, data=data, headers=headers, method=method)
        try:
            with urllib.request.urlopen(req, timeout=5) as resp:
                return resp.status, {k.lower(): v for k, v in resp.headers.items()}, resp.read()
        except urllib.error.HTTPError as exc:
            try:
                return exc.code, {k.lower(): v for k, v in exc.headers.items()}, exc.read()
            finally:
                exc.close()

    def _req(
        self,
        method: str,
        path: str,
        *,
        token: str = "",
        cookie: str = "",
        extra_headers: dict[str, str] | None = None,
        form: dict[str, str] | None = None,
        json_body: object | None = None,
        raw_body: str | None = None,
    ) -> tuple[int, str]:
        st, _, body = self._req_raw(
            method,
            path,
            token=token,
            cookie=cookie,
            extra_headers=extra_headers,
            form=form,
            json_body=json_body,
            raw_body=raw_body,
        )
        return st, body.decode("utf-8", errors="replace")

    def test_full_account_and_save_lifecycle_survives_restart(self) -> None:
        # 1. Public endpoints work both with and without /api prefix
        st, body = self._req("GET", "/api/health")
        self.assertEqual(st, 200)
        self.assertTrue(json.loads(body)["ok"])

        st, body = self._req("GET", "/api/game/titlestats")
        self.assertEqual(st, 200)
        self.assertEqual(json.loads(body), {"playerCount": 0, "battleCount": 0})

        st, seed = self._req("GET", "/api/daily/seed")
        self.assertEqual(st, 200)
        self.assertTrue(len(seed) >= 12)

        # 2. Missing auth on /account/info returns 400 (triggers LoginPhase login/register modal)
        st, _ = self._req("GET", "/api/account/info")
        self.assertEqual(st, 400)

        # 3. Bad token returns 401 (triggers cookie cleanup & reset)
        st, _ = self._req("GET", "/api/account/info", token="deadbeef")
        self.assertEqual(st, 401)

        # 4. Register validation & duplicate error messages match frontend constants
        st, body = self._req("POST", "/api/account/register", form={"username": "a", "password": "secret123"})
        self.assertEqual((st, body), (400, "invalid username"))

        st, body = self._req("POST", "/api/account/register", form={"username": "ash", "password": "123"})
        self.assertEqual((st, body), (400, "invalid password"))

        st, body = self._req("POST", "/api/account/register", form={"username": "Ash", "password": "pikachu123"})
        self.assertEqual((st, body), (200, ""))

        st, body = self._req("POST", "/api/account/register", form={"username": "ash", "password": "pikachu123"})
        self.assertEqual((st, body), (400, "failed to add account record"))

        # 5. Login failure strings match frontend constants
        st, body = self._req("POST", "/api/account/login", form={"username": "misty", "password": "pikachu123"})
        self.assertEqual((st, body), (400, "account doesn't exist"))

        st, body = self._req("POST", "/api/account/login", form={"username": "Ash", "password": "wrongpass"})
        self.assertEqual((st, body), (400, "password doesn't match"))

        # 6. Successful login returns token & account info works
        st, body = self._req("POST", "/api/account/login", form={"username": "ash", "password": "pikachu123"})
        self.assertEqual(st, 200)
        token = json.loads(body)["token"]
        self.assertEqual(len(token), 64)

        st, body = self._req("GET", "/api/account/info", token=token)
        self.assertEqual(st, 200)
        info = json.loads(body)
        self.assertEqual(info["username"], "Ash")
        self.assertEqual(info["lastSessionSlot"], -1)
        self.assertFalse(info["hasAdminRole"])
        self.assertTrue(info["supportsDuo"])
        self.assertTrue(info["supportsDuel"])
        self.assertTrue(info["supportsDreamPartner"])

        # 7. Brand new user has 404 system save & "save does not exist" session save
        csid1 = "sessionA000000000000000000000001"
        st, _ = self._req("GET", f"/api/savedata/system/get?clientSessionId={csid1}", token=token)
        self.assertEqual(st, 404)

        st, body = self._req("GET", f"/api/savedata/session/get?slot=0&clientSessionId={csid1}", token=token)
        self.assertEqual((st, body), (404, "save does not exist"))

        # 8. Save system + updateall return empty string on success (required by game-data.ts)
        sys_save = {"trainerId": 1234, "secretId": 5678, "timestamp": 1700000000000, "dexData": {}}
        st, body = self._req(
            "POST",
            f"/api/savedata/system/update?clientSessionId={csid1}",
            token=token,
            json_body=sys_save,
        )
        self.assertEqual((st, body), (200, ""))

        sess_save = {"seed": "abc", "waveIndex": 5, "gameMode": 0, "timestamp": 1700000000100}
        st, body = self._req(
            "POST",
            "/api/savedata/updateall",
            token=token,
            json_body={
                "system": sys_save,
                "session": sess_save,
                "sessionSlotId": 2,
                "clientSessionId": csid1,
            },
        )
        self.assertEqual((st, body), (200, ""))

        # Verify lastSessionSlot updated to 2
        st, body = self._req("GET", "/api/account/info", token=token)
        self.assertEqual(json.loads(body)["lastSessionSlot"], 2)

        # 9. Restart server to verify SQLite durability
        self._stop_server()
        self._start_server()

        # Reload with a new tab (csid2) succeeds and claims active session
        csid2 = "sessionB000000000000000000000002"
        st, body = self._req("GET", f"/api/savedata/system/get?clientSessionId={csid2}", token=token)
        self.assertEqual(st, 200)
        self.assertEqual(json.loads(body)["trainerId"], 1234)

        st, body = self._req("GET", f"/api/savedata/session/get?slot=2&clientSessionId={csid2}", token=token)
        self.assertEqual(st, 200)
        self.assertEqual(json.loads(body)["waveIndex"], 5)

        # Old tab (csid1) verify & write detect stale session cleanly
        st, body = self._req("GET", f"/api/savedata/system/verify?clientSessionId={csid1}", token=token)
        self.assertEqual(st, 200)
        v = json.loads(body)
        self.assertFalse(v["valid"])
        self.assertEqual(v["systemData"]["trainerId"], 1234)

        st, body = self._req(
            "POST",
            f"/api/savedata/system/update?clientSessionId={csid1}",
            token=token,
            json_body=sys_save,
        )
        self.assertEqual((st, body), (400, "session out of date"))

        # 10. Daily run newclear + session clear + session delete
        daily_sess = {"seed": seed, "waveIndex": 50, "gameMode": 3, "timestamp": 1700000000200}
        st, body = self._req(
            "POST",
            f"/api/savedata/session/update?slot=1&trainerId=1234&secretId=5678&clientSessionId={csid2}",
            token=token,
            json_body=daily_sess,
        )
        self.assertEqual((st, body), (200, ""))

        st, body = self._req(
            "GET",
            f"/api/savedata/session/newclear?slot=1&isVictory=true&clientSessionId={csid2}",
            token=token,
        )
        self.assertEqual((st, json.loads(body)), (200, True))

        # Second daily victory for same seed returns False
        st, body = self._req(
            "GET",
            f"/api/savedata/session/newclear?slot=1&isVictory=true&clientSessionId={csid2}",
            token=token,
        )
        self.assertEqual((st, json.loads(body)), (200, False))

        st, body = self._req(
            "POST",
            f"/api/savedata/session/clear?slot=1&trainerId=1234&clientSessionId={csid2}",
            token=token,
            json_body=daily_sess,
        )
        self.assertEqual(st, 200)
        self.assertIn("success", json.loads(body))

        st, body = self._req("GET", f"/api/savedata/session/delete?slot=2&clientSessionId={csid2}", token=token)
        self.assertEqual((st, body), (200, ""))

        # 11. Password change & logout
        st, body = self._req("POST", "/api/account/changepw", token=token, form={"password": "newpass456"})
        self.assertEqual(st, 200)
        self.assertTrue(json.loads(body)["success"])

        st, _ = self._req("GET", "/api/account/logout", token=token)
        self.assertEqual(st, 200)

        st, _ = self._req("GET", "/api/account/info", token=token)
        self.assertEqual(st, 401)

        st, body = self._req("POST", "/api/account/login", form={"username": "ash", "password": "newpass456"})
        self.assertEqual(st, 200)
        self.assertEqual(len(json.loads(body)["token"]), 64)

    def test_web_admin_console_auth_controls_and_backup(self) -> None:
        csrf = {"X-Requested-With": "pokerogue-admin"}

        # Admin UI page renders
        st, html = self._req("GET", "/admin/")
        self.assertEqual(st, 200)
        self.assertIn("PokéRogue 管理后台", html)

        # Unauthenticated overview rejected
        st, _ = self._req("GET", "/admin/api/overview")
        self.assertEqual(st, 401)

        # Seed one regular user and one super admin
        self.assertEqual(self.store.register("player1", "pass1234", is_admin=False), (True, ""))
        self.assertEqual(self.store.register("rootadmin", "AdminPass99", is_admin=True), (True, ""))

        # Missing CSRF header rejected
        st, _ = self._req("POST", "/admin/api/login", json_body={"username": "rootadmin", "password": "AdminPass99"})
        self.assertEqual(st, 403)

        # Non-admin denied admin login
        st, _ = self._req(
            "POST",
            "/admin/api/login",
            extra_headers=csrf,
            json_body={"username": "player1", "password": "pass1234"},
        )
        self.assertEqual(st, 403)

        # Super admin login sets HttpOnly cookie
        st, hdrs, _ = self._req_raw(
            "POST",
            "/admin/api/login",
            extra_headers=csrf,
            json_body={"username": "rootadmin", "password": "AdminPass99"},
        )
        self.assertEqual(st, 200)
        set_cookie = hdrs.get("set-cookie", "")
        self.assertIn("pokerogue_admin_token=", set_cookie)
        self.assertIn("HttpOnly", set_cookie)
        self.assertIn("SameSite=Strict", set_cookie)
        admin_cookie = set_cookie.split(";", 1)[0]

        # Overview lists both accounts
        st, body = self._req("GET", "/admin/api/overview", cookie=admin_cookie)
        self.assertEqual(st, 200)
        ov = json.loads(body)
        self.assertEqual(ov["adminUsername"], "rootadmin")
        self.assertEqual(ov["stats"]["totalUsers"], 2)
        self.assertTrue(ov["stats"]["registrationEnabled"])

        # Close public registration -> public register blocked, admin create still works
        st, body = self._req(
            "POST",
            "/admin/api/settings",
            cookie=admin_cookie,
            extra_headers=csrf,
            json_body={"registrationEnabled": False},
        )
        self.assertEqual(st, 200)
        self.assertFalse(json.loads(body)["registrationEnabled"])

        st, body = self._req("POST", "/api/account/register", form={"username": "outsider", "password": "secret123"})
        self.assertEqual(st, 400)
        self.assertIn("closed", body)

        st, _ = self._req(
            "POST",
            "/admin/api/users",
            cookie=admin_cookie,
            extra_headers=csrf,
            json_body={"username": "invited_user", "password": "secret123", "hasAdminRole": False},
        )
        self.assertEqual(st, 200)

        # Cannot delete self or revoke own/last admin
        st, _ = self._req(
            "POST",
            "/admin/api/users/delete",
            cookie=admin_cookie,
            extra_headers=csrf,
            json_body={"username": "rootadmin"},
        )
        self.assertEqual(st, 400)

        st, _ = self._req(
            "POST",
            "/admin/api/users/toggle-admin",
            cookie=admin_cookie,
            extra_headers=csrf,
            json_body={"username": "rootadmin", "hasAdminRole": False},
        )
        self.assertEqual(st, 400)

        # Player1 saves data; admin can inspect, clear slot, reset password, kick, and delete
        st, body = self._req("POST", "/api/account/login", form={"username": "player1", "password": "pass1234"})
        p_token = json.loads(body)["token"]
        st, _ = self._req(
            "POST",
            "/api/savedata/updateall",
            token=p_token,
            json_body={
                "system": {"trainerId": 77, "secretId": 88, "timestamp": 1},
                "session": {"waveIndex": 12, "money": 500, "timestamp": 2},
                "sessionSlotId": 1,
                "clientSessionId": "c1",
            },
        )
        self.assertEqual(st, 200)

        st, body = self._req("GET", "/admin/api/users/saves?username=player1", cookie=admin_cookie)
        self.assertEqual(st, 200)
        saves = json.loads(body)
        self.assertEqual(saves["systemSave"]["trainerId"], 77)
        self.assertEqual(saves["sessionSaves"]["1"]["data"]["waveIndex"], 12)

        st, _ = self._req(
            "POST",
            "/admin/api/users/clear-slot",
            cookie=admin_cookie,
            extra_headers=csrf,
            json_body={"username": "player1", "slot": 1},
        )
        self.assertEqual(st, 200)

        st, body = self._req(
            "POST",
            "/admin/api/users/kick",
            cookie=admin_cookie,
            extra_headers=csrf,
            json_body={"username": "player1"},
        )
        self.assertEqual(st, 200)
        self.assertEqual(json.loads(body)["kickedSessions"], 1)

        st, _ = self._req("GET", "/api/account/info", token=p_token)
        self.assertEqual(st, 401)

        # Download consistent SQLite backup and verify contents
        st, hdrs, raw_db = self._req_raw("GET", "/admin/api/backup", cookie=admin_cookie)
        self.assertEqual(st, 200)
        self.assertIn("attachment", hdrs.get("content-disposition", ""))
        self.assertTrue(raw_db.startswith(b"SQLite format 3\x00"))
        backup_file = Path(self._tmpdir.name) / "downloaded.db"
        backup_file.write_bytes(raw_db)
        conn = sqlite3.connect(str(backup_file))
        try:
            cnt = conn.execute("SELECT COUNT(*) FROM accounts").fetchone()[0]
        finally:
            conn.close()
        self.assertEqual(cnt, 3)

        # Delete player1 succeeds
        st, _ = self._req(
            "POST",
            "/admin/api/users/delete",
            cookie=admin_cookie,
            extra_headers=csrf,
            json_body={"username": "player1"},
        )
        self.assertEqual(st, 200)

        # Admin logout invalidates cookie
        st, _ = self._req("POST", "/admin/api/logout", cookie=admin_cookie, extra_headers=csrf, json_body={})
        self.assertEqual(st, 200)
        st, _ = self._req("GET", "/admin/api/overview", cookie=admin_cookie)
        self.assertEqual(st, 401)

    def test_dream_partner_claim_is_permanent_across_saves(self) -> None:
        self.assertEqual(self.store.register("trainer", "pass1234"), (True, ""))
        token, _ = self.store.login("trainer", "pass1234")
        assert token is not None
        path = "/api/dream/claim"
        system = {"trainerId": 17, "timestamp": 100, "voucherCounts": {"1": 3}}

        def claim(answers, session="tab"):
            return self._req("POST", path, token=token, json_body={"answers": answers, "clientSessionId": session})

        def save(data, combined=False):
            if combined:
                url = "/api/savedata/updateall"
                data = {"system": data, "session": {"waveIndex": 12}, "sessionSlotId": 1, "clientSessionId": "tab"}
            else:
                url = "/api/savedata/system/update?clientSessionId=tab"
            return self._req("POST", url, token=token, json_body=data)

        self.assertEqual(self._req("POST", path, json_body={})[0], 401)
        status, body = claim([0, 1, 2])
        self.assertEqual((status, json.loads(body)), (409, {"error": "save does not exist"}))
        stale = (400, "session out of date")
        for combined in [False, True]:
            self.assertEqual(save(dict(system, dreamPartnerId=133), combined), stale)
        self.assertEqual(save(system), (200, ""))
        for answers in [None, [0, 1], [0, 1, 2, 3], [0, 0, True], [1.0, 2, 3], ["0", 1, 2], [-1, 0, 0], [0, 0, 4]]:
            self.assertEqual(claim(answers)[0], 400)
        for session in ["", "previous"]:
            status, body = claim([0, 1, 2], session)
            self.assertEqual((status, json.loads(body)), (409, {"error": "session out of date"}))

        # Even simultaneous answers from different requests can only bind once.
        choices = [[0, 1, 2], [3, 2, 0]]
        with ThreadPoolExecutor(max_workers=2) as workers:
            first, second = workers.map(claim, choices)
        self.assertEqual(first[0], 200)
        self.assertEqual(first, second)
        partner = json.loads(first[1])["dreamPartnerId"]
        pool = json.loads(Path(__file__).with_name("dream_pool.json").read_text(encoding="utf-8"))
        self.assertIn(partner, [species for species, *profile in pool if profile in choices])
        self._stop_server()
        self._start_server()
        self.assertEqual(claim([2, 2, 2]), first)
        status, body = self._req("GET", "/api/savedata/system/get?clientSessionId=tab", token=token)
        self.assertEqual(status, 200)
        stored = json.loads(body)
        self.assertGreater(stored["timestamp"], system["timestamp"])
        self.assertEqual(stored, dict(system, dreamPartnerId=partner, timestamp=stored["timestamp"]))
        for combined in [False, True]:
            self.assertEqual(save(system, combined), stale)
            self.assertEqual(save(dict(system, dreamPartnerId=partner + 1), combined), stale)
            self.assertEqual(save(dict(system, dreamPartnerId=None), combined), stale)
        self.assertEqual(self._req("GET", "/api/savedata/session/get?slot=1", token=token)[0], 404)
        self.assertEqual(save(stored), (200, ""))
        self.assertEqual(save(stored, True), (200, ""))

    def test_dream_partner_previews_and_two_confirmed_slots(self) -> None:
        self.assertEqual(self.store.register("trainer", "pass1234"), (True, ""))
        token, _ = self.store.login("trainer", "pass1234")
        assert token is not None
        system = {"trainerId": 17, "timestamp": 100, "voucherCounts": {"1": 3}}
        answers = [0, 0, 2]
        pool = json.loads(Path(__file__).with_name("dream_pool.json").read_text(encoding="utf-8"))
        candidates = {species for species, *profile in pool if profile == answers}

        def post(operation, slot, **data):
            payload = {"clientSessionId": "tab", "slot": slot, **data}
            status, body = self._req("POST", f"/api/dream/{operation}", token=token, json_body=payload)
            return status, json.loads(body)

        def preview(slot):
            status, data = post("preview", slot, answers=answers)
            self.assertEqual(status, 200)
            self.assertIn(data["dreamPartnerId"], candidates)
            return data["dreamPartnerId"]

        def confirm(slot, partner):
            return post("confirm", slot, dreamPartnerId=partner)

        def read(session="tab"):
            status, body = self._req("GET", f"/api/savedata/system/get?clientSessionId={session}", token=token)
            self.assertEqual(status, 200)
            return json.loads(body)

        def save(data, combined=False):
            if combined:
                url = "/api/savedata/updateall"
                data = {"system": data, "session": {"waveIndex": 8}, "sessionSlotId": 1, "clientSessionId": "tab"}
            else:
                url = "/api/savedata/system/update?clientSessionId=tab"
            return self._req("POST", url, token=token, json_body=data)

        for operation in ("preview", "confirm"):
            self.assertEqual(self._req("POST", f"/api/dream/{operation}", json_body={})[0], 401)
        self.assertEqual(post("preview", 1, answers=answers), (409, {"error": "save does not exist"}))
        self.assertEqual(save(system), (200, ""))
        for slot in (None, 0, True, 1.0, "2", 3):
            self.assertEqual(post("preview", slot, answers=answers)[0], 400)
            self.assertEqual(confirm(slot, 133)[0], 400)
        for partner in (None, 0, True, 133.0, "133", -1):
            self.assertEqual(confirm(1, partner)[0], 400)
        self.assertEqual(post("preview", 1, answers=[0, 0, False])[0], 400)
        self.assertEqual(post("preview", 1, answers=answers, clientSessionId="old")[0], 409)
        self.assertEqual(post("preview", 2, answers=answers)[0], 409)
        self.assertEqual(confirm(1, 133)[0], 409)

        # Viewing a candidate never mutates the save, and another session cannot use its preview.
        rejected = preview(1)
        self.assertEqual(read("other"), system)
        self.assertEqual(post("confirm", 1, dreamPartnerId=rejected, clientSessionId="other")[0], 409)
        self.assertEqual(confirm(1, rejected)[0], 409)
        self.assertEqual(read(), system)
        first = preview(1)
        self.assertNotEqual(first, rejected)
        self.assertEqual(confirm(1, rejected)[0], 409)
        self.assertEqual(confirm(2, first)[0], 409)
        self.assertEqual(read(), system)
        self.assertEqual(confirm(1, first), (200, {"dreamPartnerId": first}))
        original = read()
        self.assertEqual(original, dict(system, dreamPartnerId=first, timestamp=original["timestamp"]))
        self.assertEqual(confirm(1, rejected)[0], 409)
        self.assertEqual(post("preview", 1, answers=answers)[0], 409)
        for combined in (False, True):
            self.assertEqual(save(dict(original, secondDreamPartnerId=rejected), combined)[0], 400)

        # The same profile always has another option, even with the first partner excluded.
        skipped = preview(2)
        second = preview(2)
        self.assertEqual({first, skipped, second}, candidates)
        self.assertEqual(confirm(2, skipped)[0], 409)
        self.assertEqual(confirm(2, first)[0], 409)
        self.assertEqual(confirm(1, first), (200, {"dreamPartnerId": first}))
        self.assertEqual(read(), original)
        with ThreadPoolExecutor(max_workers=2) as workers:
            results = list(workers.map(lambda choice: confirm(2, choice), (second, second)))
        self.assertEqual(results, [(200, {"dreamPartnerId": second})] * 2)
        stored = read()
        self.assertGreater(stored["timestamp"], original["timestamp"])
        self.assertEqual(stored, dict(original, secondDreamPartnerId=second, timestamp=stored["timestamp"]))

        self._stop_server()
        self._start_server()
        self.assertEqual(post("claim", 1, answers=answers), (200, {"dreamPartnerId": first}))
        self.assertEqual(confirm(2, second), (200, {"dreamPartnerId": second}))
        self.assertEqual(confirm(2, skipped)[0], 409)
        self.assertEqual(post("preview", 2, answers=answers)[0], 409)
        for combined in (False, True):
            self.assertEqual(save(original, combined)[0], 400)
            self.assertEqual(save(dict(stored, secondDreamPartnerId=first), combined)[0], 400)
            self.assertEqual(save(dict(stored, secondDreamPartnerId=float(second)), combined)[0], 400)
            self.assertEqual(save(stored, combined), (200, ""))
        self.assertEqual(read(), stored)

    def test_voucher_rewards_checkin_tap_and_admin_grant(self) -> None:
        import datetime as dt

        csrf = {"X-Requested-With": "pokerogue-admin"}
        self.assertEqual(self.store.register("trainer", "pass1234", is_admin=True), (True, ""))
        st, body = self._req("POST", "/api/account/login", form={"username": "trainer", "password": "pass1234"})
        self.assertEqual(st, 200)
        token = json.loads(body)["token"]

        # Seed initial system save with 0 vouchers
        sys_save = {"trainerId": 11, "secretId": 22, "voucherCounts": {"0": 0, "1": 0, "2": 0, "3": 0}, "timestamp": 100}
        st, _ = self._req("POST", "/api/savedata/system/update?clientSessionId=cs1", token=token, json_body=sys_save)
        self.assertEqual(st, 200)

        # Unauthenticated status rejected
        st, _ = self._req("GET", "/api/rewards/status")
        self.assertEqual(st, 401)

        # Initial status
        st, body = self._req("GET", "/api/rewards/status", token=token)
        self.assertEqual(st, 200)
        status = json.loads(body)
        self.assertFalse(status["checkin"]["claimedToday"])
        self.assertEqual(status["checkin"]["nextDay"], 1)
        self.assertEqual(status["tap"]["claimsToday"], 0)
        self.assertEqual(status["tap"]["dailyLimit"], 5)

        # Daily check-in Day 1 grants 2 Regular vouchers (type 0)
        st, body = self._req("POST", "/api/rewards/checkin", token=token, json_body={})
        self.assertEqual(st, 200)
        res = json.loads(body)
        self.assertTrue(res["ok"])
        self.assertEqual(res["day"], 1)
        self.assertEqual(res["granted"], {"day": 1, "voucherType": 0, "count": 2, "pulls": 2})

        # Second check-in same day returns 409 Conflict
        st, body = self._req("POST", "/api/rewards/checkin", token=token, json_body={})
        self.assertEqual(st, 409)
        self.assertFalse(json.loads(body)["ok"])

        # Tap claims 1..4 grant Regular x1, 5th grants Plus x1, 6th returns 409
        for i in range(1, 6):
            st, body = self._req("POST", "/api/rewards/tap", token=token, json_body={})
            self.assertEqual(st, 200)
            tres = json.loads(body)
            self.assertEqual(tres["claimNumber"], i)
            expected_type = 1 if i == 5 else 0
            self.assertEqual(tres["granted"]["voucherType"], expected_type)
            self.assertEqual(tres["granted"]["count"], 1)

        st, _ = self._req("POST", "/api/rewards/tap", token=token, json_body={})
        self.assertEqual(st, 409)

        # Verify server system_saves voucherCounts updated atomically: Regular = 2 + 4 = 6, Plus = 1
        st, body = self._req("GET", "/api/savedata/system/get?clientSessionId=cs1", token=token)
        self.assertEqual(st, 200)
        vc = json.loads(body)["voucherCounts"]
        self.assertEqual(vc["0"], 6)
        self.assertEqual(vc["1"], 1)

        # Verify 7-day streak progression directly on store using synthetic dates
        acc = self.store.authenticate(token)
        assert acc is not None
        tz = dt.timezone(dt.timedelta(hours=8))
        base_day = dt.datetime(2027, 1, 10, 12, 0, tzinfo=tz)
        for offset in range(7):
            ok, payload = self.store.claim_daily_checkin(acc.id, now=base_day + dt.timedelta(days=offset))
            self.assertTrue(ok)
            self.assertEqual(payload["day"], offset + 1)
        # Day 7 granted Golden voucher (type 3)
        self.assertEqual(payload["granted"]["voucherType"], 3)
        # Day 8 wraps cleanly back to Day 1
        ok, wrap_payload = self.store.claim_daily_checkin(acc.id, now=base_day + dt.timedelta(days=7))
        self.assertTrue(ok)
        self.assertEqual(wrap_payload["day"], 1)

        # Admin manual voucher grant endpoint
        st, hdrs, _ = self._req_raw(
            "POST",
            "/admin/api/login",
            extra_headers=csrf,
            json_body={"username": "trainer", "password": "pass1234"},
        )
        self.assertEqual(st, 200)
        admin_cookie = hdrs["set-cookie"].split(";", 1)[0]
        st, _ = self._req(
            "POST",
            "/admin/api/users/grant-vouchers",
            cookie=admin_cookie,
            extra_headers=csrf,
            json_body={"username": "trainer", "voucherType": 3, "count": 5},
        )
        self.assertEqual(st, 200)
        st, body = self._req("GET", "/api/savedata/system/get?clientSessionId=cs2", token=token)
        self.assertGreaterEqual(json.loads(body)["voucherCounts"]["3"], 6)

    def test_admin_pokemon_catalog_configure_and_unlock_all(self) -> None:
        csrf = {"X-Requested-With": "pokerogue-admin"}
        self.assertEqual(self.store.register("pokeadmin", "AdminPass99", is_admin=True), (True, ""))
        self.assertEqual(self.store.register("targetplayer", "pass1234", is_admin=False), (True, ""))

        st, body = self._req("POST", "/api/account/login", form={"username": "targetplayer", "password": "pass1234"})
        self.assertEqual(st, 200)
        p_token = json.loads(body)["token"]
        init_save = {
            "trainerId": 301,
            "secretId": 402,
            "dexData": {},
            "starterData": {},
            "unlocks": {"0": False, "1": False, "2": False, "3": False},
            "timestamp": 1000,
        }
        st, _ = self._req("POST", "/api/savedata/system/update?clientSessionId=tab1", token=p_token, json_body=init_save)
        self.assertEqual(st, 200)

        # Catalog requires admin auth
        st, _ = self._req("GET", "/admin/api/species-catalog")
        self.assertEqual(st, 401)

        st, hdrs, _ = self._req_raw(
            "POST",
            "/admin/api/login",
            extra_headers=csrf,
            json_body={"username": "pokeadmin", "password": "AdminPass99"},
        )
        self.assertEqual(st, 200)
        admin_cookie = hdrs["set-cookie"].split(";", 1)[0]

        st, body = self._req("GET", "/admin/api/species-catalog", cookie=admin_cookie)
        self.assertEqual(st, 200)
        catalog = json.loads(body)
        self.assertEqual(len(catalog["species"]), 1084)
        self.assertEqual(sum(1 for item in catalog["species"] if item["isStarter"]), 572)
        by_id = {item["id"]: item for item in catalog["species"]}
        self.assertEqual(by_id[384]["zh"], "烈空坐")
        self.assertTrue(by_id[384]["isStarter"])
        self.assertGreater(int(by_id[201]["fullAttr"]), 0x80000000)

        # Missing CSRF rejected
        st, _ = self._req(
            "POST",
            "/admin/api/users/configure-pokemon",
            cookie=admin_cookie,
            json_body={"username": "targetplayer", "speciesId": 384},
        )
        self.assertEqual(st, 403)

        # Invalid speciesId rejected
        st, body = self._req(
            "POST",
            "/admin/api/users/configure-pokemon",
            cookie=admin_cookie,
            extra_headers=csrf,
            json_body={"username": "targetplayer", "speciesId": 999999},
        )
        self.assertEqual(st, 400)
        self.assertIn("unknown speciesId", json.loads(body)["error"])

        # Configure Rayquaza (#384) with custom shiny tier, IVs, egg moves, passive, cost reduction, candies
        st, body = self._req(
            "POST",
            "/admin/api/users/configure-pokemon",
            cookie=admin_cookie,
            extra_headers=csrf,
            json_body={
                "username": "targetplayer",
                "speciesId": 384,
                "unlocked": True,
                "shinyTier": 3,
                "allForms": True,
                "allGenders": True,
                "allNatures": True,
                "ivs": [31, 31, 30, 31, 29, 31],
                "abilityAttr": 7,
                "eggMoves": 15,
                "passiveAttr": 3,
                "valueReduction": 2,
                "candyCount": 500,
                "classicWinCount": 3,
            },
        )
        self.assertEqual(st, 200)
        cfg = json.loads(body)
        self.assertTrue(cfg["ok"])
        self.assertEqual(cfg["dexEntry"]["ivs"], [31, 31, 30, 31, 29, 31])
        self.assertEqual(cfg["dexEntry"]["caughtCount"], 1)
        self.assertEqual(cfg["starterEntry"]["eggMoves"], 15)
        self.assertEqual(cfg["starterEntry"]["passiveAttr"], 3)
        self.assertEqual(cfg["starterEntry"]["valueReduction"], 2)
        self.assertEqual(cfg["starterEntry"]["candyCount"], 500)
        self.assertEqual(cfg["starterEntry"]["classicWinCount"], 3)
        # Ability mask intersected with species valid bits (Rayquaza only has ability bit 1)
        ray_ab_mask = sum(int(a["bit"]) for a in by_id[384]["abilities"])
        self.assertEqual(cfg["starterEntry"]["abilityAttr"], ray_ab_mask)

        # Old client session tab1 is now stale so it cannot overwrite the admin edit
        st, body = self._req(
            "POST",
            "/api/savedata/system/update?clientSessionId=tab1",
            token=p_token,
            json_body=init_save,
        )
        self.assertEqual((st, body), (400, "session out of date"))

        # Configure BigInt species Unown (#201): caughtAttr serializes as string (> 0x80000000)
        st, body = self._req(
            "POST",
            "/admin/api/users/configure-pokemon",
            cookie=admin_cookie,
            extra_headers=csrf,
            json_body={
                "username": "targetplayer",
                "speciesId": 201,
                "unlocked": True,
                "shinyTier": 3,
                "allForms": True,
                "allGenders": True,
                "allNatures": True,
            },
        )
        self.assertEqual(st, 200)
        unown_dex = json.loads(body)["dexEntry"]
        self.assertIsInstance(unown_dex["caughtAttr"], str)
        self.assertEqual(unown_dex["caughtAttr"], str(by_id[201]["fullAttr"]))

        # Lock Rayquaza (#384): both dexData and starterData zeroed to keep validateSystemData happy
        st, body = self._req(
            "POST",
            "/admin/api/users/configure-pokemon",
            cookie=admin_cookie,
            extra_headers=csrf,
            json_body={"username": "targetplayer", "speciesId": 384, "unlocked": False},
        )
        self.assertEqual(st, 200)
        locked = json.loads(body)
        self.assertEqual(locked["dexEntry"]["caughtCount"], 0)
        self.assertEqual(locked["dexEntry"]["caughtAttr"], 0)
        self.assertEqual(locked["starterEntry"]["abilityAttr"], 0)
        self.assertEqual(locked["starterEntry"]["eggMoves"], 0)
        self.assertEqual(locked["starterEntry"]["passiveAttr"], 0)
        self.assertEqual(locked["starterEntry"]["valueReduction"], 0)

        # Unlock-all unlocks all 1084 dex entries, 572 starters, and all 4 unlocks flags
        st, body = self._req(
            "POST",
            "/admin/api/users/unlock-all-pokemon",
            cookie=admin_cookie,
            extra_headers=csrf,
            json_body={"username": "targetplayer"},
        )
        self.assertEqual(st, 200)
        uall = json.loads(body)
        self.assertEqual(uall["dexUnlocked"], 1084)
        self.assertEqual(uall["starterUnlocked"], 572)

        st, body = self._req("GET", "/api/savedata/system/get?clientSessionId=tab2", token=p_token)
        self.assertEqual(st, 200)
        saved = json.loads(body)
        self.assertEqual(len(saved["dexData"]), 1084)
        self.assertEqual(len(saved["starterData"]), 572)
        self.assertEqual(saved["unlocks"], {"0": True, "1": True, "2": True, "3": True})
        self.assertGreater(saved["timestamp"], init_save["timestamp"])
        self.assertIsInstance(saved["dexData"]["201"]["caughtAttr"], str)


if __name__ == "__main__":
    unittest.main()
