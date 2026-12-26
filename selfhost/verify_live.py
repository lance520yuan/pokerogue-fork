#!/usr/bin/env python3
"""Live end-to-end verification of https://poke.8472916.xyz (frontend + login/save API)."""

from __future__ import annotations

import argparse
import json
import secrets
import subprocess
import sys
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

ORIGIN = "https://poke.8472916.xyz"
API = f"{ORIGIN}/api"


def fetch(
    method: str,
    url: str,
    *,
    token: str = "",
    form: dict[str, str] | None = None,
    json_body: object | None = None,
) -> tuple[int, dict[str, str], bytes]:
    headers = {"User-Agent": "pokerogue-verify/1.0", "PKR-Client-Version": "1.12.3.3"}
    if token:
        headers["Authorization"] = token
    data: bytes | None = None
    if form is not None:
        data = urllib.parse.urlencode(form).encode("utf-8")
        headers["Content-Type"] = "application/x-www-form-urlencoded"
    elif json_body is not None:
        data = json.dumps(json_body).encode("utf-8")
        headers["Content-Type"] = "application/json"

    req = urllib.request.Request(url, data=data, headers=headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=15) as resp:
            return resp.status, {k.lower(): v for k, v in resp.headers.items()}, resp.read()
    except urllib.error.HTTPError as exc:
        try:
            return exc.code, {k.lower(): v for k, v in exc.headers.items()}, exc.read()
        finally:
            exc.close()


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Verify live PokéRogue deployment at https://poke.8472916.xyz")
    parser.add_argument(
        "--cleanup-host",
        default="",
        help="SSH host alias (for example gcp-dev) used to delete the temporary smoke account after verification.",
    )
    args = parser.parse_args(argv)

    # 1. Static shell & asset manifest
    st, hdrs, body = fetch("GET", f"{ORIGIN}/")
    assert st == 200, f"index.html status={st}"
    html = body.decode("utf-8")
    assert "asset-manifest.json" in html, "index.html missing static-shell bootstrap"
    assert "no-store" in hdrs.get("cache-control", ""), f"unexpected index cache-control: {hdrs.get('cache-control')}"
    print("[PASS] GET / (static shell, no-store)")

    st, _, body = fetch("GET", f"{ORIGIN}/asset-manifest.json")
    assert st == 200, f"asset-manifest.json status={st}"
    manifest = json.loads(body.decode("utf-8"))
    js_path = manifest["js"].lstrip("./")
    css_path = manifest["css"][0].lstrip("./")
    print(f"[PASS] GET /asset-manifest.json (entry={js_path})")

    st, hdrs, js_body = fetch("GET", f"{ORIGIN}/{js_path}")
    assert st == 200 and len(js_body) > 100_000, f"entry js status={st} len={len(js_body)}"
    assert "immutable" in hdrs.get("cache-control", ""), f"js cache-control={hdrs.get('cache-control')}"
    st, _, css_body = fetch("GET", f"{ORIGIN}/{css_path}")
    assert st == 200 and len(css_body) > 1000, f"entry css status={st}"
    print("[PASS] Entry JS/CSS bundles served with immutable caching")

    # 2. Locales, fonts, JSON metadata, and sprite assets
    st, _, loc_body = fetch("GET", f"{ORIGIN}/locales/zh-Hans/menu.json")
    assert st == 200 and "login" in json.loads(loc_body.decode("utf-8")), f"zh-Hans menu.json status={st}"
    st, _, font_body = fetch("GET", f"{ORIGIN}/fonts/pokemon-emerald-pro.ttf")
    assert st == 200 and len(font_body) > 10_000, f"font status={st} len={len(font_body)}"
    st, _, exp_body = fetch("GET", f"{ORIGIN}/exp-sprites.json")
    assert st == 200 and len(json.loads(exp_body.decode("utf-8"))) > 0, f"exp-sprites.json status={st}"
    st, _, logo_body = fetch("GET", f"{ORIGIN}/logo512.png")
    assert st == 200 and logo_body[:4] == b"\x89PNG", f"logo512.png status={st}"
    print("[PASS] Locales (zh-Hans), fonts, JSON data, and PNG assets served")

    # 3. Live API end-to-end auth + save roundtrip
    st, _, body = fetch("GET", f"{API}/health")
    assert st == 200 and json.loads(body)["ok"] is True, f"health={st} {body}"

    st, _, body = fetch("GET", f"{API}/game/titlestats")
    assert st == 200 and "playerCount" in json.loads(body), f"titlestats={st} {body}"

    st, _, seed_body = fetch("GET", f"{API}/daily/seed")
    assert st == 200 and len(seed_body.decode().strip()) >= 12, f"daily/seed={st}"

    smoke_user = f"smoke_{secrets.token_hex(4)}"
    smoke_pw = "SmokePass123"
    csid = secrets.token_hex(16)

    st, _, body = fetch("POST", f"{API}/account/register", form={"username": smoke_user, "password": smoke_pw})
    assert (st, body.decode()) == (200, ""), f"register={st} {body}"

    try:
        check_account(smoke_user, smoke_pw, csid)
    finally:
        if args.cleanup_host:
            sql = f"PRAGMA foreign_keys=ON; DELETE FROM accounts WHERE username = '{smoke_user}';"
            subprocess.run(
                ["ssh", args.cleanup_host, f'sqlite3 /var/lib/pokerogue/pokerogue.db "{sql}"'],
                check=True,
            )
            print(f"[PASS] Removed temporary smoke account {smoke_user} from {args.cleanup_host}")
        else:
            print(f"SMOKE_USER={smoke_user}")
    return 0


def check_account(smoke_user: str, smoke_pw: str, csid: str) -> None:
    st, _, body = fetch("POST", f"{API}/account/login", form={"username": smoke_user, "password": smoke_pw})
    assert st == 200, f"login={st} {body}"
    token = json.loads(body)["token"]
    assert len(token) == 64

    st, _, body = fetch("GET", f"{API}/account/info", token=token)
    assert st == 200 and json.loads(body)["username"] == smoke_user, f"info={st} {body}"

    assert json.loads(body).get("supportsDreamPartner") is True, "Dream partner menu unavailable"

    sys_payload = {"trainerId": 4242, "secretId": 9898, "timestamp": 1766727000000, "dexData": {}}
    sess_payload = {"seed": "verifyseed", "waveIndex": 3, "gameMode": 0, "timestamp": 1766727000100}
    st, _, body = fetch(
        "POST",
        f"{API}/savedata/updateall",
        token=token,
        json_body={
            "system": sys_payload,
            "session": sess_payload,
            "sessionSlotId": 0,
            "clientSessionId": csid,
        },
    )
    assert (st, body.decode()) == (200, ""), f"updateall={st} {body}"

    st, _, body = fetch("GET", f"{API}/savedata/system/get?clientSessionId={csid}", token=token)
    assert st == 200 and json.loads(body)["trainerId"] == 4242, f"system/get={st}"

    st, _, body = fetch("GET", f"{API}/savedata/session/get?slot=0&clientSessionId={csid}", token=token)
    assert st == 200 and json.loads(body)["waveIndex"] == 3, f"session/get={st}"

    # Preview twice for each slot, verifying that only confirmation changes the cloud save.
    profile = [0, 0, 2]
    pool = json.loads((Path(__file__).parent / "backend" / "dream_pool.json").read_text(encoding="utf-8"))
    candidates = {species for species, *answers in pool if answers == profile}

    def dream(operation, **payload):
        st, _, body = fetch(
            "POST", f"{API}/dream/{operation}", token=token, json_body={"clientSessionId": csid, **payload}
        )
        assert st == 200, f"dream/{operation}={st} {body}"
        return json.loads(body)["dreamPartnerId"]

    def cloud_save():
        st, _, body = fetch("GET", f"{API}/savedata/system/get?clientSessionId={csid}", token=token)
        assert st == 200, f"system/get={st}"
        return json.loads(body)

    stored = cloud_save()
    for slot, field in enumerate(("dreamPartnerId", "secondDreamPartnerId"), 1):
        skipped = dream("preview", slot=slot, answers=profile)
        chosen = dream("preview", slot=slot, answers=profile)
        assert skipped != chosen and {skipped, chosen} <= candidates, "Invalid reroll or duplicate match"
        assert cloud_save() == stored, "Preview changed the cloud save"
        for _ in range(2):
            assert dream("confirm", slot=slot, dreamPartnerId=chosen) == chosen, "Unexpected confirmed partner"
        saved = cloud_save()
        assert saved["timestamp"] > stored["timestamp"], "Confirmation did not advance save time"
        assert saved == {**stored, field: chosen, "timestamp": saved["timestamp"]}, "Unexpected cloud save"
        stored = saved
        candidates.remove(chosen)
    assert dream("claim", answers=[3, 3, 1]) == stored["dreamPartnerId"], "Legacy claim changed partner"
    assert cloud_save() == stored, "Legacy claim overwrote the cloud save"
    print("[PASS] Dream partner previews, rerolls, two distinct confirmations, retries and cloud save verified")

    # Verify daily check-in and tap voucher rewards endpoints over HTTPS
    st, _, body = fetch("GET", f"{API}/rewards/status", token=token)
    assert st == 200 and json.loads(body)["checkin"]["claimedToday"] is False, f"rewards/status={st}"
    st, _, body = fetch("POST", f"{API}/rewards/checkin", token=token, json_body={})
    assert st == 200 and json.loads(body)["ok"] is True, f"rewards/checkin={st}"
    st, _, body = fetch("POST", f"{API}/rewards/tap", token=token, json_body={})
    assert st == 200 and json.loads(body)["ok"] is True, f"rewards/tap={st}"
    print("[PASS] Voucher rewards /api/rewards/{status,checkin,tap} roundtrip succeeded")

    st, _, _ = fetch("GET", f"{API}/account/logout", token=token)
    assert st == 200, f"logout={st}"

    st, _, _ = fetch("GET", f"{API}/account/info", token=token)
    assert st == 401, f"post-logout info expected 401, got {st}"

    # 4. Web Admin Console route & auth gate
    st, hdrs, _ = fetch("GET", f"{ORIGIN}/admin")
    assert st == 200, f"/admin redirect chain expected 200, got {st}"
    st, _, admin_html = fetch("GET", f"{ORIGIN}/admin/")
    admin_text = admin_html.decode("utf-8")
    assert st == 200 and "PokéRogue 管理后台" in admin_text and "配精灵" in admin_text, f"admin html={st}"
    st, _, _ = fetch("GET", f"{ORIGIN}/admin/api/overview")
    assert st == 401, f"unauthenticated admin overview expected 401, got {st}"
    st, _, _ = fetch("GET", f"{ORIGIN}/admin/api/species-catalog")
    assert st == 401, f"unauthenticated species-catalog expected 401, got {st}"
    print("[PASS] Web Admin Console /admin (with 配精灵) served, /admin/api/{overview,species-catalog} gated with 401")

    print(f"[PASS] Full HTTPS auth + save + logout roundtrip succeeded (smoke_user={smoke_user})")


if __name__ == "__main__":
    sys.exit(main())
