# Privacy policy

Last updated: December 17, 2026

This policy covers the browser extension published from this repository, for Firefox and
Chrome. In short: the extension collects nothing and sends nothing to anyone.

## What the extension reads

On github.com pages, the extension reads, in your browser:

- the pull request page you have open (the "Reviewers" block, the base branch),
- the "Files changed" page of that pull request (the list of changed files),
- the CODEOWNERS file of the repository.

It reads them with your current GitHub session, the same way your browser loads them when
you open these pages yourself. It only sees what your GitHub account can already see. It
does not use or store any token or password.

## Where requests go

Only to `github.com`, and to `raw.githubusercontent.com` where GitHub redirects CODEOWNERS
files. There is no other server: no analytics, no tracking, no ads, no third party, no
server run by the author.

## What is stored

A local cache in your browser's extension storage, so a pull request shows at once when you
come back to it. It holds, per pull request and per branch: the branch name, the list of
required approvals with owner names and folder names, and the text of the CODEOWNERS file.
It stays on your device, is never sent anywhere, and entries are deleted after 24 hours.
Removing the extension deletes it.

## What is shared

Nothing. No data is sold, shared or transferred to anyone.

## Contact

Questions or concerns: open an issue at
https://github.com/julienlafont-shine/github-required-approvals-extension/issues
