# Changelog

## 0.2.0

### Minor Changes

- Breaking: settings now live in ~/.pi/agent/epicy/shell.json (and .pi/epicy/shell.json in trusted projects) with model overrides under "profiles"; the shared harness.json is no longer read. Move plugins.shell into that file.

## 0.1.1

### Patch Changes

- First release through npm trusted publishing, with provenance. No code changes.

## 0.1.0

- `bash({ command, wait_s?, cwd? })`: long commands continue as background jobs with bounded logs.
- `pi-job wait` / `pi-job stop`, one completion notice per background job, `/hjobs`, `harness.v1.jobs`.
