#!/usr/bin/env python3
"""Find an Azure DevOps credential this machine already has, so no new PAT is needed.

ado.py calls `discover(org)` when ADO_PAT is not set (environment or .env). Sources are
tried in this order, and each candidate is VERIFIED against the organization
(`_apis/connectionData` must name a real, non-anonymous user) before it is used:

  1. SYSTEM_ACCESSTOKEN        the job token inside an Azure Pipelines run      (Bearer)
  2. AZURE_DEVOPS_EXT_PAT      the PAT the Azure CLI devops extension uses      (Basic)
  3. git credential helper     what `git push` already uses for dev.azure.com, e.g. Git
                               Credential Manager (a PAT or an Entra token)     (Basic, then Bearer)
  4. Azure CLI login           `az account get-access-token` for Azure DevOps   (Bearer)

Nothing is printed, logged or written to disk: the credential lives only in the memory of
the ado.py process that asked for it. Lookups never open a sign-in window or a prompt
(GCM_INTERACTIVE=never, GIT_TERMINAL_PROMPT=0), so an unattended run cannot hang on one.
A rejected candidate is simply skipped — `git credential reject` is never called, so the
user's stored credential is never deleted.

Set ADO_AUTH_SOURCES to restrict or reorder the sources, e.g. `git,az` (names: pipeline,
ext-pat, git, az). Set it to `none` to require ADO_PAT.

CLI (prints no secret, only where access comes from and as whom):

    scripts/py scripts/ado_auth.py --org <org>      # JSON status, exit 1 if nothing works
"""
import argparse
import base64
import json
import os
import shutil
import subprocess
import sys
import urllib.error
import urllib.request

# Azure DevOps' resource id in Microsoft Entra ID (the same for every organization).
ADO_RESOURCE = "499b84ac-1321-427f-aa17-267ca6975798"
ALL_SOURCES = ("pipeline", "ext-pat", "git", "az")
TIMEOUT = 25

_cache = {}


def basic(secret):
    return "Basic " + base64.b64encode(f":{secret}".encode()).decode()


def bearer(token):
    return "Bearer " + token


def verify(org, header):
    """The authenticated user's display name if `header` works for `org`, else None."""
    url = f"https://dev.azure.com/{org}/_apis/connectionData?api-version=7.1-preview"
    req = urllib.request.Request(url, headers={"Authorization": header,
                                               "Accept": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=TIMEOUT) as r:
            if r.status != 200:
                return None
            data = json.loads(r.read() or b"{}")
    except (urllib.error.URLError, ValueError, OSError):
        return None          # 401/203 sign-in page/HTML/network: not a working credential
    user = data.get("authenticatedUser") or {}
    name = user.get("providerDisplayName") or user.get("customDisplayName") or ""
    if not user.get("id") or name.lower() in ("", "anonymous"):
        return None
    return name


def _quiet_env():
    env = dict(os.environ)
    env.update({"GIT_TERMINAL_PROMPT": "0", "GCM_INTERACTIVE": "never",
                "GIT_ASKPASS": "", "SSH_ASKPASS": "", "GCM_GUI_PROMPT": "false"})
    return env


def _git_candidates(org):
    """Passwords the git credential helper already holds for this organization."""
    if not shutil.which("git"):
        return []
    cwd = os.environ.get("LOCAL_REPO_ROOT") or None
    asks = [("dev.azure.com", org), (f"{org}.visualstudio.com", "")]
    found = []
    for host, path in asks:
        query = f"protocol=https\nhost={host}\n" + (f"path={path}\n" if path else "") + "\n"
        try:
            r = subprocess.run(["git", "credential", "fill"], input=query, cwd=cwd,
                               capture_output=True, text=True, timeout=TIMEOUT,
                               env=_quiet_env())
        except (OSError, subprocess.TimeoutExpired):
            continue
        if r.returncode != 0:
            continue
        fields = dict(line.split("=", 1) for line in r.stdout.splitlines() if "=" in line)
        secret = fields.get("password")
        if secret and secret not in found:
            found.append(secret)
    return found


def _az_token():
    az = shutil.which("az") or shutil.which("az.cmd")
    if not az:
        return None
    try:
        r = subprocess.run([az, "account", "get-access-token", "--resource", ADO_RESOURCE,
                            "--query", "accessToken", "-o", "tsv"],
                           capture_output=True, text=True, timeout=60, env=_quiet_env())
    except (OSError, subprocess.TimeoutExpired):
        return None
    tok = (r.stdout or "").strip()
    return tok if r.returncode == 0 and tok else None


def sources():
    raw = (os.environ.get("ADO_AUTH_SOURCES") or "").strip().lower()
    if raw == "none":
        return []
    if not raw:
        return list(ALL_SOURCES)
    return [s.strip() for s in raw.replace(";", ",").split(",") if s.strip() in ALL_SOURCES]


def discover(org):
    """(authorization_header, source, user) for the first working credential, else
    (None, None, tried) where `tried` is a list of what was attempted and why it failed."""
    if org in _cache:
        return _cache[org]
    tried = []
    for src in sources():
        if src == "pipeline":
            tok = os.environ.get("SYSTEM_ACCESSTOKEN")
            cands = [(bearer(tok), "SYSTEM_ACCESSTOKEN")] if tok else []
        elif src == "ext-pat":
            pat = os.environ.get("AZURE_DEVOPS_EXT_PAT")
            cands = [(basic(pat), "AZURE_DEVOPS_EXT_PAT")] if pat else []
        elif src == "git":
            cands = []
            for secret in _git_candidates(org):
                cands += [(basic(secret), "git credential helper"),
                          (bearer(secret), "git credential helper (Entra token)")]
        else:
            tok = _az_token()
            cands = [(bearer(tok), "Azure CLI login")] if tok else []
        if not cands:
            tried.append(f"{src}: nothing available")
            continue
        for header, label in cands:
            user = verify(org, header)
            if user:
                _cache[org] = (header, label, user)
                return _cache[org]
        tried.append(f"{src}: found a credential, but {org} rejected it")
    result = (None, None, tried)
    _cache[org] = result
    return result


def main():
    ap = argparse.ArgumentParser(description="Where Azure DevOps access comes from (no secrets printed).")
    ap.add_argument("--org", default=os.environ.get("ADO_ORG"), help="organization (default: ADO_ORG)")
    args = ap.parse_args()
    if not args.org:
        print("ado_auth: give --org or set ADO_ORG", file=sys.stderr)
        return 2
    if os.environ.get("ADO_PAT"):
        user = verify(args.org, basic(os.environ["ADO_PAT"]))
        print(json.dumps({"org": args.org, "source": "ADO_PAT", "ok": bool(user), "user": user}))
        return 0 if user else 1
    header, source, extra = discover(args.org)
    if header:
        print(json.dumps({"org": args.org, "source": source, "ok": True, "user": extra,
                          "scheme": header.split(" ", 1)[0]}))
        return 0
    print(json.dumps({"org": args.org, "source": None, "ok": False, "tried": extra}))
    return 1


if __name__ == "__main__":
    sys.exit(main())
