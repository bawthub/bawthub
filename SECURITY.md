# Security policy

## Reporting a vulnerability

Please report security problems privately, not in a public issue, pull
request or discussion.

Use GitHub's private reporting: open this repository's **Security** tab and
choose **Report a vulnerability**. Include the affected version or commit,
the steps to reproduce, and the impact you expect. A proof of concept helps,
but please don't access data that isn't yours or disrupt other people's
installations while testing.

We aim to acknowledge a report within a week, and we'll keep you updated
while we investigate and fix it. Once a fix is released, we're happy to credit
you in the advisory unless you'd rather stay anonymous.

## Supported versions

Security fixes go into the latest release. Update with the installer
(`deploy/install.sh update`) to stay current; older releases don't receive
backported fixes.

## Scope

BawtHub is self-hosted: each installation runs on its owner's own hardware.
Reports about this repository's code, container images and installer are in
scope. Problems in a specific installation's configuration, or in third-party
model providers and services it connects to, should go to that owner or
provider.
