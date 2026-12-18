#!/usr/bin/env python3
"""Detect the Azure DevOps repo behind a local git clone and scope the loop to it.

Run from anywhere inside a local clone whose remote points to Azure Repos:

    scripts/py scripts/local_context.py            # JSON description of the repo
    eval "$(scripts/py scripts/local_context.py --shell)"   # export the session scope

Recognised remote shapes (any of them, with or without a trailing .git):

    https://[user@]dev.azure.com/<org>/<project>/_git/<repo>
    https://<org>.visualstudio.com[/DefaultCollection]/<project>/_git/<repo>
    git@ssh.dev.azure.com:v3/<org>/<project>/<repo>
    <org>@vs-ssh.visualstudio.com:v3/<org>/<project>/<repo>

Every shape is turned into the canonical https://dev.azure.com/<org>/<project>/_git/<repo>
URL, because ado.py compares repo URLs literally (LOOP_REPOS, Target-Repo lines, the PR
triage). --shell prints exports for:

    LOCAL_REPO_ROOT   top of the local clone
    LOCAL_REPO_URL    canonical Azure Repo URL of the remote
    LOCAL_REMOTE      the git remote name that points to it
    ADO_ORG           organization from the remote
    ADO_PROJECT       project from the remote (decoded name)
    ADO_PROJECTS      the existing list with this project added if it was missing
    LOOP_PROJECTS     this project (plus the projects of any --extra-repo)
    LOOP_REPOS        this repo, plus any --extra-repo given
    DEFAULT_TARGET_REPO  this repo: the target of every item of its project that names no
                      other repo (no Target-Repo line, no ado-repo-map.json entry, and no
                      area path naming another existing repo)

The PAT is never read or printed here; ado.py still takes ADO_PAT from the environment or
from $ORCHESTRATOR_ROOT/.env.
"""
import argparse
import json
import os
import re
import shlex
import subprocess
import sys
import urllib.parse

SEG = r"[^/\s:@]+"
PATTERNS = [
    # https://[user@]dev.azure.com/org/project/_git/repo
    re.compile(rf"^https?://(?:[^@/]+@)?dev\.azure\.com/(?P<org>{SEG})/(?P<proj>{SEG})"
               rf"/_git/(?P<repo>{SEG})$", re.I),
    # https://org.visualstudio.com[/DefaultCollection]/project/_git/repo
    re.compile(rf"^https?://(?:[^@/]+@)?(?P<org>[A-Za-z0-9-]+)\.visualstudio\.com"
               rf"(?:/DefaultCollection)?/(?P<proj>{SEG})/_git/(?P<repo>{SEG})$", re.I),
    # git@ssh.dev.azure.com:v3/org/project/repo
    re.compile(rf"^(?:ssh://)?[^@]+@ssh\.dev\.azure\.com[:/]v3/(?P<org>{SEG})/(?P<proj>{SEG})"
               rf"/(?P<repo>{SEG})$", re.I),
    # org@vs-ssh.visualstudio.com:v3/org/project/repo
    re.compile(rf"^(?:ssh://)?[^@]+@vs-ssh\.visualstudio\.com[:/]v3/(?P<org>{SEG})"
               rf"/(?P<proj>{SEG})/(?P<repo>{SEG})$", re.I),
]


def git(*args, cwd=None):
    r = subprocess.run(["git", *args], cwd=cwd, capture_output=True, text=True)
    if r.returncode != 0:
        raise RuntimeError((r.stderr or r.stdout).strip() or f"git {' '.join(args)} failed")
    return r.stdout.strip()


def _enc(segment):
    """Percent-encode one path segment the way Azure DevOps shows it (spaces as %20)."""
    return urllib.parse.quote(urllib.parse.unquote(segment), safe="")


def parse_remote(url):
    """(org, project, repo, canonical_url) for an Azure Repos remote, else None."""
    url = (url or "").strip().rstrip("/")
    if url.lower().endswith(".git"):
        url = url[:-4]
    for pat in PATTERNS:
        m = pat.match(url)
        if m:
            org = urllib.parse.unquote(m.group("org"))
            proj = urllib.parse.unquote(m.group("proj"))
            repo = urllib.parse.unquote(m.group("repo"))
            canon = (f"https://dev.azure.com/{_enc(org)}/{_enc(proj)}/_git/{_enc(repo)}")
            return org, proj, repo, canon
    return None


def split_list(raw):
    return [p.strip() for p in re.split(r"[;,]", raw or "") if p.strip()]


def detect(path, remote=None):
    root = git("rev-parse", "--show-toplevel", cwd=path)
    remotes = [remote] if remote else git("remote", cwd=root).split()
    if not remote and "origin" in remotes:          # origin first, then the rest
        remotes = ["origin"] + [r for r in remotes if r != "origin"]
    tried = []
    for name in remotes:
        try:
            url = git("remote", "get-url", name, cwd=root)
        except RuntimeError:
            continue
        tried.append(f"{name} -> {url}")
        parsed = parse_remote(url)
        if parsed:
            org, proj, repo, canon = parsed
            head = ""
            try:
                head = git("symbolic-ref", "--short", "HEAD", cwd=root)
            except RuntimeError:
                pass
            dirty = bool(git("status", "--porcelain", cwd=root))
            return {
                "local_repo_root": root,
                "remote": name,
                "remote_url": re.sub(r"//[^@/]+@", "//", url),   # never echo userinfo
                "repo_url": canon,
                "org": org,
                "project": proj,
                "repo": repo,
                "current_branch": head,
                "working_tree_dirty": dirty,
            }
    raise RuntimeError("No Azure Repos remote found in this clone. Remotes seen: "
                       + ("; ".join(tried) or "none")
                       + ". Expected dev.azure.com, *.visualstudio.com or ssh.dev.azure.com.")


def main():
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("path", nargs="?", default=os.getcwd(), help="any folder inside the clone")
    ap.add_argument("--remote", help="git remote to use (default: origin, else the first ADO one)")
    ap.add_argument("--extra-repo", action="append", default=[],
                    help="another Azure Repo URL to add to LOOP_REPOS (integration items)")
    ap.add_argument("--shell", action="store_true", help="print POSIX export lines")
    args = ap.parse_args()

    try:
        info = detect(args.path, args.remote)
    except RuntimeError as e:
        print(f"local_context: {e}", file=sys.stderr)
        return 1

    extra, extra_projects = [], []
    for u in args.extra_repo:
        p = parse_remote(u)
        if not p:
            print(f"local_context: --extra-repo '{u}' is not an Azure Repo URL", file=sys.stderr)
            return 1
        if p[0].lower() != info["org"].lower():
            print(f"local_context: --extra-repo '{u}' is in another organization; the loop "
                  f"works one organization at a time", file=sys.stderr)
            return 1
        extra.append(p[3])
        extra_projects.append(p[1])
    info["loop_repos"] = [info["repo_url"]] + [u for u in extra if u != info["repo_url"]]
    loop_projects = [info["project"]]
    for pr in extra_projects:
        if pr.lower() not in (x.lower() for x in loop_projects):
            loop_projects.append(pr)
    info["loop_projects"] = loop_projects

    env_org = os.environ.get("ADO_ORG")
    if env_org and env_org.lower() != info["org"].lower():
        print(f"local_context: warning: ADO_ORG was '{env_org}', the remote says "
              f"'{info['org']}'. Using the remote's; make sure the PAT is for that "
              f"organization.", file=sys.stderr)

    projects = split_list(os.environ.get("ADO_PROJECTS"))
    for pr in loop_projects:
        if pr.lower() not in (p.lower() for p in projects):
            projects.append(pr)
    info["ado_projects"] = projects

    if not args.shell:
        print(json.dumps(info, indent=2))
        return 0

    exports = {
        "LOCAL_REPO_ROOT": info["local_repo_root"],
        "LOCAL_REPO_URL": info["repo_url"],
        "LOCAL_REMOTE": info["remote"],
        "ADO_ORG": info["org"],
        "ADO_PROJECT": info["project"],
        "ADO_PROJECTS": ";".join(projects),
        "LOOP_PROJECTS": ";".join(loop_projects),
        "LOOP_REPOS": ";".join(info["loop_repos"]),
        "DEFAULT_TARGET_REPO": info["repo_url"],
    }
    for k, v in exports.items():
        print(f"export {k}={shlex.quote(v)}")
    if info["working_tree_dirty"]:
        print("echo 'local_context: note: your working tree has uncommitted changes; "
              "the loop works in a separate worktree and will not touch them.' >&2")
    return 0


if __name__ == "__main__":
    sys.exit(main())
