#!/usr/bin/env bash
set -euo pipefail

printf "==> lint\n"
npm run lint

printf "==> typecheck\n"
npm run typecheck

printf "==> coverage >= 92%%\n"
npm run test:coverage
