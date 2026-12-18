---
name: iac-scan
description: Review the project's configuration and infrastructure files (Dockerfiles, docker-compose, Kubernetes, Terraform, CI workflows) for insecure settings and report fixes. Use with /iac-scan or "scan config and infrastructure".
---

# /iac-scan — config & infrastructure

Scope: config and IaC files in this repository. Read-only.

1. If available, run a scanner: `trivy config .`, `checkov -d .`, `hadolint` for Dockerfiles, `kube-linter`/`kubesec` for Kubernetes, `tfsec`/`trivy` for Terraform. Install `trivy` if quick in this sandbox; otherwise review by hand.
2. Look for: containers running as root, `latest` image tags, secrets baked into images or compose files, overly broad cloud IAM, public storage buckets, missing TLS, permissive CORS, debug mode on in production configs, GitHub Actions with unpinned third-party actions or `pull_request_target` misuse.
3. Report by severity: file:line, the risk, the fix. "None found" if clean. Do not edit files.
