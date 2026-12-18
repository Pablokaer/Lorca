#!/usr/bin/env python3
"""Reviews Azure Repos PRs with the local `claude` and votes — no secrets in CI.

This is the autonomous cycle's review gate: instead of running Claude in a pipeline (which
would require the API key in the Library), it uses the `claude` already logged in on the
machine, reads the PR diff, posts the review as a comment and votes (Approve / Reject).
With `--complete-if-approved`, it completes the approved PR — and the merge closes the
linked work item (`completionOptions.transitionWorkItems`).

In the unattended cycle (`cycle.ps1 -LocalValidate`) it runs with `--no-vote`: the review
is posted as a comment for the human to read, and the approve/reject vote stays a human
act. Voting here would be the PR's own author voting on itself.

Default discovery: active PRs created by this PAT whose branch starts with `ado-`
(`/work-issue`'s branch pattern). Use `--pr` + `--repo` for a specific PR.

Requirements: `claude` logged in, `ADO_PAT`/`ADO_ORG`/`ADO_PROJECT` (environment or .env), git.

Usage:
    scripts/py scripts/validate_pr_ado.py                          # reviews the loop's PRs
    scripts/py scripts/validate_pr_ado.py --complete-if-approved   # ...and completes the approved ones
    scripts/py scripts/validate_pr_ado.py --repo <url> --pr 42     # a specific PR
    scripts/py scripts/validate_pr_ado.py --dry-run                # only lists what it would do
"""
import argparse
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import ado  # noqa: E402

VERDICT_RE = re.compile(r"VERDICT:\s*(APPROVE|REQUEST_CHANGES)\s*$", re.I | re.M)
MAX_DIFF = 50000

PROMPT = """You are a strict pull-request validator. Review the unified diff below.
The PR title is: {title}
The PR description is:
{body}

Check, and report concrete findings (not vibes): correctness and edge cases; security
(injection, secrets, missing validation, unsafe defaults); error handling and cleanup;
tests for non-trivial logic (skip for static/no-test projects); adherence to the PR's
stated intent; hygiene (debug leftovers, unrelated changes).

Write a concise review in markdown: a one-line summary, then specific findings as
`file:line - issue - suggested fix`. Prioritise correctness and security over style.

On the VERY LAST line output exactly one of:
VERDICT: APPROVE
VERDICT: REQUEST_CHANGES
Approve only if the diff is correct and safe to merge.

----- DIFF -----
{diff}
"""


def sh(cmd, cwd=None, env=None):
    return subprocess.run(cmd, capture_output=True, text=True, cwd=cwd, env=env)


def _git_env(pat):
    """Env for git when the access is an existing credential, not a PAT.

    The Authorization value goes through GIT_CONFIG_* (git >= 2.31), so it never appears
    in a URL, in `git remote`, or on a command line another process could read."""
    if not pat.startswith(("Basic ", "Bearer ")):
        return None
    env = dict(os.environ)
    env.update({"GIT_CONFIG_COUNT": "1", "GIT_CONFIG_KEY_0": "http.extraHeader",
                "GIT_CONFIG_VALUE_0": f"Authorization: {pat}",
                "GIT_TERMINAL_PROMPT": "0"})
    return env


def pr_diff(pat, repo_url, source, target):
    """PR diff via a temporary clone (the REST API does not return a unified patch)."""
    tmp = tempfile.mkdtemp(prefix="prval-")
    env = _git_env(pat)
    try:
        clone = repo_url if env else ado.authed_clone_url(pat, repo_url)
        r = sh(["git", "clone", "--quiet", "--filter=blob:none", clone, tmp], env=env)
        if r.returncode != 0:
            return None, f"clone failed: {(r.stderr or r.stdout).strip()[:200]}"
        for ref in (target, source):
            f = sh(["git", "fetch", "--quiet", "origin", ref], cwd=tmp, env=env)
            if f.returncode != 0:
                return None, f"fetch {ref} failed: {(f.stderr or f.stdout).strip()[:200]}"
        d = sh(["git", "diff", f"origin/{target}...origin/{source}"], cwd=tmp)
        if d.returncode != 0:
            return None, f"diff failed: {(d.stderr or d.stdout).strip()[:200]}"
        return d.stdout, None
    finally:
        shutil.rmtree(tmp, ignore_errors=True)


def review_one(pat, org, proj, pr, args):
    repo_url, pr_id = pr["repo_url"], pr["pull_request_id"]
    label = f"{pr['repository']}!{pr_id}"
    if args.dry_run:
        print(f"[dry-run] would review {label}: {pr['title']}")
        return {"pr": pr_id, "repository": pr["repository"], "verdict": None,
                "dry_run": True}

    diff, err = pr_diff(pat, repo_url, pr["source"], pr["target"])
    if err:
        print(f"{label}: {err}", file=sys.stderr)
        return {"pr": pr_id, "repository": pr["repository"], "error": err}
    if not diff.strip():
        print(f"{label}: empty diff, nothing to review", file=sys.stderr)
        return {"pr": pr_id, "repository": pr["repository"], "verdict": None,
                "error": "empty diff"}
    if len(diff) > MAX_DIFF:
        diff = diff[:MAX_DIFF] + "\n... [diff truncated] ..."

    prompt = PROMPT.format(title=pr.get("title") or "",
                           body=(pr.get("description") or "")[:2000], diff=diff)
    r = sh(["claude", "-p", prompt, "--output-format", "json",
            "--allowedTools", "Read,Grep,Glob", "--max-turns", "8"])
    try:
        review = (json.loads(r.stdout).get("result") or "").strip()
    except (ValueError, AttributeError):
        review = (r.stdout or "").strip()
    if not review:
        review = "The local Claude validator produced no output (is `claude` logged in?)."

    m = VERDICT_RE.search(review)
    verdict = m.group(1).upper() if m else None
    text = VERDICT_RE.sub("", review).strip() or "(no details)"

    info = ado.repo_info(pat, org, proj, repo_url)
    ado._post_pr_comment(pat, org, proj, info["id"], pr_id,
                         "**Claude PR validator (local)**\n\n" + text)
    vote = None if args.no_vote else {"APPROVE": 10, "REQUEST_CHANGES": -10}.get(verdict)
    if vote is not None:
        try:
            ado._req("PUT", ado._url(org, proj, f"git/repositories/{info['id']}"
                                                f"/pullrequests/{pr_id}/reviewers/"
                                                f"{ado.whoami(pat, org)}"),
                     pat, body={"vote": vote})
        except RuntimeError as e:
            print(f"{label}: vote not recorded ({e})", file=sys.stderr)
    print(f"{label}: {verdict or 'NO-VERDICT'} (review posted)")

    completed = False
    if args.complete_if_approved and verdict == "APPROVE":
        try:
            full = ado.get(pat, org, proj,
                           f"git/repositories/{info['id']}/pullrequests/{pr_id}")
            last = (full.get("lastMergeSourceCommit") or {}).get("commitId")
            if not last:
                raise RuntimeError("no lastMergeSourceCommit")
            ado._req("PATCH", ado._url(org, proj, f"git/repositories/{info['id']}"
                                                  f"/pullrequests/{pr_id}"),
                     pat, body={"status": "completed",
                                "lastMergeSourceCommit": {"commitId": last},
                                "completionOptions": ado._completion_options(args.strategy)})
            completed = True
            print(f"{label}: completed ({args.strategy})")
        except RuntimeError as e:
            print(f"{label}: merge failed — {e}", file=sys.stderr)

    return {"pr": pr_id, "repository": pr["repository"], "verdict": verdict,
            "completed": completed, "url": pr["url"]}


def discover(pat, org, proj, args):
    path = "git/pullrequests?searchCriteria.status=active"
    prs = ado.get(pat, org, proj, f"{path}&$top={args.top}").get("value") or []
    me = ado.whoami(pat, org) if args.mine else None
    out = []
    for pr in prs:
        if me and (pr.get("createdBy") or {}).get("id") != me:
            continue
        src = re.sub(r"^refs/heads/", "", pr.get("sourceRefName") or "")
        if args.branch_prefix and not src.startswith(args.branch_prefix):
            continue
        if pr.get("isDraft"):
            continue
        name = (pr.get("repository") or {}).get("name") or ""
        out.append({
            "pull_request_id": pr.get("pullRequestId"),
            "repository": name,
            "repo_url": (pr.get("repository") or {}).get("webUrl")
                        or f"https://dev.azure.com/{org}/{proj}/_git/{name}",
            "title": pr.get("title") or "",
            "description": pr.get("description") or "",
            "source": src,
            "target": re.sub(r"^refs/heads/", "", pr.get("targetRefName") or ""),
            "url": ado.pr_web_url(org, proj, name, pr.get("pullRequestId")),
        })
    return out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--pr", type=int, help="Id of a specific PR (requires --repo)")
    ap.add_argument("--repo", help="Azure Repo URL (with --pr)")
    ap.add_argument("--complete-if-approved", action="store_true")
    ap.add_argument("--no-vote", action="store_true",
                    help="Posts the review as a comment without voting. Use this in the "
                         "cycle: the vote belongs to the human, and this identity is the "
                         "PR's own author, so its vote would only muddy the approval gate.")
    ap.add_argument("--strategy", default="squash",
                    choices=["squash", "noFastForward", "rebase", "rebaseMerge"])
    ap.add_argument("--branch-prefix", default=os.environ.get("LOOP_BRANCH_PREFIX", "ado-"),
                    help="Only PRs whose branch starts like this (default: ado-; '' = all)")
    ap.add_argument("--mine", action="store_true", default=True,
                    help="Only PRs created by this PAT (default)")
    ap.add_argument("--all-authors", dest="mine", action="store_false")
    ap.add_argument("--top", type=int, default=50)
    ap.add_argument("--dry-run", action="store_true")
    args = ap.parse_args()

    pat, org, proj = ado.creds()

    if args.pr:
        if not args.repo:
            sys.exit("--pr requires --repo.")
        info = ado.repo_info(pat, org, proj, args.repo)
        full = ado.get(pat, org, proj,
                       f"git/repositories/{info['id']}/pullrequests/{args.pr}")
        prs = [{
            "pull_request_id": args.pr,
            "repository": info["name"],
            "repo_url": args.repo,
            "title": full.get("title") or "",
            "description": full.get("description") or "",
            "source": re.sub(r"^refs/heads/", "", full.get("sourceRefName") or ""),
            "target": re.sub(r"^refs/heads/", "", full.get("targetRefName") or ""),
            "url": ado.pr_web_url(org, proj, info["name"], args.pr),
        }]
    else:
        prs = discover(pat, org, proj, args)

    if not prs:
        print(json.dumps({"results": [], "note": "no active loop PR found"}))
        return

    results = [review_one(pat, org, proj, pr, args) for pr in prs]
    print(json.dumps({"results": results}, ensure_ascii=False))


if __name__ == "__main__":
    try:
        main()
    except RuntimeError as e:
        sys.exit(str(e))
