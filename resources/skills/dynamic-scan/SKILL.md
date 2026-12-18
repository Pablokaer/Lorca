---
name: dynamic-scan
description: Run a safe baseline dynamic security scan against a running web application that the user owns or is explicitly authorized to test, and report findings. Use with /dynamic-scan <target-url>.
---

# /dynamic-scan — baseline scan of a running app you own

**Authorization is required.** Only scan a target the user owns or has written permission to test. The target is given as the argument (it defaults to the project's own local dev server). If no target is given, ask for one; do not guess or scan anything else. Never scan third-party or production systems without explicit authorization. If the target is not clearly owned by the user (e.g. a public domain that is not theirs), stop and ask before doing anything.

Given `<target-url>`:

1. Confirm the target is reachable and is the intended app (`curl -I <target>`).
2. Run a **baseline, non-destructive** scan with whatever is available:
   - `nikto -h <target>`, or
   - OWASP ZAP baseline: `zap-baseline.py -t <target>` (passive + safe active rules), or
   - `nuclei -u <target> -severity medium,high,critical` with default templates.
   Do not run intrusive, brute-force, or denial-of-service checks. Keep request rates low.
3. Also check quickly by hand: security headers (CSP, HSTS, X-Frame-Options), cookie flags (HttpOnly, Secure, SameSite), TLS configuration, and obvious information disclosure.
4. Report findings by severity with the URL/endpoint, the issue, and the fix. Note anything that needs deeper, authorized manual testing. Do not attempt to exploit, exfiltrate data, or change state on the target.
